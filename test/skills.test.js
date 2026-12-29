import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, symlink, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { startFixture } from '../scripts/fixture.mjs';
import { parseSkillZip, parseSkill, buildSkill, exportSkillZip } from '../backend/skill-files.js';

const definition = { name: 'write-report', description: '生成周报', instructions: '分出本周进展与下周计划。' };

async function accounts(t) {
  const app = await startFixture();
  t.after(app.close);
  const alice = await app.register('alice');
  const bob = await app.register('bob');
  const dir = await realpath(app.dir);
  await mkdir(join(dir, '.data/admins'));
  await writeFile(join(dir, '.data/admins', alice.user.id + '.role'), '');
  function client({ request, cookie, user }) {
    async function call(path = '', body, method, expected = 200) {
      const response = await request('/api/skills' + path, body, method);
      const result = await response.json();
      assert.equal(response.status, expected, JSON.stringify(result));
      return result;
    }
    const upload = (body, scope = 'personal') => fetch(app.base + '/api/skills/import?scope=' + scope, {
      method: 'POST', headers: { cookie, 'Content-Type': 'application/zip' }, body,
    });
    return { call, upload, request, user };
  }
  return { a: client(alice), b: client(bob), dir, base: app.base };
}

test('personal skills, publishing, owner checks, discovery and typed chat inputs', async t => {
  const { a, b, dir, base } = await accounts(t);
  assert.equal((await fetch(base + '/api/skills')).status, 401);
  assert.deepEqual((await b.call()).skills, []);
  const { skill } = await a.call('', definition, 'POST', 201);
  const path = '/' + skill.id;
  assert.deepEqual((await b.call()).skills, []);
  for (const [suffix, method, body] of [
    ['', 'GET'], ['/export', 'GET'], ['', 'PATCH', { enabled: false }], ['', 'DELETE'],
  ]) await b.call(path + suffix, body, method, 404);
  await b.call('', { ...definition, scope: 'public' }, 'POST', 403);
  const post = (user, skillId, conversationId, extra = {}) => user.request('/api/codex', {
    prompt: '写一份周报', revision: 0, skillId, conversationId, ...extra,
  });
  assert.ok(!(await post(b, skill.id, 'forged')).ok);
  assert.equal((await b.request('/api/conversations/forged')).status, 404);
  await a.call(path, { enabled: false }, 'PATCH');
  assert.ok(!(await post(a, skill.id, 'disabled')).ok);
  await a.call(path, { enabled: true }, 'PATCH');
  await a.call(path, { description: '每周工作总结', instructions: '只列进展' }, 'PATCH');
  assert.equal((await a.call(path)).skill.instructions, '只列进展');
  const reply = await post(a, skill.id, 'first');
  assert.match(await reply.text(), /已收到 \$write-report 写一份周报/);
  const { conversation } = await (await a.request('/api/conversations/first')).json();
  assert.equal(conversation.messages[0].text, '写一份周报');
  assert.equal(conversation.messages[0].skillName, definition.name);
  const cwd = join(dir, '.data/workspaces', a.user.id);
  const log = async () => (await readFile(join(dir, 'skill-calls.log'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual((await log()).slice(0, 2), [
    { method: 'thread/start', cwd },
    { prompt: '$write-report 写一份周报', skill: {
      type: 'skill', name: definition.name, path: join(cwd, '.agents/skills/write-report/SKILL.md'),
    } },
  ]);
  const published = (await a.call(path + '/publish', {}, 'POST')).skill;
  await a.call(path, undefined, 'GET', 404);
  assert.equal(published.scope, 'public');
  const shared = '/' + published.id;
  assert.equal((await b.call(shared)).skill.editable, false);
  await b.call(shared, { enabled: false }, 'PATCH', 403);
  await b.call(shared, undefined, 'DELETE', 403);
  await b.call('', { ...definition, name: 'private-b' }, 'POST', 201);
  const answer = await post(b, published.id, 'shared');
  assert.match(await answer.text(), /已收到 \$write-report/);
  assert.equal((await log()).at(-1).skill.path, join(dir, '.agents/skills/write-report/SKILL.md'));
  const followup = await post(a, published.id, 'first', {
    sessionId: conversation.threadId, revision: conversation.revision,
  });
  assert.match(await followup.text(), /已收到 \$write-report/);
  assert.deepEqual((await log()).at(-2), { method: 'thread/resume', cwd });
  await (await b.request('/api/codex', { prompt: 'auto-skill-check', conversationId: 'auto', revision: 0 })).text();
  const hints = await readFile(join(dir, 'implicit.log'), 'utf8');
  assert.match(hints, /purpose-private-b/);
  assert.match(hints, /purpose-write-report/);
  await a.call(shared, { enabled: false }, 'PATCH');
  await (await b.request('/api/codex', { prompt: 'auto-skill-check', conversationId: 'auto2', revision: 0 })).text();
  const latest = (await readFile(join(dir, 'implicit.log'), 'utf8')).trim().split('\n').at(-1);
  assert.doesNotMatch(latest, /purpose-write-report/);
  assert.match(latest, /purpose-private-b/);
  assert.ok(!(await post(b, published.id, 'stale')).ok);
  await a.call(shared, undefined, 'DELETE');
  assert.deepEqual((await a.call()).skills, []);
});

test('AI previews use the account quota and never implicitly install a skill', async t => {
  const { a, b } = await accounts(t);
  const { draft } = await b.call('/draft', { prompt: '写纪要' }, 'POST');
  assert.equal(draft.name, 'meeting-notes');
  assert.deepEqual((await b.call()).skills, []);
  const summary = await (await b.request('/api/workspace')).json();
  assert.equal(summary.usage.totalTokens, 250);
  assert.equal(summary.conversations, 0);
  const response = await b.request('/api/codex', { conversationId: 'chat-b', prompt: 'named', revision: 0 });
  await response.text();
  await a.call('/draft', { conversationId: 'chat-b' }, 'POST', 400);
  const fromChat = await b.call('/draft', { conversationId: 'chat-b' }, 'POST');
  assert.equal(fromChat.draft.name, 'from-conversation');
  assert.deepEqual((await b.call()).skills, []);
  assert.ok((await a.request('/api/admin/limits', { owner: b.user.id, concurrency: 0, daily: 1 })).ok);
  await b.call('/draft', { prompt: '额度不足' }, 'POST', 429);
  await b.call('', fromChat.draft, 'POST', 201);
  assert.equal((await b.call()).skills.length, 1);
});

test('skill ZIP roundtrip, duplicate writers and local symlink safeguards', async t => {
  const { a, b, dir } = await accounts(t);
  const files = buildSkill(definition);
  files.set('references/写作模板.md', Buffer.from('测试文件'));
  const zip = exportSkillZip(definition.name, files);
  assert.equal((await b.upload(zip, 'public')).status, 403);
  assert.equal((await a.upload('bad zip')).status, 400);
  const results = await Promise.all([b.upload(zip), b.upload(zip)]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  const skill = (await b.call()).skills[0];
  const path = '/' + skill.id;
  await b.call(path, { instructions: '更新后的指令' }, 'PATCH');
  const exported = await b.request('/api/skills' + path + '/export');
  const parsed = await parseSkillZip(Buffer.from(await exported.arrayBuffer()));
  assert.equal(parseSkill(parsed).instructions, '更新后的指令');
  assert.equal(parsed.get('references/写作模板.md').toString(), '测试文件');
  await b.call(path + '/publish', {}, 'POST', 403);
  const link = join(dir, '.data/workspaces', b.user.id, '.agents/skills', skill.name, 'references/link.txt');
  await symlink(join(dir, '.data/accounts.json'), link);
  await b.call(path + '/export', undefined, 'GET', 400);
  await b.call(path, undefined, 'DELETE', 400);
  assert.equal((await a.call()).skills.length, 0);
});

test('existing skills with server-managed scripts can be selected but cannot be exported or modified', async t => {
  const { a, b, dir } = await accounts(t);
  const folder = join(dir, '.agents/skills', definition.name);
  await mkdir(join(folder, 'scripts'), { recursive: true });
  await writeFile(join(folder, 'SKILL.md'), buildSkill(definition).get('SKILL.md'));
  await writeFile(join(folder, 'scripts/example.py'), '# placeholder');
  const { skills } = await a.call();
  assert.equal(skills[0].external, true);
  assert.equal(skills[0].editable, false);
  const path = '/' + skills[0].id;
  assert.equal((await b.call(path)).skill.instructions, definition.instructions);
  await a.call(path + '/export', undefined, 'GET', 403);
  await a.call(path, undefined, 'DELETE', 403);
  const result = await b.request('/api/codex', { conversationId: 'example', prompt: 'test', revision: 0, skillId: skills[0].id });
  assert.match(await result.text(), /已收到 \$write-report test/);
});
