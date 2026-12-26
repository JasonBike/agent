import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { openHistoryStore } from '../history-store.js';
import { handleProjects } from '../backend/projects.js';

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'bilu-projects-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, store: await openHistoryStore(root) };
}
function chat(ownerId, id, time = 1) {
  return {
    ownerId, id, title: '会话 ' + id, threadId: null, createdAt: time, updatedAt: time,
    revision: 1, messages: [{ role: 'user', text: '对话正文不应出现在列表里' }],
  };
}
function file(id) {
  return { id, name: '计划 ' + id + '.md', extension: '.md', mime: 'text/markdown', size: 12 };
}

test('project ownership, membership moves and deletion preserve conversations and original files', async (t) => {
  const { root, store } = await setup(t);
  const { desk } = store;
  const a = desk.saveProject('a', null, { name: '  春游  ', instructions: '按时间排序' });
  const b = desk.saveProject('b', null, { name: '其他用户' });
  const second = desk.saveProject('a', null, { name: '周末' });
  assert.equal(a.name, '春游');
  assert.equal(desk.checkProject('a', null), null);
  assert.throws(() => desk.checkProject('b', a.id));
  store.save([chat('a', 'same')], { projectId: a.id });
  store.save([chat('b', 'same'), chat('b', 'private')], { projectId: b.id });
  store.registerUpload('a', file('mine'));
  store.registerUpload('b', file('other'));
  desk.assign('a', 'file', 'mine', a.id);
  assert.deepEqual({ ...desk.projectFor('a', 'same') }, a);
  assert.deepEqual({ ...desk.projectFor('b', 'same') }, b);
  assert.throws(() => desk.assign('a', 'chat', 'same', b.id));
  assert.throws(() => desk.assign('a', 'chat', 'private', a.id));
  assert.throws(() => desk.assign('a', 'file', 'other', a.id));
  assert.throws(() => desk.assign('b', 'file', 'mine', null));
  assert.throws(() => desk.projectItems('a', b.id, 'chat'));
  assert.throws(() => desk.saveProject('b', a.id, { name: '错误' }));
  assert.throws(() => desk.deleteProject('b', a.id));
  assert.throws(() => store.save([chat('a', 'bad')], { projectId: b.id }));
  assert.equal(store.get('a', 'bad'), null);
  assert.equal(store.stats('a').conversations, 1);

  const saved = desk.saveProject('a', a.id, { name: '新名称', instructions: '按日期分组' });
  const reopened = await openHistoryStore(root);
  assert.deepEqual({ ...reopened.desk.projectFor('a', 'same') }, saved);
  assert.equal(reopened.desk.projects('a', 'file', 'mine').projectId, a.id);
  const first = desk.projects('a').projects.find((p) => p.id === a.id);
  assert.equal(first.chats, 1);
  assert.equal(first.files, 1);
  assert(!('instructions' in first));
  assert.deepEqual(desk.projectItems('a', second.id, 'file', 0, '计划').items.map((f) => f.currentProject), ['新名称']);
  desk.assign('a', 'chat', 'same', second.id);
  assert.equal(desk.projectItems('a', a.id, 'chat').items.length, 0);
  desk.assign('a', 'chat', 'same', null);
  assert.equal(desk.projectFor('a', 'same'), null);
  desk.assign('a', 'chat', 'same', a.id);
  desk.deleteProject('a', a.id);
  assert.equal(desk.projectFor('a', 'same'), null);
  assert.equal(desk.projects('a', 'file', 'mine').projectId, null);
  assert.equal(store.get('a', 'same').title, '会话 same');
  assert.equal(store.file('a', 'mine').name, file('mine').name);
  assert.deepEqual({ ...desk.projectFor('b', 'same') }, b);
});

test('project pages read bounded metadata, include custom titles and filter ungrouped candidates', async (t) => {
  const { store } = await setup(t);
  const { desk } = store;
  const { id } = desk.saveProject('u', null, { name: '文档' });
  const items = Array.from({ length: 32 }, (_, i) => chat('u', String(i), i + 1));
  store.save(items, { projectId: id });
  store.save([chat('u', 'one'), chat('u', 'two'), chat('u', 'hidden')]);
  store.manage('u', '31', { title: '已改名' });
  store.manage('u', '30', { archived: true });
  store.manage('u', 'hidden', { archived: true });
  const { items: first, next } = desk.projectItems('u', id, 'chat');
  assert.equal(first.length, 30);
  assert.equal(first[0].title, '已改名');
  assert.equal(first[1].archived, 1);
  assert(!JSON.stringify(first).includes('正文'));
  const end = desk.projectItems('u', id, 'chat', next);
  assert.equal(end.items.length, 2);
  assert.equal(end.next, null);
  assert.deepEqual(desk.projectItems('u', id, 'chat', 0, 'ONE').items.map((c) => c.id), ['one']);
  assert.equal(desk.projectItems('u', id, 'chat', 0, '').items.length, 2);
  assert.throws(() => desk.projectItems('u', id, 'chat', -1));
  store.manage('u', '31', { remove: true });
  assert.equal(desk.projects('u').projects[0].chats, 31);
});

test('new outputs follow the conversation once, including a second turn after reassignment', async (t) => {
  const { store } = await setup(t);
  const { desk } = store;
  const a = desk.saveProject('u', null, { name: 'A' });
  const b = desk.saveProject('u', null, { name: 'B' });
  const record = chat('u', 'one');
  record.messages.push({ role: 'assistant', text: '', status: 'running' });
  store.save([record], { projectId: a.id });
  function finish(output) {
    Object.assign(record.messages.at(-1), { text: '已生成', status: 'completed', attachments: [file(output)] });
    record.revision++;
    store.save([record]);
  }
  finish('first');
  assert.equal(desk.projects('u', 'file', 'first').projectId, a.id);
  desk.assign('u', 'file', 'first', null);
  desk.assign('u', 'chat', 'one', b.id);
  record.messages.push({ role: 'user', text: '再做一个' }, { role: 'assistant', text: '', status: 'running' });
  record.revision++;
  store.save([record]);
  finish('second');
  assert.equal(desk.projects('u', 'file', 'first').projectId, null);
  assert.equal(desk.projects('u', 'file', 'second').projectId, b.id);
  store.manage('u', 'one', { remove: true });
  assert.equal(desk.projectItems('u', b.id, 'file').items.length, 1);
});

test('project HTTP handlers queue writes and always use the authenticated owner', async (t) => {
  const { store } = await setup(t);
  let writes = 0;
  async function api(method, suffix, data) {
    const req = Readable.from([Buffer.from(JSON.stringify(data ?? {}))]);
    req.method = method;
    const res = {
      writeHead(code) { this.code = code; return this; },
      end(body) { this.body = body && JSON.parse(body); },
    };
    await handleProjects(req, res, { id: 'u' }, new URL('http://localhost/api/projects' + suffix), store,
      { enqueue: work => { writes++; return work(); } });
    assert.equal(res.code, 200);
    return res.body;
  }
  const project = await api('POST', '', { owner: 'v', name: '阅读' });
  assert.equal(store.desk.projects('v').projects.length, 0);
  await api('PATCH', '/' + project.id, { name: '读书会', instructions: '少用术语' });
  await api('PATCH', '/' + project.id, { name: '周六读书会' });
  assert.equal((await api('GET', '/' + project.id)).project.instructions, '少用术语');
  store.save([chat('u', 'test')]);
  await api('PUT', '/links', { type: 'chat', item: 'test', projectId: project.id });
  assert.equal((await api('GET', '?chat=test')).projectId, project.id);
  await api('DELETE', '/' + project.id);
  assert.equal(writes, 5);
  await assert.rejects(api('POST', '', { name: '   ' }));
  await assert.rejects(api('POST', '', { name: 'A', instructions: 'A'.repeat(4001) }));
  await assert.rejects(api('GET', '/' + project.id));
});
