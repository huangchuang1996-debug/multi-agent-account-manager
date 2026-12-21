import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-hive-wired";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const hive=(await import("data:text/javascript;base64,"+Buffer.from((await build({stdin:{contents:'export * from "./src/prism-hive";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"})).outputFiles[0].contents).toString("base64")));

function memBridge(){ const events=[]; return {events,async emit(e){events.push(e);return {ok:true};}}; }

test("点名派单自动产出dispatch事件：决策编号贯穿、受派席位与任务号入载",async()=>{
  const bridge=memBridge();
  const room=hive.hiveRoom({id:"r1",members:[{id:"boss",name:"主理人",seat:"01"},{id:"m02",name:"M02",seat:"运营"}],store:"storeA"});
  const w=p.wireHive({hive,room,bridge,decisionId:"D-100"});
  await w.post({author:"boss",text:"@M02 做周五团购拆解",kind:"directed"});
  const disp=bridge.events.filter(e=>e.kind==="dispatch");
  assert.equal(disp.length,1,"一次派单一条事件");
  assert.equal(disp[0].decisionId,"D-100","决策编号贯穿");
  assert.equal(disp[0].payload.assignee,"m02");
  assert.ok(disp[0].payload.taskId,"任务号入载");
});

test("交付与撤回自动产出事件；广播与不点名消息零事件（不误同步）",async()=>{
  const bridge=memBridge();
  const room=hive.hiveRoom({id:"r2",members:[{id:"boss",name:"主理人",seat:"01"},{id:"m02",name:"M02",seat:"运营"}],store:"storeA"});
  const w=p.wireHive({hive,room,bridge,decisionId:"D-101"});
  await w.post({author:"boss",text:"大家自由讨论",kind:"broadcast"});
  assert.equal(bridge.events.length,0,"广播零事件");
  const r=await w.post({author:"boss",text:"@M02 干活",kind:"directed"});
  const taskId=r.dispatched[0].id;
  await w.deliver(taskId,"m02","已完成的拆解文档");
  const del=bridge.events.filter(e=>e.kind==="delivery");
  assert.equal(del.length,1,"交付事件产出");
  assert.equal(del[0].payload.taskId,taskId);
  // 撤回
  const r2=await w.post({author:"boss",text:"@M02 再干一票",kind:"directed"});
  await w.withdraw(r2.dispatched[0].id,"boss");
  assert.equal(bridge.events.filter(e=>e.kind==="decision"&&e.payload?.sub==="withdraw").length,1,"撤回事件产出");
});

test("失败交付不产事件：非认领人交付被拒且桥零事件（防误同步假交付）",async()=>{
  const bridge=memBridge();
  const room=hive.hiveRoom({id:"r4",members:[{id:"boss",name:"主理人",seat:"01"},{id:"m02",name:"M02",seat:"运营"},{id:"m03",name:"M03",seat:"复核"}],store:"storeA"});
  const w=p.wireHive({hive,room,bridge,decisionId:"D-103"});
  const r=await w.post({author:"boss",text:"@M02 x",kind:"directed"});
  const before=bridge.events.length;
  const res=await w.deliver(r.dispatched[0].id,"m03","冒充交付");
  assert.equal(res.ok,false,"非认领人交付被拒");
  assert.equal(bridge.events.length,before,"失败交付零事件");
});

test("事件时间戳单调递增（同决策内顺序可重建）",async()=>{
  const bridge=memBridge();
  const room=hive.hiveRoom({id:"r3",members:[{id:"boss",name:"主理人",seat:"01"},{id:"m02",name:"M02",seat:"运营"}],store:"storeA"});
  const w=p.wireHive({hive,room,bridge,decisionId:"D-102"});
  const r=await w.post({author:"boss",text:"@M02 x",kind:"directed"});
  await w.deliver(r.dispatched[0].id,"m02","done");
  const ats=bridge.events.map(e=>e.at);
  assert.deepEqual(ats,[...ats].sort((a,b2)=>a-b2),"at单调不减");
  assert.ok(ats[1]>ats[0],"先后事件可区分顺序");
});
