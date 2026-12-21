import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H49-C 虚构样例：十一席独立绑定、能力额度与接管调度。
// 不触达真实席位、账号、平台、生产数据或 06 主对话。
const result=await build({stdin:{contents:'export * from "./src/prism-h49-team";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const NOW=Date.parse("2026-12-19T22:40:00+08:00");

function scope(over={}){
  return {projectIds:["h49-isolated"],storeIds:["store-fiction-a"],channels:["douyin-fiction"],entities:["store-fiction-a"],platforms:["douyin-fiction"],...over};
}
function authorization(id,seat,over={}){
  return {
    authorizationId:id,
    seat,
    capabilities:["text-inference","tool","feishu-readwrite"],
    scope:scope(),
    validUntilMs:NOW+86400000,
    status:"active",
    ...over,
  };
}
function identity(subjectId,over={}){
  return {subjectId,accountAlias:`alias-${subjectId}`,verifier:"test-fixture",verifiedAt:NOW-1000,...over};
}
function bindInput(seat,subjectId,authId,over={}){
  return {
    seat,
    role:seat==="07"?"投放直播增长":seat==="08"?"品牌营销策划":"经营数据分析",
    identity:identity(subjectId),
    capabilities:["text-inference","tool","feishu-readwrite"],
    authorizations:[authorization(authId,seat)],
    ...over,
  };
}
function task(over={}){
  return {
    taskId:"T-H49-001",
    capability:"text-inference",
    scope:scope(),
    generation:1,
    ...over,
  };
}

test("07/08/09未绑定时不产能也不抢单，原八席仍按各自席位继续",async()=>{
  const scheduler=p.createH49TeamScheduler({now:()=>NOW});
  const pending=[];
  for(const seat of ["07","08","09"]){
    const decision=await scheduler.routeTask(task({taskId:`T-${seat}-PENDING`,requiredSeat:seat}));
    assert.equal(decision.status,"pending-binding",`${seat} 未绑定不得产出席位`);
    assert.equal(decision.seat,undefined);
    pending.push(decision);
  }
  assert.equal(pending.every((item)=>item.mode==="model"),true);
  const snapshot=scheduler.snapshot();
  for(const seat of ["07","08","09"])assert.equal(snapshot.seats.find((item)=>item.seat===seat).status,"pending-binding");

  for(const seat of ["01","02","03","04","05","06","Dot","Grok"]){
    const decision=await scheduler.routeTask(task({taskId:`T-OLD-${seat}`,requiredSeat:seat}));
    assert.equal(decision.status,"routed",`${seat} 原八席应继续可用`);
    assert.equal(decision.seat,seat);
    assert.match(decision.authorizationId,new RegExp(`^auth-${seat}-`),"必须使用该席自己的授权编号");
  }
});

test("07/08/09逐席独立绑定：同一主体或同一授权编号不能绑定两席",()=>{
  const scheduler=p.createH49TeamScheduler({now:()=>NOW});
  const first=scheduler.bindSeat(bindInput("07","subject-07","auth-07-live"));
  assert.equal(first.status,"bound");
  const duplicateIdentity=scheduler.bindSeat(bindInput("08","subject-07","auth-08-brand"));
  assert.equal(duplicateIdentity.status,"rejected");
  assert.match(duplicateIdentity.reason,/独立身份|主体|重复/);
  const duplicateAuth=scheduler.bindSeat(bindInput("09","subject-09","auth-07-live"));
  assert.equal(duplicateAuth.status,"rejected");
  assert.match(duplicateAuth.reason,/授权|复用|重复/);
  const second=scheduler.bindSeat(bindInput("08","subject-08","auth-08-brand"));
  assert.equal(second.status,"bound");
  const third=scheduler.bindSeat(bindInput("09","subject-09","auth-09-analysis"));
  assert.equal(third.status,"bound");
  const seats=scheduler.snapshot().seats.filter((seat)=>["07","08","09"].includes(seat.seat));
  assert.deepEqual(seats.map((seat)=>seat.identity.subjectId),["subject-07","subject-08","subject-09"]);
});

test("席位表可由主线注入配置，未配置时仍保留十一席默认岗位",()=>{
  const configured=p.createH49TeamScheduler({
    now:()=>NOW,
    seats:[{seat:"07",role:"直播增长专员",status:"pending-binding",capabilities:[],authorizations:[],source:"default"}],
  });
  const bound=configured.bindSeat({...bindInput("07","subject-07","auth-07-live"),role:"直播增长专员"});
  assert.equal(bound.status,"bound","注入岗位名后应按配置角色绑定");
  const wrongRole=configured.bindSeat({...bindInput("08","subject-08","auth-08-brand"),role:"直播增长专员"});
  assert.equal(wrongRole.status,"rejected","08不得冒用07的配置岗位");

  const fallback=p.createH49TeamScheduler({now:()=>NOW});
  assert.equal(fallback.snapshot().seats.length,11,"缺省仍必须是十一席");
});

test("额度切换只用候选席自己的授权，缺授权或双双耗尽不得借02或07授权",async()=>{
  const scheduler=p.createH49TeamScheduler({now:()=>NOW});
  scheduler.bindSeat(bindInput("07","subject-07","auth-07-live"));
  scheduler.bindSeat(bindInput("09","subject-09","auth-09-analysis",{authorizations:[]}));
  scheduler.recordQuota({seat:"07",capability:"text-inference",remainingPercent:0,state:"exhausted",observedAt:NOW,evidenceRef:"quota-07-fiction"});
  const noAuthFallback=await scheduler.routeTask(task({
    taskId:"T-H49-NOAUTH-FALLBACK",
    requiredSeat:"07",
    allowFallback:true,
    fallbackSeats:["09"],
  }));
  assert.notEqual(noAuthFallback.status,"routed");
  assert.equal(noAuthFallback.seat,undefined,"不得把07任务改派给无授权的09或借用02授权");
  assert.notEqual(noAuthFallback.authorizationId,"auth-02-text-inference");

  scheduler.bindSeat(bindInput("09","subject-09b","auth-09-analysis",{authorizations:[authorization("auth-09-analysis","09")]}));
  const routed=await scheduler.routeTask(task({
    taskId:"T-H49-AUTH-FALLBACK",
    requiredSeat:"07",
    allowFallback:true,
    fallbackSeats:["09"],
  }));
  assert.equal(routed.status,"routed");
  assert.equal(routed.seat,"09");
  assert.equal(routed.authorizationId,"auth-09-analysis","额度切换必须沿用09自己的授权编号");
  assert.notEqual(routed.authorizationId,"auth-07-live");
  assert.notEqual(routed.authorizationId,"auth-02-text-inference");
});
