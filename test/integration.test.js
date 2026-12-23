import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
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
    await json(url + '/settings', { archived: true }, 'PATCH');
    assert.equal((await json('/api/conversations?archived=1')).conversations[0].id, 'first');
    await json(url + '/settings', { archived: false }, 'PATCH');
    assert.equal((await json('/api/workspace')).conversations, 3);
  }
);
