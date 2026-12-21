import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
async function load(f){const r=await build({stdin:{contents:`export * from "./src/${f}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));}
const p=await load("prism-hive-wired");
const hive=await load("prism-hive");
function memBridge(){ const events=[]; return {events,async emit(e){events.push(e);return {ok:true};}}; }
function fixture(){
  const bridge=memBridge();
  const room=hive.hiveRoom({id:"ra",members:[{id:"boss",name:"主理人",seat:"01"},{id:"m02",name:"M02",seat:"运营"},{id:"grok",name:"Grok",seat:"趋势"}],store:"storeA"});
  const w=p.wireHive({hive,room,bridge,decisionId:"D-300"});
  return {bridge,room,w};
}

test("互问产出ask事件挂父任务链；被问者答复产出answer事件",async()=>{
  const {bridge,w}=fixture();
  const r=await w.post({author:"boss",text:"@M02 拆解",kind:"directed"});
  const tid=r.dispatched[0].id;
  const q=await w.ask(tid,"m02","grok","价格锚的合规边界?");
  assert.equal(q.ok,true);
  const asks=bridge.events.filter(e=>e.kind==="ask");
  assert.equal(asks.length,1);
  assert.equal(asks[0].payload.parentTaskId,tid,"挂父任务");
  assert.equal(asks[0].payload.target,"grok","被问者入载");
  const a=await w.answer(q.questionId,"grok","25元内合规");
  assert.equal(a.ok,true);
  const ans=bridge.events.filter(e=>e.kind==="answer");
  assert.equal(ans.length,1);
  assert.equal(ans[0].payload.questionId,q.questionId,"答复挂问题");
});

test("非被问者答复被拒且零事件；空答复拒发事件（防噪声写回）",async()=>{
  const {bridge,w}=fixture();
  const r=await w.post({author:"boss",text:"@M02 拆解",kind:"directed"});
  const q=await w.ask(r.dispatched[0].id,"m02","grok","问?");
  const bad=await w.answer(q.questionId,"m02","抢答");
  assert.equal(bad.ok,false,"非被问者拒答");
  const empty=await w.answer(q.questionId,"grok","  ");
  assert.equal(empty.ok,false,"空答复拒绝");
  assert.equal(bridge.events.filter(e=>e.kind==="answer").length,0,"零answer事件");
});

test("不存在的问题答复被拒；互问目标非成员拒问（防 phantom 写回）",async()=>{
  const {w}=fixture();
  const r=await w.post({author:"boss",text:"@M02 拆解",kind:"directed"});
  const tid=r.dispatched[0].id;
  const ghost=await w.answer("no-such-q","grok","答");
  assert.equal(ghost.ok,false,"不存在问题拒答");
  const phantom=await w.ask(tid,"m02","nobody","问幽灵");
  assert.equal(phantom.ok,false,"非成员拒问");
});
