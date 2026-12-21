import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H50-P 自主群调度：点名消息 → 蜂巢任务 → H49真实席位路由的离线契约。
// 全部虚构数据；不触达真实席位、账号、平台、模型服务或06主对话。
const result=await build({stdin:{contents:'export * as hive from "./src/prism-hive";export * as router from "./src/prism-hive-router";export * as h49 from "./src/prism-h49-team";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const {hive,router,h49}=p;
const NOW=Date.parse("2026-12-20T15:20:00+08:00");

const members=[
  {id:"m01",name:"01",seat:"01"},{id:"m02",name:"02",seat:"02"},{id:"m03",name:"03",seat:"03"},
  {id:"m04",name:"04",seat:"04"},{id:"m05",name:"05",seat:"05"},{id:"m06",name:"06",seat:"06"},
  {id:"grok",name:"Grok",seat:"Grok"},
];
function room(){
  return hive.hiveRoom({id:"h50p-room",members,store:"store-fiction-a"});
}
function scheduler(){
  return h49.createH49TeamScheduler({now:()=>NOW});
}
function dispatchRouter(r,s,over={}){
  return router.createHiveDispatchRouter({
    room:r,
    scheduler:s,
    now:()=>NOW,
    commander:{linlan:"available",m06:"unavailable"},
    ...over,
  });
}

test("点名直达接入真实路由：只派05并使用05自己的席位授权",async()=>{
  const s=scheduler();
  const r=room();
  const d=dispatchRouter(r,s);
  const out=await d.post({id:"msg-direct-1",author:"user",text:"@05 查一下本周竞品反例",kind:"directed"});
  assert.deepEqual(out.wake,["m05"]);
  assert.equal(out.dispatched.length,1);
  assert.equal(out.decisions.length,1);
  assert.equal(out.decisions[0].status,"routed");
  assert.equal(out.decisions[0].route.seat,"05");
  assert.equal(out.decisions[0].route.requiredSeat,"05");
  assert.equal(out.decisions[0].route.authorizationId,"auth-05-default");
  const stored=s.snapshot().tasks;
  assert.equal(stored.length,1,"真实路由状态机只记录05这一条任务");
  assert.equal(stored[0].taskId,out.dispatched[0].id);
  assert.equal(stored[0].requiredSeat,"05");
});

test("协同并行：同一条消息多点名分别路由，共享同一协同批次且任务号不混",async()=>{
  const s=scheduler();
  const r=room();
  const d=dispatchRouter(r,s);
  const out=await d.post({id:"msg-parallel-1",author:"user",text:"@05 和 @Grok 分别给出公开出处",kind:"directed"});
  assert.equal(out.dispatched.length,2);
  assert.deepEqual(out.decisions.map((x)=>x.route?.seat).sort(),["05","Grok"].sort());
  assert.ok(out.parallel,"多点名必须形成协同批次");
  assert.deepEqual(out.parallel.memberIds.sort(),["grok","m05"].sort());
  assert.equal(out.parallel.round.state,"open","协同批次必须是可提交的真实parallelRound");
  hive.roundSubmit(out.parallel.round,"grok","公开出处（虚构）");
  assert.equal(hive.visibleSubmissions(out.parallel.round,"m05").length,0,"m05未提交前不得看见grok成果");
  hive.roundSubmit(out.parallel.round,"m05","本地对照（虚构）");
  assert.equal(hive.visibleSubmissions(out.parallel.round,"m05").length,1,"m05提交后才可互看");
  assert.notEqual(out.dispatched[0].id,out.dispatched[1].id);
  const stored=s.snapshot().tasks;
  assert.equal(stored.length,2);
  assert.deepEqual(stored.map((x)=>x.requiredSeat).sort(),["05","Grok"].sort());
});

test("林岚优先；06只有已登记独立旁聊才允许接管，主对话通道明确拒绝",async()=>{
  const prefer=router.decideHiveCommander({linlan:"available",m06:"available",m06IndependentSidechatRegistered:true});
  assert.equal(prefer.decision.commander,"linlan");
  assert.equal(prefer.decision.channel,"prism-commander");

  const unregistered=router.decideHiveCommander({linlan:"unavailable",m06:"available",m06IndependentSidechatRegistered:false});
  assert.equal(unregistered.decision.commander,"rules");
  assert.equal(unregistered.decision.canApproveNewActions,false);
  assert.notEqual(unregistered.decision.channel,"06-independent-sidechat");
  assert.match(unregistered.decision.reason,/未登记|禁止|独立旁聊/);

  const registered=router.decideHiveCommander({linlan:"unavailable",m06:"available",m06IndependentSidechatRegistered:true});
  assert.equal(registered.decision.commander,"m06");
  assert.equal(registered.decision.channel,"06-independent-sidechat");

  const d=dispatchRouter(room(),scheduler(),{commander:{linlan:"unavailable",m06:"available"}});
  assert.equal(d.register06IndependentSidechat({channel:"06-main-chat",independent:true}).status,"rejected");
  assert.equal(d.register06IndependentSidechat({channel:"06-independent-sidechat",independent:false}).status,"rejected");
  assert.equal(d.register06IndependentSidechat({channel:"06-independent-sidechat",independent:true}).status,"registered");
  const takeover=d.setCommanderChannels({linlan:"unavailable",m06:"available"});
  assert.equal(takeover.decision.commander,"m06");
  assert.equal(takeover.decision.channel,"06-independent-sidechat");
  const takeoverTerm=takeover.decision.term;
  const same=d.setCommanderChannels({linlan:"unavailable",m06:"available"});
  assert.equal(same.decision.term,takeoverTerm,"同一接管状态重复上报不得制造新任期");
  const handback=d.setCommanderChannels({linlan:"available",m06:"available"});
  assert.equal(handback.decision.commander,"linlan");
  assert.ok(handback.decision.term>takeoverTerm,"林岚交回必须进入更新任期，旧接管事件不得复用");
});

test("指挥模型不足时不预占真实路由，先降级排队；林岚恢复后同任务号恢复路由且不重复",async()=>{
  const s=scheduler();
  const r=room();
  const d=dispatchRouter(r,s,{commander:{linlan:"unavailable",m06:"unavailable"}});
  const out=await d.post({id:"msg-degraded-1",author:"user",text:"@05 汇总三条竞品反例",kind:"directed"});
  assert.equal(out.decisions[0].status,"queued");
  assert.equal(out.decisions[0].route,undefined);
  assert.equal(s.snapshot().tasks.length,0,"规则降级时不得提前写入模型路由");
  assert.equal(d.pendingQueue().length,1);
  assert.equal(d.pendingQueue()[0].taskId,out.dispatched[0].id);

  const before=await d.recoverQueued();
  assert.equal(before.routed.length,0,"林岚未恢复前不恢复路由");
  assert.equal(d.pendingQueue().length,1);

  d.setCommanderChannels({linlan:"available",m06:"unavailable"});
  const recovered=await d.recoverQueued();
  assert.equal(recovered.routed.length,1);
  assert.equal(recovered.routed[0].route.taskId,out.dispatched[0].id);
  assert.equal(recovered.routed[0].route.seat,"05");
  assert.equal(d.pendingQueue().length,0);
  assert.equal(s.snapshot().tasks.length,1);

  const again=await d.recoverQueued();
  assert.equal(again.routed.length,0);
  assert.equal(s.snapshot().tasks.length,1,"恢复流程不得重复占任务号");
});

test("席位模型额度不足按容量降级排队，额度恢复后按原任务号与检查点恢复",async()=>{
  const s=scheduler();
  const r=room();
  const d=dispatchRouter(r,s);
  s.recordQuota({seat:"05",capability:"text-inference",remainingPercent:0,state:"exhausted",observedAt:NOW,evidenceRef:"quota-05-fiction"});
  const out=await d.post({id:"msg-quota-1",author:"user",text:"@05 做竞品摘要",kind:"directed"});
  assert.equal(out.decisions[0].status,"queued");
  assert.equal(out.decisions[0].routeStatus,"quota-blocked");
  assert.equal(s.snapshot().tasks.length,0,"额度阻断的初试不得形成有效路由");
  const queued=d.pendingQueue();
  assert.equal(queued.length,1);
  assert.equal(queued[0].checkpointKey,`${out.dispatched[0].id}:g1`);

  s.recordQuota({seat:"05",capability:"text-inference",remainingPercent:70,state:"ok",observedAt:NOW+1000,evidenceRef:"quota-05-recovered-fiction"});
  const recovered=await d.recoverQueued();
  assert.equal(recovered.routed.length,1);
  assert.equal(recovered.routed[0].route.status,"routed");
  assert.equal(recovered.routed[0].route.taskId,out.dispatched[0].id);
  assert.equal(recovered.routed[0].route.checkpointKey,`${out.dispatched[0].id}:g1`);
  assert.equal(recovered.routed[0].route.authorizationId,"auth-05-default");
  assert.equal(d.pendingQueue().length,0);
});

test("用户插话继续点名同一席位不双派；未点名插话使旧任务失效且队列不复活",async()=>{
  const s=scheduler();
  const r=room();
  const d=dispatchRouter(r,s);
  const first=await d.post({id:"msg-continue-1",author:"user",text:"@05 查竞品反例",kind:"directed"});
  assert.equal(first.decisions[0].status,"routed");
  const second=await d.post({id:"msg-continue-2",author:"user",text:"@05 先别发布，只补出处",kind:"directed"});
  assert.equal(second.dispatched.length,0,"同一席位已有活动时不得新建第二单");
  assert.equal(second.continued[0]?.id,first.dispatched[0].id);
  assert.equal(second.decisions[0].status,"continued");
  assert.equal(s.snapshot().tasks.length,1,"插话不得重复调用真实路由占新任务");

  const stopped=await d.post({id:"msg-stop-1",author:"user",text:"先停一下，等我确认",kind:"directed"});
  assert.equal(stopped.dispatched.length,0);
  assert.equal(stopped.superseded.some((t)=>t.id===first.dispatched[0].id),true,"未点名插话应打断旧的未完成任务");
  assert.equal(r.tasks.find((t)=>t.id===first.dispatched[0].id).state,"failed");

  const s2=scheduler();
  const r2=room();
  const d2=dispatchRouter(r2,s2,{commander:{linlan:"unavailable",m06:"unavailable"}});
  const queued=await d2.post({id:"msg-queued-stop",author:"user",text:"@05 排队任务",kind:"directed"});
  assert.equal(d2.pendingQueue().length,1);
  await d2.post({id:"msg-queued-stop-2",author:"user",text:"先别做",kind:"directed"});
  assert.equal(d2.pendingQueue().length,0,"被打断的排队任务不得在恢复时复活");
  d2.setCommanderChannels({linlan:"available",m06:"unavailable"});
  const recovered=await d2.recoverQueued();
  assert.equal(recovered.routed.length,0);
  assert.equal(s2.snapshot().tasks.length,0);
  assert.equal(r2.tasks.find((t)=>t.id===queued.dispatched[0].id).state,"failed");
});

test("显式人类主理人标记的插话同样续用不双派，未标记席位发言仍按成员协同处理",async()=>{
  const s=scheduler();
  const r=room();
  const d=dispatchRouter(r,s);
  const first=await d.post({id:"msg-human-1",author:"user",text:"@05 查竞品反例",kind:"directed"});
  assert.equal(first.decisions[0].status,"routed");
  const bossContinue=await d.post({id:"msg-human-2",author:"boss",human:true,text:"@05 补充：只看公开出处",kind:"directed"});
  assert.equal(bossContinue.dispatched.length,0,"显式人类主理人补充不得重开第二单");
  assert.equal(bossContinue.continued[0]?.id,first.dispatched[0].id);
  assert.equal(bossContinue.decisions[0].status,"continued");
  assert.equal(s.snapshot().tasks.length,1);

  const memberSplit=await d.post({id:"msg-human-3",author:"m02",text:"@05 另拆一个门店经营子项",kind:"directed"});
  assert.equal(memberSplit.dispatched.length,1,"未标记人类的成员协同拆分不吞掉独立子任务");
  assert.notEqual(memberSplit.dispatched[0].id,first.dispatched[0].id);
});

test("06独立旁聊接管后可恢复此前因指挥模型不足排队的任务",async()=>{
  const s=scheduler();
  const r=room();
  const d=dispatchRouter(r,s,{commander:{linlan:"unavailable",m06:"unavailable"}});
  const out=await d.post({id:"msg-m06-recover",author:"user",text:"@05 汇总公开反例",kind:"directed"});
  assert.equal(out.decisions[0].status,"queued");
  assert.equal(s.snapshot().tasks.length,0,"指挥规则降级时不得预占真实路由");

  assert.equal(d.register06IndependentSidechat({channel:"06-independent-sidechat",independent:true,evidenceRef:"fiction-m06-side"}).status,"registered");
  const takeover=d.setCommanderChannels({linlan:"unavailable",m06:"available"});
  assert.equal(takeover.decision.commander,"m06");
  assert.equal(takeover.m06Sidechat,"accepted");
  const recovered=await d.recoverQueued();
  assert.equal(recovered.routed.length,1);
  assert.equal(recovered.routed[0].route.taskId,out.dispatched[0].id);
  assert.equal(recovered.routed[0].route.authorizationId,"auth-05-default");
  assert.equal(d.pendingQueue().length,0);
});
