import { randomUUID } from 'node:crypto';

// Repeat at the same wall-clock time in the service's local time zone.
// Never replay a backlog of daily/weekly prompts after an outage.
export function nextOccurrence(first, repeat, now) {
  if (first > now) return first;
  if (repeat === 'once') return null;
  const start = new Date(first);
  const next = new Date(now);
  const dayOffset = repeat === 'weekly' ? (start.getDay() - next.getDay() + 7) % 7 : 0;
  next.setDate(next.getDate() + dayOffset);
  next.setHours(start.getHours(), start.getMinutes(), start.getSeconds(), 0);
  if (next.getTime() <= now) {
    next.setDate(next.getDate() + (repeat === 'weekly' ? 7 : 1));
    next.setHours(start.getHours(), start.getMinutes(), start.getSeconds(), 0);
  }
  return next.getTime();
}

function text(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0'))
    throw new Error('请填写 1 至 ' + max + ' 字的内容。');
  // Catch common accidental pastes. Users are also warned before saving.
  const key = /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk|ghp|gho|github_pat)[-_][\w-]{12,}|\bBearer\s+\S{12,}/i;
  const credential = /(?:pass(?:word|wd)|api[_ -]?key|access[_ -]?token|密码|密钥|验证码)\s*(?:为|是|[:=：])\s*\S+/i;
  const account = /(?:^|\D)(?:\d[ -]?){15,18}[0-9X](?!\d)/i;
  if (key.test(value) || credential.test(value) || account.test(value))
    throw new Error('内容可能包含凭据，请删除敏感信息后再保存。');
  return value.trim();
}

function checkEnabled(payload) {
  if (typeof payload.enabled !== 'boolean') throw new Error('请选择是否启用。');
  return Number(payload.enabled);
}

function checkSchedule(payload) {
  const enabled = checkEnabled(payload);
  if (enabled && payload.consent !== true) throw new Error('请确认允许自动调用模型并使用共享额度。');
  return enabled;
}

function findOwned(statement, owner, id) {
  const row = statement.get(owner, id);
  if (!row) throw new Error('此条目不存在。');
  return row;
}

export function createRoutineStore(db, transaction) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS personal_memories (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, content TEXT NOT NULL, enabled INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS memory_owner ON personal_memories(owner, updated DESC);
    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, prompt TEXT NOT NULL,
      firstAt INTEGER NOT NULL, frequency TEXT NOT NULL, enabled INTEGER NOT NULL, nextAt INTEGER,
      updated INTEGER NOT NULL, lastAt INTEGER, conversationId TEXT, status TEXT, note TEXT
    );
    CREATE INDEX IF NOT EXISTS schedule_owner ON scheduled_tasks(owner, updated DESC);
    CREATE INDEX IF NOT EXISTS schedule_due ON scheduled_tasks(enabled, nextAt);
  `);

  const memory = db.prepare('SELECT id, content, enabled FROM personal_memories WHERE owner=? AND id=?');
  const memories = db.prepare('SELECT id, content, enabled FROM personal_memories WHERE owner=? ORDER BY updated DESC,id');
  const plans = db.prepare(`SELECT s.id,s.name,s.prompt,s.firstAt,s.frequency,s.enabled,s.nextAt,s.lastAt,s.status,s.note,
    c.id AS conversationId FROM scheduled_tasks s LEFT JOIN conversations c ON c.owner=s.owner AND c.id=s.conversationId
    WHERE s.owner=? ORDER BY s.enabled DESC, s.nextAt ASC, s.updated DESC`);
  const plan = db.prepare('SELECT * FROM scheduled_tasks WHERE owner=? AND id=?');
  const due = db.prepare(
    "SELECT * FROM scheduled_tasks WHERE enabled=1 AND nextAt<=? AND status IS NOT 'running' ORDER BY nextAt LIMIT 1"
  );
  const reserve = db.prepare(
    "UPDATE scheduled_tasks SET status='running', note=NULL, lastAt=?, conversationId=?, nextAt=?, enabled=? WHERE owner=? AND id=?"
  );
  const finish = db.prepare(
    "UPDATE scheduled_tasks SET status=?, note=?, nextAt=? WHERE owner=? AND id=? AND conversationId=? AND status='running'"
  );

  function putMemory(owner, id, data) {
    const content = text(data.content, 400);
    const enabled = checkEnabled(data);
    if (id) {
      findOwned(memory, owner, id);
      db.prepare('UPDATE personal_memories SET content=?,enabled=?,updated=? WHERE owner=? AND id=?')
        .run(content, enabled, Date.now(), owner, id);
    } else {
      if (memories.all(owner).length >= 20) throw new Error('最多可保存 20 条记忆。');
      db.prepare('INSERT INTO personal_memories (id,owner,content,enabled,updated) VALUES (?,?,?,?,?)')
        .run(randomUUID(), owner, content, enabled, Date.now());
    }
  }

  function putPlan(owner, id, data, now) {
    const name = text(data.name, 60);
    const prompt = text(data.prompt, 12000);
    const { firstAt, frequency } = data;
    if (!Number.isSafeInteger(firstAt) || firstAt <= 0 || firstAt > 253402300799000 ||
        !['once', 'daily', 'weekly'].includes(frequency)) throw new Error('请选择有效的时间和重复方式。');
    const enabled = checkSchedule(data);
    const nextAt = nextOccurrence(firstAt, frequency, now);
    if (enabled && !nextAt) throw new Error('单次任务需要选择未来的执行时间。');
    const args = [name, prompt, firstAt, frequency, enabled, enabled ? nextAt : null, now, owner];
    if (id) {
      if (findOwned(plan, owner, id).status === 'running') throw new Error('请等本次执行结束后再编辑。');
      db.prepare('UPDATE scheduled_tasks SET name=?,prompt=?,firstAt=?,frequency=?,enabled=?,nextAt=?,updated=? WHERE owner=? AND id=?')
        .run(...args, id);
    } else {
      if (db.prepare('SELECT count(*) AS n FROM scheduled_tasks WHERE owner=?').get(owner).n >= 50)
        throw new Error('最多可保存 50 个定时任务。');
      db.prepare('INSERT INTO scheduled_tasks (name,prompt,firstAt,frequency,enabled,nextAt,updated,owner,id) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(...args, randomUUID());
    }
  }

  function modify(owner, kind, method, id, data, now = Date.now()) {
    return transaction(() => {
      const isMemory = kind === 'memories';
      if (method === 'DELETE') {
        const table = isMemory ? 'personal_memories' : 'scheduled_tasks';
        if (!db.prepare('DELETE FROM ' + table + ' WHERE owner=? AND id=?').run(owner, id).changes)
          throw new Error('此条目不存在。');
      } else if (isMemory) {
        if (method === 'PATCH') data = { ...findOwned(memory, owner, id), enabled: data.enabled };
        putMemory(owner, id, data);
      } else if (method === 'PATCH') {
        const current = findOwned(plan, owner, id);
        const enabled = checkSchedule(data);
        if (enabled === current.enabled) return;
        const nextAt = enabled ? nextOccurrence(current.firstAt, current.frequency, now) : null;
        if (enabled && !nextAt) throw new Error('请先编辑单次任务，选择新的执行时间。');
        db.prepare('UPDATE scheduled_tasks SET enabled=?,nextAt=?,updated=? WHERE owner=? AND id=?')
          .run(enabled, nextAt, now, owner, id);
      } else putPlan(owner, id, data, now);
    });
  }

  function settle(job, status, note, now) {
    const row = plan.get(job.owner, job.id);
    if (!row || row.conversationId !== job.conversationId) return;
    // A user may have paused a repeating plan while the model was working.
    const nextAt = row.enabled ? nextOccurrence(row.firstAt, row.frequency, Math.max(row.lastAt, now)) : null;
    finish.run(status, note || null, nextAt, job.owner, job.id, job.conversationId);
  }

  return {
    modify,
    list(owner, kind) {
      return (kind === 'memories' ? memories : plans).all(owner).map(row => ({ ...row, enabled: !!row.enabled }));
    },
    activeMemories(owner) {
      return memories.all(owner).filter(row => row.enabled).map(row => row.content);
    },
    hasDue(now) {
      return !!due.get(now);
    },
    claim(now) {
      // Reserve and advance in the same commit, before starting any model operation.
      return transaction(() => {
        const job = due.get(now);
        if (!job) return null;
        const conversationId = randomUUID();
        const nextAt = nextOccurrence(job.firstAt, job.frequency, now);
        reserve.run(now, conversationId, nextAt, Number(nextAt !== null), job.owner, job.id);
        return { id: job.id, owner: job.owner, name: job.name, prompt: job.prompt, conversationId };
      });
    },
    settle(job, status, note, now = Date.now()) {
      return transaction(() => settle(job, status, note, now));
    },
    recover(now = Date.now()) {
      // A process might have died between committing the reply and settling its
      // schedule. Keep a completed result, but never replay an ambiguous request.
      const stuck = db.prepare(
        "SELECT s.owner, s.id, s.conversationId, json_extract(c.stats,'$.status') AS status " +
        "FROM scheduled_tasks s LEFT JOIN conversations c ON c.owner=s.owner AND c.id=s.conversationId " +
        "WHERE s.status='running'"
      ).all();
      if (!stuck.length) return;
      return transaction(() => {
        for (const job of stuck) {
          const status = ['completed', 'error'].includes(job.status) ? job.status : 'interrupted';
          settle(job, status, status === 'interrupted' ? '服务重启，本次未重试。' : null, now);
        }
      });
    },
  };
}
