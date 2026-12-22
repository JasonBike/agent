import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, symlink, writeFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openHistoryStore } from '../history-store.js';
import { branchFrom, collectFiles, checkLimits } from '../workbench.js';

async function temp(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'bilu-workbench-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
test('search, favorites, branching, retained totals and account budgets', async t => {
  const db = await openHistoryStore(await temp(t));
  const original = { ownerId:'alice', id:'x', createdAt:60000, updatedAt:120000, revision:2, title:'标题', threadId:'t',
    messages: [{role:'user',text:'第一条问题'}, {role:'assistant',text:'关于小猫咪的日常',status:'completed',createdAt:61000,
      usage:{inputTokens:75,cachedInputTokens:30,outputTokens:25,totalTokens:100},model:'test'}] };
  db.save([original]);
  db.save([original]);
  assert.match(db.list('alice','猫咪',5,0)[0].excerpt,/猫咪/);
  assert.match(db.list('alice','小猫咪',5,0)[0].excerpt,/猫咪/);
  assert.equal(db.list('bob','猫咪',5,0).length,0);
  db.bookmark('alice','x',1,true);
  assert.equal(db.bookmarks('alice')[0].position,1);
  assert.throws(() => db.bookmark('bob','x',1,true));
  assert.equal(db.bookmarks('bob').length,0);
  assert.throws(() => branchFrom(original,1,true));
  const branch = branchFrom(original,1,false);
  assert.equal(branch.threadId,null);
  assert.equal(branch.messages[1].usage,undefined);
  db.save([branch]);
  assert.equal(db.stats('alice').prompts,1);
  const joke = db.startJoke('alice','joke',63000);
  db.finishJoke(joke,{model:'joke',duration:10,status:'completed',usage:{inputTokens:10,outputTokens:5,totalTokens:15}});
  const report = db.insights('alice',0,0);
  assert.equal(report.ranking[0].total,100);
  assert.deepEqual(report.models.map(row => row.total),[100,15]);
  assert.equal(report.daily[0].input,85);
  assert.equal(db.insights('bob',0,0).models.length,0);
  db.setLimits('alice',1,115);
  assert.match(checkLimits(db.limits('alice',0),0),/预算/);
  db.manage('alice','x',{remove:true});
  assert.equal(db.bookmarks('alice').length,0);
  assert.equal(db.limits('alice',0).spent,115);
  assert.equal(db.limits('alice',2).spent,0);
  assert.match(checkLimits(db.limits('alice',2),1),/并发/);
  assert.equal(checkLimits(db.limits('bob',0),1),undefined);
});
test('generated files exclude links, sibling directories and nested files', async t => {
  const dir = await temp(t);
  const out = path.join(dir,'output');
  await mkdir(out);
  await writeFile(path.join(dir,'private.md'),'private');
  await symlink(path.join(dir,'private.md'),path.join(out,'fake.md'));
  await writeFile(path.join(out,'报告.csv'),'a,b');
  const result = await collectFiles(await realpath(out),path.join(dir,'uploads'));
  assert.deepEqual(result.map(file => file.name),['报告.csv']);
});
