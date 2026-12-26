import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openHistoryStore } from '../history-store.js';
import { createStreams } from '../backend/streams.js';

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(),'bilu-tasks-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const store = await openHistoryStore(dir);
  const chat = { ownerId:'one', id:'thread', title:'海风', revision:0, createdAt:10, updatedAt:10, messages:[] };
  function turn(status='completed', files=[], projectId) {
    chat.messages.push({role:'user',text:'hidden input',createdAt:chat.updatedAt},
      {role:'assistant',createdAt:chat.updatedAt, status:'running', text:''});
    chat.revision++;
    store.save([chat],{projectId});
    chat.updatedAt += 100;
    chat.revision++;
    Object.assign(chat.messages.at(-1),{status,text:'hidden answer',durationMs:100,attachments:files,
      steps:[{title:'读取文件',detail:'private arguments',status:'done'}]});
    store.save([chat]);
  }
  return {dir, store, chat, turn};
}

test('unread survives reopening and a stale receipt never clears a later turn', async t => {
  const {dir,store,turn,chat} = await fixture(t);
  turn();
  turn();
  const reopened = await openHistoryStore(dir);
  assert.equal(reopened.tasks.unread('one')[0].id,'thread');
  assert.equal(reopened.tasks.unread('one').length,1);
  assert.equal(reopened.tasks.unread('one')[0].revision,4);
  assert.equal(reopened.tasks.read('two','thread',4),0);
  assert.deepEqual(reopened.tasks.unread('two'),[]);
  assert.equal(reopened.tasks.read('one','thread',2),1);
  assert.equal(reopened.tasks.read('one','thread',2),0);
  assert.equal(reopened.tasks.list('one','unread',0).items[0].position,3);
  assert.equal(reopened.tasks.read('one','thread',4),1);
  chat.revision++;
  store.save([chat],{indexText:false});
  assert.deepEqual(store.tasks.unread('one'),[]);
  assert.equal(store.tasks.list('one','',0).items.length,2);
  assert.throws(()=>store.tasks.read('one','thread',-1));
});

test('outputs stay with the correct turn and explicit project reassignments survive later saves', async t => {
  const {store,turn,chat}=await fixture(t);
  const p=store.desk.saveProject('one',null,{name:'文案'});
  const file={name:'note.md',id:'first',extension:'.md',size:10};
  turn('completed',[file],p.id);
  assert.equal(store.desk.projectItems('one',p.id,'file').items.length,1);
  store.desk.assign('one','file',file.id,null);
  turn('completed',[{...file,id:'second'}]);
  turn('error');
  turn('interrupted');
  const items=store.tasks.list('one','files',0).items;
  assert.deepEqual(items.map(i=>[i.position,i.files[0].id]),[[3,'second'],[1,'first']]);
  assert.equal(store.tasks.unread('one')[0].revision,4);
  assert.equal(store.tasks.list('one','error',0).items.length,1);
  assert.ok(!JSON.stringify(items).includes('hidden'));
  assert.ok(!JSON.stringify(items).includes('private'));
  assert.deepEqual(store.desk.projectItems('one',p.id,'file').items.map(f=>f.id),['second']);
  store.manage('one',chat.id,{archived:true});
  assert.deepEqual(store.tasks.unread('one'),[]);
  store.manage('one',chat.id,{archived:false});
  assert.equal(store.tasks.list('one','files',0).items.length,2);
  store.manage('one',chat.id,{remove:true});
  assert.equal(store.tasks.list('one','',0).items.length,0);
  assert.equal(store.files('one').length,2);
});

test('history pagination does not fetch full transcripts',async t=>{
  const {store,turn}=await fixture(t);
  for(let i=0;i<27;i++)turn();
  const page=store.tasks.list('one','',0);
  assert.equal(page.items.length,25);
  assert.equal(page.next,25);
  assert.equal(store.tasks.list('one','',page.next).items.length,2);
  assert.equal(store.tasks.list('one','',page.next).next,null);
});

test('live tasks preserve the compact runs contract and omit tool arguments',()=>{
  const run={conversation:{ownerId:'one',id:'a',threadId:'m',title:'标题'},
    reply:{createdAt:100},steps:new Map([['a',{delta:'private'}]])};
  const {activeReplies}=createStreams({historyTurns:new Map([['a',run]]),pendingApprovals:new Map([['b',{params:{threadId:'m'}}]])});
  assert.deepEqual(activeReplies('one'),[{id:'a',waiting:true}]);
  assert.deepEqual(activeReplies('two',true),[]);
  assert.equal(activeReplies('one',true)[0].steps[0].title,'思考过程');
  assert(!JSON.stringify(activeReplies('one',true)).includes('private'));
});
