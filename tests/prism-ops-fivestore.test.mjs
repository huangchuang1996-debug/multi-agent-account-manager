import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// R76-1222-F02 虚构验收：五店机本人实调、一次性挑战、03独审和经营正式批次桥。
// 常规仓库运行直接 bundle；受限夜班验收可由外层注入只读 Git 对象解析插件。
const entry='export * as h48 from "./src/prism-h48-loop";export * as ops from "./src/prism-ops-fivestore";export * as opsBusiness from "./src/prism-ops-fivestore-business";';
const buildOptions={stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"};
if(globalThis.PRISM_TEST_BUILD_OPTIONS?.plugins)buildOptions.plugins=globalThis.PRISM_TEST_BUILD_OPTIONS.plugins;
const bundleResult=await build(buildOptions);
const p=await import("data:text/javascript;base64,"+Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));

const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,String(v)),removeItem:k=>memory.delete(k)};

const BASE=Date.parse("2026-12-22T20:00:00+08:00");
const DAY="2026-12-22";
const GROUP="oc_ops_original";
const CONTEXT="ctx-ops-original";
const STORE={storeId:"S1",storeName:"苏杭汇",entityName:"昆山首创奥特莱斯店"};
const SWITCH=BASE-3600000;
function machineTransition(over={}){
  return {
    schema:"ops-fivestore-machine-transition-v1",transitionId:"h02-core-handoff",verificationStatus:"verified",
    effectiveAtMs:SWITCH,verifiedAtMs:SWITCH+60000,evidenceRef:"offline-core-handoff#switch",
    legacy:{machineId:"084",label:"原机084",hostDeviceIds:["084"],hostDeviceNames:["原机084"]},
    next:{machineId:"Lenovo",label:"Lenovo五店机",hostDeviceIds:["lenovo","win-dev-5"],hostDeviceNames:["Lenovo","Lenovo五店机"]},
    ...over,
  };
}

function profile(platform,over={}){
  return {
    schema:"ops-fivestore-profile-v2",
    ...STORE,
    platform,
    businessDay:DAY,
    deviceId:"Lenovo",
    deviceAlias:"Lenovo五店机",
    machineTransition:machineTransition(),
    sourceVersion:platform==="抖音来客"?"laike-2026-12-22-r1":"jingyingbao-2026-12-22-r1",
    ...over,
  };
}
function scope(platform,over={}){
  return {
    analysisOnly:true,publish:false,readWrite:"read",
    storeId:STORE.storeId,store:STORE.storeName,entity:STORE.entityName,platform,
    validUntilMs:BASE+3600000,maxActions:2,
    ...over,
  };
}
let testChallengeSeq=0;
function harness(opts={}){
  const clock={now:BASE};
  let challengeSeq=0;
  const approvalCalls=[];
  const transportCalls=[];
  const sinkRecords=[];
  const defaultSink={ingestOpsBusinessRecord(record){sinkRecords.push(structuredClone(record));return {status:"written",stored:1};}};
  const defaultSpecStore={
    read(key){const raw=memory.get(`test-ops-spec:${key}`);return raw===undefined?undefined:JSON.parse(raw);},
    write(key,spec){memory.set(`test-ops-spec:${key}`,JSON.stringify(spec));},
  };
  const approval=opts.approval??{async evaluate(req){approvalCalls.push(req);return {decision:"allow_once",approvalId:"ap-"+approvalCalls.length};}};
  const transport=opts.transport===null?undefined:(opts.transport??{async dispatch(req){transportCalls.push(req);return {accepted:true,receiptId:"tr-"+transportCalls.length};}});
  const loop=p.h48.createH48ExecutionLoop({
    approval,transport,
    businessSink:opts.businessSink===null?undefined:(opts.businessSink??defaultSink),
    opsExecutionStore:opts.opsExecutionStore===null?undefined:(opts.opsExecutionStore??defaultSpecStore),
    simulatedOnly:opts.simulatedOnly??false,
    now:()=>clock.now,
    opsChallenge(){challengeSeq+=1;testChallengeSeq+=1;return `ops-ch-test-${testChallengeSeq}`;},
  });
  return {loop,clock,approvalCalls,transportCalls,sinkRecords};
}
function approvalEnvelope(decisionId,platform,over={}){
  return {
    schema:"h47-envelope-v1",messageId:over.messageId??`om_${decisionId}_approve`,chatType:"group",chatId:GROUP,threadId:"omt_ops",seats:["02"],contextKey:CONTEXT,createTime:BASE,nonSensitive:true,
    text:"拍板：虚构五店机经营读取",
    loop:{
      action:"approve",decisionId,version:"v1",title:"虚构五店机经营读取",approvedBy:"owner",commanderTerm:1,
      scope:scope(platform,over.scope),
      subtasks:[{
        subtaskId:"ST-OPS",seat:over.seat??"02",action:"读取并核验当前店本地经营原件",tool:"desktop_ui_tree",resource:"current-store-local-original",deliverable:"脱敏经营指标与原件哈希",
        opsProfile:profile(platform,over.profile),
      }],
    },
  };
}
function artifactHash(spec,suffix="main"){
  const seed=`${spec.challengeId}:${spec.profile.platform}:${suffix}`;
  let out="";
  for(let i=0;i<64;i+=1)out+="0123456789abcdef"[(seed.charCodeAt(i%seed.length)+i)%16];
  return out;
}
function proof(spec,over={}){
  return {
    schema:"ops-fivestore-proof-v2",
    taskId:spec.taskId,
    seat:spec.seat,
    deviceId:spec.profile.deviceId,
    deviceAlias:spec.profile.deviceAlias,
    machineTransitionId:spec.profile.machineTransition.transitionId,
    storeId:spec.profile.storeId,
    storeName:spec.profile.storeName,
    entityName:spec.profile.entityName,
    platform:spec.profile.platform,
    businessDay:spec.profile.businessDay,
    challengeId:spec.challengeId,
    sourceVersion:spec.profile.sourceVersion,
    accessMethod:"direct-local-original",
    artifactKind:"local-original",
    artifactHash:artifactHash(spec),
    artifactCapturedAtMs:spec.issuedAtMs+1,
    artifactBytes:4096,
    metrics:{people:42,newSaves:7,newReviews:3},
    summary:"虚构脱敏经营摘要",
    ...over,
  };
}
function eventEnvelope(h,decisionId,action,spec,op,fields={},messageId=`om_${decisionId}_${action}_${Math.random()}`,route={}){
  return {
    schema:"h47-envelope-v1",messageId,chatType:"group",chatId:route.chatId??GROUP,threadId:"omt_ops",seats:[fields.actorSeat??fields.seat??spec.seat],contextKey:route.contextKey??CONTEXT,createTime:h.clock.now,nonSensitive:true,
    text:"虚构五店机闭环事件",
    loop:{action,decisionId,version:"v1",subtaskId:"ST-OPS",seat:spec.seat,commanderTerm:1,ops:op,...fields},
  };
}
async function approveOps(h,decisionId,platform,over={}){
  const result=await h.loop.consumeH47(approvalEnvelope(decisionId,platform,over));
  return {result,spec:h.transportCalls.at(-1)?.opsExecution};
}
async function passOps(h,decisionId,spec,over={}){
  h.clock.now=Math.max(h.clock.now,spec.issuedAtMs+10);
  const op=proof(spec,over.proof);
  const ref=p.ops.expectedOpsArtifactRef(op.artifactHash);
  const claim=await h.loop.consumeH47(eventEnvelope(h,decisionId,"claim",spec,op,{actorSeat:spec.seat,evidenceRef:`${decisionId}-claim`},`om_${decisionId}_claim`));
  assert.equal(claim.status,"accepted",claim.reason);
  const deliver=await h.loop.consumeH47(eventEnvelope(h,decisionId,"deliver",spec,op,{actorSeat:spec.seat,evidenceRef:`${decisionId}-deliver`,artifactRef:ref,receiptText:`02门店回执 V1\n任务号：${spec.taskId}\n检查时间：2026-12-22T20:00+08:00\n渠道：${spec.profile.platform}｜直播=不适用｜投放=不适用｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=`},`om_${decisionId}_deliver`));
  assert.equal(deliver.status,"accepted",deliver.reason);
  const readback=await h.loop.consumeH47(eventEnvelope(h,decisionId,"readback",spec,op,{actorSeat:"system",evidenceRef:`${decisionId}-readback`,artifactRef:ref,readbackText:"原件哈希、业务日和脱敏指标一致"},`om_${decisionId}_readback`));
  assert.equal(readback.status,"accepted",readback.reason);
  const reviewOp={...op,independentReadback:true};
  const review=await h.loop.consumeH47(eventEnvelope(h,decisionId,"review",spec,reviewOp,{actorSeat:"03",reviewerSeat:"03",evidenceRef:`${decisionId}-review-independent`,verdict:"pass",note:"03独立复核通过"},`om_${decisionId}_review`));
  assert.equal(review.status,"accepted",review.reason);
  return {op,ref};
}
function opsTask(h,decisionId){
  return h.loop.snapshot().decisions.find(d=>d.decisionId===decisionId)?.subtasks[0];
}

test("苏杭汇来客+经营宝正例：派单携带挑战，五店机本人实调回原群，03独审后两条经营记录入账",async()=>{
  const h=harness();
  const seenChallenges=new Set();
  for(const platform of ["抖音来客","美团经营宝"]){
    const decisionId=`D-F02-${platform==="抖音来客"?"LAIKE":"JYB"}`;
    const approved=await approveOps(h,decisionId,platform);
    assert.equal(approved.result.status,"accepted",approved.result.reason);
    const spec=approved.spec;
    assert.equal(spec.schema,"ops-fivestore-execution-v2");
    assert.equal(spec.profile.storeId,"S1");
    assert.equal(spec.profile.entityName,"昆山首创奥特莱斯店");
    assert.equal(spec.profile.platform,platform);
    assert.equal(spec.profile.deviceId,"Lenovo");
    assert.equal(spec.expiresAtMs,spec.issuedAtMs+600000,"执行窗固定10分钟");
    assert.ok(!seenChallenges.has(spec.challengeId),"每次派单挑战必须一次性");
    seenChallenges.add(spec.challengeId);
    assert.equal(h.approvalCalls.at(-1).opsExecution.challengeId,spec.challengeId,"审批请求携带同一挑战");
    assert.equal(h.transportCalls.at(-1).opsExecution.challengeId,spec.challengeId,"执行传输携带同一挑战");
    const completed=await passOps(h,decisionId,spec);
    assert.match(completed.ref,/^ops-original:[a-f0-9]{64}$/);
    const task=opsTask(h,decisionId);
    assert.equal(task.status,"reviewed");
    assert.equal(task.businessRecord.platform,platform);
    assert.equal(task.businessRecord.reviewedBy,"03");
  }
  assert.equal(h.sinkRecords.length,2);
  assert.deepEqual(h.sinkRecords.map(r=>r.platform),["抖音来客","美团经营宝"]);
  for(const record of h.sinkRecords){
    assert.equal(record.series,"ops-daily");
    assert.equal(record.store,"苏杭汇");
    assert.equal(record.day,DAY);
    assert.equal(record.people,42);
    assert.equal(record.newSaves,7);
    assert.equal(record.newReviews,3);
    assert.equal(record.sourceKind,"collection");
    assert.match(record.evidenceRef,/^ops-original:[a-f0-9]{64}:source:/);
    assert.ok(record.reviewEvidenceRef.endsWith("review-independent"));
    assert.doesNotMatch(JSON.stringify(record),/token|cookie|密码|验证码|金额|结算|流水/i);
  }
});

test("领取阶段声明失败、无法直连或转发附件时不得被当作正常领取",async()=>{
  const scenarios=[
    ["failure",{failure:"五店机本地客户端打不开"},/失败/],
    ["unavailable",{accessMethod:"unavailable",artifactKind:undefined,artifactHash:undefined,artifactCapturedAtMs:undefined,artifactBytes:undefined,metrics:undefined},/无法直连/],
    ["forwarded",{accessMethod:"forwarded-attachment",artifactKind:"forwarded-attachment"},/转发附件/],
  ];
  for(const [name,over,pattern] of scenarios){
    const h=harness();
    const decisionId=`D-F02-EARLY-${name}`;
    const approved=await approveOps(h,decisionId,"抖音来客");
    assert.equal(approved.result.status,"accepted",approved.result.reason);
    const spec=approved.spec;
    h.clock.now=spec.issuedAtMs+10;
    const op=proof(spec,over);
    const claim=await h.loop.consumeH47(eventEnvelope(h,decisionId,"claim",spec,op,{actorSeat:spec.seat,evidenceRef:`${decisionId}-claim`},`om_${decisionId}_early_claim`));
    assert.equal(claim.status,"rejected",`${name} 应拒绝，实际 ${claim.status}`);
    assert.match(claim.reason??"",pattern);
    assert.notEqual(opsTask(h,decisionId).status,"claimed");
  }
});


test("错店、错设备和非原群回执都不得推进或入账",async()=>{
  const h=harness();
  const decisionId="D-F02-NEG-SCOPE";
  const approved=await approveOps(h,decisionId,"抖音来客");
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  const spec=approved.spec;
  const wrongStore=proof(spec,{storeId:"S2",storeName:"江南公社",entityName:"奥特莱斯店"});
  const wrong=await h.loop.consumeH47(eventEnvelope(h,decisionId,"claim",spec,wrongStore,{actorSeat:"02",evidenceRef:"wrong-store-claim"},"om_neg_wrong_store"));
  assert.equal(wrong.status,"rejected");
  assert.match(wrong.reason,/店号|门店|分店/);
  assert.equal(opsTask(h,decisionId).status,"dispatched");

  const wrongDevice=await h.loop.consumeH47(eventEnvelope(h,decisionId,"claim",spec,proof(spec,{deviceId:"cloud02"}),{actorSeat:"02",evidenceRef:"wrong-device-claim"},"om_neg_wrong_device"));
  assert.equal(wrongDevice.status,"rejected");
  assert.match(wrongDevice.reason,/授权设备|设备/);

  const op=proof(spec);
  const crossGroup=await h.loop.consumeH47(eventEnvelope(h,decisionId,"claim",spec,op,{actorSeat:"02",evidenceRef:"cross-group-claim"},"om_neg_cross_group",{chatId:"oc_other_group"}));
  assert.equal(crossGroup.status,"rejected");
  assert.match(crossGroup.reason,/原派单群/);
  assert.equal(h.sinkRecords.length,0);

  const badProfile=await approveOps(h,"D-F02-BAD-PROFILE","抖音来客",{messageId:"om_bad_profile",profile:{entityName:"奥特莱斯店"}});
  assert.equal(badProfile.result.status,"rejected");
  assert.match(badProfile.result.reason,/六实体十路|分店/);
});

test("转发附件、无法直连和复用原件哈希均显式阻断",async()=>{
  const h=harness();
  const firstDecision="D-F02-REUSE-FIRST";
  const first=await approveOps(h,firstDecision,"抖音来客");
  assert.equal(first.result.status,"accepted",first.result.reason);
  const completed=await passOps(h,firstDecision,first.spec);
  assert.equal(h.sinkRecords.length,1);

  const secondDecision="D-F02-REUSE-SECOND";
  const second=await approveOps(h,secondDecision,"抖音来客");
  assert.equal(second.result.status,"accepted",second.result.reason);
  h.clock.now=second.spec.issuedAtMs+10;
  const reused=proof(second.spec,{artifactHash:completed.op.artifactHash});
  const claim=await h.loop.consumeH47(eventEnvelope(h,secondDecision,"claim",second.spec,reused,{actorSeat:"02",evidenceRef:"reuse-claim"},"om_reuse_claim"));
  assert.equal(claim.status,"accepted",claim.reason);
  const reusedRef=p.ops.expectedOpsArtifactRef(reused.artifactHash);
  const deliver=await h.loop.consumeH47(eventEnvelope(h,secondDecision,"deliver",second.spec,reused,{actorSeat:"02",evidenceRef:"reuse-deliver",artifactRef:reusedRef,receiptText:"02门店回执 V1\n任务号：reuse\n检查时间：2026-12-22T20:00+08:00"},"om_reuse_deliver"));
  assert.equal(deliver.status,"rejected");
  assert.match(deliver.reason,/复用附件|已被使用/);
  assert.equal(h.sinkRecords.length,1,"复用旧原件不得二次入账");

  const forwardedDecision="D-F02-FORWARDED";
  const forwarded=await approveOps(h,forwardedDecision,"美团经营宝");
  assert.equal(forwarded.result.status,"accepted",forwarded.result.reason);
  h.clock.now=forwarded.spec.issuedAtMs+10;
  const forwardedProof=proof(forwarded.spec,{accessMethod:"forwarded-attachment",artifactKind:"forwarded-attachment"});
  await h.loop.consumeH47(eventEnvelope(h,forwardedDecision,"claim",forwarded.spec,forwardedProof,{actorSeat:"02",evidenceRef:"forward-claim"},"om_forward_claim"));
  const forwardRef=p.ops.expectedOpsArtifactRef(forwardedProof.artifactHash);
  const forwardDeliver=await h.loop.consumeH47(eventEnvelope(h,forwardedDecision,"deliver",forwarded.spec,forwardedProof,{actorSeat:"02",evidenceRef:"forward-deliver",artifactRef:forwardRef,receiptText:"02门店回执 V1\n任务号：forward\n检查时间：2026-12-22T20:00+08:00"},"om_forward_deliver"));
  assert.equal(forwardDeliver.status,"rejected");
  assert.match(forwardDeliver.reason,/转发附件/);

  const unavailableDecision="D-F02-UNAVAILABLE";
  const unavailable=await approveOps(h,unavailableDecision,"美团经营宝");
  assert.equal(unavailable.result.status,"accepted",unavailable.result.reason);
  h.clock.now=unavailable.spec.issuedAtMs+10;
  const unavailableProof=proof(unavailable.spec,{accessMethod:"unavailable",failure:"本机原件索引不可达"});
  await h.loop.consumeH47(eventEnvelope(h,unavailableDecision,"claim",unavailable.spec,unavailableProof,{actorSeat:"02",evidenceRef:"unavailable-claim"},"om_unavailable_claim"));
  const unavailableRef=p.ops.expectedOpsArtifactRef(unavailableProof.artifactHash);
  const unavailableDeliver=await h.loop.consumeH47(eventEnvelope(h,unavailableDecision,"deliver",unavailable.spec,unavailableProof,{actorSeat:"02",evidenceRef:"unavailable-deliver",artifactRef:unavailableRef,receiptText:"02门店回执 V1\n任务号：unavailable\n检查时间：2026-12-22T20:00+08:00"},"om_unavailable_deliver"));
  assert.equal(unavailableDeliver.status,"rejected");
  assert.match(unavailableDeliver.reason,/无法直连|经营执行失败/);
  assert.equal(h.sinkRecords.length,1);
});

test("旧挑战与超过10分钟执行窗不得入账；真实模式缺经营出口不得假装完成",async()=>{
  const h=harness();
  const decisionId="D-F02-TIMEOUT";
  const approved=await approveOps(h,decisionId,"抖音来客");
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  const spec=approved.spec;
  const stale=proof(spec,{challengeId:"ops-challenge-stale"});
  const staleResult=await h.loop.consumeH47(eventEnvelope(h,decisionId,"claim",spec,stale,{actorSeat:"02",evidenceRef:"stale-claim"},"om_stale_claim"));
  assert.equal(staleResult.status,"rejected");
  assert.match(staleResult.reason,/一次性挑战/);

  const op=proof(spec);
  const claim=await h.loop.consumeH47(eventEnvelope(h,decisionId,"claim",spec,op,{actorSeat:"02",evidenceRef:"timeout-claim"},"om_timeout_claim"));
  assert.equal(claim.status,"accepted",claim.reason);
  h.clock.now=spec.expiresAtMs+1;
  const ref=p.ops.expectedOpsArtifactRef(op.artifactHash);
  const late=await h.loop.consumeH47(eventEnvelope(h,decisionId,"deliver",spec,op,{actorSeat:"02",evidenceRef:"timeout-deliver",artifactRef:ref,receiptText:"02门店回执 V1\n任务号：timeout\n检查时间：2026-12-22T20:09+08:00"},"om_timeout_deliver"));
  assert.equal(late.status,"rejected");
  assert.match(late.reason,/超时|有效期|过期/);
  assert.equal(h.sinkRecords.length,0);

  const noSink=harness({businessSink:null,simulatedOnly:false});
  const noSinkDecision="D-F02-NO-SINK";
  const noSinkApproved=await approveOps(noSink,noSinkDecision,"抖音来客");
  assert.equal(noSinkApproved.result.status,"accepted",noSinkApproved.result.reason);
  const noSinkSpec=noSinkApproved.spec;
  noSink.clock.now=noSinkSpec.issuedAtMs+10;
  const noSinkOp=proof(noSinkSpec);
  const noSinkRef=p.ops.expectedOpsArtifactRef(noSinkOp.artifactHash);
  await noSink.loop.consumeH47(eventEnvelope(noSink,noSinkDecision,"claim",noSinkSpec,noSinkOp,{actorSeat:"02",evidenceRef:"ns-claim"},"om_ns_claim"));
  await noSink.loop.consumeH47(eventEnvelope(noSink,noSinkDecision,"deliver",noSinkSpec,noSinkOp,{actorSeat:"02",evidenceRef:"ns-deliver",artifactRef:noSinkRef,receiptText:"02门店回执 V1\n任务号：ns\n检查时间：2026-12-22T20:00+08:00"},"om_ns_deliver"));
  await noSink.loop.consumeH47(eventEnvelope(noSink,noSinkDecision,"readback",noSinkSpec,noSinkOp,{actorSeat:"system",evidenceRef:"ns-readback",artifactRef:noSinkRef,readbackText:"一致"},"om_ns_readback"));
  const blockedReview=await noSink.loop.consumeH47(eventEnvelope(noSink,noSinkDecision,"review",noSinkSpec,{...noSinkOp,independentReadback:true},{actorSeat:"03",reviewerSeat:"03",evidenceRef:"ns-review",verdict:"pass",note:"03通过"},"om_ns_review"));
  assert.equal(blockedReview.status,"rejected");
  assert.match(blockedReview.reason,/经营入账出口/);
  assert.equal(opsTask(noSink,noSinkDecision).status,"readback","未确认入账前不得变成 reviewed");
});

test("越权工具、任意路径、任意命令、写权限或发布范围都在派单前拒绝",async()=>{
  const cases=[
    ["tool",{subtaskTool:"desktop_shell"}],
    ["missing-tool",{subtaskTool:""}],
    ["non-desktop-read",{subtaskTool:"muse-read"}],
    ["missing-resource",{resource:""}],
    ["absolute-path",{resource:"/tmp/secret"}],
    ["command",{resource:"cmd /c type secret.txt"}],
    ["write-scope",{scope:{readWrite:"write"}}],
    ["publish",{scope:{publish:true}}],
  ];
  for(const [name,over] of cases){
    const h=harness();
    const decisionId=`D-F02-FORBIDDEN-${name}`;
    const env=approvalEnvelope(decisionId,"抖音来客",over.scope?{scope:over.scope}:{});
    if(Object.hasOwn(over,"resource"))env.loop.subtasks[0].resource=over.resource;
    if(Object.hasOwn(over,"subtaskTool"))env.loop.subtasks[0].tool=over.subtaskTool;
    const result=await h.loop.consumeH47(env);
    assert.equal(result.status,"rejected",`${name}: ${result.reason}`);
    assert.equal(h.transportCalls.length,0,`${name} 不得派单`);
  }
});

test("经营范围校验失败不留毒化决策，同号修正后可重新拍板",async()=>{
  const h=harness();
  const decisionId="D-F02-CORRECTABLE";
  const bad=await approveOps(h,decisionId,"抖音来客",{profile:{entityName:"奥特莱斯店"}});
  assert.equal(bad.result.status,"rejected",bad.result.reason);
  assert.equal(opsTask(h,decisionId),undefined);

  const good=await approveOps(h,decisionId,"抖音来客",{messageId:"om_corrected_ops_approve"});
  assert.equal(good.result.status,"accepted",good.result.reason);
  assert.equal(opsTask(h,decisionId)?.status,"dispatched");
});

test("原件采集时间与挑战签发同毫秒也不算签发后采集",async()=>{
  const h=harness();
  const approved=await approveOps(h,"D-F02-CAPTURE-BOUNDARY","抖音来客");
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  const spec=approved.spec;
  const op=proof(spec,{artifactCapturedAtMs:spec.issuedAtMs});
  const validated=p.ops.validateOpsFiveStoreEventProof("deliver",spec,op,BASE+1000);
  assert.equal(validated.ok,false,"同毫秒不得视为挑战签发后采集");
});

test("经营证明携带敏感或路径命令类字段时显式拒绝，不静默剔除后采信",async()=>{
  const h=harness();
  const approved=await approveOps(h,"D-F02-SENSITIVE-PROOF","抖音来客");
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  const spec=approved.spec;
  h.clock.now=spec.issuedAtMs+10;
  for(const extra of [{authToken:"secret-value"},{artifactPath:"/tmp/original"},{shellCommand:"cat secret"},{photoNote:"未登记附注"},{debug:{localCache:"不应进入脱敏证明"}}]){
    const op=proof(spec,extra);
    const validated=p.ops.validateOpsFiveStoreEventProof("deliver",spec,op,h.clock.now);
    assert.equal(validated.ok,false,`${Object.keys(extra)[0]} 应被拒绝`);
  }
});

test("经营证明只接受 people/newSaves/newReviews 三项脱敏指标",async()=>{
  const h=harness();
  const approved=await approveOps(h,"D-F02-METRIC-SCOPE","抖音来客");
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  const spec=approved.spec;
  h.clock.now=spec.issuedAtMs+10;
  for(const metrics of [{people:42,employeesOnline:2},{tableCount:18},{people:42,newSaves:7,newReviews:3}]){
    const op=proof(spec,{metrics});
    const validated=p.ops.validateOpsFiveStoreEventProof("deliver",spec,op,h.clock.now);
    const wanted=Object.keys(metrics).every(key=>["people","newSaves","newReviews"].includes(key));
    assert.equal(validated.ok,wanted,`${JSON.stringify(metrics)} -> ${validated.ok?"accepted":validated.reason}`);
  }
});

test("people/newSaves/newReviews 三项未齐不得作为正式经营实绩入账",async()=>{
  const h=harness();
  const decisionId="D-F02-INCOMPLETE-METRICS";
  const approved=await approveOps(h,decisionId,"抖音来客");
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  const spec=approved.spec;
  h.clock.now=spec.issuedAtMs+10;
  const incomplete=proof(spec,{metrics:{people:42,newSaves:7,newReviews:null}});
  const ref=p.ops.expectedOpsArtifactRef(incomplete.artifactHash);
  await h.loop.consumeH47(eventEnvelope(h,decisionId,"claim",spec,incomplete,{actorSeat:"02",evidenceRef:"inc-claim"},"om_inc_claim"));
  await h.loop.consumeH47(eventEnvelope(h,decisionId,"deliver",spec,incomplete,{actorSeat:"02",evidenceRef:"inc-deliver",artifactRef:ref,receiptText:`02门店回执 V1
任务号：inc
检查时间：2026-12-22T20:00+08:00`},"om_inc_deliver"));
  await h.loop.consumeH47(eventEnvelope(h,decisionId,"readback",spec,incomplete,{actorSeat:"system",evidenceRef:"inc-readback",artifactRef:ref,readbackText:"一致"},"om_inc_readback"));
  const review=await h.loop.consumeH47(eventEnvelope(h,decisionId,"review",spec,{...incomplete,independentReadback:true},{actorSeat:"03",reviewerSeat:"03",evidenceRef:"inc-review",verdict:"pass",note:"03通过"},"om_inc_review"));
  assert.equal(review.status,"rejected");
  assert.match(review.reason??"",/指标|三项|经营实绩/);
  assert.equal(opsTask(h,decisionId)?.status,"readback");
  assert.equal(h.sinkRecords.length,0);
});

test("缺失真实执行传输时派单显式阻断，不得只写群消息或假装执行",async()=>{
  const h=harness({transport:null});
  const decisionId="D-F02-NO-TRANSPORT";
  const approved=await approveOps(h,decisionId,"抖音来客");
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  const task=opsTask(h,decisionId);
  assert.equal(task.status,"dispatch_blocked");
  assert.match(task.dispatch?.lastError??"",/执行传输未注入|不能只写群消息/);
  assert.equal(h.transportCalls.length,0);
  assert.equal(h.sinkRecords.length,0);
});

test("既有正式批次桥使用真实 receiveBusinessFormalBatch：同键幂等，同版不同内容冲突",async()=>{
  memory.clear();
  const h=harness();
  const decisionId="D-F02-BRIDGE";
  const approved=await approveOps(h,decisionId,"抖音来客");
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  await passOps(h,decisionId,approved.spec);
  const record=h.sinkRecords[0];
  assert.ok(record,"先取得一条已独审经营适配记录");

  const snapshot={platform:"macos",localDeviceId:"f02-test-device",settings:{teamModeEnabled:false},accounts:[],cueDirectChats:[],groupChats:[],workOrders:[]};
  const sink=p.opsBusiness.createOpsFiveStoreBusinessSink(snapshot,{now:()=>BASE+120000});
  const first=await sink.ingestOpsBusinessRecord(record);
  assert.equal(first.status,"written");
  assert.equal(first.stored,1);
  const replay=await sink.ingestOpsBusinessRecord(structuredClone(record));
  assert.equal(replay.status,"deduped");
  assert.equal(replay.stored,0);
  const changed=structuredClone(record);
  changed.people=43;
  changed.metrics={...changed.metrics,people:43};
  assert.throws(()=>sink.ingestOpsBusinessRecord(changed),/经营正式批次未入账：conflict/);

  const reusedDifferentTask=structuredClone(record);
  reusedDifferentTask.taskId=`${record.taskId}-other`;
  reusedDifferentTask.receiptId=reusedDifferentTask.taskId;
  assert.throws(()=>sink.ingestOpsBusinessRecord(reusedDifferentTask),/原件哈希.*复用|复用.*原件哈希/);
  const reusedHigherRevision=structuredClone(record);
  reusedHigherRevision.revision=record.revision+1;
  assert.throws(()=>sink.ingestOpsBusinessRecord(reusedHigherRevision),/原件哈希.*复用|复用.*原件哈希/,"升版也不得复用旧原件哈希");
});


test("正式批次滚动出局后，原件哈希索引仍阻止跨任务复用附件",async()=>{
  memory.clear();
  const h=harness();
  const decisionId="D-F02-ARTIFACT-INDEX";
  const approved=await approveOps(h,decisionId,"抖音来客");
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  await passOps(h,decisionId,approved.spec);
  const record=h.sinkRecords[0];
  assert.ok(record);
  const snapshot={platform:"macos",localDeviceId:"f02-test-device",settings:{teamModeEnabled:false},accounts:[],cueDirectChats:[],groupChats:[],workOrders:[]};
  const sink=p.opsBusiness.createOpsFiveStoreBusinessSink(snapshot,{now:()=>BASE+120000});
  assert.equal((await sink.ingestOpsBusinessRecord(record)).status,"written");

  const ledgerKey=[...memory.keys()].find(key=>key.startsWith("prism:business:v1:")&&!key.includes("recovery"));
  assert.ok(ledgerKey);
  const ledger=JSON.parse(memory.get(ledgerKey));
  ledger.formalBatches=[];
  memory.set(ledgerKey,JSON.stringify(ledger));

  const reused=structuredClone(record);
  reused.taskId=`${record.taskId}-after-rollout`;
  reused.receiptId=reused.taskId;
  assert.throws(()=>sink.ingestOpsBusinessRecord(reused),/原件哈希.*复用|复用.*原件哈希/);
});

test("非经营H48工单保持原闭环，不要求五店机结构化证明",async()=>{
  const h=harness();
  const env={
    schema:"h47-envelope-v1",messageId:"om_plain_approve",chatType:"group",chatId:GROUP,threadId:"omt_ops",seats:["02"],contextKey:CONTEXT,createTime:BASE,nonSensitive:true,
    text:"拍板：普通虚构任务",
    loop:{action:"approve",decisionId:"D-F02-PLAIN",version:"v1",title:"普通虚构任务",approvedBy:"owner",commanderTerm:1,scope:{analysisOnly:true,publish:false,validUntilMs:BASE+3600000,maxActions:1},subtasks:[{subtaskId:"ST-PLAIN",seat:"02",action:"核对虚构文本",tool:"muse-read",resource:"虚构资料",deliverable:"摘要"}]},
  };
  assert.equal((await h.loop.consumeH47(env)).status,"accepted");
  assert.equal(h.transportCalls[0].opsExecution,undefined);
  const ev=(action,fields,id)=>({schema:"h47-envelope-v1",messageId:id,chatType:"group",chatId:GROUP,threadId:"omt_ops",seats:["02"],contextKey:CONTEXT,createTime:h.clock.now,nonSensitive:true,text:"普通事件",loop:{action,decisionId:"D-F02-PLAIN",version:"v1",subtaskId:"ST-PLAIN",seat:"02",commanderTerm:1,...fields}});
  assert.equal((await h.loop.consumeH47(ev("claim",{actorSeat:"02",evidenceRef:"plain-claim"},"om_plain_claim"))).status,"accepted");
  assert.equal((await h.loop.consumeH47(ev("deliver",{actorSeat:"02",evidenceRef:"plain-deliver",artifactRef:"plain-art",receiptText:"普通摘要"},"om_plain_deliver"))).status,"accepted");
  assert.equal((await h.loop.consumeH47(ev("readback",{actorSeat:"system",evidenceRef:"plain-readback",artifactRef:"plain-art",readbackText:"普通回读"},"om_plain_readback"))).status,"accepted");
  assert.equal((await h.loop.consumeH47(ev("review",{actorSeat:"03",reviewerSeat:"03",verdict:"pass",note:"03通过"},"om_plain_review"))).status,"accepted");
  assert.equal(h.sinkRecords.length,0,"普通任务不得生成经营实绩");
});

test("超过一次性挑战有效期后的领取也显式拒绝，不得把任务卡在已领取",async()=>{
  const h=harness();
  const decisionId="D-F02-LATE-CLAIM";
  const approved=await approveOps(h,decisionId,"抖音来客");
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  const spec=approved.spec;
  h.clock.now=spec.expiresAtMs+1;
  const op=proof(spec);
  const lateClaim=await h.loop.consumeH47(eventEnvelope(h,decisionId,"claim",spec,op,{actorSeat:"02",evidenceRef:"late-expired-claim"},"om_late_expired_claim"));
  assert.equal(lateClaim.status,"rejected",JSON.stringify(lateClaim));
  assert.match(lateClaim.reason,/超时|有效期|过期/);
  assert.equal(opsTask(h,decisionId).status,"dispatched");
});

test("不同原群即使复用相同决策号子任务号，也不得共用持久化一次性挑战",async()=>{
  memory.clear();
  const first=harness();
  const sharedDecision="D-F02-CROSS-GROUP-CHALLENGE";
  const approved1=await approveOps(first,sharedDecision,"抖音来客",{messageId:"om_cross_group_a"});
  assert.equal(approved1.result.status,"accepted",approved1.result.reason);

  const second=harness();
  const env2=approvalEnvelope(sharedDecision,"抖音来客",{messageId:"om_cross_group_b"});
  env2.chatId="oc_ops_other_original";
  const result2=await second.loop.consumeH47(env2);
  assert.equal(result2.status,"accepted",result2.reason);
  const spec2=second.transportCalls.at(-1)?.opsExecution;
  assert.ok(spec2);
  assert.notEqual(spec2.challengeId,approved1.spec.challengeId,"跨群不得复用同一挑战");
});

test("02/07/08/09 四个经营执行席都可按同一契约签发挑战并派单",async()=>{
  for(const seat of ["02","07","08","09"]){
    const h=harness();
    const decisionId=`D-F02-SEAT-${seat}`;
    const approved=await approveOps(h,decisionId,"抖音来客",{seat,messageId:`om_seat_${seat}`});
    assert.equal(approved.result.status,"accepted",`${seat}: ${approved.result.reason}`);
    assert.equal(approved.spec.seat,seat);
    assert.equal(h.transportCalls.length,1,`${seat} 应进入真实传输契约`);
  }
});

test("授权设备必须显式为切换记录端点；主机硬件 ID 只作端点匹配证据不作机器身份",async()=>{
  const exactProfile=profile("抖音来客",{deviceId:"Lenovo",deviceAlias:"Lenovo五店机"});
  const validated=p.ops.validateOpsFiveStoreWorkOrder(exactProfile,{
    seat:"02",action:"读取并核验当前店本地经营原件",tool:"desktop_ui_tree",resource:"current-store-local-original",scope:scope("抖音来客"),
  });
  assert.equal(validated.ok,true,validated.reason);
  assert.equal(validated.value.deviceId,"Lenovo");
  assert.ok(validated.value.machineTransition.next.hostDeviceIds.includes("win-dev-5"));
});

test("H02 经营实绩必须沉淀审批授权号；缺授权号不得生成经营记录",async()=>{
  const h=harness();
  const decisionId="D-H02-AUTH-RECORD";
  const approved=await approveOps(h,decisionId,"抖音来客");
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  const spec=approved.spec;
  const {op}=await passOps(h,decisionId,spec);
  const task=opsTask(h,decisionId);
  assert.ok(task.approval?.approvalId,"闭环前置：审批通过必须已有授权号");
  assert.equal(task.businessRecord?.authorizationId,task.approval.approvalId);
  const missing=p.ops.buildOpsFiveStoreBusinessRecord(spec,op,{evidenceRef:"review-independent",revision:1,authorizationId:""});
  assert.equal(missing,null,"缺授权号不得生成经营记录");
  const direct=p.ops.buildOpsFiveStoreBusinessRecord(spec,op,{evidenceRef:"review-independent",revision:1,authorizationId:"auth-direct"});
  assert.equal(direct?.authorizationId,"auth-direct");
});

test("H02 机器切换边界按原群回执创建时间判定：切换前发出、切换后扫到的合法交付不被误杀",async()=>{
  const h=harness();
  h.clock.now=SWITCH-60_000;
  const decisionId="D-H02-ENVELOPE-TIME";
  const approved=await approveOps(h,decisionId,"抖音来客",{profile:{deviceId:"084",deviceAlias:"原机084"},messageId:"om_env_time_approve"});
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  const spec=approved.spec;
  assert.equal(spec.profile.deviceId,"084");
  const op=proof(spec,{artifactCapturedAtMs:SWITCH-10_000});
  const ref=p.ops.expectedOpsArtifactRef(op.artifactHash);
  const timed=(action,fields,id,createTime,eventOp=op)=>{
    const env=eventEnvelope(h,decisionId,action,spec,eventOp,fields,id);
    env.createTime=createTime;
    return env;
  };
  h.clock.now=SWITCH+5_000;
  const claim=await h.loop.consumeH47(timed("claim",{actorSeat:"02",evidenceRef:"env-time-claim"},"om_env_time_claim",SWITCH-20_000));
  assert.equal(claim.status,"accepted",claim.reason);
  const deliver=await h.loop.consumeH47(timed("deliver",{actorSeat:"02",evidenceRef:"env-time-deliver",artifactRef:ref,receiptText:`02门店回执 V1\n任务号：${spec.taskId}\n检查时间：2026-12-22T18:59+08:00\n渠道：抖音来客｜直播=不适用｜投放=不适用｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=`},"om_env_time_deliver",SWITCH-2_000));
  assert.equal(deliver.status,"accepted",deliver.reason);
  const readback=await h.loop.consumeH47(timed("readback",{actorSeat:"system",evidenceRef:"env-time-readback",artifactRef:ref,readbackText:"回读一致"},"om_env_time_readback",SWITCH+1_000));
  assert.equal(readback.status,"accepted",readback.reason);
  const review=await h.loop.consumeH47(timed("review",{actorSeat:"03",reviewerSeat:"03",evidenceRef:"env-time-review",verdict:"pass",note:"03切换后复核"},"om_env_time_review",SWITCH+2_000,{...op,independentReadback:true}));
  assert.equal(review.status,"accepted",review.reason);
  assert.equal(opsTask(h,decisionId).status,"reviewed");
});

test("H02 一次性挑战只约束领取/交付执行窗，不禁止03在窗外做独立复核",async()=>{
  const h=harness();
  const decisionId="D-H02-REVIEW-AFTER-EXPIRY";
  const approved=await approveOps(h,decisionId,"抖音来客");
  assert.equal(approved.result.status,"accepted",approved.result.reason);
  const spec=approved.spec;
  const op=proof(spec);
  const ref=p.ops.expectedOpsArtifactRef(op.artifactHash);
  h.clock.now=spec.issuedAtMs+10;
  assert.equal((await h.loop.consumeH47(eventEnvelope(h,decisionId,"claim",spec,op,{actorSeat:"02",evidenceRef:"late-review-claim"},"om_late_review_claim"))).status,"accepted");
  assert.equal((await h.loop.consumeH47(eventEnvelope(h,decisionId,"deliver",spec,op,{actorSeat:"02",evidenceRef:"late-review-deliver",artifactRef:ref,receiptText:`02门店回执 V1\n任务号：${spec.taskId}\n检查时间：2026-12-22T20:00+08:00\n渠道：抖音来客｜直播=不适用｜投放=不适用｜负面=无新增｜入口=可读｜平台更新=未知｜缺因=`},"om_late_review_deliver"))).status,"accepted");
  h.clock.now=spec.expiresAtMs+60_000;
  assert.equal((await h.loop.consumeH47(eventEnvelope(h,decisionId,"readback",spec,op,{actorSeat:"system",evidenceRef:"late-review-readback",artifactRef:ref,readbackText:"窗外回读仍核对同一原件"},"om_late_review_readback"))).status,"accepted");
  const review=await h.loop.consumeH47(eventEnvelope(h,decisionId,"review",spec,{...op,independentReadback:true},{actorSeat:"03",reviewerSeat:"03",evidenceRef:"late-review-independent",verdict:"pass",note:"03窗外独立复核"},"om_late_review_pass"));
  assert.equal(review.status,"accepted",review.reason);
  assert.equal(opsTask(h,decisionId).status,"reviewed");
});
