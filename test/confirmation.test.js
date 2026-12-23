import test from 'node:test';
import assert from 'node:assert/strict';
import {questionFields, questionMethod, questionResponse, elicitationMethod} from '../public/confirmation.js';

const options = [{label:'使用现有',description:'已有流程'}, {label:'新建',description:'创建流程'}];
const questions = { questions:[
  {id:'mode',header:'方式',question:'选择工作流',isOther:false,options},
  {id:'time',header:'时间',question:'调度时间',isOther:true,options},
  {id:'name',header:'名称',question:'任务名称',options:null}
]};
const form = {mode:'form',requestedSchema:{type:'object',required:['scope','active','count','choices'],properties:{
  scope:{type:'string',oneOf:[{title:'今天',const:'today'}]},
  active:{type:'boolean'},
  count:{type:'integer',minimum:0,maximum:10},
  choices:{type:'array',minItems:2,items:{type:'string',enum:['A','B','C']}},
  memo:{type:'string',minLength:3,maxLength:6}
}}};

test('Codex responses bind answers to original IDs and leave a skipped request empty',()=>{
  const submit=values=>questionResponse(questionMethod,questions,'submit',values);
  assert.deepEqual(submit(['新建','每周二','同步']),{answers:{
    mode:{answers:['新建']},time:{answers:['每周二']},name:{answers:['同步']}
  }});
  assert.deepEqual(questionResponse(questionMethod,questions,'skip',['新建']),{answers:{}});
  assert.throws(()=>submit(['其他','内容','名称']));
  assert.throws(()=>submit(['新建','内容','   ']));
  assert.throws(()=>submit(['新建']));
  assert.throws(()=>questionResponse(questionMethod,questions,'accept',[]));
});

test('MCP retains typed values, validates limits, and skip explicitly declines',()=>{
  const submit=values=>questionResponse(elicitationMethod,form,'submit',values);
  const inputs=['today',false,0,['A','C'],null];
  assert.deepEqual(submit(inputs),{action:'accept',content:{scope:'today',active:false,count:0,choices:['A','C']},_meta:null});
  for (const [i,v] of [[0,'其他'],[1,'false'],[2,2.7],[2,-1],[2,11],[3,['A','A']],[3,['A']],[3,['A','D']],[4,'ab']]){
    const values=inputs.slice();
    values[i]=v;
    assert.throws(()=>submit(values));
  }
  assert.deepEqual(questionResponse(elicitationMethod,form,'skip'),{action:'decline',content:null,_meta:null});
  assert.throws(()=>questionFields(elicitationMethod,{mode:'url'}));
  assert.equal(questionFields('item/fileChange/requestApproval',{}),null);
});
