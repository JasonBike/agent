import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { readEvents } from '../public/client/event-stream.js';
import { startFixture } from '../scripts/fixture.mjs';

async function setup(t, shutdownTimeoutMs) {
  const app = await startFixture({ shutdownTimeoutMs });
  t.after(app.close);
  const { request, user } = await app.register('shutdown');
  const exit = once(app.child, 'exit');
  const runs = async () => (await request('/api/codex/runs?details=1')).json();

  async function start(conversationId, prompt) {
    const response = await request('/api/codex', { conversationId, prompt, revision: 0 });
    assert.equal(response.status, 200);
    return readEvents(response.body);
  }

  async function drain() {
    assert.equal((await runs()).draining, false);
    const before = Date.now();
    assert.ok(app.child.kill('SIGTERM'));
    // Poll an observable state transition, rather than guessing when Node
    // dispatched the signal to the server's JS handler.
    for (;;) {
      const status = await runs();
      if (status.draining) {
        assert.equal(status.draining, true);
        const started = status.drainDeadline - (shutdownTimeoutMs ?? 1_800_000);
        assert.ok(Number.isSafeInteger(status.drainDeadline) && started >= before && started <= Date.now());
        return status;
      }
      await delay(10);
    }
  }

  async function persisted() {
    assert.deepEqual(await exit, [0, null]);
    // Inspect the committed rows without starting another server. Startup
    // recovery would mask a process which left a reply in its running state.
    const db = new DatabaseSync(join(app.dir, '.data/history.sqlite'), { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) n FROM reply_checkpoints').get().n, 0);
      const rows = db.prepare('SELECT id, messages FROM conversations WHERE owner=?').all(user.id);
      return new Map(rows.map(row => [row.id, JSON.parse(row.messages)]));
    } finally {
      db.close();
    }
  }
  return { request, start, drain, persisted };
}

async function until(stream, type) {
  for (;;) {
    const { value, done } = await stream.next();
    assert.ok(!done, 'SSE ended before ' + type);
    if (value.type === type || value.event?.type === type) return value;
  }
}

async function expectDone(stream, status) {
  const events = await Array.fromAsync(stream);
  assert.equal(events.at(-1)?.type, 'done');
  assert.equal(events.at(-1).report.status, status);
}

test('SIGTERM preserves a disconnected approval while refusing new model calls', { timeout: 15000 }, async t => {
  const { request, start, drain, persisted } = await setup(t);
  const stream = await start('pending', 'confirm');
  const { requestId } = await until(stream, 'approval');
  await stream.return();
  const status = await drain();
  assert.ok(status.runs.some(run => run.id === 'pending' && run.waiting));
  for (const [path, body] of [
    ['/api/codex', { conversationId: 'blocked', prompt: 'hello', revision: 0 }],
    ['/api/skills/draft', { prompt: '整理会议记录' }],
    ['/api/jokes', {}],
  ]) {
    const response = await request(path, body);
    assert.equal(response.status, 503, path);
    assert.equal((await response.json()).draining, true, path);
  }

  const response = await request('/api/codex/stream?conversationId=pending');
  assert.equal(response.status, 200);
  const resumed = readEvents(response.body);
  assert.equal((await until(resumed, 'approval')).requestId, requestId);
  const answer = await request('/api/approval', { requestId, decision: 'submit', values: ['乙'] });
  assert.equal(answer.status, 200);
  await expectDone(resumed, 'completed');
  const rows = await persisted();
  assert.deepEqual([...rows.keys()], ['pending']);
  assert.equal(rows.get('pending').at(-1).text, '乙');
  assert.equal(rows.get('pending').at(-1).status, 'completed');
});

test('draining accepts steer and stop and waits for other in-flight turns', { timeout: 15000 }, async t => {
  const { request, start, drain, persisted } = await setup(t);
  const controlled = await start('controlled', 'wait-for-interrupt');
  const { sessionId } = await until(controlled, 'session');
  const { event } = await until(controlled, 'turn.started');
  const ids = { threadId: sessionId, turnId: event.turnId };
  await until(controlled, 'delta');
  const slow = await start('background', 'slow in flight');
  await until(slow, 'turn.started');
  await drain();

  assert.equal((await request('/api/codex/steer', { ...ids, prompt: '补充' })).status, 204);
  assert.equal((await request('/api/codex/stop', ids)).status, 200);
  await expectDone(controlled, 'interrupted');
  await expectDone(slow, 'completed');
  const rows = await persisted();
  assert.deepEqual(rows.get('controlled').map(m => m.text), ['wait-for-interrupt', '补充', '已生成的部分']);
  assert.equal(rows.get('controlled').at(-1).status, 'interrupted');
  assert.equal(rows.get('background').at(-1).text, '已收到 slow in flight');
});

test('shutdown deadline commits partial text as interrupted before exiting', { timeout: 15000 }, async t => {
  const { start, drain, persisted } = await setup(t, 600);
  const stream = await start('stalled', 'wait-for-interrupt');
  await until(stream, 'delta');
  const { drainDeadline } = await drain();
  await expectDone(stream, 'interrupted');
  assert.ok(Date.now() >= drainDeadline - 20, 'shutdown interrupted the reply before the grace period');
  const reply = (await persisted()).get('stalled').at(-1);
  assert.equal(reply.status, 'interrupted');
  assert.equal(reply.text, '已生成的部分');
});
