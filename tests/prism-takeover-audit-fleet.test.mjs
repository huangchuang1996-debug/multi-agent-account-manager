// C03 七云+五店机接管审计扩展测试：全部本地虚构事件，不触设备/网络/凭据。
// 正向证明非 02 云机也可作为回切持有端完成 failover→handback；反向证明旧端复活、
// 旧代次、错误回切端、未知执行端和跨云备用重叠一律不得判通过。
import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-takeover-audit";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const {auditTakeoverEvents,TAKEOVER_AUDIT_EXECUTORS}=p;

const NOW=Date.parse("2026-12-21T02:00:00Z");
const MIN=60_000;
const K1={storeId:"store-fiction-a",platform:"douyin-fiction",capability:"collection"};
const K2={storeId:"store-fiction-a",platform:"meituan-fiction",capability:"collection"};
const LG="lg-fiction-a";
const opts={now:()=>NOW};

const rec=(at,over={})=>({kind:"record",at,source:"ops_report.takeovers",record:{
  ...K1,loginGroup:LG,executor:"05",primaryExecutor:"05",standbyExecutor:"",generation:1,
  leaseUntilMs:at+15*MIN,status:"active",checkpointWindowMs:0,inFlightTask:"",submissionUnknown:false,
  healthProbeStreak:0,readonlyVerified:false,primaryProbeStreak:0,primaryReadonlyVerified:false,
  standbyStopRequestedMs:0,standbyStoppedConfirmedMs:0,handoverStartedMs:0,updatedAtMs:at,...over}});
const probe=(at,over={})=>({kind:"probe",at,probe:{
  ...K1,loginGroup:LG,targetExecutor:"03",generation:1,ok:true,readonly:false,
  standbyStopped:false,resourceHeld:false,reportedAtMs:at,...over}});
const receipt=(at,over={})=>({kind:"receipt",at,receipt:{
  ...K1,executor:"05",generation:2,validatedAtMs:at,evidenceRef:"ev-fleet-fiction",
  taskId:"probe-fleet-fiction",receiptId:"rc-fleet-fiction",businessDate:"2026-12-20",
  platformConfirmed:true,probeOnly:true,...over}});
const cycle=(at,over={})=>({kind:"cycle",at,cycle:{
  ...K1,nextCycleTaskId:"next-fleet-fiction",nextCycleUniqueExecution:true,...over}});

function cloudFailoverPassEvents(){
  const t=NOW-14*MIN;
  return [
    rec(t,{executor:"05",primaryExecutor:"05",generation:1,status:"active",leaseUntilMs:t+10*MIN}),
    rec(t+1*MIN,{executor:"05",primaryExecutor:"05",generation:1,status:"suspended",leaseUntilMs:t+0.5*MIN}),
    probe(t+2*MIN,{targetExecutor:"cloud-03",generation:1,reportedAtMs:t+2*MIN}),
    probe(t+3*MIN,{targetExecutor:"03",generation:1,readonly:true,reportedAtMs:t+3*MIN}),
    rec(t+4*MIN,{executor:"03",primaryExecutor:"05",standbyExecutor:"03",generation:2,status:"active",leaseUntilMs:t+19*MIN}),
    probe(t+5*MIN,{targetExecutor:"05",generation:2,reportedAtMs:t+5*MIN}),
    probe(t+6*MIN,{targetExecutor:"05",generation:2,readonly:true,reportedAtMs:t+6*MIN}),
    rec(t+7*MIN,{executor:"03",primaryExecutor:"05",standbyExecutor:"03",generation:2,status:"active",leaseUntilMs:t+22*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true}),
    receipt(t+8*MIN,{executor:"05",generation:2,validatedAtMs:t+8*MIN,probeOnly:true}),
    rec(t+9*MIN,{executor:"03",primaryExecutor:"05",standbyExecutor:"03",generation:2,status:"handover",leaseUntilMs:t+24*MIN,
      handoverStartedMs:t+9*MIN,standbyStopRequestedMs:t+9*MIN,primaryProbeStreak:2,primaryReadonlyVerified:true}),
    rec(t+10*MIN,{executor:"03",primaryExecutor:"05",standbyExecutor:"03",generation:2,status:"handover",leaseUntilMs:t+25*MIN,
      handoverStartedMs:t+9*MIN,standbyStopRequestedMs:t+9*MIN,standbyStoppedConfirmedMs:t+10*MIN,
      primaryProbeStreak:2,primaryReadonlyVerified:true}),
    probe(t+10.5*MIN,{targetExecutor:"03",generation:2,standbyStopped:true,reportedAtMs:t+10*MIN}),
    rec(t+11*MIN,{executor:"05",primaryExecutor:"05",standbyExecutor:"",generation:3,status:"active",leaseUntilMs:t+26*MIN}),
    cycle(t+12*MIN),
  ];
}

test("正向: 云05故障→云03接管→云05回切，全链路只有一个有效执行端",()=>{
  assert.deepEqual([...TAKEOVER_AUDIT_EXECUTORS],["01","02","03","04","05","10","11","windows"]);
  const r=auditTakeoverEvents({events:cloudFailoverPassEvents()},opts);
  assert.equal(r.verdict,"pass",JSON.stringify(r.reasons));
  const k=r.keys.find(x=>x.key==="store-fiction-a|douyin-fiction|collection");
  assert.equal(k.verdict,"pass");
  assert.equal(k.recoveryPath,"handover");
  assert.equal(k.checks.singleExecution,"pass");
  assert.equal(k.checks.generation,"pass");
  assert.equal(k.checks.primaryRecovery,"pass");
  assert.equal(k.checks.standbyStopped,"pass");
  assert.equal(k.checks.nextCycleUnique,"pass");
});

test("反向: 旧端复活业务回执与旧代次证据不得写成有效执行",()=>{
  const revived=cloudFailoverPassEvents();
  revived.splice(8,0,receipt(NOW-6*MIN,{executor:"05",generation:2,validatedAtMs:NOW-6*MIN,probeOnly:false,taskId:"biz-old-end"}));
  const r1=auditTakeoverEvents({events:revived},opts);
  assert.equal(r1.verdict,"rejected");
  assert.ok(r1.reasons.some(x=>x.code==="dual-execution"&&x.severity==="reject"));

  const stale=cloudFailoverPassEvents();
  stale[7]=receipt(NOW-6*MIN,{executor:"05",generation:1,validatedAtMs:NOW-6*MIN});
  const r2=auditTakeoverEvents({events:stale},opts);
  assert.equal(r2.verdict,"rejected");
  assert.ok(r2.reasons.some(x=>x.code==="stale-receipt-generation"&&x.severity==="reject"));
});

test("反向: 错误回切端、未知执行端和跨云共享登录备用重叠均拒绝",()=>{
  const wrongReturn=cloudFailoverPassEvents();
  wrongReturn[11]=rec(NOW-3*MIN,{executor:"04",primaryExecutor:"05",standbyExecutor:"",generation:3,status:"active",leaseUntilMs:NOW+12*MIN});
  const r1=auditTakeoverEvents({events:wrongReturn},opts);
  assert.equal(r1.verdict,"rejected");
  assert.ok(r1.reasons.some(x=>x.code==="illegal-transition"||x.code==="missing-primary-recovery"));

  const unknown=[rec(NOW-2*MIN,{executor:"06",primaryExecutor:"06",generation:1,status:"active"})];
  const r2=auditTakeoverEvents({events:unknown},opts);
  assert.equal(r2.verdict,"rejected");
  assert.ok(r2.reasons.some(x=>x.code==="executor-unknown"));

  const overlap=[
    rec(NOW-8*MIN,{executor:"03",primaryExecutor:"05",generation:2,status:"active",leaseUntilMs:NOW+7*MIN}),
    rec(NOW-7*MIN,{...K2,executor:"04",primaryExecutor:"05",generation:2,status:"active",leaseUntilMs:NOW+8*MIN}),
  ];
  const r3=auditTakeoverEvents({events:overlap},opts);
  assert.equal(r3.verdict,"rejected");
  assert.ok(r3.reasons.some(x=>x.code==="shared-login-standby-conflict"&&x.severity==="reject"));
});
