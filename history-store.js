import { createTaskStore } from './backend/storage/tasks.js';
import { createProjectStore } from './backend/storage/projects.js';
import { createRoutineStore } from './backend/storage/routines.js';
import { createInputHistory } from './backend/storage/inputs.js';
import { schema } from './backend/storage/schema.js';
import { createLibrary } from './backend/storage/library.js';
import { createAnalytics } from './backend/storage/analytics.js';
import { createCheckpoints } from './backend/storage/checkpoints.js';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export async function openHistoryStore(dataDirectory) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const filename = path.join(dataDirectory, 'history.sqlite');
  await (await open(filename, 'a', 0o600)).close();
  const db = new DatabaseSync(filename);
  db.exec(schema);
  // Normal writes retry in the application queue so a long lock cannot
  // keep the Node event loop blocked for the entire SQLite wait.
  db.exec('PRAGMA busy_timeout = 100');

  const { indexFile, methods: library } = createLibrary(db, transaction);
  const { contributions, updateContributions, keepUsage, methods: analytics } = createAnalytics(db);
  const checkpoints = createCheckpoints(db);
  const tasks = createTaskStore(db);
  const desk = createProjectStore(db, transaction);
  const routines = createRoutineStore(db, transaction);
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
  const archiveJob =
    db.prepare(`SELECT 1 FROM conversation_archive_jobs j JOIN conversations c ON c.row_id=j.conversation
    WHERE c.owner=? AND c.id=?`);
  const archiveJobs = db.prepare(`SELECT c.owner, c.id, j.archived FROM conversation_archive_jobs j
    JOIN conversations c ON c.row_id=j.conversation`);
  const insert = db.prepare(
    'INSERT INTO conversations (owner, id, thread, title, created, updated, revision, messages, stats) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const update = db.prepare(
    'UPDATE conversations SET thread=?, title=?, created=?, updated=?, revision=?, messages=?, stats=? WHERE row_id=?'
  );
  const searchDelete = db.prepare('DELETE FROM search_index WHERE rowid = ?');
  const searchInsert = db.prepare('INSERT INTO search_index (rowid, owner, content) VALUES (?, ?, ?)');
  const ownedThread = db.prepare('SELECT 1 FROM conversations WHERE owner = ? AND thread = ? LIMIT 1');

  function writeConversation(conversation, indexText, recover, projectId) {
    const { id, threadId = null, title, createdAt, updatedAt, revision, messages } = conversation;
    const owner = conversation.ownerId || '';
    if (wasDeleted.get(owner, id)) return;
    const previous = findStats.get(owner, id);
    if (recover && previous && previous.revision >= revision) return;
    const stats = contributions(messages);
    const previousStats = previous ? JSON.parse(previous.stats) : null;
    updateContributions(owner, previousStats, stats);
    const body = JSON.stringify(messages);
    const values = [threadId, title, createdAt, updatedAt, revision, body, JSON.stringify(stats)];
    let rowId;
    if (previous) {
      rowId = previous.row_id;
      update.run(...values, rowId);
      if (indexText) searchDelete.run(rowId);
    } else rowId = insert.run(owner, id, ...values).lastInsertRowid;
    if (!previous && projectId) desk.attachChat(owner, id, projectId);
    checkpoints.remove(rowId);
    if (indexText) {
      indexConversation(rowId, owner, previous?.customTitle || title, messages);
      // Only a running -> final transition creates unread work. Later PATCHes
      // to the same assistant message cannot make a read answer unread.
      const completed = (previousStats?.status === 'running' || recover) && tasks.record(rowId, conversation);
      const project = completed && messages.at(-1).attachments?.length && desk.projectFor(owner, id);
      for (const message of messages) {
        if (message.inherited || message.role !== 'assistant') continue;
        for (const file of message.attachments || []) {
          const inserted = indexFile(owner, file, 'generated', message.createdAt || updatedAt);
          if (inserted && project && message === messages.at(-1)) desk.attachFile(owner, file.id, project.id);
        }
      }
    }
  }

  function indexConversation(rowId, owner, title, messages) {
    const text = [
      title,
      ...messages.flatMap((message) => [
        message.text,
        ...(message.quote ? [message.quote.text] : []),
        ...(message.attachments || []).map((file) => file.name),
      ]),
    ]
      .join('\n')
      .toLowerCase();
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
  const findSummary = db.prepare(
    `SELECT ${listColumns}, json_extract(c.stats,'$.status') AS status FROM conversations c ${settingsJoin} WHERE c.owner=? AND c.id=?`
  );
  const pageOrder =
    'AND COALESCE(p.archived, 0)=? ORDER BY pinned DESC, c.updated DESC, c.id DESC LIMIT ? OFFSET ?';
  const listPage = db.prepare(
    `SELECT ${listColumns} FROM conversations c ${settingsJoin} WHERE c.owner=? ${pageOrder}`
  );
  const excerpt = (column) => `substr(${column}, max(1, instr(${column}, ?) - 12), 58) AS excerpt`;
  const searchPage =
    db.prepare(`SELECT ${listColumns}, ${excerpt('search_index.content')} FROM search_index JOIN conversations c ON c.row_id=search_index.rowid
    ${settingsJoin} WHERE search_index MATCH ? AND c.owner=? ${pageOrder}`);
  const shortSearchPage =
    db.prepare(`SELECT ${listColumns}, ${excerpt('s.content')} FROM conversations c JOIN search_index s ON s.rowid=c.row_id
    ${settingsJoin} WHERE c.owner=? AND instr(s.content,?)>0 ${pageOrder}`);

  const bookmarks = db.prepare(`SELECT c.id, b.position, b.excerpt, coalesce(p.title,c.title) AS title,
    coalesce(p.archived,0) AS archived FROM bookmarks b JOIN conversations c ON b.conversation=c.row_id
    LEFT JOIN conversation_settings p ON p.conversation=c.row_id WHERE c.owner=? ORDER BY b.saved DESC`);
  function summaryOf(row) {
    const summary = { ...row };
    for (const field of ['row_id', 'owner', 'messages', 'stats']) delete summary[field];
    return summary;
  }

  return {
    close: () => db.close(),
    tasks, desk, routines,
    ...analytics,
    ...library,
    recentInputs: createInputHistory(db),
    bindThread: checkpoints.bindThread,
    checkpoint: checkpoints.save,
    recoverCheckpoints() {
      for (const { owner, id } of checkpoints.list()) {
        transaction(() => {
          const saved = this.get(owner, id);
          const reply = saved?.messages.at(-1);
          if (reply?.status !== 'running') return;
          reply.status = 'interrupted';
          reply.activity = '回复未完成';
          saved.revision++;
          writeConversation(saved, true, false);
        });
      }
    },
    bookmarks(owner) {
      return bookmarks.all(owner);
    },
    bookmark(owner, id, position, enabled) {
      const row = find.get(owner, id);
      if (!row || !Number.isSafeInteger(position) || position < 0) throw new Error('找不到这条消息');
      const message = JSON.parse(row.messages)[position];
      if (!enabled) {
        db.prepare('DELETE FROM bookmarks WHERE conversation=? AND position=?').run(row.row_id, position);
      } else {
        if (message?.role !== 'assistant' || !message.text || message.status === 'running')
          throw new Error('请等待回复保存后再收藏');
        db.prepare('INSERT OR REPLACE INTO bookmarks VALUES (?,?,?,?)').run(
          row.row_id,
          position,
          message.text.slice(0, 130),
          Date.now()
        );
      }
    },
    save(conversations, { indexText = true, recover = false, projectId = null } = {}) {
      transaction(() => {
        for (const conversation of conversations) writeConversation(conversation, indexText, recover, projectId);
      });
    },
    get(ownerId, id) {
      const row = find.get(ownerId, id);
      if (!row) return null;
      return checkpoints.restore(row.row_id, {
        ...summaryOf(row),
        ownerId: row.owner || null,
        messages: JSON.parse(row.messages),
      });
    },
    updateAutoTitle(owner, id, previous, title) {
      return transaction(() => {
        const row = find.get(owner, id);
        if (!row || row.customTitle || row.locked || row.title !== previous) return false;
        db.prepare('UPDATE conversations SET title=? WHERE row_id=?').run(title, row.row_id);
        searchDelete.run(row.row_id);
        indexConversation(row.row_id, owner, title, JSON.parse(row.messages));
        return true;
      });
    },
    conversationSummary(owner, id) {
      return findSummary.get(owner, id);
    },
    stageArchive(owner, id, archived) {
      stageArchive.run(Number(archived), owner, id);
    },
    clearArchive(owner, id) {
      clearArchive.run(owner, id);
    },
    hasArchiveJob(owner, id) {
      return Boolean(archiveJob.get(owner, id));
    },
    pendingArchives() {
      return archiveJobs.all();
    },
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
        changeSettings.run(
          row.row_id,
          change.title ?? (row.customTitle ? row.title : null),
          Number(change.pinned ?? row.pinned),
          Number(change.archived ?? row.archived),
          Number(change.locked ?? row.locked)
        );
        if (change.title !== undefined) {
          searchDelete.run(row.row_id);
          indexConversation(row.row_id, owner, change.title, JSON.parse(row.messages));
        }
        if (change.archived !== undefined) clearArchive.run(owner, id);
        if (change.shareToken && !row.shareToken) {
          const messages = JSON.parse(row.messages)
            .filter((message) => message.text)
            .map(({ role, text, quote }) => ({
              role,
              text: quote ? '> ' + quote.text.replaceAll('\n', '\n> ') + '\n\n' + text : text,
            }));
          createShare.run(row.row_id, change.shareToken, JSON.stringify({ title: row.title, messages }));
        } else if (change.revokeShare) removeShare.run(row.row_id);
        return { conversation: summaryOf(find.get(owner, id)) };
      });
    },
    replyShare(owner, id, position, change) {
      const row = find.get(owner, id);
      if (!row || !Number.isSafeInteger(position) || position < 0) throw new Error('找不到这条回答');
      const message = JSON.parse(row.messages)[position];
      if (
        message?.role !== 'assistant' ||
        !message.text?.trim() ||
        (message.status && message.status !== 'completed')
      ) {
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
    wasDeleted(owner, id) {
      return Boolean(wasDeleted.get(owner, id));
    },
    ownsThread(owner, thread) {
      return Boolean(ownedThread.get(owner, thread));
    },
  };
}
