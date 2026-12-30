import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { startFixture } from '../scripts/fixture.mjs';
import { readEvents } from '../public/client/event-stream.js';
import { shutdownTimeout } from '../backend/shutdown.js';

const exec = promisify(execFile);
const supportsRestart = typeof process.execve === 'function' && process.platform !== 'win32';

test('grace defaults to 30 minutes and rejects invalid and overflowing timer values', () => {
  assert.equal(shutdownTimeout(''), 1_800_000);
  assert.equal(shutdownTimeout('600'), 600);
  for (const time of ['0', '-1', '1.5', '2147483648', '2h']) assert.throws(() => shutdownTimeout(time));
});

test('local restart loads new code after the last turn, preserves session and accepts new chats', {
  skip: !supportsRestart, timeout: 20000,
}, async t => {
  const app = await startFixture();
  t.after(app.close);
  const { request } = await app.register('rolling');
  const ask = (id, prompt) => request('/api/codex', { prompt, revision: 0, conversationId: id });
  const stream = readEvents((await ask('old', 'confirm')).body);
  let requestId;
  while (!requestId) {
    const { done, value } = await stream.next();
    assert.ok(!done);
    if (value.type === 'approval') requestId = value.requestId;
  }
  const status = async () => (await request('/api/codex/runs?details=1')).json();
  const dir = app.dir;
  const options = { cwd: dir, timeout: 12000, env: { PATH: dir, HOME: dir, CODEX_HOME: dir } };
  await exec(process.execPath, ['server.js'], options).then(
    () => assert.fail('duplicate server started'),
    error => assert.match(error.stderr, /已有服务运行/)
  );
  // Only the replacement process can have imported this line.
  await appendFile(join(dir, 'server.js'), "\nimport { writeFileSync } from 'node:fs'; writeFileSync('reloaded', String(process.pid));\n");
  const restart = exec(process.execPath, ['server.js', '--restart'], options);
  for (let i = 0; i < 50 && !(await status()).draining; i++) await delay(10);
  const before = await status();
  assert.equal(before.draining, true);
  app.child.kill('SIGHUP');
  await delay(30);
  assert.equal((await status()).drainDeadline, before.drainDeadline);
  assert.equal((await request('/api/approval', { requestId, decision: 'submit', values: ['乙'] })).status, 200);
  assert.equal((await Array.fromAsync(stream)).at(-1).report.status, 'completed');
  assert.match((await restart).stdout, /已重新启动/);
  assert.equal(await readFile(join(dir, 'reloaded'), 'utf8'), String(app.child.pid));
  assert.equal((await status()).draining, false);
  const saved = (await (await request('/api/conversations/old')).json()).conversation;
  assert.equal(saved.title, '测试会话摘要');
  assert.equal(saved.messages.at(-1).status, 'completed');
  assert.equal(saved.messages.at(-1).text, '乙');
  assert.match(await (await ask('new', 'hello')).text(), /已收到 hello/);
});
