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
  CREATE INDEX IF NOT EXISTS conversation_thread ON conversations(thread);
  CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(owner UNINDEXED, content, tokenize='trigram');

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
`;

function contributions(messages) {
  let prompts = 0;
  let unmeasured = 0;
  const attachments = new Set();
  const minutes = new Map();
  for (const message of messages) {
    for (const { id } of message.attachments || []) if (id) attachments.add(id);
    if (message.role === 'user') {
      prompts++;
    } else if (message.usage && message.createdAt) {
      const minute = Math.floor(message.createdAt / 60000);
      const row = minutes.get(minute) || [0, 0, 0, 0, 0, 0];
      for (const [index, field] of tokenFields.entries()) row[index] += message.usage[field] || 0;
      row[5]++;
      minutes.set(minute, row);
    } else if (message.status !== 'running') {
      unmeasured++;
    }
  }
  return { prompts, unmeasured, attachments: [...attachments], minutes: [...minutes] };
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

  const find = db.prepare('SELECT owner, id, thread, title, created, updated, revision, messages FROM conversations WHERE owner = ? AND id = ?');
  const findStats = db.prepare('SELECT row_id, revision, stats FROM conversations WHERE owner = ? AND id = ?');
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
  const usageRange = db.prepare(`SELECT minute, ${usageColumns} FROM token_minutes WHERE owner = ? AND minute BETWEEN ? AND ?`);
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
      const searchText = [title, ...messages.flatMap(message => [message.text, ...(message.attachments || []).map(file => file.name)])]
        .join('\n').toLowerCase();
      searchInsert.run(rowId, owner, searchText);
    }
  }

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      work();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const listColumns = 'c.id, c.thread AS threadId, c.title, c.created AS createdAt, c.updated AS updatedAt, c.revision';
  const listPage = db.prepare(`SELECT ${listColumns} FROM conversations c WHERE c.owner=? ORDER BY c.updated DESC, c.id DESC LIMIT ? OFFSET ?`);
  const searchPage = db.prepare(`SELECT ${listColumns} FROM search_index JOIN conversations c ON c.row_id=search_index.rowid
    WHERE search_index MATCH ? AND c.owner=? ORDER BY c.updated DESC, c.id DESC LIMIT ? OFFSET ?`);
  const shortSearchPage = db.prepare(`SELECT ${listColumns} FROM conversations c JOIN search_index s ON s.rowid=c.row_id
    WHERE c.owner=? AND instr(s.content,?)>0 ORDER BY c.updated DESC, c.id DESC LIMIT ? OFFSET ?`);

  return {
    save(conversations, { indexText = true, recover = false } = {}) {
      transaction(() => { for (const conversation of conversations) writeConversation(conversation, indexText, recover); });
    },
    get(ownerId, id) {
      const row = find.get(ownerId, id);
      if (!row) return null;
      return { id: row.id, ownerId: row.owner || null, threadId: row.thread, title: row.title,
        createdAt: row.created, updatedAt: row.updated, revision: row.revision, messages: JSON.parse(row.messages) };
    },
    list(owner, query, limit, offset) {
      if (!query) return listPage.all(owner, limit, offset);
      const normalized = query.toLowerCase();
      if ([...normalized].length < 3) return shortSearchPage.all(owner, normalized, limit, offset);
      const phrase = '"' + normalized.replaceAll('"', '""') + '"';
      return searchPage.all(phrase, owner, limit, offset);
    },
    ownsThread(owner, thread) {
      return Boolean(ownedThread.get(owner, thread));
    },
    stats(owner) { return summary.get(owner); },
    usage(owner, startMinute, endMinute) { return usageRange.iterate(owner, startMinute, endMinute); },
  };
}
