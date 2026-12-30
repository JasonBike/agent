import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { startFixture } from '../scripts/fixture.mjs';

test(
  'real HTTP, SQLite and simulated Codex: session boundaries and concurrent replies',
  { timeout: 20000 },
  async (t) => {
    const app = await startFixture();
    t.after(app.close);
    const { request } = await app.register('alice');
    const { request: other } = await app.register('bob');
    const json = async (path, body, method) => {
      const res = await request(path, body, method);
      const obj = res.status === 204 ? null : await res.json();
      assert.ok(res.ok, JSON.stringify(obj));
      return obj;
    };
    const ask = (conversationId, prompt) => request('/api/codex', { conversationId, prompt, revision: 0 });
    assert.equal((await fetch(app.base + '/api/conversations')).status, 401);
    assert.equal((await request('/api/admin/overview')).status, 403);
    assert.equal((await json('/api/models')).models[0].id, 'fixture');
    const first = await ask('first', 'confirm');
    const reader = first.body.getReader();
    let stream = '';
    while (!stream.includes('"type":"approval"')) {
      const next = await reader.read();
      assert.equal(next.done, false);
      stream += new TextDecoder().decode(next.value);
    }
    const events = stream
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => JSON.parse(l.slice(6)));
    const { requestId } = events.find((e) => e.type === 'approval');
    await reader.cancel();
    const fast = await ask('other', 'hello');
    assert.match(await fast.text(), /已收到 hello/);
    assert.deepEqual(await json('/api/codex/runs'), [{ id: 'first', waiting: true }]);
    assert.equal((await other('/api/conversations/first')).status, 404);
    const answer = { requestId, decision: 'submit', values: ['乙'] };
    assert.ok(!(await other('/api/approval', answer)).ok);
    const resumed = await request('/api/codex/stream?conversationId=first');
    await json('/api/approval', answer);
    assert.equal((await request('/api/approval', answer)).status, 410);
    assert.match(await resumed.text(), /乙/);
    const url = '/api/conversations/first';
    const { conversation } = await json(url);
    assert.equal(conversation.messages.at(-1).text, '乙');
    assert.equal(conversation.messages.at(-1).steps[0].detail, '测试摘要');
    const share = '/api/reply-share?id=first&position=1';
    const { token } = await json(share, { revision: conversation.revision });
    const page = await (await fetch(app.base + '/share/' + token)).text();
    assert.ok(page.includes('乙') && !page.includes('confirm'));
    await json(share, undefined, 'DELETE');
    assert.equal((await fetch(app.base + '/share/' + token)).status, 404);
    const slow = await ask('slow', 'slow message');
    await delay(120);
    const { conversation: live } = await json('/api/conversations/slow');
    const another = await request('/api/codex/stream?conversationId=slow');
    const snapshots = another.body.getReader();
    let turn;
    while (!turn) {
      const next = await snapshots.read();
      assert.ok(!next.done);
      turn = new TextDecoder().decode(next.value).match(/"turnId":"([^"]+)"/)?.[1];
    }
    const ids = { threadId: live.threadId, turnId: turn };
    await json('/api/codex/steer', { ...ids, prompt: 'supplement' });
    await json('/api/codex/stop', ids);
    await snapshots.cancel();
    assert.match(await slow.text(), /turn.interrupted/);
    assert.deepEqual(
      (await json('/api/conversations/slow')).conversation.messages.map((m) => m.text),
      ['slow message', 'supplement', '']
    );
    const stopped = (await json('/api/conversations/slow')).conversation;
    assert.equal(stopped.title, 'slow message');
    const retry = await request('/api/codex', {
      conversationId: 'slow', prompt: 'next', revision: stopped.revision, sessionId: stopped.threadId,
    });
    assert.match(await retry.text(), /已收到 next/);
    assert.equal((await json('/api/conversations/slow')).conversation.title, 'slow message');
    assert.ok(!(await json('/api/codex/runs?details=1')).titles.some(item => item.id === 'slow'));
    await json(url + '/settings', { archived: true }, 'PATCH');
    assert.equal((await json('/api/conversations?archived=1')).conversations[0].id, 'first');
    await json(url + '/settings', { archived: false }, 'PATCH');
    assert.equal((await json('/api/workspace')).conversations, 3);
  }
);

test('first answer updates the private title and search without overriding manual names', async t => {
  const app = await startFixture();
  t.after(app.close);
  const { request } = await app.register('titles');
  const { request: other } = await app.register('observer');
  const ask = async id => {
    const response = await request('/api/codex', { conversationId: id, prompt: 'hello', revision: 0 });
    assert.match(await response.text(), /已收到 hello/);
  };
  await ask('auto');
  await ask('manual');
  assert.ok((await request('/api/conversations/manual/settings', { title: '保留手写标题' }, 'PATCH')).ok);
  const poll = '/api/codex/runs?details=1';
  for (let i = 0; i < 100 && (await (await request(poll)).json()).pendingTitles; i++) await delay(30);
  assert.deepEqual((await (await other(poll)).json()).titles, []);
  const get = async id => (await (await request('/api/conversations/' + id)).json()).conversation;
  const workspace = await (await request('/api/workspace')).json();
  assert.equal(workspace.usage.totalTokens, 4 * 250);
  assert.equal(workspace.prompts, 2);
  const chat = await get('auto');
  assert.equal(chat.title, '首次问候与回应');
  assert.equal(chat.customTitle, 0);
  assert.equal(chat.messages.length, 2);
  const preview = '/api/tasks/preview?id=auto&revision=' + chat.revision;
  assert.equal((await other(preview)).status, 404);
  assert.deepEqual(await (await request(preview)).json(), { preview: '已收到 hello' });
  assert.ok((await request('/api/tasks/read', { id: 'auto', revision: chat.revision })).ok);
  assert.equal((await request(preview)).status, 404);
  assert.equal((await get('manual')).title, '保留手写标题');
  const search = await (await request('/api/conversations?q=首次问候')).json();
  assert.deepEqual(search.conversations.map(c => c.id), ['auto']);
  const next = await request('/api/codex', {
    conversationId: chat.id, prompt: 'next', revision: chat.revision, sessionId: chat.threadId,
  });
  assert.match(await next.text(), /已收到 next/);
  assert.equal((await (await request(poll)).json()).pendingTitles, false);
  assert.equal((await get('auto')).title, chat.title);
  const named = await request('/api/codex', { conversationId: 'native', prompt: 'named', revision: 0 });
  assert.match(await named.text(), /已收到 named/);
  assert.equal((await get('native')).title, '模型建议的标题');
  // Only the two initial unnamed turns need model calls. History reads,
  // follow-ups and a first turn with a native title do not.
  assert.equal(await readFile(app.dir + '/title-calls.log', 'utf8'), 'title\ntitle\n');
});
