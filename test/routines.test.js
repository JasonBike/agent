import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createRoutineStore, nextOccurrence } from '../backend/storage/routines.js';
import { createRoutines } from '../backend/routines.js';
import { createChat, addPreferences } from '../backend/chat.js';
import { createDashboard } from '../backend/dashboard.js';
import { quoteInput } from '../workbench.js';

const start = new Date(2026, 0, 6, 9, 30).getTime();
const clock = (day, hour = 9) => new Date(2026, 0, day, hour, 30).getTime();
const example = { name: '读书', prompt: '写一份阅读计划', firstAt: start, frequency: 'daily', enabled: true, consent: true };
const writer = { enqueue: async fn => fn() };

function database(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE conversations(owner TEXT, id TEXT, stats TEXT, PRIMARY KEY(owner, id))');
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return { db, store: createRoutineStore(db, transaction), transaction };
}

test('routine wall-clock recurrence skips stale occurrences', () => {
  for (const pattern of ['once', 'daily', 'weekly'])
    assert.equal(nextOccurrence(start, pattern, start - 1000), start);
  assert.equal(nextOccurrence(start, 'once', start), null);
  assert.equal(nextOccurrence(start, 'daily', start), clock(7));
  assert.equal(nextOccurrence(start, 'daily', clock(23, 8)), clock(23));
  assert.equal(nextOccurrence(start, 'weekly', clock(13, 8)), clock(13));
  assert.equal(nextOccurrence(start, 'weekly', clock(13, 10)), clock(20));
  assert.equal(nextOccurrence(start, 'weekly', clock(19, 22)), clock(20));
});

test('memories are opt-in, scoped to their owner and not elevated to system instructions', t => {
  const { store } = database(t);
  const kind = 'memories';
  assert.deepEqual(store.activeMemories('a'), []);
  for (const content of [' ', 'x'.repeat(401), '密码是 example123', 'api_key: testkey', 'Bearer some-long-test-credential']) {
    assert.throws(() => store.modify('a', kind, 'POST', null, { content, enabled: true }));
  }
  assert.equal(store.list('a', kind).length, 0);
  store.modify('a', kind, 'POST', null, { content: '先总结', enabled: true });
  const [{ id }] = store.list('a', kind);
  assert.deepEqual(store.list('b', kind), []);
  assert.throws(() => store.modify('b', kind, 'PATCH', id, { enabled: false }));
  assert.throws(() => store.modify('b', kind, 'DELETE', id, {}));
  store.modify('a', kind, 'PUT', id, { content: '使用短句', enabled: true });
  const request = quoteInput('写邀请函', { source: 'user', text: '引用' }, true);
  addPreferences(request, { name: '活动', instructions: '使用中文' }, store.activeMemories('a'), true);
  assert.equal(request.input[0].text, '写邀请函');
  assert.match(request.additionalContext.bilu_quote.value, /引用/);
  const prefs = request.additionalContext.bilu_preferences;
  assert.match(prefs.value, /使用短句/);
  assert.match(prefs.value, /使用中文/);
  assert.equal(prefs.kind, 'untrusted');
  assert.equal(request.developerInstructions, undefined);
  const fallback = quoteInput('写邀请函', null, false);
  addPreferences(fallback, null, store.activeMemories('a'), false);
  assert.match(fallback.input[0].text, /使用短句/);
  assert.equal(fallback.input.at(-1).text, '写邀请函');
  store.modify('a', kind, 'PATCH', id, { enabled: false });
  assert.deepEqual(store.activeMemories('a'), []);
  store.modify('a', kind, 'DELETE', id, {});
  assert.deepEqual(store.list('a', kind), []);
});

test('schedules require consent and cannot be started or changed across accounts', t => {
  const { store } = database(t);
  const mutate = (owner, method, id, data) => store.modify(owner, 'schedules', method, id, data, start - 1);
  assert.throws(() => mutate('a', 'POST', null, { ...example, consent: false }));
  assert.throws(() => mutate('a', 'POST', null, { ...example, frequency: 'invalid' }));
  assert.throws(() => mutate('a', 'POST', null, { ...example, firstAt: 1, frequency: 'once' }));
  mutate('a', 'POST', null, { ...example, enabled: false });
  const [{ id }] = store.list('a', 'schedules');
  assert.equal(store.claim(start), null);
  for (const method of ['PUT', 'PATCH', 'DELETE']) assert.throws(() => mutate('b', method, id, example));
  assert.throws(() => mutate('a', 'PATCH', id, { enabled: true }));
  mutate('a', 'PUT', id, { ...example, name: '新名字' });
  const job = store.claim(start);
  assert.equal(job.name, '新名字');
  assert.equal(job.owner, 'a');
  assert.equal(store.claim(clock(7)), null); // waiting for approval, no overlapping runs
  mutate('a', 'PATCH', id, { enabled: false });
  store.settle(job, 'completed', null, clock(7));
  assert.equal(store.hasDue(clock(8)), false);
  assert.equal(store.list('a', 'schedules')[0].nextAt, null);
  mutate('a', 'DELETE', id, {});
  assert.deepEqual(store.list('a', 'schedules'), []);
});

test('an interrupted claim is consumed across restarts, while a committed result stays linked', t => {
  const { db, store, transaction } = database(t);
  for (const frequency of ['once', 'weekly'])
    store.modify('a', 'schedules', 'POST', null, { ...example, frequency }, start - 1);
  const one = store.claim(start);
  const two = store.claim(start);
  assert.notEqual(one.conversationId, two.conversationId);
  const save = db.prepare('INSERT INTO conversations VALUES(?,?,?)');
  save.run('a', one.conversationId, '{"status":"completed"}');
  save.run('b', two.conversationId, '{"status":"completed"}');
  const recovered = createRoutineStore(db, transaction);
  recovered.recover(start);
  const entries = recovered.list('a', 'schedules');
  const complete = entries.find(row => row.id === one.id);
  assert.equal(complete.status, 'completed');
  assert.equal(complete.conversationId, one.conversationId);
  const interrupted = entries.find(row => row.id === two.id);
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(interrupted.conversationId, null);
  assert.equal(recovered.claim(start), null);
  assert.equal(recovered.claim(clock(13)).id, entries.find(item => item.frequency === 'weekly').id);
  assert.equal(recovered.claim(clock(13)), null);
});

test('one-off jobs run once, failed jobs stay visible and budget refusals never reach the model', async t => {
  const { store } = database(t);
  for (const owner of ['a','b']) store.modify(owner, 'schedules', 'POST', null, {
    ...example, frequency: 'once', firstAt: 2,
  }, 1);
  const historyStore = { routines: store, limits: owner => ({ daily: owner === 'a' ? 100 : 0, spent: 100 }) };
  const { rejectLimited } = createDashboard({
    historyStore, activeReplies: () => [], jokeUsers: new Set(), transientChats: new Map(),
  });
  const calls = [];
  const chat = createChat({
    historyStore, rejectLimited,
    beginHistoryTurn(user) {
      calls.push(user.id);
      throw new Error('internal failure details must not be copied into the schedule');
    },
  });
  const runtime = createRoutines({
    historyStore, historyWriter: writer, ...chat, users: () => [{ id: 'a' }, { id: 'b' }],
  });
  t.after(() => runtime.stop());
  await runtime.start();
  await setImmediate();
  assert.deepEqual(calls, ['b']);
  assert.match(store.list('a', 'schedules')[0].note, /预算/);
  assert.doesNotMatch(store.list('b', 'schedules')[0].note, /internal failure/);
  for (const owner of ['a','b']) {
    const [entry] = store.list(owner, 'schedules');
    assert.equal(entry.status, 'error');
    assert.equal(entry.enabled, false);
    assert.equal(entry.nextAt, null);
  }
  assert.equal(store.hasDue(Date.now()), false);
});

test('API reads and mutations are scoped to the authenticated caller', async t => {
  const { store } = database(t);
  const app = createRoutines({ historyStore: { routines: store }, historyWriter: writer });
  async function call(id, method, path, body) {
    const request = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    request.method = method;
    request.headers = { 'content-type':'application/json' };
    const response = {
      writeHead(code) { this.code = code; return this; },
      end(text) { if (text) this.body = JSON.parse(text); },
    };
    await app.handleRoutines(request, response, { id }, new URL(path, 'http://localhost/'));
    return response;
  }
  const path = '/api/routines/memories';
  const first = await call('a', 'POST', path, { enabled: true, content: '简短回应', owner: 'b' });
  assert.equal(first.body.items.length, 1);
  const id = first.body.items[0].id;
  const list = await call('b', 'GET', path);
  assert.deepEqual(list.body.items, []);
  await assert.rejects(call('b', 'DELETE', path + '/' + id));
  assert.equal((await call('a', 'PATCH', path + '/' + id, { enabled: false })).body.items[0].enabled, false);
  assert.equal((await call('a', 'DELETE', path + '/' + id)).body.items.length, 0);
});

test('scheduled turns keep the standard read-only sandbox and send preferences only as user context', async t => {
  const storageDirectory = await mkdtemp(path.join(tmpdir(), 'bilu-schedule-test-'));
  t.after(() => rm(storageDirectory, { recursive: true, force: true }));
  const sessions = new Map(), historyTurns = new Map(), streams = new Map();
  const calls = [];
  let resolve, saved;
  const finished = new Promise(r => { resolve = r; });
  const run = {
    key: 'a/task', finished, reply: {}, conversation: { id:'task', messages: [] },
    clients:new Set(), steerMessages:[], steps:new Map(),
  };
  const chat = createChat({
    storageDirectory, historyWriter: writer, sessions, historyTurns, streams,
    historyStore: {
      save: ([item]) => { saved = JSON.stringify(item); },
      bindThread() {},
      desk: { projectFor: () => null },
      routines: { activeMemories: () => ['短句优先'] },
    },
    beginHistoryTurn(user, id, _revision, _sessionId, prompt) {
      assert.equal(user.id, 'a');
      run.conversation.messages.push({ role:'user', text: prompt }, run.reply);
      historyTurns.set(run.key, run);
      return run;
    },
    rejectLimited: () => false,
    sendToThread() {},
    getModels: async () => [{ id: 'test', isDefault: true }],
    rpc: async (method, params) => {
      calls.push({ method, params });
      if (method === 'thread/start') return { thread: { id: 'test' } };
      assert.equal(method, 'turn/start');
      run.reply.status = 'completed';
      run.outcome = { status: 'completed' };
      resolve();
    },
    finishHistoryTurn() { clearInterval(run.documentTimer); },
  });
  const result = await chat.runScheduledChat({ owner:'a', conversationId:'task', prompt:'写一篇周报', name:'周报' });
  assert.equal(result, 'completed');
  assert.equal(historyTurns.size, 0);
  assert.equal(sessions.get('test').busy, false);
  assert.equal(calls[0].params.sandbox, 'read-only');
  assert.equal(calls[0].params.approvalPolicy, 'on-request');
  assert.equal(calls[0].params.approvalsReviewer, 'user');
  assert.match(calls[1].params.input[0].text, /短句优先/);
  assert.equal(calls[1].params.input[1].text, '写一篇周报');
  assert.doesNotMatch(saved, /短句优先/);
});

test('bare plans cannot overlap and a stale completion cannot replace a later run', t => {
  const { store } = database(t);
  store.modify('a', 'schedules', 'POST', null, example, start - 1);
  const first = store.claim(start);
  store.settle(first, 'completed', '', start);
  const second = store.claim(clock(7));
  store.settle(first, 'error', 'late result', clock(7, 10));
  assert.equal(store.list('a', 'schedules')[0].status, 'running');
  store.settle(second, 'completed', null, clock(9, 10));
  assert.equal(store.list('a', 'schedules')[0].nextAt, clock(10));
});

test('project checks happen before registering a model turn and failed assignment cannot save an orphan', async () => {
  let invalid = true, begun = 0, finalWrites = 0;
  const run = { key: 'a/one', reply: {}, conversation: { id: 'one' } };
  const service = createChat({
    historyWriter: writer, historyTurns: new Map(), rejectLimited: () => false,
    historyStore: {
      conversationSummary: () => null,
      desk: {
        checkProject(owner, id) {
          assert.equal(owner, 'a');
          assert.equal(id, 'project');
          if (invalid) throw new Error('项目不存在');
        }
      },
      save(items, options) {
        assert.equal(options.projectId, 'project');
        throw new Error('项目已被移除');
      },
    },
    beginHistoryTurn() { begun++; return run; },
    async finishHistoryTurn() { finalWrites++; },
  });
  const send = () => service.handleChat(Readable.from([
    Buffer.from(JSON.stringify({ prompt:'计划', conversationId:'one', projectId:'project' })),
  ]), {}, { id:'a' });
  await assert.rejects(send(), /项目不存在/);
  assert.equal(begun, 0);
  invalid = false;
  await assert.rejects(send(), /项目已被移除/);
  assert.equal(begun, 1);
  assert.equal(finalWrites, 0);
});
