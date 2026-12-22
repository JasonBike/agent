import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openHistoryStore } from '../history-store.js';
import { collectFiles } from '../workbench.js';
import { documentXml, stageDocument, turnChanges } from '../documents.js';

async function directory(t) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'bilu-files-')));
  t.after(() => rm(root, { recursive:true, force:true }));
  return root;
}

test('latest aggregate patch takes precedence and counts only hunks', () => {
  const patch = 'diff --git a/doc.md b/doc.md\n--- a/doc.md\n+++ b/doc.md\n@@ -1 +1,2 @@\n-old\n+new\n+extra\n' +
    'diff --git a/remove.js b/remove.js\n--- a/remove.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-removed';
  const { files, partial } = turnChanges({ patch });
  assert.equal(partial,false);
  assert.deepEqual(files.map(f=>[f.name,f.additions,f.deletions]),[['doc.md',2,1],['remove.js',0,1]]);
  assert.equal(turnChanges({ patch:'' }).files.length,0);
  assert.equal(turnChanges({ patch:'a'.repeat(300001) }).partial,true);
});

test('only completed file edits are reported when aggregate patch is absent', () => {
  const steps = ['completed','failed','declined'].map(status => ({event:{
    type:'item.completed',item:{ type:'fileChange',status,changes:[{path:'note.txt',kind:{type:'add'},diff:'one\ntwo\n'}] }
  }}));
  const { files }=turnChanges({steps});
  assert.equal(files.length,1);
  assert.equal(files[0].additions,2);
});

test('in-place Word edits are returned as new versions, unchanged copies are skipped',async t=>{
  const outputDirectory=await directory(t);
  const uploads=await directory(t);
  const run={outputDirectory};
  const original={id:'a',name:'报告.docx'};
  const source=Buffer.from('original contents');
  const working=await stageDocument(run,original,source);
  await stageDocument(run,{id:'b',name:'保留.docx'},source);
  await writeFile(working,'edited contents');
  const files=await collectFiles(outputDirectory,uploads,run.originals);
  assert.equal(files.length,1);
  assert.equal(files[0].sourceId,'a');
  assert.equal(files[0].name,'报告（修订）.docx');
  assert.equal(await readFile(path.join(uploads,files[0].id+'.docx'),'utf8'),'edited contents');
  await assert.rejects(documentXml(source));
});

test('library isolates owners, remembers origins and does not duplicate reused attachments',async t=>{
  const db=await openHistoryStore(await directory(t));
  const file={id:'x',name:'报告.docx',extension:'.docx',size:3};
  const revised={...file,id:'y',name:'报告（修订）.docx',sourceId:'x'};
  db.registerUpload('alice',file);
  const chat={ownerId:'alice',id:'one',threadId:'t',title:'文档',createdAt:1,updatedAt:1,revision:1,
    messages:[{role:'user',text:'修改',attachments:[file]},{role:'assistant',text:'好了',attachments:[revised],durationMs:43,toolCount:2}]};
  db.save([chat]);
  db.save([chat]);
  assert.equal(db.files('alice',{type:'document'}).length,2);
  assert.equal(db.files('alice',{query:'修订',origin:'generated'})[0].id,'y');
  assert.equal(db.files('alice',{origin:'upload'}).length,1);
  assert.equal(db.file('bob','x'),undefined);
  assert.deepEqual(db.files('bob'),[]);
  const reply=db.get('alice','one').messages.at(-1);
  assert.equal(reply.durationMs,43);
  assert.equal(reply.attachments[0].sourceId,'x');
});
