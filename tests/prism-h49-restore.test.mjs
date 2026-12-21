import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H49-C 0309C 虚构样例：按飞书正式记录形状重建调度器，验证进程中断后不重复领单/复核/续跑。
const result=await build({stdin:{contents:'export * from "./src/prism-h49-team";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const NOW=Date.parse("2026-12-20T09:30:00+08:00");

function scope(over={}){
  return {projectIds:["h49-restore-fiction"],storeIds:["store-restore-a"],channels:["feishu-fiction"],entities:["store-restore-a"],platforms:["feishu-fiction"],...over};
}
function authorization(id,seat,capabilities=["text-inference","image","tool","feishu-readwrite"],over={}){
  return {authorizationId:id,seat,capabilities,scope:scope(),validUntilMs:NOW+86400000,status:"active",...over};
}
function identity(subjectId,over={}){
  return {subjectId,accountAlias:`alias-${subjectId}`,verifier:"test-fixture",verifiedAt:NOW-1000,...over};
}
function bindInput(seat,subjectId,authId,capabilities=["text-inference","image","tool","feishu-readwrite"],over={}){
  return {seat,role:seat==="07"?"投放直播增长":seat==="08"?"品牌营销策划":"经营数据分析",identity:identity(subjectId),capabilities,authorizations:[authorization(authId,seat,capabilities,over)],...over};
}
function task(over={}){
  return {taskId:"T-H49-RESTORE",capability:"text-inference",scope:scope(),generation:1,checkpointKey:"cp-restore-1",...over};
}
function seatOf(snapshot,seat){return snapshot.seats.find((item)=>item.seat===seat);}

test("脱敏飞书记录重建：任务号/代次/检查点/已领取保持，同号重派去重",async()=>{
  const first=p.createH49TeamScheduler({now:()=>NOW});
  first.bindSeat(bindInput("07","subject-restore-07","auth-restore-07"));
  const routed=await first.routeTask(task({taskId:"T-H49-RESTORE-1",requiredSeat:"07"}));
  assert.equal(routed.status,"routed");
  assert.equal(first.recordTaskProgress({taskId:routed.taskId,generation:routed.generation,checkpointKey:routed.checkpointKey,stage:"claimed",at:NOW}).status,"recorded");
  assert.equal(first.recordTaskProgress({taskId:routed.taskId,generation:routed.generation,checkpointKey:routed.checkpointKey,stage:"executing",at:NOW+1}).status,"recorded");
  const formal=first.snapshot();

  const restored=p.restoreH49TeamScheduler(formal,{now:()=>NOW});
  const snapshot=restored.snapshot();
  const kept=snapshot.tasks.find((item)=>item.taskId==="T-H49-RESTORE-1");
  assert.ok(kept,"重建后必须保留原任务号");
  assert.equal(kept.generation,1);
  assert.equal(kept.checkpointKey,"cp-restore-1");
  assert.equal(kept.seat,"07");
  assert.deepEqual((kept.progress??[]).map((item)=>item.stage),["routed","claimed","executing"]);
  assert.equal(kept.needsCheck,true,"执行中断后在途结果必须先回查");

  const again=await restored.routeTask(task({taskId:"T-H49-RESTORE-1",requiredSeat:"07"}));
  assert.equal(again.status,"deduped","进程重建后同任务号不得重复领单");
  assert.equal(again.generation,1);
  assert.equal(again.checkpointKey,"cp-restore-1");
});

test("重建后独立复核不重复分配；过期复核身份不恢复授权",async()=>{
  const first=p.createH49TeamScheduler({now:()=>NOW});
  first.bindSeat(bindInput("07","subject-restore-07","auth-restore-07"));
  const auto=first.assignReviewer({taskId:"T-H49-RESTORE-1",executorSeat:"07"});
  assert.equal(auto.status,"assigned");
  assert.equal(auto.reviewerSeat,"03");
  const repeat=first.assignReviewer({taskId:"T-H49-RESTORE-1",executorSeat:"07"});
  assert.equal(repeat.status,"assigned");
  assert.equal(repeat.reviewerSeat,"03","同一任务复核分配必须幂等，不重复换人");
  const formal=first.snapshot();

  const stale=JSON.parse(JSON.stringify(formal));
  const reviewer=seatOf(stale,"03");
  reviewer.identity={...reviewer.identity,expiresAt:NOW-1};
  const restored=p.restoreH49TeamScheduler(stale,{now:()=>NOW});
  const after=restored.assignReviewer({taskId:"T-H49-RESTORE-1",executorSeat:"07"});
  assert.notEqual(after.status,"assigned","过期复核身份不得恢复复核授权");
  assert.notEqual(after.reviewerSeat,"03");
});

test("过期身份/授权/额度不恢复：重建后不路由新单也不续跑旧单",async()=>{
  const first=p.createH49TeamScheduler({now:()=>NOW});
  first.bindSeat(bindInput("07","subject-restore-07","auth-restore-07"));
  const routed=await first.routeTask(task({taskId:"T-H49-RESTORE-EXPIRED",requiredSeat:"07"}));
  assert.equal(routed.status,"routed");
  first.recordTaskProgress({taskId:routed.taskId,generation:routed.generation,checkpointKey:routed.checkpointKey,stage:"claimed",at:NOW});
  const formal=first.snapshot();

  const stale=JSON.parse(JSON.stringify(formal));
  const seat=seatOf(stale,"07");
  seat.identity={...seat.identity,expiresAt:NOW-1};
  seat.authorizations=seat.authorizations.map((auth)=>({...auth,validUntilMs:NOW-1}));
  stale.quotas=[{seat:"07",capability:"text-inference",state:"exhausted",observedAt:NOW,evidenceRef:"quota-restore-exhausted"}];
  const restored=p.restoreH49TeamScheduler(stale,{now:()=>NOW});

  const fresh=await restored.routeTask(task({taskId:"T-H49-RESTORE-NEW",requiredSeat:"07"}));
  assert.notEqual(fresh.status,"routed","过期身份/授权/额度不得恢复为可派单");
  const resumed=await restored.resumeTask({taskId:"T-H49-RESTORE-EXPIRED",generation:1,checkpointKey:"cp-restore-1"});
  assert.equal(resumed.status,"blocked");
  assert.notEqual(resumed.task?.progress?.some((item)=>item.stage==="resumed"),true,"过期身份额度不得记录 resumed");
});

test("在途结果先回查：submitted 不自动 resumed，recheck 后才允许且只续跑一次",async()=>{
  let providerCalls=0;
  const first=p.createH49TeamScheduler({now:()=>NOW});
  first.bindSeat(bindInput("02","subject-restore-02","auth-restore-02"));
  const routed=await first.routeTask(task({taskId:"T-H49-RESTORE-FLIGHT",requiredSeat:"02"}));
  assert.equal(routed.status,"routed");
  for(const [index,stage] of ["claimed","executing","submitted"].entries()){
    assert.equal(first.recordTaskProgress({taskId:routed.taskId,generation:routed.generation,checkpointKey:routed.checkpointKey,stage,at:NOW+index}).status,"recorded");
  }
  const formal=first.snapshot();

  const restored=p.restoreH49TeamScheduler(formal,{now:()=>NOW,verifyResume:async(req)=>{providerCalls+=1;return {ok:true,identitySubjectId:req.identitySubjectId,authorizationId:req.authorizationId,authorizationVersion:req.authorizationVersion,scope:req.scope,capabilities:[req.capability],quotaState:"ok",checkedAt:NOW,evidenceRef:"resume-verify-fiction"};}});
  const kept=restored.snapshot().tasks.find((item)=>item.taskId==="T-H49-RESTORE-FLIGHT");
  assert.equal(kept.needsCheck,true);
  const early=await restored.resumeTask({taskId:"T-H49-RESTORE-FLIGHT",generation:1,checkpointKey:"cp-restore-1"});
  assert.equal(early.status,"blocked");
  assert.equal(early.blockReason,"needs-check","不明确在途结果必须先回查，不得直接续跑");
  assert.equal(providerCalls,0,"回查前不得调用续跑提供方");

  const noEvidence=restored.recheckTask({taskId:"T-H49-RESTORE-FLIGHT",generation:1,checkpointKey:"cp-restore-1"});
  assert.equal(noEvidence.status,"missing-evidence");
  const checked=restored.recheckTask({taskId:"T-H49-RESTORE-FLIGHT",generation:1,checkpointKey:"cp-restore-1",evidenceRef:"readback-fiction-001"});
  assert.equal(checked.status,"recorded");
  assert.equal(checked.task.needsCheck,false);
  assert.equal(checked.task.progress.at(-1).stage,"checked");

  const resumed=await restored.resumeTask({taskId:"T-H49-RESTORE-FLIGHT",generation:1,checkpointKey:"cp-restore-1"});
  assert.equal(resumed.status,"resumed","回查后提供方核验一致才允许续跑");
  assert.equal(providerCalls,1);
  const again=await restored.resumeTask({taskId:"T-H49-RESTORE-FLIGHT",generation:1,checkpointKey:"cp-restore-1"});
  assert.equal(again.status,"blocked");
  assert.equal(again.blockReason,"already-resumed","重建后不得重复续跑同一检查点");
  assert.equal(providerCalls,1,"重复续跑不得再次调用提供方");
});
