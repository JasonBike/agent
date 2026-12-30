import { replyPreview } from '../../public/client/reply-preview.js';

// A compact entry per finished turn. No prompt, answer, reasoning text or file body
// is copied here. Appending supplements can move the assistant's final position.
export function createTaskStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_log (
      conversation INTEGER NOT NULL REFERENCES conversations(row_id) ON DELETE CASCADE,
      owner TEXT NOT NULL, position INTEGER NOT NULL, revision INTEGER NOT NULL,
      status TEXT NOT NULL, started INTEGER NOT NULL, finished INTEGER NOT NULL,
      model TEXT, duration INTEGER, tools INTEGER, tokens INTEGER,
      steps TEXT NOT NULL, files TEXT NOT NULL, unread INTEGER NOT NULL,
      PRIMARY KEY (conversation, position)
    );
    CREATE INDEX IF NOT EXISTS task_recent ON task_log(owner, finished DESC, conversation DESC, position DESC);
    CREATE INDEX IF NOT EXISTS task_unread ON task_log(owner, conversation, revision) WHERE unread=1;
  `);
  const insert = db.prepare(`INSERT OR IGNORE INTO task_log
    (conversation,owner,position,revision,status,started,finished,model,duration,tools,tokens,steps,files,unread)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const join = ` FROM task_log t JOIN conversations c ON c.row_id=t.conversation AND c.owner=t.owner
    LEFT JOIN conversation_settings p ON p.conversation=c.row_id
    WHERE t.owner=? AND coalesce(p.archived,0)=0`;
  const page = db.prepare(`SELECT c.id,coalesce(p.title,c.title) AS title,t.position,t.revision,t.status,
    t.started,t.finished,t.model,t.duration,t.tools,t.tokens,t.steps,t.files,t.unread` + join +
    ` AND (?='' OR t.status=?) AND (?=0 OR t.unread=1) AND (?=0 OR t.files<>'[]')
      ORDER BY t.finished DESC,t.conversation DESC,t.position DESC LIMIT 26 OFFSET ?`);
  const newest = db.prepare('SELECT t.conversation,t.revision' + join +
    ' ORDER BY t.finished DESC,t.conversation DESC,t.position DESC LIMIT 1');
  const unread = db.prepare(`SELECT c.id,coalesce(p.title,c.title) AS title,max(t.revision) AS revision`
    + join + ' AND t.unread=1 GROUP BY t.conversation ORDER BY max(t.finished) DESC');
  // Only resolve the specific unread answer when a new notification is needed.
  // The frequent status poll never reads a transcript.
  const preview = db.prepare(`SELECT substr(json_extract(c.messages,'$[' || t.position || '].text'),1,4096) AS text`
    + join + " AND c.id=? AND t.revision=? AND t.unread=1 AND t.status='completed'");
  const ack = db.prepare(`UPDATE task_log SET unread=0
    WHERE owner=? AND conversation=(SELECT row_id FROM conversations WHERE owner=? AND id=?)
    AND unread=1 AND revision<=?`);
  return {
    record(rowId, conversation) {
      const { messages, ownerId, revision, updatedAt } = conversation;
      const reply = messages.at(-1);
      if (reply?.role !== 'assistant' || reply.inherited || !['completed','interrupted','error'].includes(reply.status)) return;
      const files = (reply.attachments || []).map(({ id, name, extension, size }) => ({ id, name, extension, size }));
      const steps = (reply.steps || []).slice(0, 50).map(({ title, status, durationMs }) => ({
        title: String(title || '').slice(0, 60), status, durationMs
      }));
      return insert.run(rowId, ownerId, messages.length - 1, revision, reply.status,
        reply.createdAt ?? updatedAt, updatedAt, reply.model ?? null, reply.durationMs ?? null,
        reply.toolCount ?? null, reply.usage?.totalTokens ?? null, JSON.stringify(steps),
        JSON.stringify(files), Number(reply.status === 'completed')).changes > 0;
    },
    list(owner, filter, offset) {
      const status = ['completed', 'interrupted', 'error'].includes(filter) ? filter : '';
      const records = page.all(owner, status, status, Number(filter === 'unread'), Number(filter === 'files'), offset);
      return {
        items: records.slice(0, 25).map(({ files, steps, ...item }) => ({
          ...item, files: JSON.parse(files), steps: JSON.parse(steps)
        })),
        next: records.length > 25 ? offset + 25 : null
      };
    },
    latest(owner) {
      const row = newest.get(owner);
      return row ? row.conversation + ':' + row.revision : '';
    },
    unread: (owner) => unread.all(owner),
    preview(owner, id, revision) {
      if (!id || !Number.isSafeInteger(revision) || revision < 1) throw new Error('无效的回复位置');
      const row = preview.get(owner, id, revision);
      return row ? { preview: replyPreview(row.text) } : null;
    },
    read(owner, id, revision) {
      if (typeof id !== 'string' || !Number.isSafeInteger(revision) || revision < 1)
        throw new Error('无效的已读位置');
      return ack.run(owner, owner, id, revision).changes;
    },
  };
}
