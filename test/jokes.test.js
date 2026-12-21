import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createJokeGenerator } from '../jokes.js';
import { openHistoryStore } from '../history-store.js';

const model = { supportedReasoningEfforts: [{ reasoningEffort: 'low' }] };
const usage = { inputTokens: 80, outputTokens: 20, totalTokens: 100, cachedInputTokens: 10, reasoningOutputTokens: 3 };

function mockGenerator(onTurn, timeout) {
  const calls = [];
  const generator = createJokeGenerator(async (method, params) => {
    calls.push({ method, params });
    if (method === 'thread/start') return { thread: { id: 'joke' }, model: 'test-model' };
    if (method === 'turn/start') {
      onTurn((event, data) => generator.handle('joke', event, data));
      return { turn: { id: 'turn' } };
    }
  }, value => value, timeout);
  return { generator, calls };
}

test('uses an ephemeral thread and counts cumulative usage once', async () => {
  const joke = { setup: '问', punchline: '答' };
  const { generator, calls } = mockGenerator(emit => {
    emit('turn/started', { turn: { id: 'turn' } });
    emit('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: 55 } } });
    emit('thread/tokenUsage/updated', { tokenUsage: { total: usage } });
    emit('thread/tokenUsage/updated', { turnId: 'other', tokenUsage: { total: { totalTokens: 888 } } });
    emit('item/agentMessage/delta', { delta: 'partial' });
    emit('item/completed', { item: { type: 'agentMessage', text: JSON.stringify(joke) } });
    emit('turn/completed', { turn: { id: 'turn', status: 'completed' } });
  });
  const run = { model: 'test-model' };
  assert.deepEqual(await generator.generate(model, run), joke);
  assert.equal(calls[0].params.ephemeral, true);
  assert.equal(calls[0].params.sandbox, 'read-only');
  assert.equal(calls[1].params.effort, 'low');
  assert.equal(calls.at(-1).method, 'thread/unsubscribe');
  assert.equal(generator.handle('ordinary', 'turn/failed', {}), false);
  assert.equal(generator.owns('joke'), false);
  assert.deepEqual(run.usage, usage);
});

test('bad output stays a failure, and only a timed out joke is interrupted', async () => {
  const bad = mockGenerator(emit => {
    emit('item/agentMessage/delta', { delta: '{"setup":"missing punchline"}' });
    emit('turn/completed', { turn: { status: 'completed' } });
  });
  const run = {};
  assert.equal(await bad.generator.generate(model, run), null);
  assert.equal(run.status, 'error');
  const slow = mockGenerator(() => {}, 10);
  assert.equal(await slow.generator.generate(model, run), null);
  assert.equal(run.status, 'timeout');
  assert.deepEqual(slow.calls.at(-2), { method: 'turn/interrupt', params: { threadId: 'joke', turnId: 'turn' } });
});

test('SQLite keeps calls separate from chat, filters by owner and time, and restores usage', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'bilu-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = await openHistoryStore(dir);
  const finish = (account, minute, status, tokens) => {
    const id = db.startJoke(account, 'model', minute * 60000);
    db.finishJoke(id, { model: 'model', status, duration: 50, usage: tokens });
  };
  finish('a', 1, 'completed', usage);
  finish('a', 2, 'error', usage);
  finish('a', 3, 'completed', null);
  finish('b', 3, 'completed', usage);
  db.startJoke('a', 'model', 240000);
  const restored = await openHistoryStore(dir);
  restored.interruptStaleJokes();
  const rows = restored.jokeActivity('a', 120000, 10, 0);
  assert.deepEqual(rows.map(row => row.status), ['interrupted', 'completed', 'error']);
  assert.equal(rows[1].totalTokens, null);
  assert.equal(restored.jokeTotals(120000).find(row => row.owner === 'a').calls, 3);
  assert.equal(restored.accountUsage(2, 4).find(row => row.owner === 'a').totalTokens, 100);
  assert.equal([...restored.usage('a', 2, 4)].length, 1);
  assert.equal(restored.list('a', '', 10, 0).length, 0);
});
