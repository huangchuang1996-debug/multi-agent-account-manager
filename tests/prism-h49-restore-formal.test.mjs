import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H49-C 0413C 虚构样例：飞书工单/执行/复核正式记录 -> h49-team-v1 重建快照。
const result=await build({stdin:{contents:'export * from "./src/prism-h49-team"; export * from "./src/prism-h49-restore";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const NOW=Date.parse("2026-12-20T10:00:00+08:00");

function scope(over={}){return {projectIds:["h49-formal-fiction"],storeIds:["store-formal-a"],channels:["feishu-fiction"],entities:["store-formal-a"],platforms:["feishu-fiction"],...over};}
function caps(){return ["text-inference","tool","feishu-readwrite"];}
function identity(subjectId,alias,over={}){return {subjectId,accountAlias:alias,verifier:"lark-bot",verifiedAt:NOW-20000,expiresAt:NOW+86400000,...over};}
function auth(seat,subjectId,over={}){return {authorizationId:`auth-${seat}`,authorizationVersion:"v1",seat,capabilities:caps(),scope:scope(),validUntilMs:NOW+86400000,status:"active",...over};}
function seatState(seat,subjectId,alias,over={}){
  return {recordType:"seat-state",recordId:`seat-${seat}`,revision:1,updatedAt:NOW-30000,seat,
    status:"active",role:seat==="03"?"独立复核":seat==="07"?"投放直播增长":seat==="08"?"品牌营销策划":"经营数据分析",
    capabilities:caps(),identity:identity(subjectId,alias),authorizations:[auth(seat,subjectId)],...over};
}
function workOrder(over={}){
  return {recordType:"work-order",recordId:"wo-formal-1",revision:2,updatedAt:NOW-25000,taskId:"T-FORMAL-1",capability:"text-inference",
    seat:"07",requiredSeat:"07",scope:scope(),generation:1,checkpointKey:"cp-formal-1",authorizationId:"auth-07",authorizationVersion:"v1",
    identitySubjectId:"subject-07",allowFallback:false,fallbackSeats:[],status:"routed",...over};
}
function execEvent(id,kind,occurredAt,action,payload={},over={}){
  return {recordType:"execution-event",recordId:`rec-${id}`,revision:1,updatedAt:occurredAt,
    event:{eventId:id,task:{decisionId:"D-FORMAL",taskId:"T-FORMAL-1",version:1,operationId:`op-${id}`,sourceEventId:`msg-${id}`},
      kind,occurredAt,actor:{seat:"07",accountAlias:"shared-alias",identity:{verified:true,verifier:"lark-bot",subjectId:"subject-07",verifiedAt:NOW-20000,expiresAt:NOW+86400000}},
      scope:{projectIds:["h49-formal-fiction"],storeIds:["store-formal-a"],channels:["feishu-fiction"],seats:["07"]},
      payload:{action,...payload},sourceRefs:[{type:"h47-event-message",id:`msg-${id}`}],...over}};
}
function reviewEvent(over={}){
  return {recordType:"review-event",recordId:"rec-review-1",revision:1,updatedAt:NOW-10000,
    review:{reviewId:"rv-formal-1",taskId:"T-FORMAL-1",executorSeat:"07",reviewerSeat:"03",reviewerSubjectId:"subject-03",
      generation:1,checkpointKey:"cp-formal-1",status:"assigned",assignedAt:NOW-10000,key:"task:T-FORMAL-1",
      independent:true,reason:"03优先，失效时交独立合格复核人",checks:["formal-review-event"],...over}};
}
function page(records,pageToken="p1"){return {pageToken,records};}
function buildFrom(pages){return p.buildH49TeamSnapshotFromFormalRecords({pages,now:()=>NOW,simulatedOnly:true});}
function seatOf(snapshot,seat){return snapshot.seats.find((item)=>item.seat===seat);}
function taskOf(snapshot,taskId){return snapshot.tasks.find((item)=>item.taskId===taskId);}

test("跨页乱序重复执行事件：去重后按时间重建进度，重建入口可续接且同号去重",async()=>{
  const pages=[
    page([
      seatState("03","subject-03","review-alias"),
      seatState("07","subject-07","shared-alias"),
      seatState("08","subject-08","shared-alias"),
      workOrder(),
      execEvent("ev-result","result",NOW-1000,"readback",{resultType:"artifact-readback",artifactRef:"artifact-fiction",readbackText:"readback-fiction",evidenceRef:"readback-fiction"}),
      execEvent("ev-claim","claim",NOW-9000,"claim",{evidenceRef:"claim-fiction"}),
      execEvent("ev-claim","claim",NOW-9000,"claim",{evidenceRef:"claim-fiction"}), // 跨页/重复同内容
    ],"page-2"),
    page([
      execEvent("ev-exec","dispatch",NOW-7000,"executing",{note:"fiction"}),
      execEvent("ev-submit","delivery",NOW-5000,"deliver",{evidenceRef:"deliver-fiction",artifactRef:"artifact-fiction"}),
      reviewEvent(),
      execEvent("ev-final","result",NOW-500,"complete",{artifactRef:"artifact-fiction",readbackText:"final-fiction",evidenceRef:"final-fiction",outcome:"done-fiction"}),
    ],"page-1"),
  ];
  const built=buildFrom(pages);
  assert.equal(built.stats.duplicates>=1,true,"重复正式记录必须计数去重");
  const snapshot=built.snapshot;
  const task=taskOf(snapshot,"T-FORMAL-1");
  assert.ok(task,"工单必须进入重建快照");
  assert.deepEqual((task.progress??[]).map((item)=>item.stage),["routed","claimed","executing","submitted","readback","completed"]);
  assert.equal(task.generation,1);
  assert.equal(task.checkpointKey,"cp-formal-1");
  assert.equal(task.seat,"07");
  assert.equal(task.identitySubjectId,"subject-07");
  assert.equal(task.authorizationId,"auth-07");
  assert.equal(snapshot.reviewAssignments?.length,1,"复核事件只恢复一条分配");
  assert.equal(snapshot.reviewAssignments[0].reviewerSeat,"03");

  const restored=p.restoreH49TeamScheduler(snapshot,{now:()=>NOW});
  const again=await restored.routeTask({taskId:"T-FORMAL-1",capability:"text-inference",requiredSeat:"07",scope:scope(),generation:1,checkpointKey:"cp-formal-1"});
  assert.equal(again.status,"deduped","重建后同工单不得重复派单");
  const review=restored.assignReviewer({taskId:"T-FORMAL-1",executorSeat:"07"});
  assert.equal(review.status,"assigned");
  assert.equal(review.reviewerSeat,"03","复核分配幂等，不重复换人");
});

test("不同身份同名不合并；失效授权与过期身份不恢复权限",async()=>{
  const expired=seatState("07","subject-07-old","shared-alias",{revision:3,
    identity:identity("subject-07-old","shared-alias",{expiresAt:NOW-1}),
    authorizations:[auth("07","subject-07-old",{status:"revoked"})]});
  const pages=[page([
    seatState("03","subject-03","review-alias"),
    seatState("08","subject-08","shared-alias"),
    expired,
    workOrder({seat:"07",requiredSeat:"07",identitySubjectId:"subject-07-old",authorizationId:"auth-07"}),
  ],"identity-page")];
  const built=buildFrom(pages);
  const snapshot=built.snapshot;
  assert.equal(seatOf(snapshot,"07").identity.subjectId,"subject-07-old");
  assert.equal(seatOf(snapshot,"08").identity.subjectId,"subject-08","同名别名不得合并身份主体");
  assert.notEqual(seatOf(snapshot,"07").identity.subjectId,seatOf(snapshot,"08").identity.subjectId);

  const restored=p.restoreH49TeamScheduler(snapshot,{now:()=>NOW});
  const fresh=await restored.routeTask({taskId:"T-FORMAL-NEW",capability:"text-inference",requiredSeat:"07",scope:scope(),generation:1,checkpointKey:"cp-new"});
  assert.notEqual(fresh.status,"routed","撤销授权/过期身份不得恢复为可派单");
  const old=taskOf(snapshot,"T-FORMAL-1");
  assert.ok(old,"旧工单仍保留供回查");
  const resumed=await restored.resumeTask({taskId:old.taskId,generation:old.generation,checkpointKey:old.checkpointKey});
  assert.equal(resumed.status,"blocked");
  assert.notEqual(resumed.task?.progress?.some((item)=>item.stage==="resumed"),true,"失效授权不得记录 resumed");
});

test("不同代次与矛盾终态：旧代次事件不入当前代，completed+failed 先挂起",async()=>{
  const pages=[page([
    seatState("07","subject-07","alias-07"),
    workOrder({recordId:"wo-gen2",revision:4,generation:2,checkpointKey:"cp-gen2",updatedAt:NOW-20000}),
    execEvent("ev-old-gen","claim",NOW-15000,"claim",{evidenceRef:"old-gen"},{task:{decisionId:"D-FORMAL",taskId:"T-FORMAL-1",version:1,operationId:"op-old",sourceEventId:"msg-old"},payload:{action:"claim",generation:1,checkpointKey:"cp-gen1",evidenceRef:"old-gen"}}),
    execEvent("ev-complete","result",NOW-8000,"complete",{outcome:"done-fiction"},{payload:{action:"complete",generation:2,checkpointKey:"cp-gen2",artifactRef:"artifact-gen2",readbackText:"readback-gen2",evidenceRef:"final-gen2",outcome:"done-fiction"}}),
    execEvent("ev-fail","failure",NOW-7000,"fail",{reason:"fiction-fail"},{payload:{action:"fail",generation:2,checkpointKey:"cp-gen2",reason:"fiction-fail"}}),
  ],"gen-page")];
  const built=buildFrom(pages);
  const task=taskOf(built.snapshot,"T-FORMAL-1");
  assert.equal(task.generation,2);
  assert.equal(task.checkpointKey,"cp-gen2");
  assert.equal(task.needsCheck,true,"矛盾终态必须先挂起回查");
  assert.equal(task.progress.some((item)=>item.stage==="completed"),false,"矛盾终态不得落成 completed 事实");
  assert.equal(task.progress.some((item)=>item.stage==="failed"),false,"矛盾终态不得落成 failed 事实");
  assert.ok(built.gaps.some((gap)=>gap.code==="event-generation-mismatch"),"旧代次事件要标缺口不入当前代");
  assert.ok(built.gaps.some((gap)=>gap.code==="conflicting-terminal"),"矛盾终态要标缺口");
  assert.ok(built.suspendedTaskIds.includes("T-FORMAL-1"));

  const restored=p.restoreH49TeamScheduler(built.snapshot,{now:()=>NOW});
  const resumed=await restored.resumeTask({taskId:"T-FORMAL-1",generation:2,checkpointKey:"cp-gen2"});
  assert.equal(resumed.status,"blocked");
  assert.equal(resumed.blockReason,"needs-check","矛盾终态先回查，不得直接续跑");
});

test("真实字段缺口标注不猜值：缺检查点/缺席位状态/缺复核身份都进入 gaps",()=>{
  const pages=[page([
    seatState("07","subject-07","alias-07"),
    {recordType:"work-order",recordId:"wo-missing",revision:1,updatedAt:NOW-1000,taskId:"T-MISSING-FIELDS",capability:"text-inference",seat:"07",scope:scope()},
    {recordType:"review-event",recordId:"rec-review-bad",revision:1,updatedAt:NOW-900,review:{taskId:"T-MISSING-FIELDS",executorSeat:"07",status:"assigned",assignedAt:NOW-900}},
  ],"gap-page")];
  const built=buildFrom(pages);
  const codes=built.gaps.map((gap)=>gap.code);
  assert.ok(codes.includes("work-order-missing-checkpoint"),"缺 checkpointKey 必须标缺口");
  assert.ok(codes.includes("work-order-missing-generation"),"缺 generation 必须标缺口");
  assert.ok(codes.includes("seat-state-missing"),"缺席位状态必须标缺口且不补默认权限");
  assert.ok(codes.includes("review-missing-reviewer"),"复核事件缺复核人必须标缺口");
  assert.equal(taskOf(built.snapshot,"T-MISSING-FIELDS"),undefined,"缺关键字段的工单不得猜值恢复");
  const seats=built.snapshot.seats.filter((seat)=>seat.status==="active" && seat.identity?.subjectId);
  assert.deepEqual(seats.map((seat)=>seat.seat),["07"],"只有合格席位状态可恢复身份");
});

test("授权范围/期限缺字段或非法格式挂起该授权，不放宽且不影响其他席位三入口",async()=>{
  const badScope={...auth("07","subject-07"),scope:undefined};
  const badValidity={...auth("08","subject-08"),validUntilMs:"soon"};
  const explicitUnlimited={...auth("09","subject-09"),validUntilMs:null};
  const taskFor=(taskId,seat,subjectId,authId,checkpointKey)=>workOrder({taskId,recordId:`wo-${taskId}`,seat,requiredSeat:seat,identitySubjectId:subjectId,authorizationId:authId,checkpointKey});
  const eventFor=(taskId,kind,at,action)=>execEvent(`ev-${taskId}-${action}`,kind,at,action,{evidenceRef:`ev-${taskId}`,artifactRef:`artifact-${taskId}`,readbackText:`readback-${taskId}`,outcome:`outcome-${taskId}`},{task:{decisionId:"D-FORMAL",taskId,version:1,operationId:`op-${taskId}-${action}`,sourceEventId:`msg-${taskId}-${action}`},payload:{action,evidenceRef:`ev-${taskId}`,artifactRef:`artifact-${taskId}`,readbackText:`readback-${taskId}`,outcome:`outcome-${taskId}`}});
  const pages=[page([
    seatState("03","subject-03","review-alias"),
    seatState("07","subject-07","alias-07",{authorizations:[badScope]}),
    seatState("08","subject-08","alias-08",{authorizations:[badValidity]}),
    seatState("09","subject-09","alias-09",{authorizations:[explicitUnlimited]}),
    taskFor("T-BAD-SCOPE","07","subject-07","auth-07","cp-bad-scope"),
    taskFor("T-BAD-VALIDITY","08","subject-08","auth-08","cp-bad-validity"),
    taskFor("T-UNLIMITED","09","subject-09","auth-09","cp-unlimited"),
    eventFor("T-UNLIMITED","result",NOW-1000,"complete"),
    eventFor("T-UNLIMITED","claim",NOW-20000,"claim"), // 较老有效事件乱序到达，仍按时间落在 routed 后
  ],"hardening-page")];
  const built=buildFrom(pages);
  const codes=built.gaps.map((gap)=>gap.code);
  assert.ok(codes.includes("authorization-scope-missing"),"缺 scope 不得回落空对象当通配");
  assert.ok(codes.includes("authorization-invalid-validity"),"非法 validUntilMs 不得降为不限期");
  const snapshot=built.snapshot;
  assert.equal(seatOf(snapshot,"07").authorizations.length,0,"缺范围授权整条挂起");
  assert.equal(seatOf(snapshot,"08").authorizations.length,0,"非法期限授权整条挂起");
  assert.equal(seatOf(snapshot,"09").authorizations.length,1,"显式 null 不限期才保留");
  assert.equal(seatOf(snapshot,"09").authorizations[0].validUntilMs,undefined);
  const unlimited=taskOf(snapshot,"T-UNLIMITED");
  assert.deepEqual((unlimited.progress??[]).map((item)=>item.stage),["routed","claimed","completed"],"乱序老事件按时间排序不覆盖新终态");

  const restored=p.restoreH49TeamScheduler(snapshot,{now:()=>NOW});
  const badScopeRoute=await restored.routeTask({taskId:"T-HARD-NEW-07",capability:"text-inference",requiredSeat:"07",scope:scope(),generation:1,checkpointKey:"cp-new-07"});
  const badValidityRoute=await restored.routeTask({taskId:"T-HARD-NEW-08",capability:"text-inference",requiredSeat:"08",scope:scope(),generation:1,checkpointKey:"cp-new-08"});
  const healthyRoute=await restored.routeTask({taskId:"T-HARD-NEW-09",capability:"text-inference",requiredSeat:"09",scope:scope(),generation:1,checkpointKey:"cp-new-09"});
  assert.notEqual(badScopeRoute.status,"routed");
  assert.notEqual(badValidityRoute.status,"routed");
  assert.equal(healthyRoute.status,"routed","异常授权挂起不影响其他席位");
  const badResume=await restored.resumeTask({taskId:"T-BAD-SCOPE",generation:1,checkpointKey:"cp-bad-scope"});
  const badValidityResume=await restored.resumeTask({taskId:"T-BAD-VALIDITY",generation:1,checkpointKey:"cp-bad-validity"});
  assert.equal(badResume.status,"blocked");
  assert.equal(badValidityResume.status,"blocked");
  const review=restored.assignReviewer({taskId:"T-UNLIMITED",executorSeat:"09"});
  assert.equal(review.status,"assigned");
  assert.equal(review.reviewerSeat,"03","异人复核入口仍只分给独立合格席位");
});

test("0613C 执行到复核复盘兼容：回声/仅入队/缺原件/同主体换席不算完成，恢复不重复分配",async()=>{
  const chainEvent=(id,kind,at,action,payload={},over={})=>execEvent(id,kind,at,action,payload,{task:{decisionId:"D-CHAIN",taskId:"T-CHAIN",version:1,operationId:`op-${id}`,sourceEventId:`msg-${id}`},payload:{action,...payload},...over});
  const strictEvent=(id,kind,at,action,payload={})=>execEvent(id,kind,at,action,payload,{task:{decisionId:"D-STRICT",taskId:"T-STRICT",version:1,operationId:`op-${id}`,sourceEventId:`msg-${id}`},payload:{action,...payload}});
  const pages=[page([
    seatState("03","subject-03","review-alias"),
    seatState("07","subject-07","alias-07"),
    workOrder({taskId:"T-CHAIN",recordId:"wo-chain",seat:"07",requiredSeat:"07",identitySubjectId:"subject-07",authorizationId:"auth-07",checkpointKey:"cp-chain"}),
    workOrder({taskId:"T-NEXT",recordId:"wo-next",seat:"07",requiredSeat:"07",identitySubjectId:"subject-07",authorizationId:"auth-07",checkpointKey:"cp-next",knowledgeRefs:["K-RETRO-1"]}),
    workOrder({taskId:"T-NEXT-2",recordId:"wo-next-2",seat:"07",requiredSeat:"07",identitySubjectId:"subject-07",authorizationId:"auth-07",checkpointKey:"cp-next-2"}),
    workOrder({taskId:"T-STRICT",recordId:"wo-strict",seat:"07",requiredSeat:"07",identitySubjectId:"subject-07",authorizationId:"auth-07",checkpointKey:"cp-strict"}),
    {recordType:"knowledge",recordId:"knowledge-K-RETRO-1",revision:1,updatedAt:NOW-1400,knowledgeId:"K-RETRO-1",status:"active",currentVersion:1,
      review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW-1400},permission:{projects:["h49-formal-fiction"],stores:["store-formal-a"],channels:["feishu-fiction"],seats:["07"]},
      applicability:{validFrom:NOW-2000,validUntil:NOW+86400000},sourceRefs:[{type:"decision",id:"D-CHAIN",businessTime:NOW-5000}],task:{decisionId:"D-CHAIN",taskId:"T-CHAIN",version:1}},
    reviewEvent({taskId:"T-CHAIN",executorSeat:"07",reviewerSeat:"03",reviewerSubjectId:"subject-03",generation:1,checkpointKey:"cp-chain",assignedAt:NOW-6000,key:"task:T-CHAIN"}),
    {recordType:"review-event",recordId:"rec-review-same",revision:1,updatedAt:NOW-5000,review:{taskId:"T-STRICT",executorSeat:"07",reviewerSeat:"08",reviewerSubjectId:"subject-07",generation:1,checkpointKey:"cp-strict",status:"assigned",assignedAt:NOW-5000,key:"task:T-STRICT",independent:false,reason:"same-subject-fiction",checks:["formal"]}},
    strictEvent("ev-strict-echo","result",NOW-4000,"complete",{echo:true,artifactRef:"artifact-strict",readbackText:"readback-strict",evidenceRef:"echo-strict",outcome:"echo"}),
    strictEvent("ev-strict-queue","result",NOW-3900,"complete",{outboxStatus:"queued",artifactRef:"artifact-strict",readbackText:"readback-strict",evidenceRef:"queue-strict",outcome:"queue"}),
    strictEvent("ev-strict-noorig","result",NOW-3800,"complete",{readbackText:"readback-strict",evidenceRef:"noorig-strict",outcome:"noorig"}),
    chainEvent("ev-chain-claim","claim",NOW-8000,"claim",{evidenceRef:"claim-chain"}),
    chainEvent("ev-chain-deliver","delivery",NOW-7000,"deliver",{evidenceRef:"deliver-chain",artifactRef:"artifact-chain",receiptText:"receipt-chain"}),
    chainEvent("ev-chain-readback","result",NOW-5000,"readback",{resultType:"artifact-readback",artifactRef:"artifact-chain",readbackText:"readback-chain",evidenceRef:"rb-chain"}),
    chainEvent("ev-chain-complete","result",NOW-3000,"complete",{artifactRef:"artifact-chain",readbackText:"final-chain",evidenceRef:"final-chain",outcome:"done-chain"}),
    chainEvent("ev-chain-observation","observation",NOW-2000,"observe",{summary:"observation-chain"}),
    chainEvent("ev-chain-retro","retrospective",NOW-1500,"retrospect",{outcome:"retro-chain"},{relations:{knowledgeIds:["K-RETRO-1"],resultRef:"knowledge|K-RETRO-1|v1"},sourceRefs:[{type:"h47-event-message",id:"msg-ev-chain-retro"},{type:"knowledge",id:"K-RETRO-1",businessTime:NOW-1400}]}),
    chainEvent("ev-chain-next","next-action",NOW-1000,"next",{evidenceRef:"next-chain"},{task:{decisionId:"D-CHAIN",taskId:"T-NEXT",version:1,operationId:"op-ev-chain-next",sourceEventId:"msg-ev-chain-next"},relations:{knowledgeIds:["K-RETRO-1"],nextTaskId:"T-NEXT-2",resultRef:"usage|D-CHAIN/T-NEXT"},sourceRefs:[{type:"h47-event-message",id:"msg-ev-chain-next"},{type:"knowledge",id:"K-RETRO-1",businessTime:NOW-1300}]}),
  ],"chain-page")];
  const built=buildFrom(pages);
  const codes=built.gaps.map((gap)=>gap.code);
  for(const code of ["execution-event-echo-only","execution-event-only-enqueued","execution-event-missing-original","review-same-subject"]) assert.ok(codes.includes(code),code);
  const chain=taskOf(built.snapshot,"T-CHAIN");
  assert.deepEqual((chain.progress??[]).map((item)=>item.stage),["routed","claimed","submitted","readback","completed"]);
  assert.equal(chain.knowledgeRefs,undefined,"生产任务自身不复用其后续复盘知识");
  assert.deepEqual(taskOf(built.snapshot,"T-NEXT").knowledgeRefs,["K-RETRO-1"]);
  assert.equal(taskOf(built.snapshot,"T-STRICT").progress.some((item)=>item.stage==="completed"),false,"回声/仅入队/缺原件不得算完成");
  assert.equal(built.snapshot.reviewAssignments.length,1);
  assert.equal(built.snapshot.reviewAssignments[0].reviewerSeat,"03");
  const restored=p.restoreH49TeamScheduler(built.snapshot,{now:()=>NOW});
  assert.equal((await restored.routeTask({taskId:"T-CHAIN",capability:"text-inference",requiredSeat:"07",scope:scope(),generation:1,checkpointKey:"cp-chain"})).status,"deduped");
  assert.equal(restored.assignReviewer({taskId:"T-CHAIN",executorSeat:"07"}).reviewerSeat,"03");
  assert.equal(restored.assignReviewer({taskId:"T-CHAIN",executorSeat:"07"}).reviewerSeat,"03");
  assert.equal(restored.snapshot().reviewAssignments.length,1,"恢复后复核分配不重复");
});

test("0721C 证据链与知识复用：expectedRevision冲突不覆盖，复盘↔下一单双向关联，撤权/删除/仅文本不复用",async()=>{
  const ev=(id,kind,at,action,payload={},over={})=>execEvent(id,kind,at,action,payload,{task:{decisionId:"D-EVID",taskId:"T-EVID",version:1,operationId:`op-${id}`,sourceEventId:`msg-${id}`},payload:{action,...payload},...over});
  const knowledgeOk={recordType:"knowledge",recordId:"knowledge-K-EVID-OK",revision:1,updatedAt:NOW-1200,knowledgeId:"K-EVID-OK",status:"active",currentVersion:1,
    review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW-1200},permission:{projects:["h49-formal-fiction"],stores:["store-formal-a"],channels:["feishu-fiction"],seats:["07"]},
    applicability:{validFrom:NOW-3000,validUntil:NOW+86400000},sourceRefs:[{type:"decision",id:"D-EVID",businessTime:NOW-6000}],task:{decisionId:"D-EVID",taskId:"T-EVID",version:1}};
  const knowledgeBad={recordType:"knowledge",recordId:"knowledge-K-EVID-BAD",revision:1,updatedAt:NOW-1100,knowledgeId:"K-EVID-BAD",status:"revoked",currentVersion:1,
    review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW-1100},permission:{projects:["h49-formal-fiction"],stores:["store-formal-a"],channels:["feishu-fiction"],seats:["08"]},
    applicability:{validFrom:NOW-3000,validUntil:NOW+86400000},sourceRefs:[{type:"decision",id:"D-EVID",businessTime:NOW-6000}],task:{decisionId:"D-EVID",taskId:"T-EVID",version:1}};
  const reviewActor={seat:"03",accountAlias:"review-alias",identity:{verified:true,verifier:"lark-bot",subjectId:"subject-03",verifiedAt:NOW-20000,expiresAt:NOW+86400000}};
  const pages=[page([
    seatState("03","subject-03","review-alias"),
    seatState("07","subject-07","alias-07"),
    seatState("08","subject-08","alias-08"),
    workOrder({taskId:"T-EVID",recordId:"wo-evid",seat:"07",requiredSeat:"07",identitySubjectId:"subject-07",authorizationId:"auth-07",checkpointKey:"cp-evid"}),
    workOrder({taskId:"T-EVID-NEXT",recordId:"wo-evid-next",seat:"07",requiredSeat:"07",identitySubjectId:"subject-07",authorizationId:"auth-07",checkpointKey:"cp-next",knowledgeRefs:["K-EVID-OK"]}),
    workOrder({taskId:"T-EVID-NEXT-2",recordId:"wo-evid-next-2",seat:"07",requiredSeat:"07",identitySubjectId:"subject-07",authorizationId:"auth-07",checkpointKey:"cp-next-2"}),
    workOrder({taskId:"T-BAD-NEXT",recordId:"wo-bad-next",seat:"08",requiredSeat:"08",identitySubjectId:"subject-08",authorizationId:"auth-08",checkpointKey:"cp-bad",knowledgeRefs:["K-EVID-BAD"]}),
    workOrder({taskId:"T-BAD-NEXT-2",recordId:"wo-bad-next-2",seat:"08",requiredSeat:"08",identitySubjectId:"subject-08",authorizationId:"auth-08",checkpointKey:"cp-bad-2"}),
    workOrder({taskId:"T-NOAUTH",recordId:"wo-noauth",seat:"07",requiredSeat:"07",authorizationId:undefined,identitySubjectId:undefined,checkpointKey:"cp-noauth",knowledgeRefs:["K-EVID-OK"]}),
    workOrder({taskId:"T-TEXT-NEXT",recordId:"wo-text-next",seat:"07",requiredSeat:"07",identitySubjectId:"subject-07",authorizationId:"auth-07",checkpointKey:"cp-text",status:"routed",note:"text mentions K-EVID-OK only"}),
    knowledgeOk,
    knowledgeBad,
    ev("ev-e-claim","claim",NOW-10000,"claim",{evidenceRef:"claim-evid"}),
    ev("ev-e-deliver","delivery",NOW-9000,"deliver",{evidenceRef:"deliver-evid",artifactRef:"artifact-evid",receiptText:"receipt-evid"}),
    ev("ev-e-review","review",NOW-8000,"review",{verdict:"pass",note:"pass-fiction",evidenceRef:"review-evid"},{actor:reviewActor}),
    ev("ev-e-observe","observation",NOW-7000,"observe",{summary:"observation-evid",evidenceRef:"obs-evid"}),
    ev("ev-e-retro","retrospective",NOW-6000,"retrospect",{outcome:"retro-ok",sampleSufficient:true},{relations:{knowledgeIds:["K-EVID-OK"],resultRef:"knowledge|K-EVID-OK|v1"},sourceRefs:[{type:"h47-event-message",id:"msg-ev-e-retro"},{type:"knowledge",id:"K-EVID-OK",businessTime:NOW-5900}]}),
    ev("ev-e-next","next-action",NOW-5000,"next",{evidenceRef:"next-evid"},{task:{decisionId:"D-EVID",taskId:"T-EVID-NEXT",version:1,operationId:"op-ev-e-next",sourceEventId:"msg-ev-e-next"},relations:{knowledgeIds:["K-EVID-OK"],nextTaskId:"T-EVID-NEXT-2",resultRef:"usage|D-EVID/T-EVID-NEXT"},sourceRefs:[{type:"h47-event-message",id:"msg-ev-e-next"},{type:"knowledge",id:"K-EVID-OK",businessTime:NOW-4900}]}),
    ev("ev-e-retro-bad","retrospective",NOW-4800,"retrospect",{outcome:"retro-bad",sampleSufficient:false},{relations:{knowledgeIds:["K-EVID-BAD"],resultRef:"knowledge|K-EVID-BAD|v1"},sourceRefs:[{type:"h47-event-message",id:"msg-ev-e-retro-bad"},{type:"knowledge",id:"K-EVID-BAD",businessTime:NOW-4700}]}),
    ev("ev-e-next-bad","next-action",NOW-4600,"next",{evidenceRef:"next-bad"},{task:{decisionId:"D-EVID",taskId:"T-BAD-NEXT",version:1,operationId:"op-ev-e-next-bad",sourceEventId:"msg-ev-e-next-bad"},relations:{knowledgeIds:["K-EVID-BAD"],nextTaskId:"T-BAD-NEXT-2",resultRef:"usage|D-EVID/T-BAD-NEXT"},sourceRefs:[{type:"h47-event-message",id:"msg-ev-e-next-bad"},{type:"knowledge",id:"K-EVID-BAD",businessTime:NOW-4500}]}),
    ev("ev-e-write","result",NOW-4000,"complete",{artifactRef:"artifact-evid",readbackText:"final-evid",evidenceRef:"final-evid",outcome:"done-evid"}),
    {...ev("ev-rev-conflict","result",NOW-4500,"readback",{resultType:"artifact-readback",artifactRef:"artifact-evid",readbackText:"rb-conflict",evidenceRef:"rb-conflict"}),recordId:"rec-rev-a",event:{...ev("ev-rev-conflict","result",NOW-4500,"readback",{resultType:"artifact-readback",artifactRef:"artifact-evid",readbackText:"rb-conflict",evidenceRef:"rb-conflict"}).event,expectedRevision:1}},
    {...ev("ev-rev-conflict","result",NOW-4500,"readback",{resultType:"artifact-readback",artifactRef:"artifact-evid",readbackText:"rb-conflict",evidenceRef:"rb-conflict"}),recordId:"rec-rev-b",event:{...ev("ev-rev-conflict","result",NOW-4500,"readback",{resultType:"artifact-readback",artifactRef:"artifact-evid",readbackText:"rb-conflict",evidenceRef:"rb-conflict"}).event,expectedRevision:2}},
  ],"evidence-page")];
  const built=buildFrom(pages);
  const codes=built.gaps.map((gap)=>gap.code);
  for(const code of ["execution-event-expected-revision-conflict","knowledge-not-active","knowledge-ref-missing-authorization"]) assert.ok(codes.includes(code),code);
  const evid=taskOf(built.snapshot,"T-EVID");
  assert.deepEqual((evid.progress??[]).map((item)=>item.stage),["routed","claimed","submitted","completed"],"expectedRevision冲突事件不得覆盖进度");
  assert.equal((evid.progress??[]).some((item)=>String(item.note).includes("ev-rev-conflict")),false);
  const kinds=(evid.evidenceChain??[]).map((item)=>item.kind);
  for(const kind of ["submitted","review","observation","retrospective","completed"]) assert.ok(kinds.includes(kind),kind);
  const next=taskOf(built.snapshot,"T-EVID-NEXT");
  const nextKinds=(next.evidenceChain??[]).map((item)=>item.kind);
  for(const kind of ["next-action","knowledge-reuse"]) assert.ok(nextKinds.includes(kind),kind);
  assert.deepEqual(next.knowledgeRefs,["K-EVID-OK"],"复盘知识与下一单必须双向可验证后才复用");
  assert.ok((next.evidenceChain??[]).some((item)=>item.kind==="knowledge-reuse"&&item.ref==="K-EVID-OK"));
  const bad=taskOf(built.snapshot,"T-BAD-NEXT");
  assert.equal(bad.knowledgeRefs,undefined,"已撤权知识不得复用");
  const noauth=taskOf(built.snapshot,"T-NOAUTH");
  assert.equal(noauth.knowledgeRefs,undefined,"缺授权工单不得复用知识");
  assert.equal(noauth.needsCheck,true);
  const text=taskOf(built.snapshot,"T-TEXT-NEXT");
  assert.equal(text.knowledgeRefs,undefined,"仅文本提及不得复用");
  const board=p.renderH49TeamBoard(built.snapshot);
  assert.ok(board.includes("K-EVID-OK")&&board.includes("ev-e-retro")&&board.includes("ev-e-next"),"现有界面必须能看到证据链");
  const restored=p.restoreH49TeamScheduler(built.snapshot,{now:()=>NOW});
  const restoredNext=restored.snapshot().tasks.find((item)=>item.taskId==="T-EVID-NEXT");
  assert.ok((restoredNext?.evidenceChain??[]).some((item)=>item.kind==="knowledge-reuse"&&item.ref==="K-EVID-OK"),"证据链须随 h49-team-v1 恢复");
});
