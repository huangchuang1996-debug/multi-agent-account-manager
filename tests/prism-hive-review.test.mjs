import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
async function load(f){const r=await build({stdin:{contents:`export * from "./src/${f}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));}
const p=await load("prism-hive-wired");
const hive=await load("prism-hive");
function memBridge(){ const events=[]; return {events,async emit(e){events.push(e);return {ok:true};}}; }
function fixture(){
  const bridge=memBridge();
  const room=hive.hiveRoom({id:"rx",members:[{id:"boss",name:"主理人",seat:"01"},{id:"m02",name:"M02",seat:"运营"},{id:"m03",name:"M03",seat:"复核"}],store:"storeA"});
  const w=p.wireHive({hive,room,bridge,decisionId:"D-200"});
  return {bridge,room,w};
}

test("复核通过产出review事件：复核人须非执行人，自审被拒且零事件",async()=>{
  const {bridge,w}=fixture();
  const r=await w.post({author:"boss",text:"@M02 拆解",kind:"directed"});
  const tid=r.dispatched[0].id;
  await w.deliver(tid,"m02","成果");
  const bad=await w.review(tid,"m02","pass","自己觉得自己行");
  assert.equal(bad.ok,false,"执行人自审被拒");
  assert.equal(bridge.events.filter(e=>e.kind==="review").length,0,"自审零事件");
  const good=await w.review(tid,"m03","pass","复核通过");
  assert.equal(good.ok,true);
  const rev=bridge.events.filter(e=>e.kind==="review");
  assert.equal(rev.length,1);
  assert.equal(rev[0].payload.reviewer,"m03","复核人入载");
  assert.equal(rev[0].payload.verdict,"pass");
});

test("复核不通过后复盘再提案：reproposal事件带原任务链，形成下一轮循环入口",async()=>{
  const {bridge,w}=fixture();
  const r=await w.post({author:"boss",text:"@M02 拆解",kind:"directed"});
  const tid=r.dispatched[0].id;
  await w.deliver(tid,"m02","成果");
  await w.review(tid,"m03","fail","数据口径不对");
  const rp=await w.repropose(tid,"m03","改用同批可比口径重做");
  assert.equal(rp.ok,true);
  const evts=bridge.events.filter(e=>e.kind==="reproposal");
  assert.equal(evts.length,1,"再提案事件产出");
  assert.equal(evts[0].payload.originTaskId,tid,"挂原任务链");
  assert.equal(evts[0].payload.proposer,"m03");
});

test("未交付任务不得复核；复核未发生的任务不得再提案（防空中楼阁）",async()=>{
  const {bridge,w}=fixture();
  const r=await w.post({author:"boss",text:"@M02 拆解",kind:"directed"});
  const tid=r.dispatched[0].id;
  const rv=await w.review(tid,"m03","pass","空中复核");
  assert.equal(rv.ok,false,"未交付复核被拒");
  const rp=await w.repropose(tid,"m03","空中再提案");
  assert.equal(rp.ok,false,"未复核再提案被拒");
  assert.equal(bridge.events.filter(e=>e.kind==="review"||e.kind==="reproposal").length,0,"零事件");
});
