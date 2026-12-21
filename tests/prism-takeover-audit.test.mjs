// H49-H 1328H.02 接管恢复独立验收测试：全部本地虚构数据，不连设备、不外发。
// 验收项: 按门店平台能力单一执行、代次、主端恢复、备用停止、下一周期唯一执行。
// 反例: 模拟证据/乱序/缺失/双持/过期/同店跨渠道/旧回执 一律不得判业务通过。
import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-takeover-audit";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const {auditTakeoverEvents,auditTakeoverReadView,makeTakeoverAuditReadInvoke,formatTakeoverAuditReasons,projectTakeoverEvents,auditTakeoverJoint}=p;

const NOW=Date.parse("2026-12-20T02:00:00Z");
const MIN=60000;
const K1={storeId:"store-fiction-a",platform:"douyin-fiction",capability:"collection"};
const K2={storeId:"store-fiction-a",platform:"meituan-fiction",capability:"collection"};
const LG="lg-fiction-1";
const opts={now:()=>NOW};

// ── 虚构事件构造器(形状对齐 ops_schedule TakeoverRecord/ProbeReportLine 与渠道回执) ──
const rec=(at,over={})=>({kind:"record",at,source:"ops_report.takeovers",record:{
  ...K1,loginGroup:LG,executor:"02",generation:1,leaseUntilMs:at+15*MIN,status:"active",
  checkpointWindowMs:0,inFlightTask:"",submissionUnknown:false,
  healthProbeStreak:0,readonlyVerified:false,primaryProbeStreak:0,primaryReadonlyVerified:false,
  primaryResourceHeldMs:0,lastStandbyReportMs:0,lastPrimaryReportMs:0,
  standbyStopRequestedMs:0,standbyStoppedConfirmedMs:0,handoverStartedMs:0,updatedAtMs:at,...over}});
const probe=(at,over={})=>({kind:"probe",at,probe:{
  ...K1,loginGroup:LG,targetExecutor:"windows",generation:1,ok:true,readonly:false,
  standbyStopped:false,resourceHeld:false,reportedAtMs:at,...over}});
const receipt=(at,over={})=>({kind:"receipt",at,receipt:{
  ...K1,executor:"02",generation:2,validatedAtMs:at,evidenceRef:"ev-fiction-1",
  taskId:"probe-fiction-1",receiptId:"rc-fiction-1",businessDate:"2026-12-19",
  platformConfirmed:true,probeOnly:true,...over}});
const cycle=(at,over={})=>({kind:"cycle",at,cycle:{
  ...K1,nextCycleTaskId:"next-fiction-1",nextCycleUniqueExecution:true,...over}});

// 完整链路:02 active→挂起→备用探测×2+只读→备用接管(代2)→02探测×2+只读→新鲜02回执(代2)
// →交还→停备用请求→停止确认→02收回(代3)→下一周期唯一。
function passEvents(){
  const t=NOW-14*MIN;
  return [
    rec(t,{executor:"02",generation:1,status:"active",leaseUntilMs:t+10*MIN}),
    rec(t+1*MIN,{executor:"02",generation:1,status:"suspended",leaseUntilMs:t+0.5*MIN}),
    probe(t+2*MIN,{targetExecutor:"windows",generation:1,reportedAtMs:t+2*MIN}),
    probe(t+3*MIN,{targetExecutor:"windows",generation:1,readonly:true,reportedAtMs:t+3*MIN}),
    rec(t+4*MIN,{executor:"windows",generation:2,status:"active",leaseUntilMs:t+19*MIN}),
    probe(t+5*MIN,{targetExecutor:"02",generation:2,reportedAtMs:t+5*MIN}),
    probe(t+6*MIN,{targetExecutor:"02",generation:2,reportedAtMs:t+6*MIN}),
    probe(t+7*MIN,{targetExecutor:"02",generation:2,readonly:true,reportedAtMs:t+7*MIN}),
    rec(t+8*MIN,{executor:"windows",generation:2,status:"active",leaseUntilMs:t+23*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true}),
    receipt(t+9*MIN,{generation:2,validatedAtMs:t+9*MIN}),
    rec(t+10*MIN,{executor:"windows",generation:2,status:"handover",leaseUntilMs:t+25*MIN,
      handoverStartedMs:t+10*MIN,standbyStopRequestedMs:t+10*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true}),
    rec(t+11*MIN,{executor:"windows",generation:2,status:"handover",leaseUntilMs:t+26*MIN,
      handoverStartedMs:t+10*MIN,standbyStopRequestedMs:t+10*MIN,standbyStoppedConfirmedMs:t+11*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true}),
    probe(t+11.5*MIN,{targetExecutor:"windows",generation:2,standbyStopped:true,reportedAtMs:t+11*MIN}),
    rec(t+12*MIN,{executor:"02",generation:3,status:"active",leaseUntilMs:t+27*MIN}),
    cycle(t+13*MIN),
  ];
}

test("完整链路: 备用接管→主端恢复→备用停止→下一周期唯一 → pass",()=>{
  const r=auditTakeoverEvents({events:passEvents()},opts);
  assert.equal(r.verdict,"pass");
  const k=r.keys.find(x=>x.key==="store-fiction-a|douyin-fiction|collection");
  assert.equal(k.verdict,"pass");
  assert.equal(k.recoveryPath,"handover");
  assert.equal(k.checks.singleExecution,"pass");
  assert.equal(k.checks.generation,"pass");
  assert.equal(k.checks.primaryRecovery,"pass");
  assert.equal(k.checks.standbyStopped,"pass");
  assert.equal(k.checks.nextCycleUnique,"pass");
});

test("回执核销路径: 备用失联挂起→主端收回(代+1)→下一周期唯一 → pass",()=>{
  const t=NOW-10*MIN;
  const r=auditTakeoverEvents({events:[
    rec(t,{executor:"windows",generation:2,status:"active",leaseUntilMs:t+2*MIN}),
    rec(t+5*MIN,{executor:"windows",generation:2,status:"suspended",leaseUntilMs:t+2*MIN}),
    rec(t+6*MIN,{executor:"02",generation:3,status:"active",leaseUntilMs:t+21*MIN}),
    cycle(t+8*MIN),
  ]},opts);
  assert.equal(r.verdict,"pass");
  assert.equal(r.keys[0].recoveryPath,"reclaim");
});

test("模拟证据: 任一事件标 simulated/虚构来源 → rejected 不得通过",()=>{
  const bad1=passEvents(); bad1[9]={...bad1[9],simulated:true};
  const r1=auditTakeoverEvents({events:bad1},opts);
  assert.notEqual(r1.verdict,"pass");
  assert.ok(r1.reasons.some(x=>x.code==="simulated-evidence"&&x.severity==="reject"));
  const bad2=passEvents(); bad2[0]={...bad2[0],source:"test-fixture rehearsal"};
  const r2=auditTakeoverEvents({events:bad2},opts);
  assert.ok(r2.reasons.some(x=>x.code==="simulated-evidence"));
  const r3=auditTakeoverEvents({simulatedOnly:true,events:passEvents()},opts);
  assert.ok(r3.reasons.some(x=>x.code==="simulated-evidence"));
});

test("乱序: 事件时间倒退/停止确认早于请求 → rejected",()=>{
  const bad=passEvents();
  bad[12]={...bad[12],at:NOW-13.5*MIN}; // 完成记录时间早于其前置记录
  const r1=auditTakeoverEvents({events:bad},opts);
  assert.ok(r1.reasons.some(x=>x.code==="out-of-order"&&x.severity==="reject"));
  const bad2=passEvents();
  bad2[11]={...bad2[11],record:{...bad2[11].record,standbyStoppedConfirmedMs:NOW-9*MIN}}; // 确认早于请求
  const r2=auditTakeoverEvents({events:bad2},opts);
  assert.ok(r2.reasons.some(x=>x.code==="standby-stop-order"&&x.severity==="reject"));
});

test("缺失: 无备用停止确认/缺下一周期/无接管事实 → unverified 不得通过",()=>{
  const noConfirm=passEvents().filter((_,i)=>i!==11&&i!==12); // 去掉停止确认记录与确认探测
  noConfirm.splice(11,0,rec(NOW-2*MIN,{executor:"02",generation:3,status:"active",leaseUntilMs:NOW+13*MIN}));
  const r1=auditTakeoverEvents({events:noConfirm},opts);
  assert.equal(r1.verdict,"unverified");
  assert.ok(r1.reasons.some(x=>x.code==="missing-standby-stop-confirm"));
  const noCycle=passEvents().slice(0,-1);
  const r2=auditTakeoverEvents({events:noCycle},opts);
  assert.equal(r2.verdict,"unverified");
  assert.ok(r2.reasons.some(x=>x.code==="missing-next-cycle"));
  // 主端原地恢复、备用从未接管 → 不算接管验收通过
  const noTake=[rec(NOW-5*MIN,{status:"suspended",leaseUntilMs:NOW-4*MIN}),rec(NOW-3*MIN,{status:"active"}),cycle(NOW-2*MIN)];
  const r3=auditTakeoverEvents({events:noTake},opts);
  assert.equal(r3.verdict,"unverified");
  assert.ok(r3.reasons.some(x=>x.code==="missing-standby-takeover"));
  const r4=auditTakeoverEvents({events:[]},opts);
  assert.equal(r4.verdict,"unverified");
  assert.ok(r4.reasons.some(x=>x.code==="missing-events"));
  // 回执缺证据原件 → missing-evidence,恢复不可证实
  const noEv=passEvents(); noEv[9]=receipt(NOW-5*MIN,{generation:2,validatedAtMs:NOW-5*MIN,evidenceRef:""});
  const r5=auditTakeoverEvents({events:noEv},opts);
  assert.notEqual(r5.verdict,"pass");
  assert.ok(r5.reasons.some(x=>x.code==="missing-evidence"));
});

test("双持: 备用期02业务回执/收回后备用执行业务/共享登录双备用 → rejected",()=>{
  const a=passEvents();
  a.splice(9,0,receipt(NOW-5*MIN,{probeOnly:false,taskId:"biz-fiction-1",generation:2})); // 备用在任时02执行业务
  const r1=auditTakeoverEvents({events:a},opts);
  assert.ok(r1.reasons.some(x=>x.code==="dual-execution"&&x.severity==="reject"));
  const b=passEvents();
  b.push(receipt(NOW-0.5*MIN,{executor:"windows",probeOnly:false,generation:3,validatedAtMs:NOW-0.5*MIN,taskId:"biz-fiction-2"}));
  const r2=auditTakeoverEvents({events:b},opts);
  assert.ok(r2.reasons.some(x=>x.code==="dual-execution"&&x.severity==="reject"));
  // 共享登录组两键同时备用持有
  const c=[
    rec(NOW-8*MIN,{executor:"windows",generation:2,status:"active",leaseUntilMs:NOW+7*MIN}),
    rec(NOW-7*MIN,{...K2,executor:"windows",generation:2,status:"active",leaseUntilMs:NOW+8*MIN}),
  ];
  const r3=auditTakeoverEvents({events:c},opts);
  assert.ok(r3.reasons.some(x=>x.code==="shared-login-standby-conflict"&&x.severity==="reject"));
});

test("过期: 全序列陈旧/活动记录租约已满 → 不得通过",()=>{
  const stale=passEvents().map(e=>({...e,at:e.at-2*3600*1000})); // 全部2小时前
  const r1=auditTakeoverEvents({events:stale},opts);
  assert.notEqual(r1.verdict,"pass");
  assert.ok(r1.reasons.some(x=>x.code==="stale-evidence"));
  const leaseBad=[rec(NOW-1*MIN,{status:"active",leaseUntilMs:NOW-2*MIN})]; // active 但租约已过
  const r2=auditTakeoverEvents({events:leaseBad},opts);
  assert.ok(r2.reasons.some(x=>x.code==="lease-expired-active"&&x.severity==="reject"));
});

test("同店跨渠道: 恢复回执属同店另一渠道 → 本键缺主端回执不得通过",()=>{
  const bad=passEvents();
  bad[9]=receipt(NOW-5*MIN,{...K2,generation:2,validatedAtMs:NOW-5*MIN}); // 回执写成美团渠道
  const r=auditTakeoverEvents({events:bad},opts);
  assert.notEqual(r.verdict,"pass");
  assert.ok(r.reasons.some(x=>x.code==="missing-primary-receipt"),"本键缺主端回执");
  assert.ok(r.reasons.some(x=>x.code==="cross-channel-evidence"),"跨渠道证据只可登记不可挪用");
});

test("旧回执: 回执代次低于当前执行权代次 → rejected",()=>{
  const bad=passEvents();
  bad[9]=receipt(NOW-5*MIN,{generation:1,validatedAtMs:NOW-5*MIN}); // 上代回执冒充恢复证据
  const r=auditTakeoverEvents({events:bad},opts);
  assert.ok(r.reasons.some(x=>x.code==="stale-receipt-generation"&&x.severity==="reject"));
  const bad2=passEvents();
  bad2[5]=probe(NOW-9*MIN,{targetExecutor:"02",generation:1,reportedAtMs:NOW-9*MIN}); // 探测代次陈旧
  const r2=auditTakeoverEvents({events:bad2},opts);
  assert.ok(r2.reasons.some(x=>x.code==="probe-generation-stale"&&x.severity==="reject"));
});

test("代次: 代次回退/同代换端/跳代 → rejected",()=>{
  const r1=auditTakeoverEvents({events:[
    rec(NOW-4*MIN,{executor:"windows",generation:3,status:"active"}),
    rec(NOW-3*MIN,{executor:"02",generation:2,status:"active"}),
  ]},opts);
  assert.ok(r1.reasons.some(x=>x.code==="generation-regress"&&x.severity==="reject"));
  const r2=auditTakeoverEvents({events:[
    rec(NOW-4*MIN,{executor:"02",generation:1,status:"suspended",leaseUntilMs:NOW-5*MIN}),
    rec(NOW-3*MIN,{executor:"windows",generation:1,status:"active"}),
  ]},opts);
  assert.ok(r2.reasons.some(x=>x.code==="executor-switch-same-generation"&&x.severity==="reject"));
  const r3=auditTakeoverEvents({events:[
    rec(NOW-4*MIN,{executor:"02",generation:1,status:"suspended",leaseUntilMs:NOW-5*MIN}),
    rec(NOW-3*MIN,{executor:"windows",generation:5,status:"active"}),
  ]},opts);
  assert.ok(r3.reasons.some(x=>x.code==="generation-skip"&&x.severity==="reject"));
});

test("过渡态: 备用已接管但主端未恢复/交还中 → unverified 不误判通过",()=>{
  const t=NOW-6*MIN;
  const r=auditTakeoverEvents({events:[
    rec(t,{executor:"02",generation:1,status:"suspended",leaseUntilMs:t-1*MIN}),
    rec(t+1*MIN,{executor:"windows",generation:2,status:"active",leaseUntilMs:t+16*MIN}),
  ]},opts);
  assert.equal(r.verdict,"unverified");
  assert.ok(r.reasons.some(x=>x.code==="missing-primary-recovery"));
  const r2=auditTakeoverEvents({events:[
    rec(t,{executor:"windows",generation:2,status:"handover",leaseUntilMs:t+16*MIN,
      handoverStartedMs:t,standbyStopRequestedMs:t+1000,primaryProbeStreak:2,primaryReadonlyVerified:true}),
  ]},opts);
  assert.equal(r2.verdict,"unverified");
});

test("下一周期: 任务号跨键冲突/唯一性未知 → 不得通过",()=>{
  const conflict=[
    ...passEvents(),
    cycle(NOW-0.4*MIN,{...K2,nextCycleTaskId:"next-fiction-1",nextCycleUniqueExecution:true}),
  ];
  const r1=auditTakeoverEvents({events:conflict},opts);
  assert.ok(r1.reasons.some(x=>x.code==="next-cycle-not-unique"&&x.severity==="reject"));
  const unknown=[...passEvents().slice(0,-1),cycle(NOW-0.5*MIN,{nextCycleUniqueExecution:"unknown"})];
  const r2=auditTakeoverEvents({events:unknown},opts);
  assert.notEqual(r2.verdict,"pass");
  assert.ok(r2.reasons.some(x=>x.code==="next-cycle-unconfirmed"));
});

test("同时刻同键冲突记录(双持) → conflicting-records rejected",()=>{
  const t=NOW-3*MIN;
  const r=auditTakeoverEvents({events:[
    rec(t,{executor:"02",generation:1,status:"active"}),
    rec(t,{executor:"windows",generation:2,status:"active"}),
  ]},opts);
  assert.ok(r.reasons.some(x=>x.code==="conflicting-records"&&x.severity==="reject"));
});

test("主线只读接口: 注入 reader→审计;invoke 白名单只放行 prism_ops_report",async()=>{
  const r=await auditTakeoverReadView(async()=>({events:passEvents()}),opts);
  assert.equal(r.verdict,"pass");
  // ops_report 快照形状也可归一化为记录事件(单快照不构成完整链路→unverified)
  const snap=await auditTakeoverReadView(async()=>({generatedAt:NOW-1000,takeovers:[
    {...K1,loginGroup:LG,executor:"02",generation:1,status:"active",leaseUntilMs:NOW+14*MIN,updatedAtMs:NOW-1000},
  ]}),opts);
  assert.equal(snap.verdict,"unverified");
  const ro=makeTakeoverAuditReadInvoke(async cmd=>({cmd}));
  await assert.rejects(()=>ro("upsert_approval_grant"),/audit_read_only/);
  const ok=await ro("prism_ops_report",{action:"status"});
  assert.equal(ok.cmd,"prism_ops_report");
  // 判定原因文本可供主线展示
  const fail=auditTakeoverEvents({events:[]},opts);
  const lines=formatTakeoverAuditReasons(fail);
  assert.ok(lines.length>0&&lines.every(l=>typeof l==="string"&&l.includes("missing-events")));
});

// ── 1341H: prism_ops_report 快照 → 可串联只读事件投影 ──
// 真实快照行形状对齐 takeover_status 输出(storeId/platform/capability/loginGroup/
// executor/generation/status/leaseUntilMs/…/primaryEvidenceMs/standbyStopConfirmedMs)。
const snapRow=(over={})=>({...K1,loginGroup:LG,executor:"02",generation:1,status:"active",
  leaseUntilMs:NOW+14*MIN,inFlightTask:"",submissionUnknown:false,
  healthProbeStreak:0,readonlyVerified:false,primaryProbeStreak:0,primaryReadonlyVerified:false,
  primaryEvidenceMs:0,primaryEvidenceTaskId:"",primaryEvidenceFresh:false,
  primaryResourceHeldMs:0,primaryResourceDeferred:false,
  standbyStopRequestedMs:0,standbyStopConfirmedMs:0,handoverStartedMs:0,checkpointWindowMs:0,...over});
const snap=(rows,over={})=>({generatedAt:NOW-1000,takeovers:rows,...over});

test("投影: 首次读快照发事件,同快照重读不伪造事件(去重)",()=>{
  const s1=snap([snapRow()]);
  const p1=projectTakeoverEvents(s1,null,opts);
  assert.equal(p1.events.length,1,"首读每键一条 record 事件");
  assert.equal(p1.events[0].kind,"record");
  assert.equal(p1.events[0].record.generation,1,"保留实际代次");
  const p2=projectTakeoverEvents(s1,p1.cursor,opts);
  assert.equal(p2.events.length,0,"相同快照重读必须零新事件");
  // 游标可 JSON 持久化(重启语义):序列化往返后再投同快照仍零事件
  const cursor=JSON.parse(JSON.stringify(p1.cursor));
  const p3=projectTakeoverEvents(s1,cursor,opts);
  assert.equal(p3.events.length,0,"重启恢复游标后不重放旧事件");
});

test("投影可串联: 快照演进逐次投影,事件并入 auditTakeoverEvents 判通过",()=>{
  const t=NOW-14*MIN;
  const reads=[
    snap([snapRow({generation:1,status:"active",leaseUntilMs:t+10*MIN})]),
    snap([snapRow({generation:1,status:"suspended",leaseUntilMs:t+0.5*MIN})]),
    snap([snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:t+19*MIN})]),
    snap([snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:t+23*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true})]),
    snap([snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:t+23*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),
    snap([snapRow({executor:"windows",generation:2,status:"handover",leaseUntilMs:t+25*MIN,
      handoverStartedMs:t+5*MIN,standbyStopRequestedMs:t+5*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),
    snap([snapRow({executor:"windows",generation:2,status:"handover",leaseUntilMs:t+26*MIN,
      handoverStartedMs:t+5*MIN,standbyStopRequestedMs:t+5*MIN,standbyStopConfirmedMs:t+6*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),
    snap([snapRow({executor:"02",generation:3,status:"active",leaseUntilMs:t+27*MIN,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),
    snap([snapRow({executor:"02",generation:3,status:"active",leaseUntilMs:t+27*MIN,
      primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true,
      nextCycleTaskId:"next-fiction-1",nextCycleUniqueExecution:true})]),
  ];
  let cursor=null; const all=[];
  reads.forEach((s,i)=>{const pj=projectTakeoverEvents(s,cursor,{now:()=>t+i*MIN});cursor=pj.cursor;all.push(...pj.events);});
  assert.ok(all.length>=9,"每次状态变化各发一条事件");
  const r=auditTakeoverEvents({events:all},opts);
  assert.equal(r.verdict,"pass","串联投影事件与手写序列同判通过");
});

test("投影契约缺口: 行缺渠道字段/未知执行端只记 gap 不伪造事件",()=>{
  const s=snap([snapRow({platform:undefined}),snapRow({executor:"bot-x",storeId:"store-fiction-b"})]);
  const pj=projectTakeoverEvents(s,null,opts);
  assert.ok(pj.gaps.some(g=>g.code==="record-missing-key"),"缺键要素记缺口");
  assert.ok(pj.gaps.some(g=>g.code==="executor-unknown"),"未知执行端记缺口");
  assert.equal(pj.events.filter(e=>e.record&&e.record.storeId==="store-fiction-a"&&!e.record.platform).length,0,"畸形行不出事件");
});

test("投影演练标记: primarySimulated/simulatedOnly 行标记透传为模拟证据",()=>{
  const s1=snap([snapRow({primarySimulated:true})]);
  const p1=projectTakeoverEvents(s1,null,opts);
  assert.equal(p1.simulated,true);
  assert.equal(p1.events[0].simulated,true,"演练行投影事件带 simulated 标记");
  const r=auditTakeoverEvents({events:p1.events},opts);
  assert.ok(r.reasons.some(x=>x.code==="simulated-evidence"&&x.severity==="reject"));
  const p2=projectTakeoverEvents(snap([snapRow()],{simulatedOnly:true}),null,opts);
  assert.equal(p2.simulated,true);
});

test("投影缺真实证据不补造: 无备用接管/停备/下一周期字段 → 审计维持未核",()=>{
  // 快照只有主端 active,无备用、无停备、无下一周期 → unverified
  const pj=projectTakeoverEvents(snap([snapRow()]),null,opts);
  assert.equal(pj.events.length,1);
  const r=auditTakeoverEvents({events:pj.events},opts);
  assert.equal(r.verdict,"unverified");
  assert.ok(r.reasons.some(x=>x.code==="missing-standby-takeover"));
  // 备用在任但无停备无下一周期 → 仍 unverified(missing-primary-recovery)
  const pj2=projectTakeoverEvents(snap([snapRow({executor:"windows",generation:2,status:"active"})]),null,opts);
  const r2=auditTakeoverEvents({events:pj2.events},opts);
  assert.equal(r2.verdict,"unverified");
  assert.ok(r2.reasons.some(x=>x.code==="missing-primary-recovery"));
});

test("投影证据门: primaryEvidenceFresh=false 或证据未推进不出回执事件",()=>{
  const s1=snap([snapRow({executor:"windows",generation:2,status:"active",
    primaryEvidenceMs:NOW-8*MIN,primaryEvidenceTaskId:"probe-f1",primaryEvidenceFresh:false})]);
  const p1=projectTakeoverEvents(s1,null,opts);
  assert.equal(p1.events.filter(e=>e.kind==="receipt").length,0,"证据不新鲜不出回执");
  const s2=snap([snapRow({executor:"windows",generation:2,status:"active",
    primaryEvidenceMs:NOW-8*MIN,primaryEvidenceTaskId:"probe-f1",primaryEvidenceFresh:true})]);
  const p2=projectTakeoverEvents(s2,null,opts);
  assert.equal(p2.events.filter(e=>e.kind==="receipt").length,1,"新鲜证据发一条 02 只读回执事件");
  const ev=p2.events.find(e=>e.kind==="receipt");
  assert.equal(ev.receipt.executor,"02");
  assert.equal(ev.receipt.generation,2,"回执绑定实际代次");
  assert.equal(ev.receipt.probeOnly,true,"快照主端证据属只读恢复证据通道");
  // 同一证据时间重读不再发;推进后才发第二条
  const p3=projectTakeoverEvents(s2,p2.cursor,opts);
  assert.equal(p3.events.filter(e=>e.kind==="receipt").length,0);
  const s3=snap([snapRow({executor:"windows",generation:2,status:"active",
    primaryEvidenceMs:NOW-6*MIN,primaryEvidenceTaskId:"probe-f2",primaryEvidenceFresh:true})]);
  const p4=projectTakeoverEvents(s3,p3.cursor,opts);
  assert.equal(p4.events.filter(e=>e.kind==="receipt").length,1);
});

// ── 1400H: 演练标记全约定 + 模拟隔离 + 联验入口 ──
test("模拟标记全约定: primary_simulated/primarySimulated/simulatedOnly 三层均识别",()=>{
  const base={kind:"record",at:NOW-10*MIN,record:{...K1,executor:"windows",generation:2,status:"active",leaseUntilMs:NOW+5*MIN}};
  const wraps=[
    (e)=>({primary_simulated:true,events:[e]}),
    (e)=>({primarySimulated:true,events:[e]}),
    (e)=>({simulatedOnly:true,events:[e]}),
    (e)=>({events:[{...e,primary_simulated:true}]}),
    (e)=>({events:[{...e,primarySimulated:true}]}),
    (e)=>({events:[{...e,simulatedOnly:true}]}),
    (e)=>({events:[{...e,simulated_only:true}]}),
    (e)=>({events:[{...e,record:{...e.record,primary_simulated:true}}]}),
    (e)=>({events:[{...e,record:{...e.record,primarySimulated:true}}]}),
    (e)=>({events:[{...e,record:{...e.record,simulatedOnly:true}}]}),
    (e)=>({events:[{...e,record:{...e.record,draft_only:true}}]}),
  ];
  for (const wrap of wraps) {
    const r=auditTakeoverEvents(wrap(base),opts);
    assert.equal(r.verdict,"rejected");
    assert.ok(r.reasons.some(x=>x.code==="simulated-evidence"),JSON.stringify(wrap(base)).slice(0,120));
  }
  // 投影层同规: 快照级与行级三种拼写
  for (const flag of ["primary_simulated","primarySimulated","simulatedOnly","simulated_only"]) {
    const top=projectTakeoverEvents(snap([snapRow()],{[flag]:true}),null,opts);
    assert.equal(top.simulated,true,`快照级 ${flag}`);
    assert.equal(top.events[0].simulated,true);
    const row=projectTakeoverEvents(snap([snapRow({[flag]:true})]),null,opts);
    assert.equal(row.events[0].simulated,true,`行级 ${flag}`);
  }
});

test("模拟证据隔离: 不进通过计数也不制造真实违规",()=>{
  const real={kind:"record",at:NOW-10*MIN,record:{...K1,executor:"02",generation:1,status:"active",leaseUntilMs:NOW+10*MIN}};
  const simu={kind:"record",at:NOW-10*MIN,simulated:true,record:{...K1,executor:"windows",generation:2,status:"active",leaseUntilMs:NOW+5*MIN}};
  const r=auditTakeoverEvents({events:[real,simu]},opts);
  assert.equal(r.verdict,"rejected");
  assert.ok(r.reasons.some(x=>x.code==="simulated-evidence"));
  assert.ok(!r.reasons.some(x=>x.code==="conflicting-records"),"模拟记录不得制造双持违规");
});

// 联验 happy path: 失联→备用接管→恢复→停备→下一周期,全字段对齐 status_json + 进程标识
const jointReads=(t,pid="proc-fiction-02")=>[
  snap([snapRow({processId:pid,generation:1,status:"active",leaseUntilMs:t+10*MIN})]),
  snap([snapRow({processId:pid,generation:1,status:"suspended",leaseUntilMs:t+0.5*MIN})]),
  snap([snapRow({processId:pid,executor:"windows",generation:2,status:"active",leaseUntilMs:t+19*MIN})]),
  snap([snapRow({processId:pid,executor:"windows",generation:2,status:"active",leaseUntilMs:t+23*MIN,
    primaryProbeStreak:2,primaryReadonlyVerified:true})]),
  snap([snapRow({processId:pid,executor:"windows",generation:2,status:"active",leaseUntilMs:t+23*MIN,
    primaryProbeStreak:2,primaryReadonlyVerified:true,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),
  snap([snapRow({processId:pid,executor:"windows",generation:2,status:"handover",leaseUntilMs:t+25*MIN,
    handoverStartedMs:t+5*MIN,standbyStopRequestedMs:t+5*MIN,
    primaryProbeStreak:2,primaryReadonlyVerified:true,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),
  snap([snapRow({processId:pid,executor:"windows",generation:2,status:"handover",leaseUntilMs:t+26*MIN,
    handoverStartedMs:t+5*MIN,standbyStopRequestedMs:t+5*MIN,standbyStopConfirmedMs:t+6*MIN,
    primaryProbeStreak:2,primaryReadonlyVerified:true,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),
  snap([snapRow({processId:pid,executor:"02",generation:3,status:"active",leaseUntilMs:t+27*MIN,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true})]),
  snap([snapRow({processId:pid,executor:"02",generation:3,status:"active",leaseUntilMs:t+27*MIN,
    primaryEvidenceMs:t+4*MIN,primaryEvidenceTaskId:"probe-fiction-1",primaryEvidenceFresh:true,
    nextCycleTaskId:"next-fiction-1",nextCycleUniqueExecution:true})]),
];

test("联验: 多会话快照串联→九项全过判 pass(含重启幂等)",()=>{
  const t=NOW-14*MIN; const reads=jointReads(t);
  const r=auditTakeoverJoint({sessions:reads,sessionAt:reads.map((_,i)=>t+i*MIN)},opts);
  assert.equal(r.audit.verdict,"pass","底层审计通过");
  assert.equal(r.verdict,"pass","联验通过");
  const sub=r.subjects.find(s=>s.key==="store-fiction-a|douyin-fiction|collection");
  assert.deepEqual(sub.generations,[1,2,3],"世代如实记录");
  assert.equal(sub.loginGroup,LG);
  for (const [name,it] of Object.entries(sub.items)) {
    assert.equal(it.status,"pass",`${name}: ${it.detail??""}`);
  }
  // 重投幂等已由 restartContinuity 覆盖;再验证投影游标可续
  const again=projectTakeoverEvents(reads[reads.length-1],r.projection.cursor,opts);
  assert.equal(again.events.length,0,"末游标重投零事件");
});

test("联验缺口精确: 失联/进程标识/重启证据缺哪项点哪项",()=>{
  const reads=[snap([snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:NOW+5*MIN})])];
  const r=auditTakeoverJoint({sessions:reads},opts);
  assert.equal(r.verdict,"unverified");
  const it=r.subjects[0].items;
  assert.equal(it.disconnectReal.status,"missing");
  assert.match(it.disconnectReal.detail,/02失联证据/);
  assert.equal(it.multiProcess.status,"missing");
  assert.match(it.multiProcess.detail,/进程标识/);
  assert.equal(it.restartContinuity.status,"missing");
  assert.ok(r.missing.some(m=>m.includes("disconnectReal")));
  assert.ok(r.missing.some(m=>m.includes("multiProcess")));
  assert.ok(r.missing.some(m=>m.includes("restartContinuity")));
});

test("联验: 失联仅由模拟记录声称 → disconnectReal fail,不得人工制造",()=>{
  const t=NOW-3*MIN;
  const simSusp=snap([snapRow({executor:"02",status:"suspended",generation:1,primary_simulated:true})]);
  const realAct=snap([snapRow({executor:"windows",status:"active",generation:2,leaseUntilMs:NOW+5*MIN,processId:"p-fiction"})]);
  const r=auditTakeoverJoint({sessions:[simSusp,realAct],sessionAt:[t,t+60_000]},opts);
  const it=r.subjects[0].items.disconnectReal;
  assert.equal(it.status,"fail");
  assert.equal(r.verdict,"rejected");
  assert.ok(r.reasons.some(x=>x.code==="disconnect-fabricated"));
});

test("联验: 同键同代两个进程都声称 active → multiProcess fail",()=>{
  const ev=(pid)=>({kind:"record",at:NOW-2*MIN,processId:pid,record:{...K1,processId:pid,executor:"02",generation:1,status:"active",leaseUntilMs:NOW+5*MIN}});
  const r=auditTakeoverJoint({events:[ev("proc-a"),ev("proc-b")],sessions:[snap([]),snap([])]},opts);
  assert.equal(r.subjects[0].items.multiProcess.status,"fail");
  assert.ok(r.reasons.some(x=>x.code==="multi-process-dual-active"));
  assert.equal(r.verdict,"rejected");
});

test("联验: 会话间代次回退 → restartContinuity fail(restart-generation-regressed)",()=>{
  const s1=snap([snapRow({executor:"windows",generation:3,status:"active",leaseUntilMs:NOW+5*MIN,processId:"p"})]);
  const s2=snap([snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:NOW+5*MIN,processId:"p"})]);
  const r=auditTakeoverJoint({sessions:[s1,s2]},opts);
  assert.equal(r.subjects[0].items.restartContinuity.status,"fail");
  assert.equal(r.verdict,"rejected");
  assert.ok(r.reasons.some(x=>x.code==="restart-generation-regressed"));
});

test("联验: 跨游标续投视同重启会话,重读同快照零事件",()=>{
  const s=snap([snapRow({executor:"windows",generation:2,status:"active",leaseUntilMs:NOW+5*MIN,processId:"p"})]);
  const first=projectTakeoverEvents(s,null,opts);
  const r=auditTakeoverJoint({sessions:[s],cursor:first.cursor},opts);
  assert.equal(r.projection.events.length,0,"持游标重读不伪造");
  assert.equal(r.restart.status,"pass","既有游标=重启续投证据");
});
