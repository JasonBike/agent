import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openHistoryStore } from '../history-store.js';

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'bilu-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await openHistoryStore(dir);
  const sql = new DatabaseSync(path.join(dir, 'history.sqlite'), { readOnly: true });
  t.after(() => sql.close());
  const reply = { role: 'assistant', createdAt: 60100, status: 'running', text: '', model: 'demo' };
  const conversation = {
    ownerId: 'a',
    id: 'c',
    revision: 2,
    threadId: null,
    createdAt: 60000,
    updatedAt: 60100,
    title: '会话',
    messages: [
      { role: 'user', text: '第一条', createdAt: 60000 },
      {
        role: 'assistant',
        text: '已保存',
        status: 'completed',
        createdAt: 60000,
        usage: { totalTokens: 10, inputTokens: 8, outputTokens: 2 },
      },
      { role: 'user', text: '第二条', createdAt: 60100 },
      reply,
    ],
  };
  store.save([conversation]);
  conversation.threadId = 'thread';
  store.bindThread(conversation);
  const steerMessages = [{ role: 'user', text: '补充', createdAt: 60200 }];
  conversation.messages.splice(-1, 0, ...steerMessages);
  const run = { conversation, reply, steerMessages };
  reply.text = '中间输出';
  reply.usage = { totalTokens: 20, inputTokens: 12, outputTokens: 8 };
  store.checkpoint(run);
  store.checkpoint(run);
  return { dir, store, sql, run };
}
test('only the active tail changes during streaming; counters switch atomically on commit', async (t) => {
  const { store, sql, run } = await fixture(t);
  const row = sql.prepare('select messages from conversations').get();
  assert.ok(!row.messages.includes('中间输出'));
  assert.equal(store.get('a', 'c').messages.at(-1).text, '中间输出');
  assert.equal(store.stats('a').prompts, 3);
  assert.equal(store.accountUsage(1, 1)[0].totalTokens, 30);
  assert.equal(store.insights('a', 0, 0).ranking[0].total, 30);
  assert.equal(store.limits('a', 0).spent, 30);
  run.reply.status = 'completed';
  run.conversation.revision++;
  store.save([run.conversation]);
  assert.equal(sql.prepare('select count(*) as n from reply_checkpoints').get().n, 0);
  assert.equal(store.stats('a').prompts, 3);
  assert.equal(store.accountUsage(1, 1)[0].totalTokens, 30);
  assert.deepEqual(store.recentInputs('a'), ['补充', '第二条', '第一条']);
  assert.deepEqual(store.recentInputs('b'), []);
  store.manage('a', 'c', { archived: true });
  assert.deepEqual(store.recentInputs('a'), []);
  run.reply.status = 'running';
  run.conversation.revision--;
  store.checkpoint(run);
  assert.equal(sql.prepare('select count(*) as n from reply_checkpoints').get().n, 0);
});
test('restart restores interrupted text and steer exactly once without replaying tools', async (t) => {
  const { dir } = await fixture(t);
  const reopened = await openHistoryStore(dir);
  reopened.recoverCheckpoints();
  reopened.recoverCheckpoints();
  const chat = reopened.get('a', 'c');
  assert.equal(chat.threadId, 'thread');
  assert.equal(chat.messages.at(-1).status, 'interrupted');
  assert.equal(chat.messages.at(-1).text, '中间输出');
  assert.equal(chat.messages.at(-2).text, '补充');
  assert.equal(reopened.stats('a').prompts, 3);
  assert.equal(reopened.accountUsage(1, 1)[0].totalTokens, 30);
});
