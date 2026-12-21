import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H49-C 加固虚构样例：额度错误分类、分能力恢复、指挥接管、任务续接、规则兜底与可见状态。
const result=await build({stdin:{contents:'export * from "./src/prism-h49-team";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const NOW=Date.parse("2026-12-19T23:10:00+08:00");

function scope(over={}){
  return {projectIds:["h49-isolated"],storeIds:["store-fiction-a"],channels:["douyin-fiction"],entities:["store-fiction-a"],platforms:["douyin-fiction"],...over};
}
function authorization(id,seat,capabilities=["text-inference","image","tool","feishu-readwrite"],over={}){
  return {authorizationId:id,seat,capabilities,scope:scope(),validUntilMs:NOW+86400000,status:"active",...over};
}
function identity(subjectId){
  return {subjectId,accountAlias:`alias-${subjectId}`,verifier:"test-fixture",verifiedAt:NOW-1000};
}
function bindInput(seat,subjectId,authId,capabilities=["text-inference","image","tool","feishu-readwrite"]){
  return {seat,role:seat==="07"?"投放直播增长":seat==="08"?"品牌营销策划":"经营数据分析",identity:identity(subjectId),capabilities,authorizations:[authorization(authId,seat,capabilities)]};
}
function task(over={}){
  return {taskId:"T-H49-HARD",capability:"text-inference",scope:scope(),generation:1,...over};
}
function deferred(){
  let resolve,reject;
  const promise=new Promise((res,rej)=>{resolve=res;reject=rej});
  return {promise,resolve,reject};
}
function providerOk(req,over={}){
  return {ok:true,identitySubjectId:req.identitySubjectId,authorizationId:req.authorizationId,authorizationVersion:req.authorizationVersion,scope:req.scope,capabilities:[req.capability],quotaState:"ok",checkedAt:NOW,evidenceRef:"verify-race-fiction",...over};
}

test("额度错误分类：401查身份、403查权限、429分限流与额度、超时不算欠费",()=>{
  const cases=[
    [{status:401,code:"unauthorized"},"identity"],
    [{status:403,code:"forbidden"},"permission"],
    [{status:429,code:"rate_limit"},"rate-limit"],
    [{status:429,code:"quota_exceeded"},"quota-exhausted"],
    [{kind:"timeout",message:"deadline exceeded"},"timeout"],
    [{status:503,code:"service_unavailable"},"service-unavailable"],
  ];
  for(const [input,want] of cases){
    const actual=p.classifyH49QuotaError(input);
    assert.equal(actual.class,want,JSON.stringify(input));
    assert.equal(typeof actual.retryable,"boolean");
    assert.equal(typeof actual.billingSuspected,"boolean");
  }
  assert.equal(p.classifyH49QuotaError({kind:"timeout"}).billingSuspected,false,"超时不得记为欠费");
  assert.equal(p.classifyH49QuotaError({status:429,code:"quota_exceeded"}).billingSuspected,true,"明确额度不足才标欠费嫌疑");
});

test("额度按能力隔离：文本耗尽不挡图片，恢复后同任务号可续跑，未知余量不当零",async()=>{
  const scheduler=p.createH49TeamScheduler({now:()=>NOW});
  scheduler.bindSeat(bindInput("07","subject-07","auth-07-live"));
  scheduler.recordQuota({seat:"07",capability:"text-inference",remainingPercent:0,state:"exhausted",observedAt:NOW,evidenceRef:"quota-07-text"});
  scheduler.recordQuota({seat:"07",capability:"image",remainingPercent:30,state:"priority-own",observedAt:NOW,evidenceRef:"quota-07-image"});
  scheduler.recordQuota({seat:"02",capability:"browser",remainingPercent:null,observedAt:NOW,evidenceRef:"quota-02-browser"});

  const image=await scheduler.routeTask(task({taskId:"T-H49-IMG",requiredSeat:"07",capability:"image"}));
  assert.equal(image.status,"routed");
  assert.equal(image.seat,"07");
  assert.equal(image.capacityState,"priority-own");

  const blocked=await scheduler.routeTask(task({taskId:"T-H49-TEXT",requiredSeat:"07"}));
  assert.equal(blocked.status,"quota-blocked");
  assert.equal(blocked.seat,undefined);

  const unknown=await scheduler.routeTask(task({taskId:"T-H49-UNKNOWN",requiredSeat:"02",capability:"browser"}));
  assert.equal(unknown.status,"routed","余量未知不是零，不得按耗尽阻断");
  assert.equal(unknown.capacityState,"unknown");

  scheduler.recordQuota({seat:"02",capability:"login",errorClass:"identity",observedAt:NOW,evidenceRef:"quota-02-login-401"});
  const identityBlocked=await scheduler.routeTask(task({taskId:"T-H49-401",requiredSeat:"02",capability:"login"}));
  assert.equal(identityBlocked.status,"authorization-blocked","401身份异常应查身份/授权，不记为额度耗尽");

  scheduler.recordQuota({seat:"07",capability:"text-inference",remainingPercent:60,state:"ok",observedAt:NOW+1000,evidenceRef:"quota-07-text-recovered"});
  const recovered=await scheduler.routeTask(task({taskId:"T-H49-TEXT",requiredSeat:"07"}));
  assert.equal(recovered.status,"routed");
  assert.equal(recovered.seat,"07");
  assert.equal(recovered.authorizationId,"auth-07-live");
});

test("林岚与06专用通道均不可用时进入非模型固定规则，模型路径计数为零",()=>{
  assert.equal(p.decideH49Commander({linlan:"available",m06:"available"}).commander,"linlan");
  assert.equal(p.decideH49Commander({linlan:"available",m06:"available"}).mode,"model");
  const m06=p.decideH49Commander({linlan:"unavailable",m06:"available"});
  assert.equal(m06.commander,"m06");
  assert.equal(m06.mode,"model");
  assert.equal(m06.channel,"06-independent-sidechat");
  const rules=p.decideH49Commander({linlan:"unavailable",m06:"unavailable"});
  assert.equal(rules.commander,"rules");
  assert.equal(rules.mode,"rule");
  assert.equal(rules.canApproveNewActions,false,"规则模式不得替主理人批准新动作");

  const plan=p.planH49RuleExecution({businessDate:"2026-12-19",stores:["store-fiction-a"],channels:["douyin-fiction"],platforms:["douyin-fiction"]});
  assert.equal(plan.mode,"rule");
  assert.equal(plan.plannedModelCalls,0,"固定规则规划可声明零模型计划");
  assert.equal(plan.modelCalls,"unknown","无实测执行证据时模型次数必须未知");
  assert.equal(plan.executionEvidence.takenOver,false,"无执行端回执不得报已接管");
  for(const step of ["collect","dedupe","match-template","check-authorization","execute","readback","report","reconcile"]){
    assert.ok(plan.steps.includes(step),`缺少固定规则规划步骤 ${step}`);
  }
});

test("任务按原任务号从检查点续接，旧代次和错检查点不得提交",async()=>{
  const scheduler=p.createH49TeamScheduler({now:()=>NOW});
  const first=await scheduler.routeTask(task({taskId:"T-H49-CONT",requiredSeat:"02",generation:1}));
  assert.equal(first.status,"routed");
  assert.equal(first.checkpointKey,"T-H49-CONT:g1");

  const claimed=scheduler.recordTaskProgress({taskId:"T-H49-CONT",generation:1,checkpointKey:first.checkpointKey,stage:"claimed",at:NOW,note:"虚构领取"});
  assert.equal(claimed.status,"recorded");

  const staleRoute=await scheduler.routeTask(task({taskId:"T-H49-CONT",requiredSeat:"02",generation:0}));
  assert.equal(staleRoute.status,"stale-generation");
  const staleResume=await scheduler.resumeTask({taskId:"T-H49-CONT",generation:0,checkpointKey:first.checkpointKey});
  assert.equal(staleResume.status,"stale-generation");
  const wrongCheckpoint=await scheduler.resumeTask({taskId:"T-H49-CONT",generation:1,checkpointKey:"T-H49-CONT:g9"});
  assert.equal(wrongCheckpoint.status,"checkpoint-mismatch");

  const resumed=await scheduler.resumeTask({taskId:"T-H49-CONT",generation:1,checkpointKey:first.checkpointKey});
  assert.equal(resumed.status,"resumed");
  assert.equal(resumed.task.seat,"02");
  assert.equal(resumed.verification.mode,"simulated","未注入真实复核时必须标注模拟复核");

  const next=await scheduler.routeTask(task({taskId:"T-H49-CONT",requiredSeat:"02",generation:2}));
  assert.equal(next.status,"routed");
  assert.equal(next.generation,2);
  assert.equal(next.checkpointKey,"T-H49-CONT:g2");
  const oldResume=await scheduler.resumeTask({taskId:"T-H49-CONT",generation:1,checkpointKey:first.checkpointKey});
  assert.equal(oldResume.status,"stale-generation","新代次激活后旧检查点不得续跑");
});

test("续跑前复核身份、授权范围、绑定、能力和额度；撤回或不可用不记录resumed",async()=>{
  const scheduler=p.createH49TeamScheduler({now:()=>NOW});
  const quotaTask=await scheduler.routeTask(task({taskId:"T-H49-RESUME-QUOTA",requiredSeat:"02"}));
  scheduler.recordQuota({seat:"02",capability:"text-inference",state:"exhausted",observedAt:NOW,evidenceRef:"quota-02-resume-fiction"});
  const quotaBlocked=await scheduler.resumeTask({taskId:quotaTask.taskId,generation:1,checkpointKey:quotaTask.checkpointKey});
  assert.equal(quotaBlocked.status,"blocked");
  assert.equal(quotaBlocked.blockReason,"quota-unavailable");
  assert.equal(quotaBlocked.task.progress?.some((item)=>item.stage==="resumed")??false,false,"额度不可用不得记录resumed");

  const revokedTask=await scheduler.routeTask(task({taskId:"T-H49-RESUME-REVOKE",requiredSeat:"02",capability:"browser"}));
  const revoked=scheduler.revokeAuthorization({seat:"02",authorizationId:revokedTask.authorizationId,reason:"虚构授权撤回"});
  assert.equal(revoked.status,"revoked");
  const authBlocked=await scheduler.resumeTask({taskId:revokedTask.taskId,generation:1,checkpointKey:revokedTask.checkpointKey});
  assert.equal(authBlocked.status,"blocked");
  assert.equal(authBlocked.blockReason,"authorization-unavailable");

  const noCheckpointTask=await scheduler.routeTask(task({taskId:"T-H49-RESUME-NOCHECKPOINT",requiredSeat:"03",capability:"text-inference"}));
  const missing=await scheduler.resumeTask({taskId:noCheckpointTask.taskId,generation:1});
  assert.notEqual(missing.status,"resumed","缺检查点不得无条件续跑");
  assert.equal(missing.blockReason,"missing-checkpoint");
});

test("续跑真实复核契约：注入提供方须回同一身份/授权/能力/额度，拒绝或畸形都阻断",async()=>{
  const calls=[];
  const scheduler=p.createH49TeamScheduler({
    now:()=>NOW,
    verifyResume:async(req)=>{
      calls.push(req);
      return {
        ok:true,
        identitySubjectId:req.identitySubjectId,
        authorizationId:req.authorizationId,
        authorizationVersion:req.authorizationVersion,
        scope:req.scope,
        capabilities:[req.capability],
        quotaState:"ok",
        checkedAt:NOW,
        evidenceRef:"verify-fiction-1",
      };
    },
  });
  const routed=await scheduler.routeTask(task({taskId:"T-H49-RESUME-PROVIDER",requiredSeat:"02"}));
  const resumed=await scheduler.resumeTask({taskId:routed.taskId,generation:1,checkpointKey:routed.checkpointKey});
  assert.equal(resumed.status,"resumed");
  assert.equal(resumed.verification.mode,"provider");
  assert.equal(resumed.verification.evidenceRef,"verify-fiction-1");
  assert.equal(calls.length,1);
  assert.equal(calls[0].taskId,"T-H49-RESUME-PROVIDER");
  assert.equal(calls[0].identitySubjectId,"seat-02-subject");
  assert.equal(calls[0].authorizationId,routed.authorizationId);

  const bad=p.createH49TeamScheduler({now:()=>NOW,verifyResume:async()=>({ok:true,identitySubjectId:"other-subject",authorizationId:"auth-02-default"})});
  const badTask=await bad.routeTask(task({taskId:"T-H49-RESUME-BAD",requiredSeat:"02"}));
  const badResume=await bad.resumeTask({taskId:badTask.taskId,generation:1,checkpointKey:badTask.checkpointKey});
  assert.equal(badResume.status,"blocked");
  assert.equal(badResume.blockReason,"provider-rejected");

  const malformed=p.createH49TeamScheduler({now:()=>NOW,verifyResume:async()=>({ok:true})});
  const malformedTask=await malformed.routeTask(task({taskId:"T-H49-RESUME-MALFORMED",requiredSeat:"02"}));
  const malformedResume=await malformed.resumeTask({taskId:malformedTask.taskId,generation:1,checkpointKey:malformedTask.checkpointKey});
  assert.equal(malformedResume.status,"blocked");
  assert.equal(malformedResume.blockReason,"provider-rejected");
});

test("可见状态快照和看板包含十一席绑定、额度、任务代次与规则兜底标记",async()=>{
  const scheduler=p.createH49TeamScheduler({now:()=>NOW});
  scheduler.bindSeat(bindInput("09","subject-09","auth-09-analysis"));
  scheduler.recordQuota({seat:"09",capability:"text-inference",remainingPercent:8,state:"critical",observedAt:NOW,evidenceRef:"quota-09-fiction"});
  await scheduler.routeTask(task({taskId:"T-H49-VISIBLE",requiredSeat:"09",generation:3}));
  scheduler.recordTaskProgress({taskId:"T-H49-VISIBLE",generation:3,checkpointKey:"T-H49-VISIBLE:g3",stage:"executing",at:NOW});
  const snapshot=scheduler.snapshot();
  assert.equal(snapshot.schema,"h49-team-v1");
  assert.equal(snapshot.seats.length,11,"十一席都必须可见，含待绑定岗位");
  assert.equal(snapshot.seats.filter((seat)=>seat.status==="pending-binding").length,2,"07/08未绑定仍显示待绑定");
  const html=p.renderH49TeamBoard(snapshot);
  assert.match(html,/十一席|11席/);
  assert.match(html,/待绑定/);
  assert.match(html,/critical|临界/);
  assert.match(html,/T-H49-VISIBLE/);
  assert.match(html,/禁止投产|虚构/);
});

test("续跑等待期间状态变化：撤权/终止/新代次/能力移除/额度阻断都不得追加resumed",async()=>{
  async function scenario(taskId,mutate,wantBlock){
    const gate=deferred();
    const calls=[];
    const scheduler=p.createH49TeamScheduler({now:()=>NOW,verifyResume:(req)=>{calls.push(req);return gate.promise;}});
    const routed=await scheduler.routeTask(task({taskId,requiredSeat:"02"}));
    assert.equal(routed.status,"routed");
    const pending=scheduler.resumeTask({taskId:routed.taskId,generation:1,checkpointKey:routed.checkpointKey});
    await Promise.resolve();
    assert.equal(calls.length,1,"provider应已被调用一次");
    await mutate(scheduler,routed);
    gate.resolve(providerOk(calls[0]));
    const result=await pending;
    assert.equal(result.status,"blocked",`${taskId} 迟到provider不得续跑`);
    assert.equal(result.blockReason,wantBlock);
    const stored=scheduler.snapshot().tasks.find((item)=>item.taskId===taskId);
    assert.equal(stored?.progress?.some((item)=>item.stage==="resumed")??false,false,`${taskId} 不得记录resumed`);
    return {scheduler,result,routed};
  }

  await scenario("T-H49-RACE-REVOKE",(scheduler,routed)=>{
    const revoked=scheduler.revokeAuthorization({seat:"02",authorizationId:routed.authorizationId,reason:"虚构等待期撤权"});
    assert.equal(revoked.status,"revoked");
  },"authorization-unavailable");

  await scenario("T-H49-RACE-TERMINATE",(scheduler,routed)=>{
    const failed=scheduler.recordTaskProgress({taskId:routed.taskId,generation:1,checkpointKey:routed.checkpointKey,stage:"failed",at:NOW,note:"虚构等待期终止"});
    assert.equal(failed.status,"recorded");
  },"task-terminated");

  await scenario("T-H49-RACE-GEN",async(scheduler,routed)=>{
    const next=await scheduler.routeTask(task({taskId:routed.taskId,requiredSeat:"02",generation:2}));
    assert.equal(next.status,"routed");
    assert.equal(next.generation,2);
  },"state-changed");

  await scenario("T-H49-RACE-CAP",(scheduler)=>{
    const rebound=scheduler.bindSeat({seat:"02",role:"门店经营主责",identity:identity("seat-02-subject"),capabilities:["tool"],authorizations:[authorization("auth-02-tool-only","02",["tool"])]});
    assert.equal(rebound.status,"bound");
  },"capability-removed");

  await scenario("T-H49-RACE-QUOTA",(scheduler)=>{
    const quota=scheduler.recordQuota({seat:"02",capability:"text-inference",state:"exhausted",observedAt:NOW,evidenceRef:"quota-02-race-fiction"});
    assert.equal(quota.status,"recorded");
  },"quota-unavailable");
});

test("两个同时续跑只允许一个领取，完成后重复续跑不追加resumed",async()=>{
  const gate=deferred();
  const calls=[];
  const scheduler=p.createH49TeamScheduler({now:()=>NOW,verifyResume:(req)=>{calls.push(req);return gate.promise;}});
  const routed=await scheduler.routeTask(task({taskId:"T-H49-RACE-DUP",requiredSeat:"02"}));
  const first=scheduler.resumeTask({taskId:routed.taskId,generation:1,checkpointKey:routed.checkpointKey});
  const secondPromise=scheduler.resumeTask({taskId:routed.taskId,generation:1,checkpointKey:routed.checkpointKey});
  await Promise.resolve();
  await Promise.resolve();
  const callsAfterSecond=calls.length;
  gate.resolve(providerOk(calls[0]));
  const [firstResult,secondResult]=await Promise.all([first,secondPromise]);
  assert.equal(callsAfterSecond,1,"并发第二个恢复不得再次调用provider");
  assert.equal(secondResult.status,"blocked");
  assert.equal(secondResult.blockReason,"resume-in-progress","并发第二个恢复不得二次领取");
  assert.equal(firstResult.status,"resumed");
  const stored=scheduler.snapshot().tasks.find((item)=>item.taskId===routed.taskId);
  assert.equal(stored.progress.filter((item)=>item.stage==="resumed").length,1,"同一检查点只能记录一次resumed");
  const third=await scheduler.resumeTask({taskId:routed.taskId,generation:1,checkpointKey:routed.checkpointKey});
  assert.equal(third.status,"blocked");
  assert.equal(third.blockReason,"already-resumed");
  assert.equal(calls.length,1,"已完成续跑不得再次调用provider");
});

test("林岚与06均不可用时按能力转固定规则，独立复核不自审",()=>{
  const rules=p.decideH49Commander({linlan:"unavailable",m06:"unavailable"});
  assert.equal(rules.commander,"rules");
  assert.equal(rules.mode,"rule");
  const plan=p.planH49RuleExecution({businessDate:"2026-12-20",capabilities:["text-inference","image","tool","login","feishu-readwrite"]});
  assert.equal(plan.mode,"rule");
  assert.equal(plan.modelCalls,"unknown");
  const byCap=Object.fromEntries(plan.capabilities.map((item)=>[item.capability,item]));
  assert.equal(byCap.tool.mode,"rule","本地程序/回查类能力可由固定规则承接");
  assert.equal(byCap["text-inference"].mode,"rule-limited","文本推理仅限模板/固定报表，开放判断留待复核");
  assert.equal(byCap.image.mode,"blocked","图像生成不得由固定规则冒充模型产出");
  assert.equal(byCap.login.mode,"blocked","固定规则不新建登录或复制凭据");
  assert.equal(byCap["feishu-readwrite"].mode,"rule-limited","飞书仅加密待回传/读回补账");
  for(const item of plan.capabilities)assert.equal(item.plannedModelCalls,0,`${item.capability} 规划不得计入模型调用`);assert.equal(plan.capabilities.every((item)=>item.modelCalls==="unknown"),true,"能力级模型次数无实测为未知");

  const scheduler=p.createH49TeamScheduler({now:()=>NOW});
  const assigned=scheduler.assignReviewer({executorSeat:"02"});
  assert.equal(assigned.status,"assigned");
  assert.equal(assigned.reviewerSeat,"03");
  assert.equal(assigned.independent,true);
  assert.notEqual(assigned.reviewerSubjectId,"seat-02-subject");
  const self=scheduler.assignReviewer({executorSeat:"02",reviewerSeat:"02"});
  assert.equal(self.status,"rejected");
  assert.equal(self.independent,false);
  assert.match(self.reason,/自审|执行人|同一/);
  const own03=scheduler.assignReviewer({executorSeat:"03"});
  assert.equal(own03.status,"suspended","03复核自己的产出不得自审，无其他合格人时挂起");
  assert.notEqual(own03.reviewerSeat,"03");

  const delegated=p.createH49TeamScheduler({now:()=>NOW,seats:[
    {seat:"03",role:"独立复核",status:"unavailable",capabilities:[],authorizations:[],source:"default"},
    {seat:"06",role:"独立复核",status:"active",capabilities:["text-inference","tool","feishu-readwrite"],identity:identity("subject-06-review"),authorizations:[authorization("auth-06-review","06",["text-inference","tool","feishu-readwrite"])],source:"default"},
  ]});
  const fallback=delegated.assignReviewer({executorSeat:"02"});
  assert.equal(fallback.status,"assigned","03失效时可交独立合格复核人");
  assert.equal(fallback.reviewerSeat,"06");
  assert.equal(fallback.independent,true);

  const none=p.createH49TeamScheduler({now:()=>NOW,seats:[{seat:"03",role:"独立复核",status:"unavailable",capabilities:[],authorizations:[],source:"default"}]});
  const suspended=none.assignReviewer({executorSeat:"02"});
  assert.equal(suspended.status,"suspended","没有合格独立复核人时挂起，不自审");
  assert.equal(suspended.reviewerSeat,undefined);
});

test("0918C 规则规划与执行证据分离：混合工单按能力分级，无回执不报接管，02只续未完成项",async()=>{
  const mixed=p.planH49RuleExecution({businessDate:"2026-12-20",stores:["store-fiction-a"],channels:["douyin-fiction"],platforms:["douyin-fiction"],capabilities:["tool","browser","image","login","mystery"],workOrders:[{taskId:"T-0918-RULE",capability:"tool"},{taskId:"T-0918-LIMITED",capability:"browser"},{taskId:"T-0918-SUSPEND",capability:"image"},{taskId:"T-0918-LOGIN",capability:"login"},{taskId:"T-0918-UNKNOWN",capability:"mystery"}]});
  assert.equal(mixed.mode,"rule");
  assert.equal(mixed.plannedModelCalls,0,"规划可声明零模型计划");
  assert.equal(mixed.modelCalls,"unknown","无实测执行证据时模型次数必须未知");
  assert.equal(mixed.executionEvidence.status,"planned");
  assert.equal(mixed.executionEvidence.takenOver,false,"无执行端回执不得报已接管");
  const byTask=Object.fromEntries((mixed.workOrders??[]).map((item)=>[item.taskId,item]));
  assert.equal(byTask["T-0918-RULE"].mode,"rule","tool为规则可做");
  assert.equal(byTask["T-0918-LIMITED"].mode,"rule-limited","browser/text类为受限待证");
  assert.equal(byTask["T-0918-SUSPEND"].mode,"blocked","image必须挂起");
  assert.equal(byTask["T-0918-LOGIN"].mode,"blocked","login不新建登录必须挂起");
  assert.equal(byTask["T-0918-UNKNOWN"].mode,"blocked","未知能力不得过滤且必须挂起");
  for(const item of mixed.workOrders??[]) assert.equal(item.modelCalls,"unknown");

  const receipted=p.planH49RuleExecution({businessDate:"2026-12-20",workOrders:[{taskId:"T-0918-RULE",capability:"tool",seat:"02",generation:1,checkpointKey:"cp-0918-rule",scope:scope(),identitySubjectId:"seat-02-subject"},{taskId:"T-0918-LIMITED",capability:"browser",seat:"02",generation:1,checkpointKey:"cp-0918-limited",scope:scope(),identitySubjectId:"seat-02-subject"}],executionReceipts:[{taskId:"T-0918-RULE",generation:1,checkpointKey:"cp-0918-rule",capability:"tool",executorSeat:"02",executorSubjectId:"seat-02-subject",scope:scope(),result:"readback",modelCalls:0,evidenceRef:"exec-02-fiction",receiptId:"r-0918",at:NOW}]});
  const receiptByTask=Object.fromEntries((receipted.workOrders??[]).map((item)=>[item.taskId,item]));
  assert.equal(receiptByTask["T-0918-RULE"].execution.status,"readback");
  assert.equal(receiptByTask["T-0918-RULE"].execution.modelCalls,0);
  assert.equal(receiptByTask["T-0918-RULE"].execution.takenOver,true,"字段一致且零模型回读才可报接管");
  assert.equal(receiptByTask["T-0918-LIMITED"].execution.status,"planned");
  assert.equal(receiptByTask["T-0918-LIMITED"].execution.takenOver,false,"缺回执仍不得报接管");

  const scheduler=p.createH49TeamScheduler({now:()=>NOW});
  const snap0=scheduler.snapshot();
  assert.equal(snap0.seats.length,11,"旧八席与十一席总数不变");
  assert.equal(snap0.seats.find((seat)=>seat.seat==="02")?.status,"active","旧八席02保持可用");
  assert.equal(snap0.seats.find((seat)=>seat.seat==="07")?.status,"pending-binding","07未绑定不产能");

  const done=await scheduler.routeTask(task({taskId:"T-0918-DONE",requiredSeat:"02",capability:"text-inference"}));
  scheduler.recordTaskProgress({taskId:"T-0918-DONE",generation:1,checkpointKey:done.checkpointKey,stage:"completed",at:NOW,note:"虚构完成"});
  const pending=await scheduler.routeTask(task({taskId:"T-0918-PENDING",requiredSeat:"02",capability:"browser"}));
  const oldG1=await scheduler.routeTask(task({taskId:"T-0918-OLD",requiredSeat:"02",capability:"browser",generation:1}));
  const oldG2=await scheduler.routeTask(task({taskId:"T-0918-OLD",requiredSeat:"02",capability:"browser",generation:2}));
  assert.equal(oldG2.status,"routed");

  const doneResume=await scheduler.resumeTask({taskId:"T-0918-DONE",generation:1,checkpointKey:done.checkpointKey});
  assert.equal(doneResume.status,"blocked");
  assert.equal(doneResume.blockReason,"task-terminated","02恢复不得续已完成项");
  const staleResume=await scheduler.resumeTask({taskId:"T-0918-OLD",generation:1,checkpointKey:oldG1.checkpointKey});
  assert.equal(staleResume.status,"stale-generation","02恢复拒绝迟到旧代次");
  const pendingResume=await scheduler.resumeTask({taskId:"T-0918-PENDING",generation:1,checkpointKey:pending.checkpointKey});
  assert.equal(pendingResume.status,"resumed","02恢复只续未完成项");
  assert.equal(pendingResume.task.progress?.some((item)=>item.stage==="resumed"),true);
});

test("0931C 执行回执严格核验：非法次数/非零不当零模型/状态区分/同号跨代错渠道失败不冒认",()=>{
  const work=(taskId,over={})=>({taskId,capability:"tool",seat:"02",generation:2,checkpointKey:`cp-${taskId}-g2`,scope:scope(),identitySubjectId:"seat-02-subject",...over});
  const receipt=(taskId,over={})=>({taskId,generation:2,checkpointKey:`cp-${taskId}-g2`,capability:"tool",executorSeat:"02",executorSubjectId:"seat-02-subject",scope:scope(),result:"readback",modelCalls:0,evidenceRef:`exec-${taskId}`,receiptId:`r-${taskId}`,at:NOW,...over});
  const plan=p.planH49RuleExecution({businessDate:"2026-12-20",workOrders:[
    work("T-0931-OK"),work("T-0931-ACCEPTED"),work("T-0931-NONZERO"),work("T-0931-FAILED"),work("T-0931-OLDGEN"),work("T-0931-WRONGCH"),work("T-0931-CONFLICT"),work("T-0931-INVALID"),
  ],executionReceipts:[
    receipt("T-0931-OK"),
    receipt("T-0931-ACCEPTED",{result:"accepted"}),
    receipt("T-0931-NONZERO",{result:"executed",modelCalls:2,evidenceRef:"exec-nonzero"}),
    receipt("T-0931-FAILED",{result:"failed"}),
    receipt("T-0931-OLDGEN",{generation:1,checkpointKey:"cp-T-0931-OLDGEN-g1"}),
    receipt("T-0931-WRONGCH",{scope:scope({channels:["xhs-fiction"]})}),
    receipt("T-0931-CONFLICT",{result:"executed",evidenceRef:"exec-conflict-a"}),
    receipt("T-0931-CONFLICT",{result:"readback",evidenceRef:"exec-conflict-b",receiptId:"r-conflict-b"}),
    receipt("T-0931-INVALID",{modelCalls:-1,evidenceRef:"exec-neg"}),
    receipt("T-0931-INVALID",{modelCalls:0.5,evidenceRef:"exec-dec",receiptId:"r-dec"}),
  ]});
  const byTask=Object.fromEntries((plan.workOrders??[]).map((item)=>[item.taskId,item]));
  assert.equal(byTask["T-0931-OK"].execution.status,"readback");
  assert.equal(byTask["T-0931-OK"].execution.modelCalls,0);
  assert.equal(byTask["T-0931-OK"].execution.takenOver,true,"字段一致且零模型回读才接管");
  assert.equal(byTask["T-0931-ACCEPTED"].execution.status,"accepted");
  assert.equal(byTask["T-0931-ACCEPTED"].execution.takenOver,false,"仅受理不算已执行接管");
  assert.equal(byTask["T-0931-NONZERO"].execution.status,"degraded");
  assert.equal(byTask["T-0931-NONZERO"].execution.modelCalls,2);
  assert.equal(byTask["T-0931-NONZERO"].execution.takenOver,false,"非零模型次数不得作为零模型通过");
  assert.equal(byTask["T-0931-NONZERO"].execution.issue,"nonzero-model-not-zero-pass");
  assert.equal(byTask["T-0931-FAILED"].execution.status,"failed");
  assert.equal(byTask["T-0931-FAILED"].execution.takenOver,false,"失败回执不得报接管");
  for(const taskId of ["T-0931-OLDGEN","T-0931-WRONGCH","T-0931-INVALID"]) {
    assert.equal(byTask[taskId].execution.status,"planned",taskId);
    assert.equal(byTask[taskId].execution.modelCalls,"unknown",taskId);
    assert.equal(byTask[taskId].execution.takenOver,false,taskId);
  }
  assert.equal(byTask["T-0931-CONFLICT"].execution.status,"conflict","同刻矛盾回执不得覆盖有效新版");
  assert.equal(byTask["T-0931-CONFLICT"].execution.takenOver,false);
});

test("0936C 五店机逐渠道状态：区分02/备用/交接/待查/拟稿，陈旧与下一周期冲突不冒认健康",()=>{
  const obs=(over={})=>({
    taskId:"T-STORE-ROW",storeId:"S1",platform:"抖音来客",capability:"collection",
    executorSeat:"02",result:"readback",modelCalls:0,evidenceRef:"ev-store-row",receiptId:"r-store-row",at:NOW-1000,
    lastEffectiveBusinessDay:"2026-12-19",platformConfirmed:true,nextCycleTaskId:"T-NEXT-UNIQUE",nextCycleUniqueExecution:true,
    ...over,
  });
  const report={schema:"h49-store-machine-v1",generatedAt:NOW,records:[
    obs({taskId:"T-S1-DY",storeId:"S1",platform:"抖音来客",receiptId:"r-s1-dy"}),
    obs({taskId:"T-S1-MT",storeId:"S1",platform:"美团经营宝",executorSeat:"windows",result:"executed",at:NOW-2000,receiptId:"r-s1-mt",lastEffectiveBusinessDay:"2026-12-18",platformConfirmed:false,handoverStage:"standby-active",handoverDirection:"to-standby"}),
    obs({taskId:"T-S2-DY",storeId:"S2",platform:"抖音来客",result:"accepted",at:NOW-3000,receiptId:"r-s2-dy",platformConfirmed:false,lastEffectiveBusinessDay:"2026-12-19"}),
    obs({taskId:"T-S3-DY",storeId:"S3",platform:"抖音来客",result:"failed",at:NOW-4000,receiptId:"r-s3-dy",platformConfirmed:false,lastEffectiveBusinessDay:"2026-12-19"}),
    obs({taskId:"T-S4-DY",storeId:"S4",platform:"抖音来客",capability:"evaluation",draftOnly:true,result:"accepted",at:NOW-5000,receiptId:"r-s4-dy",platformConfirmed:false,lastEffectiveBusinessDay:"2026-12-19"}),
    obs({taskId:"T-S5-DY",storeId:"S5",platform:"抖音来客",at:NOW-7200000,receiptId:"r-s5-dy",lastEffectiveBusinessDay:"2026-12-17"}),
    obs({taskId:"T-S6-DY",storeId:"S6",platform:"抖音来客",nextCycleTaskId:"T-NEXT-UNIQUE",at:NOW-6000,receiptId:"r-s6-dy"}),
    obs({taskId:"T-S7-DY",storeId:"S7",platform:"抖音来客",nextCycleTaskId:"T-NEXT-DUP",nextCycleUniqueExecution:false,at:NOW-7000,receiptId:"r-s7-dy"}),
    obs({taskId:"T-S8-DY",storeId:"S8",platform:"抖音来客",at:NOW-8000,receiptId:"r-s8-dy",evidenceRef:""}),
    obs({taskId:"T-S9-A",storeId:"S9",platform:"抖音来客",result:"executed",at:NOW-9000,receiptId:"r-s9-conflict",evidenceRef:"ev-s9-a"}),
    obs({taskId:"T-S9-B",storeId:"S9",platform:"抖音来客",result:"failed",at:NOW-9000,receiptId:"r-s9-conflict",evidenceRef:"ev-s9-b"}),
  ]};
  const status=p.buildH49StoreMachineStatus(report,{now:()=>NOW,staleAfterMs:3600000});
  const rows=Object.fromEntries(status.rows.map((row)=>[`${row.storeId}|${row.platform}`,row]));
  assert.equal(rows["S1|抖音来客"].phase,"02","02主端新鲜已确认回执才显示02健康");
  assert.equal(rows["S1|抖音来客"].healthy,true);
  assert.equal(rows["S1|抖音来客"].lastEffectiveBusinessDay,"2026-12-19");
  assert.equal(rows["S1|抖音来客"].platformConfirmed,true);
  assert.equal(rows["S1|美团经营宝"].phase,"standby","备用端单独区分");
  assert.equal(rows["S1|美团经营宝"].handover?.stage,"standby-active","回切/交接证据要可见");
  assert.equal(rows["S1|美团经营宝"].healthy,false,"平台未确认不得健康");
  assert.equal(rows["S2|抖音来客"].phase,"needs-check","仅受理未执行不得算完成");
  assert.equal(rows["S3|抖音来客"].phase,"needs-check","失败回执进待查");
  assert.equal(rows["S4|抖音来客"].phase,"draft-only","评价拟稿与执行完成分开");
  assert.equal(rows["S5|抖音来客"].phase,"stale","失联陈旧证据不得持续显示健康");
  assert.equal(rows["S5|抖音来客"].healthy,false);
  assert.equal(rows["S5|抖音来客"].lastEffectiveBusinessDay,"2026-12-17","陈旧行仍显示最后有效业务日");
  assert.equal(rows["S6|抖音来客"].nextCycle.status,"conflict","同一下一周期任务号跨渠道不得冒认唯一执行");
  assert.equal(rows["S6|抖音来客"].nextCycle.uniqueExecution,false);
  assert.equal(rows["S7|抖音来客"].nextCycle.status,"conflict","显式非唯一执行不得通过");
  assert.ok(status.gaps.some((gap)=>gap.code==="missing-evidence"),"缺原件记录必须进缺口");
  assert.equal(rows["S9|抖音来客"].phase,"needs-check","同回执号矛盾内容不得覆盖有效证据");
  assert.ok(rows["S9|抖音来客"].issues.includes("receipt-conflict"));
  assert.equal(status.summary.stale,1);
  assert.equal(status.summary.needsCheck>=3,true,"受理/失败/未确认都计入待查或问题");
});
