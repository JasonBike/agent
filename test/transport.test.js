import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { createCodexClient } from '../backend/rpc.js';
import { readEvents, readWithReconnect, StreamDisconnected } from '../public/client/event-stream.js';
import { recentPrompts } from '../public/client/input-history.js';

test('SSE decoder survives split UTF-8, CRLF and keep-alive frames', async () => {
  const text = ': keepalive\n\ndata: {"text":"中文🐈"}\r\n\r\ndata: {"type":"done"}\n\n';
  const body = new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  assert.deepEqual(await Array.fromAsync(readEvents(body)), [{ text: '中文🐈' }, { type: 'done' }]);
});

test('lost stream reattaches via the read endpoint without replaying the POST', async () => {
  const seen = [];
  const refresh = await readWithReconnect(
    { status: 200 },
    async () => {
      throw new StreamDisconnected();
    },
    async () => {
      seen.push('GET');
      return { status: 204 };
    },
    () => true,
    () => seen.push('retry')
  );
  assert.equal(refresh, true);
  assert.deepEqual(seen, ['retry', 'GET']);
  await assert.rejects(
    readWithReconnect(
      { status: 400 },
      async () => {
        throw Error('invalid');
      },
      () => assert.fail(),
      () => true,
      () => assert.fail()
    ),
    /invalid/
  );
});

test('new work initializes one replacement app-server after a crash, with no replay', async () => {
  const children = [],
    requests = [],
    exits = [];
  function launch() {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.kill = () => child.emit('close', 0);
    child.stdin.on('data', (line) => {
      const { method, id } = JSON.parse(line);
      requests.push(method);
      if (method !== 'initialized' && method !== 'turn/start')
        child.stdout.write(JSON.stringify({ id, result: { ok: true } }) + '\n');
    });
    children.push(child);
    return child;
  }
  const client = createCodexClient({ launch, nativeQuotes: true });
  await client.start({ onDisconnect: (e) => exits.push(e), onMessage: () => {} });
  const pending = client.rpc('turn/start');
  await tick();
  children[0].emit('close', 1);
  await assert.rejects(pending, /exited/);
  assert.equal(exits.length, 1);
  const results = await Promise.all([client.rpc('model/list'), client.rpc('account/read')]);
  assert.equal(children.length, 2);
  assert.equal(requests.filter((m) => m === 'initialize').length, 2);
  assert.equal(requests.filter((m) => m === 'turn/start').length, 1);
  assert.equal(
    results.every((r) => r.ok),
    true
  );
  client.close();
  await assert.rejects(client.rpc('model/list'), /closed/);
});
test('input recall is text only, bounded and deduplicates consecutive prompts', () => {
  assert.deepEqual(recentPrompts(['第一', '第一', '', null, '第二\n行', '第一']), ['第一', '第二\n行', '第一']);
  assert.equal(recentPrompts(Array.from({ length: 100 }, (_, i) => String(i))).length, 50);
});
