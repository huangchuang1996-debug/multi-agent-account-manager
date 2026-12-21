// H49-H 1802H 契约测试: prism-takeover-loader 真实接管事件格式只读装载器。
// 全虚构数据离线。连续时间线六阶段: 02失联→备用独占→执行回执→02恢复→备用停止→下一周期唯一。
import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const p=await (async()=>{
  const r=await build({stdin:{contents:`export * from "../src/prism-takeover-loader.ts";`,resolveDir:new URL(".",import.meta.url).pathname,loader:"ts"},bundle:true,format:"esm",write:false});
  return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].text).toString("base64"));
})();
const {loadTakeoverSnapshots,makeTakeoverVerifyFeedPort,makeTakeoverSnapshotLoader}=p;

const NOW=Date.parse("2026-12-20T03:30:00Z");
const MIN=60000;
const K1={storeId:"store-fiction-a",platform:"douyin-fiction",capability:"collection"};
const LG="lg-fiction-1";
const KEY="store-fiction-a|douyin-fiction|collection";
const opts={now:()=>NOW};

const row=(over={})=>({...K1,loginGroup:LG,executor:"02",generation:1,status:"active",
  leaseUntilMs:NOW+14*MIN,inFlightTask:"",submissionUnknown:false,
  healthProbeStreak:0,readonlyVerified:false,primaryProbeStreak:0,primaryReadonlyVerified:false,
  primaryEvidenceMs:0,primaryEvidenceTaskId:"",primaryEvidenceFresh:false,
  primaryResourceHeldMs:0,primaryResourceDeferred:false,
  standbyStopRequestedMs:0,standbyStopConfirmedMs:0,handoverStartedMs:0,checkpointWindowMs:0,...over});
const snap=(rows,over={})=>({generatedAt:NOW-1000,takeovers:rows,...over});
const probe=(over={})=>({...K1,loginGroup:LG,targetExecutor:"02",generation:1,ok:true,readonly:false,
  standbyStopped:false,resourceHeld:false,reportedAtMs:NOW-10*MIN,...over});
const obs=(over={})=>({...K1,taskId:"biz-fiction-1",evidenceRef:"ev-fiction-1",executorSeat:"windows",
  generation:2,at:NOW-8*MIN,platformConfirmed:true,platformConfirmedAt:NOW-8*MIN,...over});

// 规范连续时间线快照序列(8帧,帧间隔1分钟,远小于15min心跳宽度)
function tlSnaps(t){
  return [
    {snapshot:snap([row({generation:1,status:"active",leaseUntilMs:t+10*MIN})]),at:t},
    {snapshot:snap([row({generation:1,status:"suspended",leaseUntilMs:t+0.5*MIN})]),at:t+1*MIN},
    {snapshot:snap([row({executor:"windows",generation:2,status:"active",leaseUntilMs:t+19*MIN})]),at:t+2*MIN},
    {snapshot:snap([row({executor:"windows",generation:2,status:"active",leaseUntilMs:t+23*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),at:t+3*MIN},
    {snapshot:snap([row({executor:"windows",generation:2,status:"handover",leaseUntilMs:t+25*MIN,
      handoverStartedMs:t+4*MIN,standbyStopRequestedMs:t+4*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),at:t+4*MIN},
    {snapshot:snap([row({executor:"windows",generation:2,status:"handover",leaseUntilMs:t+26*MIN,
      handoverStartedMs:t+4*MIN,standbyStopRequestedMs:t+4*MIN,standbyStopConfirmedMs:t+5*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),at:t+5*MIN},
    {snapshot:snap([row({executor:"02",generation:3,status:"active",leaseUntilMs:t+27*MIN,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),at:t+6*MIN},
    {snapshot:snap([row({executor:"02",generation:3,status:"active",leaseUntilMs:t+27*MIN,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true,
      nextCycleTaskId:"next-fiction-1",nextCycleUniqueExecution:true})]),at:t+7*MIN},
  ];
}
// 完整装载: 快照+02恢复探测+备用业务回执,交错按时间序
function fullInput(t){
  return {
    snapshots:tlSnaps(t),
    probes:[
      probe({targetExecutor:"02",generation:1,ok:false,reportedAtMs:t+0.5*MIN}),
      probe({targetExecutor:"02",generation:2,ok:true,readonly:true,reportedAtMs:t+2.5*MIN}),
      probe({targetExecutor:"02",generation:2,ok:true,readonly:true,reportedAtMs:t+3.2*MIN}),
    ],
    observations:[
      obs({executorSeat:"windows",generation:2,taskId:"biz-w-fiction",evidenceRef:"ev-w-fiction",
        at:t+2.8*MIN,platformConfirmedAt:t+2.8*MIN}),
    ],
  };
}

test("装载: 真实三源混装连续时间线 → pass,六阶段时刻齐全且递增",()=>{
  const t=NOW-14*MIN;
  const out=loadTakeoverSnapshots(fullInput(t),{...opts,writerId:"ops-fiction"});
  assert.equal(out.verdict,"pass",(out.reasons||[]).map(r=>r.code).join(","));
  const tl=out.timelines.find(x=>x.key===KEY);
  assert.ok(tl,"时间线存在");
  assert.equal(tl.continuous,true);
  for (const stage of ["disconnect","standbyExclusive","executionReceipt","primaryRecovery","standbyStop","nextCycle"]){
    assert.ok(tl.stages[stage]!==undefined,`缺阶段 ${stage}`);
  }
  // 规范偏序: 失联→接管;接管→回执/恢复(并行);恢复→停备;停备→交还;交还→下一周期
  const pairs=[["disconnect","standbyExclusive"],["standbyExclusive","executionReceipt"],
    ["standbyExclusive","primaryRecovery"],["primaryRecovery","standbyStop"],
    ["standbyStop","recoveryComplete"],["recoveryComplete","nextCycle"]];
  for (const [before,after] of pairs){
    assert.ok(tl.stages[after]>=tl.stages[before],`${after} 不得早于 ${before}`);
  }
  // 输出可直接喂联验/宿主
  assert.ok(Array.isArray(out.events)&&out.events.length>0);
  assert.ok(Array.isArray(out.sessions)&&out.sessions.length===8);
  assert.ok(out.joint&&out.joint.verdict,"内嵌联验报告");
});

test("装载: W04 风格 {events:[{kind,at,record}]} 兼容装载",()=>{
  const t=NOW-14*MIN;
  const snaps=tlSnaps(t);
  const events=[];
  snaps.forEach((s)=>{
    s.snapshot.takeovers.forEach((r)=>events.push({kind:"record",at:s.at,record:r}));
  });
  // 补必要非记录事件
  events.push({kind:"probe",at:t+2.5*MIN,probe:probe({targetExecutor:"02",generation:2,ok:true,readonly:true,reportedAtMs:t+2.5*MIN})});
  events.push({kind:"probe",at:t+3.2*MIN,probe:probe({targetExecutor:"02",generation:2,ok:true,readonly:true,reportedAtMs:t+3.2*MIN})});
  events.push({kind:"receipt",at:t+2.8*MIN,receipt:{...K1,executor:"windows",generation:2,taskId:"biz-w-fiction",
    evidenceRef:"ev-w-fiction",validatedAtMs:t+2.8*MIN}});
  events.sort((a,b)=>a.at-b.at);
  const out=loadTakeoverSnapshots({events},opts);
  assert.notEqual(out.verdict,"rejected",(out.reasons||[]).map(r=>r.code).join(","));
  const tl=out.timelines.find(x=>x.key===KEY);
  assert.ok(tl&&tl.stages.disconnect!==undefined);
});

test("拒: 心跳证据缺口——关键窗口相邻证据间隔超租约宽度",()=>{
  const t=NOW-40*MIN;
  const input=fullInput(t);
  // 在 standby 接管(t+2)与下一帧(t+3)之间挖洞: 删除 t+3..t+5 帧,直接跳到 t+20 之后
  input.snapshots=[
    input.snapshots[0],input.snapshots[1],input.snapshots[2],
    // 空洞: t+3 到 t+19 无任何证据(17分钟>15分钟租约)
    {snapshot:snap([row({executor:"windows",generation:2,status:"active",leaseUntilMs:t+35*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true,
      primaryEvidenceMs:t+20*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),at:t+20*MIN},
    ...input.snapshots.slice(4).map((s,i)=>({snapshot:s.snapshot,at:t+(21+i)*MIN})),
  ];
  input.probes=input.probes.filter(x=>x.reportedAtMs<t+3*MIN);
  input.observations=[];
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.equal(out.verdict,"rejected");
  assert.ok(out.reasons.some(r=>r.code==="heartbeat-evidence-gap"),JSON.stringify(out.reasons.map(r=>r.code)));
});

test("拒: 错误代次——探测代次与在任代次不符",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  input.probes.push(probe({targetExecutor:"02",generation:1,ok:true,readonly:true,reportedAtMs:t+3.5*MIN}));
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.equal(out.verdict,"rejected");
  assert.ok(out.reasons.some(r=>r.code==="probe-generation-stale"||r.code==="generation-regress"
    ||r.code==="stale-receipt-generation"),JSON.stringify(out.reasons.map(r=>r.code)));
});

test("拒: 混合门店——单批混入两家店事件",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  input.probes.push(probe({storeId:"store-fiction-b",targetExecutor:"02",generation:1,ok:false,reportedAtMs:t+0.6*MIN}));
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.equal(out.verdict,"rejected");
  assert.ok(out.reasons.some(r=>r.code==="mixed-stores"));
});
test("装载: 混合门店在 allowMultiStore 下分组独立验证",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction",allowMultiStore:true});
  assert.equal(out.verdict,"pass",(out.reasons||[]).map(r=>r.code).join(","));
});

test("拒: 混合模拟——部分事件模拟部分真实",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  input.observations.push(obs({executorSeat:"02",generation:3,taskId:"biz-sim",evidenceRef:"ev-sim",
    at:t+6.5*MIN,platformConfirmedAt:t+6.5*MIN,simulated:true}));
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.equal(out.verdict,"rejected");
  assert.ok(out.reasons.some(r=>r.code==="mixed-simulation"),JSON.stringify(out.reasons.map(r=>r.code)));
});
test("不采信: 整批模拟→标记+不判通过(不算混合)",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  input.snapshots=input.snapshots.map(s=>({...s,snapshot:{...s.snapshot,simulatedOnly:true}}));
  input.probes=input.probes.map(x=>({...x,simulated:true}));
  input.observations=input.observations.map(x=>({...x,simulated:true}));
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.equal(out.simulated,true);
  assert.notEqual(out.verdict,"pass");
  assert.ok(!out.reasons.some(r=>r.code==="mixed-simulation"),"整批模拟非混合");
});

test("拒: 乱序——输入事件 at 与数组顺序不一致",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  input.snapshots=[input.snapshots[0],input.snapshots[2],input.snapshots[1],...input.snapshots.slice(3)];
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.equal(out.verdict,"rejected");
  assert.ok(out.reasons.some(r=>r.code==="input-disorder"||r.code==="out-of-order"||r.code==="timeline-disorder"),
    JSON.stringify(out.reasons.map(r=>r.code)));
});

test("未核: 缺阶段——无下一周期证据不判通过且列缺项",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  input.snapshots=input.snapshots.slice(0,7); // 去掉带 nextCycle 的末帧
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.notEqual(out.verdict,"pass");
  assert.notEqual(out.verdict,"rejected","缺证据是未核非拒绝");
  const tl=out.timelines.find(x=>x.key===KEY);
  assert.ok(tl.missing.includes("nextCycle"),JSON.stringify(tl.missing));
});

test("拒: 时间线次序倒错——备用停止确认早于02恢复证据",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  // 02 ok 探测推后到停备确认之后;停备确认(t+2.6)早于帧3恢复证据(t+3) → 倒错
  input.probes[1]=probe({targetExecutor:"02",generation:2,ok:true,readonly:true,reportedAtMs:t+4.5*MIN});
  input.probes[2]=probe({targetExecutor:"02",generation:2,ok:true,readonly:true,reportedAtMs:t+4.6*MIN});
  input.snapshots[3]={snapshot:snap([row({executor:"windows",generation:2,status:"handover",leaseUntilMs:t+23*MIN,
    handoverStartedMs:t+2.5*MIN,standbyStopRequestedMs:t+2.5*MIN,standbyStopConfirmedMs:t+2.6*MIN,
    primaryProbeStreak:2,primaryReadonlyVerified:true,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),at:t+3*MIN};
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.equal(out.verdict,"rejected");
  assert.ok(out.reasons.some(r=>r.code==="timeline-disorder"||r.code==="standby-stop-order"),
    JSON.stringify(out.reasons.map(r=>r.code)));
});

// ── H51H1: 实证一致性 + 面板可绑定调用 ──
test("实证: 跨源账号不一致——回执 loginGroup 与记录不符即拒",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  input.observations=[obs({executorSeat:"windows",generation:2,taskId:"biz-w-fiction",evidenceRef:"ev-w-fiction",
    at:t+2.8*MIN,platformConfirmedAt:t+2.8*MIN,loginGroup:"lg-fiction-other"})];
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.equal(out.verdict,"rejected");
  assert.ok(out.reasons.some(r=>r.code==="evidence-account-mismatch"),JSON.stringify(out.reasons.map(r=>r.code)));
});
test("实证: 同键同代同 taskId 两个不同证据原件 → 重复执行拒",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  input.observations.push(obs({executorSeat:"windows",generation:2,taskId:"biz-w-fiction",
    evidenceRef:"ev-w-fiction-DUP",at:t+2.9*MIN,platformConfirmedAt:t+2.9*MIN}));
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.equal(out.verdict,"rejected");
  assert.ok(out.reasons.some(r=>r.code==="duplicate-execution"),JSON.stringify(out.reasons.map(r=>r.code)));
});
test("实证: 同 taskId 同证据原件重读幂等,不算重复执行",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  input.observations.push(obs({executorSeat:"windows",generation:2,taskId:"biz-w-fiction",
    evidenceRef:"ev-w-fiction",at:t+2.9*MIN,platformConfirmedAt:t+2.9*MIN}));
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.ok(!out.reasons.some(r=>r.code==="duplicate-execution"),"同件重读幂等");
});
test("实证: 同键同代两个不同 nextCycleTaskId → 下一周期冲突拒",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  input.observations.push(obs({executorSeat:"02",generation:3,taskId:"biz-02-fiction",evidenceRef:"ev-02-fiction",
    at:t+6.5*MIN,platformConfirmedAt:t+6.5*MIN,
    nextCycleTaskId:"next-fiction-CONFLICT",nextCycleUniqueExecution:true,nextCycleScheduledAt:t+7*MIN}));
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.equal(out.verdict,"rejected");
  assert.ok(out.reasons.some(r=>r.code==="next-cycle-conflict"||r.code==="next-cycle-not-unique"),
    JSON.stringify(out.reasons.map(r=>r.code)));
});
test("实证: 旧代次回执不进执行回执实证(stale 不计 executionReceipt)",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  // 把备用期业务回执换成 g1 旧代回执——executionReceipt 实证缺失
  input.observations=[obs({executorSeat:"windows",generation:1,taskId:"biz-w-fiction",evidenceRef:"ev-w-fiction",
    at:t+2.8*MIN,platformConfirmedAt:t+2.8*MIN})];
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  assert.notEqual(out.verdict,"pass");
  const tl=out.timelines.find(x=>x.key===KEY);
  assert.ok(tl.stages.executionReceipt===undefined||tl.missing.includes("executionReceipt"),
    "旧代回执不算实证 "+JSON.stringify(tl.stages));
});
test("实证: 虚构记录不进实证——整批模拟时间线不得判连续",()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  input.snapshots=input.snapshots.map(s=>({...s,snapshot:{...s.snapshot,simulatedOnly:true}}));
  input.probes=input.probes.map(x=>({...x,simulated:true}));
  input.observations=input.observations.map(x=>({...x,simulated:true}));
  const out=loadTakeoverSnapshots(input,{...opts,writerId:"ops-fiction"});
  const tl=out.timelines.find(x=>x.key===KEY);
  assert.ok(!tl||tl.continuous!==true,"虚构记录不构成连续时间线");
});

// ── H51H1: 面板可绑定 loadTakeoverSnapshots 调用 ──
test("绑定: makeTakeoverVerifyFeedPort 符合 verifyFeedPorts.takeovers 签名",async()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  const port=makeTakeoverVerifyFeedPort(async()=>input,{...opts,writerId:"ops-fiction",source:"h51-fiction"});
  assert.equal(typeof port,"function");
  const feed=await port();
  assert.ok(feed.takeovers&&Array.isArray(feed.takeovers.keys),"面板契约 takeovers.keys");
  assert.equal(feed.takeovers.verdict,"pass",(feed.loader?.reasons??[]).map(r=>r.code).join(","));
  const k=feed.takeovers.keys.find(x=>x.key===KEY);
  assert.equal(k.verdict,"pass");
  assert.ok(feed.loader&&feed.loader.verdict==="pass","loader 报告随附");
});
test("绑定: 实证拒绝时面板键不得报 pass,拒绝码上浮键 reasons",async()=>{
  const t=NOW-14*MIN;
  const input=fullInput(t);
  input.observations.push(obs({executorSeat:"windows",generation:2,taskId:"biz-w-fiction",
    evidenceRef:"ev-w-fiction-DUP",at:t+2.9*MIN,platformConfirmedAt:t+2.9*MIN}));
  const port=makeTakeoverVerifyFeedPort(async()=>input,{...opts,writerId:"ops-fiction"});
  const feed=await port();
  assert.notEqual(feed.takeovers.verdict,"pass");
  const k=feed.takeovers.keys.find(x=>x.key===KEY);
  assert.notEqual(k.verdict,"pass");
  assert.ok(k.reasons.some(r=>r.code==="duplicate-execution"),JSON.stringify(k.reasons.map(r=>r.code)));
});
test("绑定: 收集器缺数据源抛错诚实阻断(不虚构)",async()=>{
  const port=makeTakeoverVerifyFeedPort(async()=>{throw new Error("no-source-fiction");},opts);
  await assert.rejects(()=>port(),/no-source-fiction/);
});
test("绑定: makeTakeoverSnapshotLoader 符合主线 () => Promise<unknown[]> 签名",async()=>{
  const t=NOW-14*MIN;
  const frames=tlSnaps(t);
  const loader=makeTakeoverSnapshotLoader(async()=>({snapshots:frames}),{...opts,writerId:"ops-fiction"});
  const arr=await loader();
  assert.ok(Array.isArray(arr)&&arr.length===8,"返回快照数组逐帧");
  // 注入 writerId 的行可供 multiProcess 验证
  const first=arr[0];
  assert.ok(first.takeovers[0].processId==="ops-fiction","writerId 已注入");
});
test("绑定: 快照装载器对乱序帧抛错(不静默重排)",async()=>{
  const t=NOW-14*MIN;
  const frames=tlSnaps(t);
  [frames[1],frames[2]]=[frames[2],frames[1]];
  const loader=makeTakeoverSnapshotLoader(async()=>({snapshots:frames}),opts);
  await assert.rejects(()=>loader(),/乱序|disorder/);
});

test("绑定: 快照数组经 generatedAt 进宿主 ingestSession 单参调用,帧时序不塌缩",async()=>{
  const t=NOW-14*MIN;
  const frames=tlSnaps(t).map((f,i)=>({...f.snapshot,generatedAt:f.at}));
  // 模拟主线 verify-host 消费方式: for (const snap of arr) host.ingestSession(snap)
  const loader=makeTakeoverSnapshotLoader(async()=>({snapshots:frames}),{...opts,writerId:"ops-fiction"});
  const arr=await loader();
  assert.equal(arr.length,8);
  // 装载器输出快照保留 generatedAt,宿主单参 ingest 可读回帧时刻(接入说明见交付)
  assert.ok(typeof arr[0].generatedAt==="number"&&arr[0].generatedAt===t);
  assert.ok(arr[7].generatedAt-arr[0].generatedAt===7*MIN,"帧间隔保留");
});
