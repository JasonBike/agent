import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const tokenFields = ['totalTokens', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens'];
const usageColumns = 'total, input, cached, output, reasoning, turns';

const schema = `
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA cache_size = -8192;
  PRAGMA temp_store = FILE;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS conversations (
    row_id INTEGER PRIMARY KEY,
    owner TEXT NOT NULL,
    id TEXT NOT NULL,
    thread TEXT,
    title TEXT NOT NULL,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    messages TEXT NOT NULL,
    stats TEXT NOT NULL,
    UNIQUE (owner, id)
  );
  CREATE INDEX IF NOT EXISTS conversation_list ON conversations(owner, updated DESC, id DESC);
  CREATE INDEX IF NOT EXISTS conversation_activity ON conversations(updated DESC, row_id DESC);
  CREATE INDEX IF NOT EXISTS conversation_thread ON conversations(thread);
  CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(owner UNINDEXED, content, tokenize='trigram');
  CREATE TABLE IF NOT EXISTS conversation_settings (
    conversation INTEGER PRIMARY KEY REFERENCES conversations(row_id) ON DELETE CASCADE,
    title TEXT, pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
    locked INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS conversation_shares (
    conversation INTEGER PRIMARY KEY REFERENCES conversations(row_id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE, snapshot TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS reply_shares (
    conversation INTEGER NOT NULL REFERENCES conversations(row_id) ON DELETE CASCADE,
    position INTEGER NOT NULL, token TEXT NOT NULL UNIQUE, snapshot TEXT NOT NULL,
    PRIMARY KEY(conversation, position)
  );
  CREATE TABLE IF NOT EXISTS conversation_archive_jobs (
    conversation INTEGER PRIMARY KEY REFERENCES conversations(row_id) ON DELETE CASCADE,
    archived INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS deleted_conversations (
    owner TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (owner, id)
  );

  CREATE TABLE IF NOT EXISTS account_stats (
    owner TEXT PRIMARY KEY, conversations INTEGER NOT NULL, prompts INTEGER NOT NULL,
    attachments INTEGER NOT NULL, unmeasured INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attachment_refs (
    owner TEXT NOT NULL, id TEXT NOT NULL, refs INTEGER NOT NULL, PRIMARY KEY (owner, id)
  );
  CREATE TABLE IF NOT EXISTS token_minutes (
    owner TEXT NOT NULL, minute INTEGER NOT NULL, total INTEGER NOT NULL, input INTEGER NOT NULL,
    cached INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL, turns INTEGER NOT NULL,
    PRIMARY KEY (owner, minute)
  );

  CREATE TABLE IF NOT EXISTS account_limits (
    owner TEXT PRIMARY KEY, concurrency INTEGER NOT NULL, daily INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS removed_usage (
    owner TEXT NOT NULL, minute INTEGER NOT NULL, total INTEGER NOT NULL, PRIMARY KEY(owner, minute)
  );
  CREATE TABLE IF NOT EXISTS bookmarks (
    conversation INTEGER REFERENCES conversations(row_id) ON DELETE CASCADE,
    position INTEGER, excerpt TEXT, saved INTEGER, PRIMARY KEY(conversation, position)
  );
  CREATE TABLE IF NOT EXISTS joke_calls (
    id INTEGER PRIMARY KEY, owner TEXT NOT NULL, model TEXT NOT NULL,
    started INTEGER NOT NULL, duration INTEGER, status TEXT NOT NULL,
    total INTEGER, input INTEGER, cached INTEGER, output INTEGER, reasoning INTEGER
  );
  CREATE INDEX IF NOT EXISTS joke_time ON joke_calls(started);
  CREATE INDEX IF NOT EXISTS joke_owner_time ON joke_calls(owner, started);
  CREATE TEMP VIEW measured_usage AS
    SELECT owner, minute, total, input, cached, output, reasoning, turns FROM token_minutes
    UNION ALL
    SELECT owner, started / 60000, total, input, cached, output, reasoning, 1
      FROM joke_calls WHERE total IS NOT NULL;
`;

function contributions(messages) {
  let prompts = 0;
  let unmeasured = 0;
  const attachments = new Set();
  const minutes = new Map();
  const models = [];
  for (const message of messages) {
    if (message.inherited) continue;
    for (const { id } of message.attachments || []) if (id) attachments.add(id);
    if (message.role === 'user') {
      prompts++;
    } else if (message.usage && message.createdAt) {
      const minute = Math.floor(message.createdAt / 60000);
      const row = minutes.get(minute) || [0, 0, 0, 0, 0, 0];
      for (const [index, field] of tokenFields.entries()) row[index] += message.usage[field] || 0;
      row[5]++;
      models.push([minute, message.model || '模型未知', message.usage.totalTokens]);
      minutes.set(minute, row);
    } else if (message.status !== 'running') {
      unmeasured++;
    }
  }
  return { prompts, unmeasured, attachments: [...attachments], minutes: [...minutes], models, status: messages.at(-1)?.status };
}

export async function openHistoryStore(dataDirectory) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const filename = path.join(dataDirectory, 'history.sqlite');
  await (await open(filename, 'a', 0o600)).close();
  const db = new DatabaseSync(filename);
  db.exec(schema);
  // Normal writes retry in the application queue so a long lock cannot
  // keep the Node event loop blocked for the entire SQLite wait.
  db.exec('PRAGMA busy_timeout = 100');

  // Index retained attachments once. Reading the library never loads transcripts.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_files'").get()) {
    transaction(() => db.exec(`
      CREATE TABLE library_files (
        owner TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, extension TEXT NOT NULL,
        mime TEXT NOT NULL, size INTEGER NOT NULL, origin TEXT NOT NULL, created INTEGER NOT NULL,
        PRIMARY KEY (owner, id)
      );
      CREATE INDEX library_recent ON library_files(owner, created DESC, id DESC);
      INSERT OR IGNORE INTO library_files
        SELECT c.owner, a.value->>'id', a.value->>'name', lower(a.value->>'extension'),
          coalesce(a.value->>'mime',''), coalesce(a.value->>'size',0),
          CASE WHEN m.value->>'role'='assistant' THEN 'generated' ELSE 'upload' END,
          coalesce(m.value->>'createdAt',c.created)
        FROM conversations c, json_each(c.messages) m, json_each(m.value,'$.attachments') a
        WHERE json_array_length(c.stats,'$.attachments')>0 AND NOT coalesce(m.value->>'inherited',0)
        ORDER BY 8 ASC;
    `));
  }
  const rememberFile = db.prepare('INSERT OR IGNORE INTO library_files VALUES (?,?,?,?,?,?,?,?)');
  const fileById = db.prepare('SELECT id,name,extension,mime,size FROM library_files WHERE owner=? AND id=?');
  const filesPage = db.prepare(`SELECT id,name,extension,mime,size,origin,created FROM library_files
    WHERE owner=? AND instr(lower(name),lower(?))>0 AND (?='' OR origin=?)
    AND (?='' OR CASE
      WHEN extension IN ('.png','.jpg','.jpeg','.gif','.webp') THEN 'image'
      WHEN extension IN ('.csv','.tsv','.xls','.xlsx') THEN 'sheet'
      WHEN extension IN ('.md','.markdown','.docx','.doc','.pdf','.txt','.rtf','.odt') THEN 'document'
      WHEN extension IN ('.html','.htm','.css','.js','.jsx','.ts','.tsx','.json','.py','.go','.java','.sql','.sh','.rs','.c','.cpp','.vue','.diff','.patch','.yaml','.yml','.xml','.swift','.kt','.php','.rb') THEN 'code'
      ELSE 'other' END=?)
    ORDER BY created DESC,id DESC LIMIT ? OFFSET ?`);
  function indexFile(owner, file, origin, created) {
    rememberFile.run(owner, file.id, file.name, file.extension, file.mime || '', file.size || 0, origin, created);
  }

  const metadata = `COALESCE(p.title, c.title) AS title, p.title IS NOT NULL AS customTitle,
    COALESCE(p.pinned, 0) AS pinned, COALESCE(p.archived, 0) AS archived, COALESCE(p.locked, 0) AS locked,
    h.token AS shareToken`;
  const settingsJoin = `LEFT JOIN conversation_settings p ON p.conversation = c.row_id
    LEFT JOIN conversation_shares h ON h.conversation = c.row_id`;
  const find = db.prepare(`SELECT c.row_id, c.owner, c.id, c.thread AS threadId, c.created AS createdAt,
    c.updated AS updatedAt, c.revision, c.messages, c.stats, ${metadata}
    FROM conversations c ${settingsJoin} WHERE c.owner = ? AND c.id = ?`);
  const findStats = db.prepare(`SELECT c.row_id, c.revision, c.stats, p.title AS customTitle FROM conversations c
    LEFT JOIN conversation_settings p ON p.conversation = c.row_id WHERE c.owner = ? AND c.id = ?`);
  const wasDeleted = db.prepare('SELECT 1 FROM deleted_conversations WHERE owner = ? AND id = ?');
  const markDeleted = db.prepare('INSERT INTO deleted_conversations VALUES (?, ?)');
  const remove = db.prepare('DELETE FROM conversations WHERE row_id = ?');
  const changeSettings = db.prepare(`INSERT INTO conversation_settings VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(conversation) DO UPDATE SET title=excluded.title, pinned=excluded.pinned,
    archived=excluded.archived, locked=excluded.locked`);
  const createShare = db.prepare('INSERT INTO conversation_shares VALUES (?, ?, ?)');
  const removeShare = db.prepare('DELETE FROM conversation_shares WHERE conversation = ?');
  const findShare = db.prepare('SELECT snapshot FROM conversation_shares WHERE token = ?');
  const findSharedReply = db.prepare('SELECT snapshot FROM reply_shares WHERE token = ?');
  const replyLink = db.prepare('SELECT token FROM reply_shares WHERE conversation=? AND position=?');
  const publishReply = db.prepare('INSERT INTO reply_shares VALUES (?,?,?,?)');
  const revokeReply = db.prepare('DELETE FROM reply_shares WHERE conversation=? AND position=?');
  const stageArchive = db.prepare(`INSERT INTO conversation_archive_jobs
    SELECT row_id, ? FROM conversations WHERE owner = ? AND id = ?
    ON CONFLICT(conversation) DO UPDATE SET archived=excluded.archived`);
  const clearArchive = db.prepare(`DELETE FROM conversation_archive_jobs
    WHERE conversation = (SELECT row_id FROM conversations WHERE owner = ? AND id = ?)`);
  const archiveJob = db.prepare(`SELECT 1 FROM conversation_archive_jobs j JOIN conversations c ON c.row_id=j.conversation
    WHERE c.owner=? AND c.id=?`);
  const archiveJobs = db.prepare(`SELECT c.owner, c.id, j.archived FROM conversation_archive_jobs j
    JOIN conversations c ON c.row_id=j.conversation`);
  const insert = db.prepare('INSERT INTO conversations (owner, id, thread, title, created, updated, revision, messages, stats) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const update = db.prepare('UPDATE conversations SET thread=?, title=?, created=?, updated=?, revision=?, messages=?, stats=? WHERE row_id=?');
  const searchDelete = db.prepare('DELETE FROM search_index WHERE rowid = ?');
  const searchInsert = db.prepare('INSERT INTO search_index (rowid, owner, content) VALUES (?, ?, ?)');
  const accounts = db.prepare(`INSERT INTO account_stats VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(owner) DO UPDATE SET conversations = conversations + excluded.conversations,
    prompts = prompts + excluded.prompts, attachments = attachments + excluded.attachments,
    unmeasured = unmeasured + excluded.unmeasured`);
  const attachment = db.prepare('SELECT refs FROM attachment_refs WHERE owner = ? AND id = ?');
  const setAttachment = db.prepare('INSERT INTO attachment_refs VALUES (?, ?, ?) ON CONFLICT(owner,id) DO UPDATE SET refs = excluded.refs');
  const deleteAttachment = db.prepare('DELETE FROM attachment_refs WHERE owner = ? AND id = ?');
  const minutes = db.prepare(`INSERT INTO token_minutes (owner, minute, ${usageColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner,minute) DO UPDATE SET total = total + excluded.total, input = input + excluded.input,
    cached = cached + excluded.cached, output = output + excluded.output, reasoning = reasoning + excluded.reasoning,
    turns = turns + excluded.turns`);
  const deleteMinute = db.prepare('DELETE FROM token_minutes WHERE owner = ? AND minute = ? AND turns = 0');
  const summary = db.prepare('SELECT conversations, prompts, attachments, unmeasured FROM account_stats WHERE owner = ?');
  const usageRange = db.prepare(`SELECT minute, ${usageColumns} FROM measured_usage WHERE owner = ? AND minute BETWEEN ? AND ?`);
  const accountUsage = db.prepare(`SELECT owner, SUM(total) AS totalTokens, SUM(input) AS inputTokens,
    SUM(output) AS outputTokens, SUM(cached) AS cachedInputTokens, SUM(reasoning) AS reasoningOutputTokens,
    SUM(turns) AS measuredTurns FROM measured_usage WHERE minute BETWEEN ? AND ? GROUP BY owner`);
  const startJoke = db.prepare("INSERT INTO joke_calls (owner, model, started, status) VALUES (?, ?, ?, 'running')");
  const finishJoke = db.prepare(`UPDATE joke_calls SET model=?, status=?, duration=?,
    total=?, input=?, cached=?, output=?, reasoning=? WHERE id=?`);
  const jokeTotals = db.prepare(`SELECT owner, COUNT(*) AS calls, SUM(status='completed') AS completed,
    SUM(status='running') AS running, COUNT(total) AS measured, SUM(total) AS totalTokens
    FROM joke_calls WHERE started >= ? GROUP BY owner`);
  const jokeColumns = `SELECT owner, model, started, duration, status,
    total AS totalTokens, input AS inputTokens, output AS outputTokens FROM joke_calls`;
  const allJokes = db.prepare(`${jokeColumns} WHERE started >= ? ORDER BY started DESC, id DESC LIMIT ? OFFSET ?`);
  const userJokes = db.prepare(`${jokeColumns} WHERE owner=? AND started >= ? ORDER BY started DESC, id DESC LIMIT ? OFFSET ?`);
  const latestActivity = db.prepare(`SELECT c.updated AS updatedAt, COALESCE(p.title, c.title) AS title
    FROM conversations c LEFT JOIN conversation_settings p ON p.conversation=c.row_id
    WHERE c.owner=? ORDER BY c.updated DESC, c.id DESC LIMIT 1`);
  const ownedThread = db.prepare('SELECT 1 FROM conversations WHERE owner = ? AND thread = ? LIMIT 1');

  function updateContributions(owner, previous, next) {
    let attachmentChange = 0;
    const oldIds = new Set(previous?.attachments);
    const newIds = new Set(next?.attachments);
    for (const id of new Set([...oldIds, ...newIds])) {
      const delta = Number(newIds.has(id)) - Number(oldIds.has(id));
      if (!delta) continue;
      const count = attachment.get(owner, id)?.refs || 0;
      if (count + delta > 0) setAttachment.run(owner, id, count + delta);
      else deleteAttachment.run(owner, id);
      attachmentChange += Number(count + delta > 0) - Number(count > 0);
    }
    accounts.run(owner, Number(Boolean(next)) - Number(Boolean(previous)),
      (next?.prompts || 0) - (previous?.prompts || 0), attachmentChange,
      (next?.unmeasured || 0) - (previous?.unmeasured || 0));

    const before = new Map(previous?.minutes);
    const after = new Map(next?.minutes);
    for (const minute of new Set([...before.keys(), ...after.keys()])) {
      const old = before.get(minute);
      const current = after.get(minute);
      const delta = Array.from({ length: 6 }, (_, index) => (current?.[index] || 0) - (old?.[index] || 0));
      if (delta.every(count => count === 0)) continue;
      minutes.run(owner, minute, ...delta);
      if (!current) deleteMinute.run(owner, minute);
    }
  }

  function writeConversation(conversation, indexText, recover) {
    const { id, threadId, title, createdAt, updatedAt, revision, messages } = conversation;
    const owner = conversation.ownerId || '';
    if (wasDeleted.get(owner, id)) return;
    const previous = findStats.get(owner, id);
    if (recover && previous && previous.revision >= revision) return;
    const stats = contributions(messages);
    updateContributions(owner, previous ? JSON.parse(previous.stats) : null, stats);
    const body = JSON.stringify(messages);
    const values = [threadId, title, createdAt, updatedAt, revision, body, JSON.stringify(stats)];
    let rowId;
    if (previous) {
      rowId = previous.row_id;
      update.run(...values, rowId);
      if (indexText) searchDelete.run(rowId);
    } else rowId = insert.run(owner, id, ...values).lastInsertRowid;
    if (indexText) {
      indexConversation(rowId, owner, previous?.customTitle || title, messages);
      for (const message of messages) {
        if (message.inherited || message.role !== 'assistant') continue;
        for (const file of message.attachments || []) indexFile(owner, file, 'generated', message.createdAt || updatedAt);
      }
    }
  }

  function indexConversation(rowId, owner, title, messages) {
    const text = [title, ...messages.flatMap(message => [message.text, ...(message.quote ? [message.quote.text] : []), ...(message.attachments || []).map(file => file.name)])]
      .join('\n').toLowerCase();
    searchInsert.run(rowId, owner, text);
  }

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const listColumns = `c.id, c.thread AS threadId, c.created AS createdAt, c.updated AS updatedAt, c.revision, ${metadata}`;
  const findSummary = db.prepare(`SELECT ${listColumns}, json_extract(c.stats,'$.status') AS status FROM conversations c ${settingsJoin} WHERE c.owner=? AND c.id=?`);
  const pageOrder = 'AND COALESCE(p.archived, 0)=? ORDER BY pinned DESC, c.updated DESC, c.id DESC LIMIT ? OFFSET ?';
  const listPage = db.prepare(`SELECT ${listColumns} FROM conversations c ${settingsJoin} WHERE c.owner=? ${pageOrder}`);
  const excerpt = column => `substr(${column}, max(1, instr(${column}, ?) - 12), 58) AS excerpt`;
  const searchPage = db.prepare(`SELECT ${listColumns}, ${excerpt('search_index.content')} FROM search_index JOIN conversations c ON c.row_id=search_index.rowid
    ${settingsJoin} WHERE search_index MATCH ? AND c.owner=? ${pageOrder}`);
  const shortSearchPage = db.prepare(`SELECT ${listColumns}, ${excerpt('s.content')} FROM conversations c JOIN search_index s ON s.rowid=c.row_id
    ${settingsJoin} WHERE c.owner=? AND instr(s.content,?)>0 ${pageOrder}`);

  // Limit the page before reading its per-conversation usage breakdown.
  const activityColumns = `SELECT c.id, c.owner, c.updated AS updatedAt, c.stats,
    COALESCE(p.title, c.title) AS title, COALESCE(p.archived, 0) AS archived,
    COALESCE(json_extract(c.stats, '$.status'), json_extract(c.messages, '$[#-1].status')) AS status
    FROM conversations c LEFT JOIN conversation_settings p ON p.conversation=c.row_id`;
  const allActivity = db.prepare(`${activityColumns} WHERE c.updated>=?
    ORDER BY c.updated DESC, c.row_id DESC LIMIT ? OFFSET ?`);
  const userActivity = db.prepare(`${activityColumns} WHERE c.owner=? AND c.updated>=?
    ORDER BY c.updated DESC, c.id DESC LIMIT ? OFFSET ?`);

  const keepUsage = db.prepare(`INSERT INTO removed_usage VALUES (?, ?, ?)
    ON CONFLICT(owner,minute) DO UPDATE SET total=total+excluded.total`);
  const spent = db.prepare(`SELECT COALESCE(SUM(total),0) AS spent FROM (
    SELECT total FROM measured_usage WHERE owner=? AND minute>=?
    UNION ALL SELECT total FROM removed_usage WHERE owner=? AND minute>=?)`);
  const limits = db.prepare('SELECT concurrency,daily FROM account_limits WHERE owner=?');
  const setLimits = db.prepare('INSERT OR REPLACE INTO account_limits VALUES (?,?,?)');
  const daily = db.prepare(`SELECT minute, SUM(input) AS input, SUM(output) AS output
    FROM measured_usage WHERE minute>=? AND (?='' OR owner=?) GROUP BY minute ORDER BY minute`);
  // Aggregate only the compact counters. Legacy conversations have no per-turn model name.
  const ranking = db.prepare(`SELECT coalesce(p.title,c.title) AS title,c.owner,
    sum(json_extract(m.value,'$[1][0]')) AS total FROM conversations c
    LEFT JOIN conversation_settings p ON c.row_id=p.conversation,
    json_each(c.stats,'$.minutes') m
    WHERE c.updated>=?*60000 AND (?='' OR c.owner=?) AND json_extract(m.value,'$[0]')>=?
    GROUP BY c.row_id ORDER BY total DESC LIMIT 8`);
  const breakdown = db.prepare(`SELECT model,SUM(tokens) AS total FROM (
    SELECT json_extract(m.value,'$[1]') AS model,json_extract(m.value,'$[2]') AS tokens
    FROM conversations c,json_each(c.stats,'$.models') m
    WHERE c.updated>=?*60000 AND (?='' OR c.owner=?) AND json_extract(m.value,'$[0]')>=?
    UNION ALL SELECT model,total FROM joke_calls WHERE started>=?*60000 AND (?='' OR owner=?) AND total IS NOT NULL
    ) GROUP BY model ORDER BY total DESC`);
  const bookmarks = db.prepare(`SELECT c.id, b.position, b.excerpt, coalesce(p.title,c.title) AS title,
    coalesce(p.archived,0) AS archived FROM bookmarks b JOIN conversations c ON b.conversation=c.row_id
    LEFT JOIN conversation_settings p ON p.conversation=c.row_id WHERE c.owner=? ORDER BY b.saved DESC`);
  function summaryOf(row) {
    const { row_id, owner, messages, stats, ...summary } = row;
    return summary;
  }

  return {
    registerUpload(owner, file) { indexFile(owner, file, 'upload', Date.now()); },
    file(owner, id) { return fileById.get(owner, id); },
    files(owner, { query = '', origin = '', type = '', offset = 0, limit = 30 } = {}) {
      return filesPage.all(owner, query, origin, origin, type, type, limit, offset);
    },
    bookmarks(owner) { return bookmarks.all(owner); },
    bookmark(owner, id, position, enabled) {
      const row = find.get(owner, id);
      if (!row || !Number.isSafeInteger(position) || position < 0) throw new Error('找不到这条消息');
      const message = JSON.parse(row.messages)[position];
      if (!enabled) {
        db.prepare('DELETE FROM bookmarks WHERE conversation=? AND position=?').run(row.row_id, position);
      } else {
        if (message?.role !== 'assistant' || !message.text || message.status === 'running') throw new Error('请等待回复保存后再收藏');
        db.prepare('INSERT OR REPLACE INTO bookmarks VALUES (?,?,?,?)').run(row.row_id, position, message.text.slice(0, 130), Date.now());
      }
    },
    limits(owner, start) {
      return { concurrency: 0, daily: 0, ...limits.get(owner), ...spent.get(owner, start, owner, start) };
    },
    setLimits(owner, concurrency, budget) { setLimits.run(owner, concurrency, budget); },
    insights(owner, since, dayStart) {
      return {
        daily: daily.all(dayStart, owner, owner),
        ranking: ranking.all(since, owner, owner, since),
        models: breakdown.all(since, owner, owner, since, since, owner, owner),
      };
    },
    save(conversations, { indexText = true, recover = false } = {}) {
      transaction(() => { for (const conversation of conversations) writeConversation(conversation, indexText, recover); });
    },
    get(ownerId, id) {
      const row = find.get(ownerId, id);
      if (!row) return null;
      return { ...summaryOf(row), ownerId: row.owner || null, messages: JSON.parse(row.messages) };
    },
    conversationSummary(owner, id) { return findSummary.get(owner, id); },
    stageArchive(owner, id, archived) { stageArchive.run(Number(archived), owner, id); },
    clearArchive(owner, id) { clearArchive.run(owner, id); },
    hasArchiveJob(owner, id) { return Boolean(archiveJob.get(owner, id)); },
    pendingArchives() { return archiveJobs.all(); },
    list(owner, query, limit, offset, archived = false) {
      const page = [Number(archived), limit, offset];
      if (!query) return listPage.all(owner, ...page);
      const normalized = query.toLowerCase();
      if ([...normalized].length < 3) return shortSearchPage.all(normalized, owner, normalized, ...page);
      const phrase = '"' + normalized.replaceAll('"', '""') + '"';
      return searchPage.all(normalized, phrase, owner, ...page);
    },
    manage(owner, id, change) {
      return transaction(() => {
        const row = find.get(owner, id);
        if (!row) return null;
        if (row.locked && (change.title !== undefined || change.archived !== undefined || change.remove)) {
          return { locked: true };
        }
        if (change.remove) {
          markDeleted.run(owner, id);
          for (const [minute, counts] of JSON.parse(row.stats).minutes) keepUsage.run(owner, minute, counts[0]);
          searchDelete.run(row.row_id);
          updateContributions(owner, JSON.parse(row.stats), null);
          remove.run(row.row_id);
          return { removed: true };
        }
        changeSettings.run(row.row_id, change.title ?? (row.customTitle ? row.title : null),
          Number(change.pinned ?? row.pinned), Number(change.archived ?? row.archived), Number(change.locked ?? row.locked));
        if (change.title !== undefined) {
          searchDelete.run(row.row_id);
          indexConversation(row.row_id, owner, change.title, JSON.parse(row.messages));
        }
        if (change.archived !== undefined) clearArchive.run(owner, id);
        if (change.shareToken && !row.shareToken) {
          const messages = JSON.parse(row.messages).filter(message => message.text)
            .map(({ role, text, quote }) => ({ role, text: quote ? '> ' + quote.text.replaceAll('\n', '\n> ') + '\n\n' + text : text }));
          createShare.run(row.row_id, change.shareToken, JSON.stringify({ title: row.title, messages }));
        } else if (change.revokeShare) removeShare.run(row.row_id);
        return { conversation: summaryOf(find.get(owner, id)) };
      });
    },
    replyShare(owner, id, position, change) {
      const row = find.get(owner, id);
      if (!row || !Number.isSafeInteger(position) || position < 0) throw new Error('找不到这条回答');
      const message = JSON.parse(row.messages)[position];
      if (message?.role !== 'assistant' || !message.text?.trim() || (message.status && message.status !== 'completed')) {
        throw new Error('只能分享已经完成的回答');
      }
      const key = [row.row_id, position];
      let token = replyLink.get(...key)?.token || null;
      if (change?.revoke) {
        revokeReply.run(...key);
        token = null;
      } else if (change?.token && !token) {
        if (row.revision !== change.revision) throw new Error('会话有更新，请重新打开分享预览。');
        token = change.token;
        const snapshot = { title: '比鲁的回答', messages: [{ role: 'assistant', text: message.text }] };
        publishReply.run(...key, token, JSON.stringify(snapshot));
      }
      return { token, text: message.text, revision: row.revision };
    },
    shared(token) {
      const row = findShare.get(token) || findSharedReply.get(token);
      return row ? JSON.parse(row.snapshot) : null;
    },
    wasDeleted(owner, id) { return Boolean(wasDeleted.get(owner, id)); },
    ownsThread(owner, thread) {
      return Boolean(ownedThread.get(owner, thread));
    },
    stats(owner) { return summary.get(owner); },
    interruptStaleJokes() { db.exec("UPDATE joke_calls SET status='interrupted' WHERE status='running'"); },
    startJoke(owner, model, started) { return startJoke.run(owner, model, started).lastInsertRowid; },
    finishJoke(id, { model, status, duration, usage }) {
      finishJoke.run(model, status, duration, ...tokenFields.map(key => usage?.[key] ?? null), id);
    },
    jokeTotals(since) { return jokeTotals.all(since); },
    jokeActivity(owner, since, limit, offset) {
      return owner ? userJokes.all(owner, since, limit, offset) : allJokes.all(since, limit, offset);
    },
    accountUsage(startMinute, endMinute) { return accountUsage.all(startMinute, endMinute); },
    latestActivity(owner) { return latestActivity.get(owner); },
    activity(owner, since, limit, offset) {
      return owner ? userActivity.all(owner, since, limit, offset) : allActivity.all(since, limit, offset);
    },
    usage(owner, startMinute, endMinute) { return usageRange.iterate(owner, startMinute, endMinute); },
  };
}
