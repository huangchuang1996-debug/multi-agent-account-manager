import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
async function load(f){const r=await build({stdin:{contents:`export * from "./src/${f}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));}
const wiredM=await load("prism-hive-wired");
const hive=await load("prism-hive");
function memBridge(){ const events=[]; return {events,async emit(e){events.push(e);return {ok:true};}}; }
function fixture(){
  const bridge=memBridge();
  const room=hive.hiveRoom({id:"rc",members:[{id:"boss",name:"主理人",seat:"01"},{id:"m02",name:"M02",seat:"运营"},{id:"m03",name:"M03",seat:"复核"}],store:"storeA"});
  const w=wiredM.wireHive({hive,room,bridge,decisionId:"D-700"});
  return {bridge,room,w};
}

test("复盘循环上限：同一决策链第3次再提案后锁死须主理人解锁，防无限空转",async()=>{
  const {w}=fixture();
  const r=await w.post({author:"boss",text:"@M02 拆解",kind:"directed"});
  const tid=r.dispatched[0].id;
  await w.deliver(tid,"m02","v1");
  await w.review(tid,"m03","fail","不行1");
  assert.equal((await w.repropose(tid,"m03","再来1")).ok,true,"第1次允许");
  assert.equal((await w.repropose(tid,"m03","再来2")).ok,true,"第2次允许");
  const third=await w.repropose(tid,"m03","再来3");
  assert.equal(third.ok,false,"第3次锁死");
  assert.match(third.reason??"",/上限|解锁/,"明示须解锁");
});

test("上限计数按决策链维度：不同任务各自独立计数不互相消耗",async()=>{
  const {w}=fixture();
  const r1=await w.post({author:"boss",text:"@M02 任务一",kind:"directed"});
  const t1=r1.dispatched[0].id;
  await w.deliver(t1,"m02","v1");
  await w.review(t1,"m03","fail","x");
  await w.repropose(t1,"m03","r1");
  await w.repropose(t1,"m03","r2");
  const r2=await w.post({author:"boss",text:"@M02 任务二",kind:"directed"});
  const t2=r2.dispatched[0].id;
  await w.deliver(t2,"m02","v1");
  await w.review(t2,"m03","fail","x");
  assert.equal((await w.repropose(t2,"m03","首提")).ok,true,"任务二独立计数不受任务一消耗");
});

test("主理人解锁后可再提案且计数重置；非主理人解锁无效",async()=>{
  const {w}=fixture();
  const r=await w.post({author:"boss",text:"@M02 拆解",kind:"directed"});
  const tid=r.dispatched[0].id;
  await w.deliver(tid,"m02","v1");
  await w.review(tid,"m03","fail","x");
  await w.repropose(tid,"m03","1");
  await w.repropose(tid,"m03","2");
  assert.equal((await w.repropose(tid,"m03","3")).ok,false,"锁死确认");
  assert.equal((await w.unlockRepropose(tid,"m03")).ok,false,"复核人无权解锁");
  assert.equal((await w.unlockRepropose(tid,"boss")).ok,true,"主理人解锁");
  assert.equal((await w.repropose(tid,"m03","解锁后再提")).ok,true,"解锁后恢复");
});
