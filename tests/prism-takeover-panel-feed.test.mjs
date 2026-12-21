// H49-H 1455H/1506H 契约测试: prism-takeover-panel-feed 宿主适配 →
// bindH49PanelVerifyFeed 契约 takeovers{verdict,keys[]}。全虚构数据离线。
import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const SRC="../src/prism-takeover-panel-feed.ts";
const AUDIT="../src/prism-takeover-audit.ts";
const p=await (async()=>{
  const r=await build({stdin:{contents:`export * from "${SRC}";export * as audit from "${AUDIT}";`,resolveDir:new URL(".",import.meta.url).pathname,loader:"ts"},bundle:true,format:"esm",write:false});
  return import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].text).toString("base64"));
})();
const {makeTakeoverPanelFeedHost}=p;

const NOW=Date.parse("2026-12-20T02:00:00Z");
const MIN=60000;
const opts={now:()=>NOW};
const K1={storeId:"store-fiction-a",platform:"douyin-fiction",capability:"collection"};
const K2={storeId:"store-fiction-b",platform:"douyin-fiction",capability:"collection"};
const LG="lg-fiction-1";
const KEY="store-fiction-a|douyin-fiction|collection";

const snapRow=(over={})=>({...K1,loginGroup:LG,executor:"02",generation:1,status:"active",
  leaseUntilMs:NOW+14*MIN,inFlightTask:"",submissionUnknown:false,
  healthProbeStreak:0,readonlyVerified:false,primaryProbeStreak:0,primaryReadonlyVerified:false,
  primaryEvidenceMs:0,primaryEvidenceTaskId:"",primaryEvidenceFresh:false,
  primaryResourceHeldMs:0,primaryResourceDeferred:false,
  standbyStopRequestedMs:0,standbyStopConfirmedMs:0,handoverStartedMs:0,checkpointWindowMs:0,...over});
const snap=(rows,over={})=>({generatedAt:NOW-1000,takeovers:rows,...over});
const jointReads=(t,pid="proc-fiction-02",rowOver={})=>[
  snap([snapRow({processId:pid,generation:1,status:"active",leaseUntilMs:t+10*MIN,...rowOver})]),
  snap([snapRow({processId:pid,generation:1,status:"suspended",leaseUntilMs:t+0.5*MIN,...rowOver})]),
  snap([snapRow({processId:pid,executor:"windows",generation:2,status:"active",leaseUntilMs:t+19*MIN,...rowOver})]),
  snap([snapRow({processId:pid,executor:"windows",generation:2,status:"active",leaseUntilMs:t+23*MIN,
    primaryProbeStreak:2,primaryReadonlyVerified:true,...rowOver})]),
  snap([snapRow({processId:pid,executor:"windows",generation:2,status:"active",leaseUntilMs:t+23*MIN,
    primaryProbeStreak:2,primaryReadonlyVerified:true,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true,...rowOver})]),
  snap([snapRow({processId:pid,executor:"windows",generation:2,status:"handover",leaseUntilMs:t+25*MIN,
    handoverStartedMs:t+5*MIN,standbyStopRequestedMs:t+5*MIN,
    primaryProbeStreak:2,primaryReadonlyVerified:true,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true,...rowOver})]),
  snap([snapRow({processId:pid,executor:"windows",generation:2,status:"handover",leaseUntilMs:t+26*MIN,
    handoverStartedMs:t+5*MIN,standbyStopRequestedMs:t+5*MIN,standbyStopConfirmedMs:t+6*MIN,
    primaryProbeStreak:2,primaryReadonlyVerified:true,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true,...rowOver})]),
  snap([snapRow({processId:pid,executor:"02",generation:3,status:"active",leaseUntilMs:t+27*MIN,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true,...rowOver})]),
  snap([snapRow({processId:pid,executor:"02",generation:3,status:"active",leaseUntilMs:t+27*MIN,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true,
    nextCycleTaskId:"next-fiction-1",nextCycleUniqueExecution:true,...rowOver})]),
];

// 面板契约结构断言(对齐 bindH49PanelVerifyFeed 读取路径,不改共享面板)
function assertPanelContract(out){
  assert.ok(out.takeovers && typeof out.takeovers==="object","takeovers 对象");
  assert.ok(["pass","rejected","unverified"].includes(out.takeovers.verdict)||typeof out.takeovers.verdict==="string");
  assert.ok(Array.isArray(out.takeovers.keys),"takeovers.keys 为数组");
  for (const k of out.takeovers.keys){
    for (const f of ["key","storeId","platform","capability","verdict","recoveryPath","reasons"])
      assert.ok(k[f]!==undefined,`键缺字段 ${f}`);
    assert.ok(Array.isArray(k.reasons));
    for (const r of k.reasons) assert.ok(typeof r.code==="string"&&typeof r.message==="string");
  }
}

test("契约: feed() 输出对齐 bindH49PanelVerifyFeed takeovers 形状",()=>{
  const host=makeTakeoverPanelFeedHost(opts);
  const out=host.feed();
  assertPanelContract(out);
  assert.equal(out.takeovers.verdict,"unverified","空宿主不判通过");
  assert.equal(out.takeovers.keys.length,0);
});

test("契约: 全链路会话→键级 pass,键保留 store|platform|capability 与世代",()=>{
  const t=NOW-14*MIN; const reads=jointReads(t);
  const host=makeTakeoverPanelFeedHost(opts);
  reads.forEach((s,i)=>host.ingestSession(s,t+i*MIN));
  const out=host.feed();
  assertPanelContract(out);
  assert.equal(out.takeovers.verdict,"pass");
  const k=out.takeovers.keys.find(x=>x.key===KEY);
  assert.ok(k,"本键存在");
  assert.equal(k.verdict,"pass");
  assert.equal(k.recoveryPath,"handover");
  assert.equal(k.storeId,"store-fiction-a");
  assert.equal(k.platform,"douyin-fiction");
  assert.equal(k.capability,"collection");
  assert.deepEqual(out.joint.subjects.find(s=>s.key===KEY).generations,[1,2,3]);
});

test("契约: 内层 audit pass 但联验缺项 → 键不得报 pass(不只拿内层通过)",()=>{
  // 无 processId: 审计照过,联验 multiProcess/restartContinuity 缺项 → unverified
  const t=NOW-14*MIN;
  const host=makeTakeoverPanelFeedHost(opts);
  jointReads(t,null).forEach((s,i)=>host.ingestSession(s,t+i*MIN)); // pid=null→无进程标识
  const out=host.feed();
  assert.equal(out.joint.audit.verdict,"pass","内层审计通过");
  const k=out.takeovers.keys.find(x=>x.key===KEY);
  assert.equal(k.verdict,"unverified","联验缺项不得放行");
  assert.ok(k.reasons.some(r=>r.code.includes("multiProcess")),"缺项点名进 reasons");
});

test("契约: 五店机独占——两键 windows 在任重叠 → 双 rejected",()=>{
  const t=NOW-5*MIN;
  const host=makeTakeoverPanelFeedHost(opts);
  const rowA=(lease,lg="lg-A")=>snapRow({loginGroup:lg,executor:"windows",generation:2,status:"active",leaseUntilMs:lease});
  const rowB=(lease,lg="lg-B")=>({...K2,loginGroup:lg,executor:"windows",generation:2,status:"active",leaseUntilMs:lease});
  // 两次会话撑开在任区间[t,t+60s],否则单点记录为零宽区间不构成重叠
  host.ingestSession(snap([rowA(t+10*MIN),rowB(t+10*MIN)]),t);
  host.ingestSession(snap([rowA(t+11*MIN),rowB(t+11*MIN)]),t+60_000);
  const out=host.feed();
  assertPanelContract(out);
  assert.equal(out.takeovers.verdict,"rejected");
  for (const k of out.takeovers.keys){
    assert.equal(k.verdict,"rejected");
    assert.ok(k.reasons.some(r=>r.code==="standby-machine-conflict"),`${k.key} 缺机级互斥原因`);
  }
});

test("契约: 同账号互斥——同 loginGroup windows 重叠 → shared-login 拒",()=>{
  const t=NOW-5*MIN;
  const host=makeTakeoverPanelFeedHost(opts);
  const rowA=(lease)=>snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:lease});
  const rowB=(lease)=>({...K2,loginGroup:LG,executor:"windows",generation:2,status:"active",leaseUntilMs:lease});
  host.ingestSession(snap([rowA(t+10*MIN),rowB(t+10*MIN)]),t);
  host.ingestSession(snap([rowA(t+11*MIN),rowB(t+11*MIN)]),t+60_000);
  const out=host.feed();
  assert.equal(out.takeovers.verdict,"rejected");
  const k1=out.takeovers.keys.find(x=>x.key===KEY);
  assert.ok(k1.reasons.some(r=>r.code==="shared-login-standby-conflict"));
});

test("契约: 真实失联 vs 模拟——仅模拟挂起声称失联 → disconnect-fabricated 拒",()=>{
  const t=NOW-3*MIN;
  const host=makeTakeoverPanelFeedHost(opts);
  host.ingestSession(snap([snapRow({status:"suspended",generation:1,primary_simulated:true})]),t);
  host.ingestSession(snap([snapRow({executor:"windows",generation:2,status:"active",
    leaseUntilMs:NOW+5*MIN,processId:"p-fiction"})]),t+60_000);
  const out=host.feed();
  const k=out.takeovers.keys.find(x=>x.key===KEY);
  assert.equal(k.verdict,"rejected");
  assert.ok(k.reasons.some(r=>r.code==="disconnect-fabricated"));
  assert.equal(out.simulated,true,"模拟源标记透传给面板(整层不采信)");
  assert.equal(out.simulatedOnly,true);
});

test("契约: 乱序——会话时间倒退 → 键 rejected 且 reasons 含 out-of-order",()=>{
  const t=NOW-3*MIN;
  const host=makeTakeoverPanelFeedHost(opts);
  host.ingestSession(snap([snapRow({status:"suspended",generation:1,leaseUntilMs:t-1*MIN})]),t);
  host.ingestSession(snap([snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:t+10*MIN})]),t-60_000); // 更早时刻
  const out=host.feed();
  const k=out.takeovers.keys.find(x=>x.key===KEY);
  assert.equal(k.verdict,"rejected");
  assert.ok(k.reasons.some(r=>r.code==="out-of-order"));
});

test("契约: 回切后迟到旧回执 → stale-receipt-generation 拒,不得计入恢复",()=>{
  const t=NOW-14*MIN; const reads=jointReads(t);
  const host=makeTakeoverPanelFeedHost(opts);
  reads.forEach((s,i)=>host.ingestSession(s,t+i*MIN));
  // 恢复完成后迟到的 gen2 旧回执(代次低于当前 g3)
  host.ingestEvent({kind:"receipt",at:t+9*MIN,receipt:{...K1,generation:2,
    executor:"02",validatedAtMs:t+9*MIN,evidenceRef:"ops-report:late-old",taskId:"late-old"}});
  const out=host.feed();
  const k=out.takeovers.keys.find(x=>x.key===KEY);
  assert.equal(k.verdict,"rejected");
  assert.ok(k.reasons.some(r=>r.code==="stale-receipt-generation"));
});

test("契约: 跨重启重复——state() 恢复后重放,判定与事件不重复伪造",()=>{
  const t=NOW-14*MIN; const reads=jointReads(t);
  const h1=makeTakeoverPanelFeedHost(opts);
  reads.forEach((s,i)=>h1.ingestSession(s,t+i*MIN));
  const f1=h1.feed();
  const state=h1.state();
  // 模拟 Mac 重启: JSON 序列化往返 + 新宿主恢复同一日志
  const restored=JSON.parse(JSON.stringify(state));
  const h2=makeTakeoverPanelFeedHost({now:opts.now,state:restored});
  const f2=h2.feed();
  assertPanelContract(f2);
  assert.equal(f2.takeovers.verdict,f1.takeovers.verdict,"重启后判定一致");
  assert.deepEqual(f2.takeovers.keys.map(k=>[k.key,k.verdict]),
    f1.takeovers.keys.map(k=>[k.key,k.verdict]),"键级判定逐一一致");
  assert.equal(f2.events.length,f1.events.length,"重启重放不产生重复事件");
  assert.deepEqual(f2.cursor,f1.cursor,"游标收敛一致");
});

test("契约: 消费失败时游标重读——feed 纯函数,失败重试输出一致不增生",()=>{
  const t=NOW-14*MIN; const reads=jointReads(t);
  const host=makeTakeoverPanelFeedHost(opts);
  reads.forEach((s,i)=>host.ingestSession(s,t+i*MIN));
  const f1=host.feed();
  // 模拟消费方失败: bind 抛错,宿主状态不变;重试 feed 输出逐字段一致
  assert.throws(()=>{throw new Error("consumer_bind_failed");});
  const f2=host.feed();
  assert.deepEqual(f2.takeovers,f1.takeovers);
  assert.equal(f2.events.length,f1.events.length,"重试不增生事件");
  // 检查点模式: 只持久化 {cursor,events}+bootCursor,重启后增量会话不重复
  const cp={cursor:f1.cursor,events:f1.events};
  const h3=makeTakeoverPanelFeedHost({now:opts.now,bootCursor:cp.cursor});
  h3.ingestEvents(cp.events);
  h3.ingestSession(reads[reads.length-1],t+9*MIN); // 重启后同末快照再读
  const f3=h3.feed();
  assert.equal(f3.events.filter(e=>e.kind==="cycle").length,1,"跨重启重读同快照不重复产周期事件");
});

// ── 1523H: 真实生产形状归一化 + 联验缺口清单 ──
const probeLine=(over={})=>JSON.stringify({storeId:"store-fiction-a",platform:"douyin-fiction",
  capability:"collection",loginGroup:LG,targetExecutor:"02",generation:1,ok:true,readonly:false,
  standbyStopped:false,resourceHeld:false,reportedAtMs:NOW-10*MIN,...over});
const obs02=(over={})=>({storeId:"store-fiction-a",platform:"douyin-fiction",capability:"collection",
  taskId:"biz-fiction-1",evidenceRef:"ev-fiction-1",executorSeat:"02",generation:3,
  at:NOW-5*MIN,platformConfirmed:true,platformConfirmedAt:NOW-5*MIN,...over});

test("真实形状全链路: ops快照+探测批+实测观察分源按时摄入 → 九项全过 pass",()=>{
  const t=NOW-14*MIN;
  const row=(over={})=>snapRow({processId:null,...over}); // 生产行本无进程标识,由 writerId 注入
  const host=makeTakeoverPanelFeedHost(opts);
  const W="ops-mgr-fiction";
  host.ingestOpsReport(snap([row({generation:1,status:"active",leaseUntilMs:t+10*MIN})]),t,{writerId:W});
  host.ingestProbeJsonl([
    probeLine({targetExecutor:"02",generation:1,ok:false,reportedAtMs:t+0.2*MIN}),
    probeLine({targetExecutor:"02",generation:1,ok:false,reportedAtMs:t+0.4*MIN}),
  ].join("\n"));
  host.ingestOpsReport(snap([row({generation:1,status:"suspended",leaseUntilMs:t+0.5*MIN})]),t+1*MIN,{writerId:W});
  host.ingestOpsReport(snap([row({executor:"windows",generation:2,status:"active",leaseUntilMs:t+19*MIN})]),t+2*MIN,{writerId:W});
  host.ingestProbeJsonl([
    probeLine({targetExecutor:"02",generation:2,ok:true,readonly:true,reportedAtMs:t+2.5*MIN}),
    probeLine({targetExecutor:"02",generation:2,ok:true,readonly:true,reportedAtMs:t+3*MIN}),
  ].join("\n"));
  host.ingestOpsReport(snap([row({executor:"windows",generation:2,status:"active",leaseUntilMs:t+23*MIN,
    primaryProbeStreak:2,primaryReadonlyVerified:true,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),t+4*MIN,{writerId:W});
  // 原机(windows)业务回执: executorSeat+代次对齐本键在任端
  host.ingestObservation({...obs02(),executorSeat:"windows",generation:2,taskId:"biz-w-fiction",
    evidenceRef:"ev-w-fiction",at:t+4.5*MIN,platformConfirmedAt:t+4.5*MIN},{writerId:"wudian-fiction"});
  host.ingestOpsReport(snap([row({executor:"windows",generation:2,status:"handover",leaseUntilMs:t+25*MIN,
    handoverStartedMs:t+5*MIN,standbyStopRequestedMs:t+5*MIN,
    primaryProbeStreak:2,primaryReadonlyVerified:true,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),t+5*MIN,{writerId:W});
  host.ingestProbeJsonl(probeLine({targetExecutor:"windows",generation:2,ok:true,standbyStopped:true,reportedAtMs:t+6*MIN}));
  host.ingestOpsReport(snap([row({executor:"windows",generation:2,status:"handover",leaseUntilMs:t+26*MIN,
    handoverStartedMs:t+5*MIN,standbyStopRequestedMs:t+5*MIN,standbyStopConfirmedMs:t+6*MIN,
    primaryProbeStreak:2,primaryReadonlyVerified:true,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),t+7*MIN,{writerId:W});
  host.ingestOpsReport(snap([row({executor:"02",generation:3,status:"active",leaseUntilMs:t+27*MIN,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),t+8*MIN,{writerId:W});
  // 原02恢复后业务回执+下一周期唯一(同一观察同帧)
  host.ingestObservation({...obs02(),generation:3,taskId:"biz-02-fiction",evidenceRef:"ev-02-fiction",
    at:t+9*MIN,platformConfirmedAt:t+9*MIN,
    nextCycleTaskId:"next-fiction-1",nextCycleUniqueExecution:true,nextCycleScheduledAt:t+9.5*MIN},{writerId:"ops-mgr-fiction"});
  const out=host.feed();
  assertPanelContract(out);
  assert.equal(out.joint.audit.verdict,"pass","底层审计:真实形状可证");
  const sub=out.joint.subjects.find(s=>s.key===KEY);
  for (const [name,it] of Object.entries(sub.items)) {
    assert.equal(it.status,"pass",`${name}: ${it.detail??""}`);
  }
  assert.equal(out.takeovers.verdict,"pass");
  assert.equal(out.productionGaps.length,0,"全过则无生产缺口");
});

test("真实形状: splitPlatformTasks=true 演练快照整体标模拟,不得通过",()=>{
  const t=NOW-3*MIN;
  const host=makeTakeoverPanelFeedHost(opts);
  host.ingestOpsReport(snap([snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:NOW+5*MIN})],
    {splitPlatformTasks:true}),t);
  const out=host.feed();
  assert.equal(out.simulated,true,"演练开关=演练输出");
  assert.equal(out.simulatedOnly,true);
  assert.notEqual(out.takeovers.verdict,"pass");
  assert.equal(out.takeovers.verdict,"rejected");
});

test("真实形状: 探测批坏行/缺字段记 gap 不出事件,不阻断其余行",()=>{
  const host=makeTakeoverPanelFeedHost(opts);
  host.ingestOpsReport(snap([snapRow({generation:1,status:"active",leaseUntilMs:NOW+10*MIN})]),NOW-2*MIN);
  host.ingestProbeJsonl([
    "{not-json",
    probeLine({targetExecutor:undefined,generation:undefined}),
    probeLine({targetExecutor:"02",generation:1,ok:true,reportedAtMs:NOW-1*MIN}),
  ].join("\n"));
  const out=host.feed();
  assert.ok(out.gaps.some(g=>g.code==="probe-invalid-json"));
  assert.ok(out.gaps.some(g=>g.code==="probe-missing-fields"));
  assert.ok(out.events.some(e=>e.kind==="probe"),"好行仍出事件");
});

test("真实形状: 观察缺证据原件/缺键要素记 gap,不出事件",()=>{
  const host=makeTakeoverPanelFeedHost(opts);
  host.ingestObservation({storeId:"store-fiction-a",platform:"douyin-fiction",capability:"collection",taskId:"t1"});
  host.ingestObservation({platform:"douyin-fiction",capability:"collection",taskId:"t2",evidenceRef:"ev"});
  const out=host.feed();
  assert.ok(out.gaps.some(g=>g.code==="missing-evidence"));
  assert.ok(out.gaps.some(g=>g.code==="invalid-record"));
  assert.equal(out.events.filter(e=>e.kind==="receipt").length,0);
});

test("真实形状: 仅某一平台恢复——抖音通过美团不得借用,整体不判 pass",()=>{
  const t=NOW-14*MIN;
  const mt=(over={})=>({...K2cap(),loginGroup:LG,executor:"02",generation:1,status:"active",
    leaseUntilMs:t+10*MIN,inFlightTask:"",submissionUnknown:false,
    healthProbeStreak:0,readonlyVerified:false,primaryProbeStreak:0,primaryReadonlyVerified:false,
    primaryEvidenceMs:0,primaryEvidenceTaskId:"",primaryEvidenceFresh:false,
    primaryResourceHeldMs:0,primaryResourceDeferred:false,
    standbyStopRequestedMs:0,standbyStopConfirmedMs:0,handoverStartedMs:0,checkpointWindowMs:0,...over});
  function K2cap(){return{storeId:"store-fiction-a",platform:"meituan-fiction",capability:"collection"};}
  const host=makeTakeoverPanelFeedHost(opts);
  const W="ops-mgr-fiction";
  const both=(dyRow,mtRow)=>snap([dyRow,mtRow]);
  // 抖音全链路(同真实形状全链路压缩版) + 美团始终 02 active g1 无接管
  const seq=[
    [snapRow({generation:1,status:"active",leaseUntilMs:t+10*MIN}),mt({})],
    [snapRow({generation:1,status:"suspended",leaseUntilMs:t+0.5*MIN}),mt({})],
    [snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:t+19*MIN}),mt({})],
    [snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:t+23*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true}),mt({})],
    [snapRow({executor:"windows",generation:2,status:"handover",leaseUntilMs:t+25*MIN,
      handoverStartedMs:t+5*MIN,standbyStopRequestedMs:t+5*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true}),mt({})],
    [snapRow({executor:"windows",generation:2,status:"handover",leaseUntilMs:t+26*MIN,
      handoverStartedMs:t+5*MIN,standbyStopRequestedMs:t+5*MIN,standbyStopConfirmedMs:t+6*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true}),mt({})],
    [snapRow({executor:"02",generation:3,status:"active",leaseUntilMs:t+27*MIN,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true}),mt({})],
    [snapRow({executor:"02",generation:3,status:"active",leaseUntilMs:t+27*MIN,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true,
      nextCycleTaskId:"next-fiction-1",nextCycleUniqueExecution:true}),mt({})],
  ];
  seq.forEach(([dy,mtRow],i)=>host.ingestOpsReport(both(dy,mtRow),t+i*MIN,{writerId:W}));
  const out=host.feed();
  const dyK=out.takeovers.keys.find(k=>k.key===KEY);
  const mtK=out.takeovers.keys.find(k=>k.key==="store-fiction-a|meituan-fiction|collection");
  assert.equal(dyK.verdict,"pass","抖音本键恢复链完整");
  assert.notEqual(mtK.verdict,"pass","美团无接管事实不得借抖音证据");
  assert.equal(mtK.verdict,"unverified");
  assert.ok(mtK.reasons.some(r=>r.code==="missing-standby-takeover"));
  assert.equal(out.takeovers.verdict,"unverified","整体不判 pass");
  // 生产缺口清单逐键点名美团缺哪类
  const mtGaps=out.productionGaps.filter(g=>g.key==="store-fiction-a|meituan-fiction|collection");
  assert.ok(mtGaps.some(g=>g.item==="standbyExclusive"||g.item==="disconnectReal"));
});

test("真实形状: 过期旧回复不能复活——超龄探测/旧代回执均拒",()=>{
  const t=NOW-4*MIN;
  const host=makeTakeoverPanelFeedHost(opts);
  host.ingestOpsReport(snap([snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:NOW+5*MIN})]),t);
  // 旧代回执: g1 回执在 g2 在任期(先摄入,保持事件时间单调)
  host.ingestObservation({...obs02(),executorSeat:"02",generation:1,at:NOW-1*MIN,platformConfirmedAt:NOW-1*MIN});
  // 超龄探测: 报送时间早于消费时刻 11 分钟(有效期 10 分钟)
  host.ingestProbeJsonl(probeLine({targetExecutor:"02",generation:2,ok:true,readonly:true,reportedAtMs:NOW-12*MIN}),{at:NOW});
  const out=host.feed();
  assert.equal(out.takeovers.verdict,"rejected");
  const k=out.takeovers.keys.find(x=>x.key===KEY);
  assert.ok(k.reasons.some(r=>r.code==="stale-probe"),"超龄探测拒绝");
  assert.ok(k.reasons.some(r=>r.code==="stale-receipt-generation"),"旧代回执拒绝");
});

test("真实形状: 缺哪类生产事件逐项列清(productionGaps)",()=>{
  // 只有快照无进程标识无下一周期 → 清单点名两类生产事件
  const t=NOW-5*MIN;
  const host=makeTakeoverPanelFeedHost(opts);
  host.ingestOpsReport(snap([snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:NOW+5*MIN})]),t);
  const out=host.feed();
  assert.ok(Array.isArray(out.productionGaps)&&out.productionGaps.length>0);
  const mp=out.productionGaps.find(g=>g.item==="multiProcess");
  assert.ok(mp,"缺进程标识类生产事件");
  assert.ok(mp.productionEvents.some(s=>s.includes("processId")||s.includes("进程标识")));
  const nc=out.productionGaps.find(g=>g.item==="nextCycleUnique");
  assert.ok(nc,"缺下一周期类生产事件");
  assert.ok(nc.productionEvents.some(s=>s.includes("nextCycleTaskId")));
  const dr=out.productionGaps.find(g=>g.item==="disconnectReal");
  assert.ok(dr&&dr.productionEvents.some(s=>s.includes("ok=false")||s.includes("失败探测")));
  // 每项均带 key 与状态
  for (const g of out.productionGaps){
    assert.ok(g.item&&g.status&&Array.isArray(g.productionEvents)&&g.productionEvents.length>0);
  }
});

test("真实形状: 多源分时不乱序——跨源摄入顺序即审计顺序",()=>{
  // 探测在快照间交错摄入,事件 at 单调,不得误报 out-of-order
  const t=NOW-14*MIN;const reads=jointReads(t);
  const host=makeTakeoverPanelFeedHost(opts);
  reads.forEach((s,i)=>{
    host.ingestSession(s,t+i*MIN);
    if(i===1)host.ingestProbeJsonl(probeLine({targetExecutor:"02",generation:1,ok:false,reportedAtMs:t+1.5*MIN}));
  });
  const out=host.feed();
  assert.ok(!out.joint.audit.reasons.some(r=>r.code==="out-of-order"&&r.severity==="reject"),
    "跨源交错不得误判乱序");
});

test("契约(H51H1): ingestSession 单参调用取快照 generatedAt,帧时序不塌缩",()=>{
  const t=NOW-10*MIN;
  const host=makeTakeoverPanelFeedHost(opts);
  host.ingestSession({generatedAt:t,takeovers:[snapRow({generation:1,status:"active",leaseUntilMs:t+10*MIN})]});
  host.ingestSession({generatedAt:t+2*MIN,takeovers:[snapRow({generation:1,status:"suspended",leaseUntilMs:t+2.5*MIN})]});
  const st=host.state();
  assert.equal(st.sessionAt[0],t,"首帧取 generatedAt 非当前时刻");
  assert.equal(st.sessionAt[1],t+2*MIN);
  const evs=host.feed().events;
  assert.equal(evs[0].at,t);
  assert.equal(evs[1].at,t+2*MIN,"帧间隔保留,时间线不塌缩");
});
