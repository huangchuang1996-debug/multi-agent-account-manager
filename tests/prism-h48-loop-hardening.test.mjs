import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H48-C 加固红测：覆盖 V3 第20节要求的退回修订复验、跨端幂等、异常可恢复。
// 全部虚构样例，不触达真实席位或平台。
const result=await build({stdin:{contents:'export * from "./src/prism-h48-loop";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const NOW=Date.parse("2026-12-19T21:00:00+08:00");
function harness(opts={}){
  const approvalCalls=[];
  const transportCalls=[];
  const approval=opts.approval??{async evaluate(req){approvalCalls.push(req);return {decision:"allow_once",approvalId:"ap-"+approvalCalls.length};}};
  const transport=opts.transport??{async dispatch(req){transportCalls.push(req);return {accepted:true,receiptId:"tr-"+transportCalls.length};}};
  return {loop:p.createH48ExecutionLoop({approval,transport,knowledgeSink:opts.knowledgeSink,now:()=>NOW}),approvalCalls,transportCalls};
}
function approvalEnvelope(over={}){
  return {
    schema:"h47-envelope-v1",messageId:"om_hard_approve",chatType:"group",chatId:"oc_acceptance",threadId:"omt",seats:["02"],contextKey:"ctx-hard",createTime:NOW,nonSensitive:true,
    text:"拍板：虚构样例",
    loop:{
      action:"approve",decisionId:"D-H48-HARD",version:"v1",title:"虚构退回修订",approvedBy:"owner",commanderTerm:1,
      scope:{analysisOnly:true,publish:false,store:"虚构店",validUntilMs:NOW+3600000,maxActions:1},
      subtasks:[{subtaskId:"ST-02",seat:"02",action:"核商品事实",tool:"muse-read",resource:"虚构店商品页",deliverable:"商品事实摘要"}],
    },
    ...over,
  };
}
function evt(action,fields={},messageId="om_hard_evt"){
  return {
    schema:"h47-envelope-v1",messageId,chatType:"group",chatId:"oc_acceptance",threadId:"omt",seats:[fields.seat??"02"],contextKey:"ctx-hard",createTime:NOW+1000,nonSensitive:true,
    text:"虚构闭环事件",
    loop:{action,decisionId:"D-H48-HARD",version:"v1",subtaskId:"ST-02",seat:"02",commanderTerm:1,...fields},
  };
}

test("跨端同一拍板只因对象字段顺序不同仍按业务键去重，不误报冲突",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  const reordered=approvalEnvelope({messageId:"om_hard_reordered"});
  reordered.loop={
    action:"approve",decisionId:"D-H48-HARD",version:"v1",title:"虚构退回修订",approvedBy:"owner",commanderTerm:1,
    scope:{maxActions:1,validUntilMs:NOW+3600000,store:"虚构店",publish:false,analysisOnly:true},
    subtasks:[{deliverable:"商品事实摘要",resource:"虚构店商品页",tool:"muse-read",action:"核商品事实",seat:"02",subtaskId:"ST-02"}],
  };
  const r=await h.loop.consumeH47(reordered);
  assert.equal(r.status,"deduped");
  assert.equal(h.transportCalls.length,1);
  assert.equal(h.loop.snapshot().decisions[0].conflicts.length,0);
});

test("03退回后执行席可在原决策内补交新版本，重新回读并复验通过",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{actorSeat:"02",evidenceRef:"claim-1"},"om_h_c"));
  await h.loop.consumeH47(evt("deliver",{actorSeat:"02",evidenceRef:"delivery-v1",artifactRef:"att-v1",receiptText:"第一版虚构摘要"},"om_h_d1"));
  await h.loop.consumeH47(evt("readback",{actorSeat:"system",evidenceRef:"rb-v1",artifactRef:"att-v1",readbackText:"第一版回读"},"om_h_rb1"));
  const ret=await h.loop.consumeH47(evt("review",{actorSeat:"03",reviewerSeat:"03",verdict:"return",note:"退回：套餐时间写错"},"om_h_rv1"));
  assert.equal(ret.status,"accepted");
  const redeliver=await h.loop.consumeH47(evt("deliver",{actorSeat:"02",evidenceRef:"delivery-v2",artifactRef:"att-v2",receiptText:"第二版虚构摘要"},"om_h_d2"));
  assert.equal(redeliver.status,"accepted","退回后应允许原席补交新版本");
  await h.loop.consumeH47(evt("readback",{actorSeat:"system",evidenceRef:"rb-v2",artifactRef:"att-v2",readbackText:"第二版回读"},"om_h_rb2"));
  const pass=await h.loop.consumeH47(evt("review",{actorSeat:"03",reviewerSeat:"03",verdict:"pass",note:"复验通过"},"om_h_rv2"));
  assert.equal(pass.status,"accepted");
  const task=h.loop.snapshot().decisions[0].subtasks[0];
  assert.equal(task.status,"reviewed");
  assert.equal(task.delivery.artifactRef,"att-v2");
  assert.equal(task.revisionHistory.length,2,"退回修订必须保留v1/v2证据，不得覆盖历史");
});

test("审批或执行传输适配器异常不外抛为未处理Promise，工单如实进入受阻或待人审",async()=>{
  const badApproval=harness({approval:{async evaluate(){throw new Error("approval bridge down");}}});
  const ar=await badApproval.loop.consumeH47(approvalEnvelope());
  assert.equal(ar.status,"needs_human");
  assert.equal(badApproval.transportCalls.length,0);
  assert.equal(badApproval.loop.snapshot().decisions[0].subtasks[0].status,"needs_human");
  assert.match(badApproval.loop.snapshot().decisions[0].subtasks[0].approval.reason,/approval bridge down/);

  const badTransport=harness({transport:{async dispatch(){throw new Error("transport bridge down");}}});
  const tr=await badTransport.loop.consumeH47(approvalEnvelope());
  assert.equal(tr.status,"accepted","信封已消费，但执行受阻要留在工单状态");
  const task=badTransport.loop.snapshot().decisions[0].subtasks[0];
  assert.equal(task.status,"dispatch_blocked");
  assert.match(task.dispatch.lastError,/transport bridge down/);
  assert.equal(task.claim,undefined);
});

test("故障接替前已接受事件迟到重放先按业务事件去重，不按旧任期重复拒绝",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  const claim=evt("claim",{actorSeat:"02",evidenceRef:"claim-before-failover"},"om_h_claim_orig");
  assert.equal((await h.loop.consumeH47(claim)).status,"accepted");
  await h.loop.signalCommanderFailover({atMs:NOW+2000,reason:"林岚不可用",independentChannelVerified:true,channel:"06-independent-sidechat"});
  const replayDifferentMessage=evt("claim",{actorSeat:"02",evidenceRef:"claim-before-failover"},"om_h_claim_replay");
  const r=await h.loop.consumeH47(replayDifferentMessage);
  assert.equal(r.status,"deduped");
  const task=h.loop.snapshot().decisions[0].subtasks[0];
  assert.equal(task.status,"claimed","幂等重放不得改变已接受状态");
});

test("待人审或派单受阻子任务补批后可用同一业务幂等键恢复，绝不二次外发",async()=>{
  let evaluations=0;
  const h=harness({approval:{async evaluate(req){
    evaluations+=1;
    if(evaluations===1)return {decision:"needs_human",reason:"等待主理人补批",missingScope:["tool:muse-read"]};
    return {decision:"allow_once",approvalId:"ap-resumed-1"};
  }}});
  const first=await h.loop.consumeH47(approvalEnvelope());
  assert.equal(first.status,"needs_human");
  assert.equal(h.transportCalls.length,0);
  const resumed=await h.loop.retrySubtask("D-H48-HARD","ST-02");
  assert.equal(resumed.status,"accepted");
  assert.equal(h.transportCalls.length,1);
  assert.equal(h.transportCalls[0].idempotencyKey,"D-H48-HARD:ST-02");
  const again=await h.loop.retrySubtask("D-H48-HARD","ST-02");
  assert.equal(again.status,"deduped");
  assert.equal(h.transportCalls.length,1,"恢复重试不能造成重复外发");
});

test("文本兜底未明确发布语义时默认 publish=false，绝不默认扩大权限",async()=>{
  const h=harness();
  const env=approvalEnvelope();
  delete env.loop;
  env.text="拍板 决策号:D-H48-HARD 版本:v1 子任务号:ST-02 席位:02 动作:核商品事实 工具:muse-read 对象:虚构店商品页 交付:商品事实摘要";
  const r=await h.loop.consumeH47(env);
  assert.equal(r.status,"accepted");
  assert.equal(h.approvalCalls[0].publish,false);
});

test("审批与派单请求显式携带账号、平台、实体、会话、读写、时间窗、次数和原请求去重号",async()=>{
  const h=harness();
  const env=approvalEnvelope();
  env.loop.scope={
    ...env.loop.scope,
    accountAlias:"虚构抖音样例号",platform:"douyin",entity:"虚构店",conversation:"group:oc_acceptance",readWrite:"read",
    ruleVersion:"rv-20261219",originalRequestId:"req-hard-1",
  };
  const r=await h.loop.consumeH47(env);
  assert.equal(r.status,"accepted");
  for(const req of [h.approvalCalls[0],h.transportCalls[0]]){
    assert.equal(req.accountAlias,"虚构抖音样例号");
    assert.equal(req.platform,"douyin");
    assert.equal(req.entity,"虚构店");
    assert.equal(req.conversation,"group:oc_acceptance");
    assert.equal(req.readWrite,"read");
    assert.equal(req.validUntilMs,NOW+3600000);
    assert.equal(req.maxActions,1);
    assert.equal(req.executedActions,0);
    assert.equal(req.originalRequestId,"req-hard-1");
    assert.equal(req.ruleVersion,"rv-20261219");
  }
});

test("异人复核必须由03执行，非03或未知席位不能通过闭环",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{actorSeat:"02",evidenceRef:"claim-1"},"om_h_c"));
  await h.loop.consumeH47(evt("deliver",{actorSeat:"02",evidenceRef:"delivery-v1",artifactRef:"att-v1",receiptText:"虚构摘要"},"om_h_d"));
  await h.loop.consumeH47(evt("readback",{actorSeat:"system",evidenceRef:"rb-v1",artifactRef:"att-v1",readbackText:"回读"},"om_h_rb"));
  const bad=await h.loop.consumeH47(evt("review",{actorSeat:"04",reviewerSeat:"04",verdict:"pass",note:"04代审"},"om_h_rv_bad"));
  assert.equal(bad.status,"rejected");
  assert.match(bad.reason,/03/);
  const good=await h.loop.consumeH47(evt("review",{actorSeat:"03",reviewerSeat:"03",verdict:"pass",note:"03复核"},"om_h_rv_good"));
  assert.equal(good.status,"accepted");

  const invalid=harness();
  const badEnv=approvalEnvelope({messageId:"om_bad_seat"});
  badEnv.loop.subtasks=[{subtaskId:"ST-99",seat:"99",action:"虚构动作",tool:"muse-read",resource:"虚构",deliverable:"虚构"}];
  const ir=await invalid.loop.consumeH47(badEnv);
  assert.equal(ir.status,"rejected");
  assert.match(ir.reason,/席位/);
  assert.equal(invalid.transportCalls.length,0);
});

test("主理人撤权只停止未执行动作，已派单不能继续领取，撤销重放不重复处理",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  const revoke=evt("revoke",{subtaskId:undefined,actorSeat:"owner",note:"主理人撤销剩余授权"},"om_h_revoke");
  const r=await h.loop.consumeH47(revoke);
  assert.equal(r.status,"accepted");
  const snap=h.loop.snapshot();
  assert.equal(snap.decisions[0].status,"stopped");
  assert.equal(snap.decisions[0].subtasks[0].status,"revoked");
  const claim=await h.loop.consumeH47(evt("claim",{actorSeat:"02",evidenceRef:"after-revoke"},"om_h_after_revoke"));
  assert.equal(claim.status,"rejected");
  const replay=await h.loop.consumeH47(evt("revoke",{subtaskId:undefined,actorSeat:"owner",note:"主理人撤销剩余授权"},"om_h_revoke_replay"));
  assert.equal(replay.status,"deduped");
});

test("林岚稳定恢复后可按新任期交回，未验证恢复不得交回",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.signalCommanderFailover({atMs:NOW+1000,reason:"林岚不可用",independentChannelVerified:true,channel:"06-independent-sidechat"});
  const bad=await h.loop.signalCommanderHandback({atMs:NOW+2000,reason:"林岚恢复",linlanVerified:false,channel:"prism-commander"});
  assert.equal(bad.status,"rejected");
  const ok=await h.loop.signalCommanderHandback({atMs:NOW+2000,reason:"林岚恢复",linlanVerified:true,channel:"prism-commander"});
  assert.equal(ok.status,"accepted");
  const snap=h.loop.snapshot();
  assert.equal(snap.commander.commander,"linlan");
  assert.equal(snap.commander.term,3);
  const stale=await h.loop.consumeH47(evt("claim",{actorSeat:"02",evidenceRef:"stale-term2",commanderTerm:2},"om_h_t2"));
  assert.equal(stale.status,"rejected");
  const current=await h.loop.consumeH47(evt("claim",{actorSeat:"02",evidenceRef:"claim-term3",commanderTerm:3},"om_h_t3"));
  assert.equal(current.status,"accepted");
});

test("01是抖音执行席不是主理人或总控，不能以01身份复盘或再提案",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{actorSeat:"02",evidenceRef:"claim-1"},"om_h_c"));
  await h.loop.consumeH47(evt("deliver",{actorSeat:"02",evidenceRef:"delivery-v1",artifactRef:"att-v1",receiptText:"虚构摘要"},"om_h_d"));
  await h.loop.consumeH47(evt("readback",{actorSeat:"system",evidenceRef:"rb-v1",artifactRef:"att-v1",readbackText:"回读"},"om_h_rb"));
  await h.loop.consumeH47(evt("review",{actorSeat:"03",reviewerSeat:"03",verdict:"pass",note:"03复核"},"om_h_rv"));
  const r=await h.loop.consumeH47(evt("retrospect",{actorSeat:"01",outcome:"01越权复盘"},"om_h_retro_01"));
  assert.equal(r.status,"rejected");
  assert.match(r.reason,/总控|复盘/);
});

test("闭环看板展示退回修订历史、审批原因和派单回执，便于原件核验",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{actorSeat:"02",evidenceRef:"claim-1"},"om_h_c"));
  await h.loop.consumeH47(evt("deliver",{actorSeat:"02",evidenceRef:"delivery-v1",artifactRef:"att-v1",receiptText:"第一版"},"om_h_d1"));
  await h.loop.consumeH47(evt("readback",{actorSeat:"system",evidenceRef:"rb-v1",artifactRef:"att-v1",readbackText:"第一版回读"},"om_h_rb1"));
  await h.loop.consumeH47(evt("review",{actorSeat:"03",reviewerSeat:"03",verdict:"return",note:"退回：时间写错"},"om_h_rv1"));
  await h.loop.consumeH47(evt("deliver",{actorSeat:"02",evidenceRef:"delivery-v2",artifactRef:"att-v2",receiptText:"第二版"},"om_h_d2"));
  const html=p.renderH48LoopBoard(h.loop.snapshot());
  assert.match(html,/修订 2 版/);
  assert.match(html,/att-v1/);
  assert.match(html,/att-v2/);
  assert.match(html,/tr-1/,"派单回执号应展示");
  assert.match(html,/allow_once|ap-1/,"审批依据应展示");
  assert.match(html,/未回读/,"v2未回读前不得沿用v1回读");
  assert.match(html,/未复核/,"v2未复核前不得沿用v1复核");
});

test("同一决策多个子任务按已受理传输累计executedActions，供B判断次数上限",async()=>{
  const h=harness();
  const env=approvalEnvelope();
  env.loop.subtasks=[
    {subtaskId:"ST-02",seat:"02",action:"核商品事实",tool:"muse-read",resource:"虚构店商品页",deliverable:"商品事实摘要"},
    {subtaskId:"ST-03",seat:"03",action:"复核事实",tool:"muse-read",resource:"虚构摘要",deliverable:"复核意见"},
  ];
  const r=await h.loop.consumeH47(env);
  assert.equal(r.status,"accepted");
  assert.equal(h.approvalCalls.length,2);
  assert.equal(h.approvalCalls[0].executedActions,0);
  assert.equal(h.approvalCalls[1].executedActions,1,"第一单已受理后第二单应携带剩余次数上下文");
  assert.equal(h.transportCalls.length,2);
});

test("已复盘决策不能被不同结论覆盖；原文重放只去重",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{actorSeat:"02",evidenceRef:"claim-1"},"om_h_c"));
  await h.loop.consumeH47(evt("deliver",{actorSeat:"02",evidenceRef:"delivery-v1",artifactRef:"att-v1",receiptText:"虚构摘要"},"om_h_d"));
  await h.loop.consumeH47(evt("readback",{actorSeat:"system",evidenceRef:"rb-v1",artifactRef:"att-v1",readbackText:"回读"},"om_h_rb"));
  await h.loop.consumeH47(evt("review",{actorSeat:"03",reviewerSeat:"03",verdict:"pass",note:"03复核"},"om_h_rv"));
  const first=await h.loop.consumeH47(evt("retrospect",{actorSeat:"linlan",outcome:"第一结论",sampleSufficient:true},"om_h_retro1"));
  assert.equal(first.status,"accepted");
  const overwrite=await h.loop.consumeH47(evt("retrospect",{actorSeat:"linlan",outcome:"被篡改结论",sampleSufficient:false},"om_h_retro2"));
  assert.equal(overwrite.status,"rejected");
  assert.equal(h.loop.snapshot().decisions[0].retro.outcome,"第一结论");
  const replay=await h.loop.consumeH47(evt("retrospect",{actorSeat:"linlan",outcome:"第一结论",sampleSufficient:true},"om_h_retro_replay"));
  assert.equal(replay.status,"deduped");
});

test("同一交付事件跨端省略actorSeat或seat的写法不同，仍按同一业务事件去重",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{actorSeat:"02",evidenceRef:"claim-1"},"om_h_c"));
  const first=evt("deliver",{actorSeat:"02",evidenceRef:"delivery-v1",artifactRef:"att-v1",receiptText:"虚构摘要"},"om_h_d1");
  assert.equal((await h.loop.consumeH47(first)).status,"accepted");
  const variant=evt("deliver",{evidenceRef:"delivery-v1",artifactRef:"att-v1",receiptText:"虚构摘要"},"om_h_d1_variant");
  delete variant.loop.actorSeat;
  const r=await h.loop.consumeH47(variant);
  assert.equal(r.status,"deduped");
  assert.equal(h.loop.snapshot().decisions[0].subtasks[0].revisionHistory.length,1);
});

test("本地虚构默认simulatedOnly=true；主线注入真实契约时可显式标记false",async()=>{
  const local=harness();
  assert.equal(local.loop.snapshot().simulatedOnly,true);
  const realReady=p.createH48ExecutionLoop({
    simulatedOnly:false,
    approval:{async evaluate(){return {decision:"allow_once",approvalId:"ap-real-contract"};}},
    transport:{async dispatch(){return {accepted:true,receiptId:"tr-real-contract"};}},
    now:()=>NOW,
  });
  assert.equal(realReady.snapshot().simulatedOnly,false);
});

test("H47小写应用席位和成员号别名归一，dot/m02不会因命名差异无法领取",async()=>{
  const h=harness();
  const env=approvalEnvelope({messageId:"om_alias_approve"});
  env.loop.subtasks=[
    {subtaskId:"ST-DOT",seat:"dot",action:"做视觉方向",tool:"muse-read",resource:"虚构素材",deliverable:"视觉建议"},
    {subtaskId:"ST-02",seat:"m02",action:"核商品事实",tool:"muse-read",resource:"虚构店商品页",deliverable:"商品事实摘要"},
  ];
  const r=await h.loop.consumeH47(env);
  assert.equal(r.status,"accepted");
  const snap=h.loop.snapshot();
  assert.equal(snap.decisions[0].subtasks[0].seat,"Dot");
  assert.equal(snap.decisions[0].subtasks[1].seat,"02");
  const dotClaim=evt("claim",{subtaskId:"ST-DOT",seat:"dot",actorSeat:"dot",evidenceRef:"claim-dot"},"om_alias_dot_claim");
  assert.equal((await h.loop.consumeH47(dotClaim)).status,"accepted");
  const m02Claim=evt("claim",{subtaskId:"ST-02",seat:"m02",actorSeat:"m02",evidenceRef:"claim-m02"},"om_alias_m02_claim");
  assert.equal((await h.loop.consumeH47(m02Claim)).status,"accepted");
});

test("每次任务状态变化调用D知识事件端口，序列、任务号、版本和脱敏载荷正确",async()=>{
  const sent=[];
  const h=harness({knowledgeSink:{ingestExecutionEvent:async(event)=>{sent.push(event);return {status:"written"};}}});
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{evidenceRef:"claim-k"},"om_k_claim"));
  await h.loop.consumeH47(evt("deliver",{evidenceRef:"del-k",artifactRef:"art-k",receiptText:"交付正文秘密不应入知识事件"},"om_k_del"));
  await h.loop.consumeH47(evt("readback",{evidenceRef:"read-k",artifactRef:"art-k",readbackText:"交付正文秘密不应入知识事件"},"om_k_read"));
  await h.loop.consumeH47(evt("review",{reviewerSeat:"03",verdict:"pass",note:"复验通过",evidenceRef:"review-k"},"om_k_rev"));
  await h.loop.consumeH47(evt("retrospect",{actorSeat:"linlan",outcome:"复盘摘要",evidenceRef:"retro-k"},"om_k_retro"));
  const kinds=sent.map((x)=>x.kind);
  assert.deepEqual(kinds,["approval","dispatch","claim","delivery","result","review","retrospective"]);
  assert.equal(sent[0].task.decisionId,"D-H48-HARD");
  assert.equal(sent[1].task.taskId,"ST-02");
  assert.equal(sent.every((x)=>x.actor.identity.verified===true),true);
  assert.equal(sent.every((x)=>x.actor.identity.verifier==="test-fixture"),true);
  const serialized=JSON.stringify(sent);
  assert.equal(serialized.includes("交付正文秘密不应入知识事件"),false);
  assert.equal(serialized.includes("art-k"),true);
});

test("同一退回修订链的两次delivery写给D的事件号不同，重放不重复写",async()=>{
  const sent=[];
  const h=harness({knowledgeSink:{ingestExecutionEvent:async(event)=>{sent.push(event);return {status:"written"};}}});
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{evidenceRef:"c1"},"om_k2_c"));
  await h.loop.consumeH47(evt("deliver",{evidenceRef:"d1",artifactRef:"a1",receiptText:"v1"},"om_k2_d1"));
  await h.loop.consumeH47(evt("readback",{evidenceRef:"r1",artifactRef:"a1",readbackText:"v1"},"om_k2_r1"));
  await h.loop.consumeH47(evt("review",{reviewerSeat:"03",verdict:"return",note:"修",evidenceRef:"rv1"},"om_k2_rv1"));
  await h.loop.consumeH47(evt("deliver",{evidenceRef:"d2",artifactRef:"a2",receiptText:"v2"},"om_k2_d2"));
  const deliveries=sent.filter((x)=>x.kind==="delivery");
  assert.equal(deliveries.length,2);
  assert.notEqual(deliveries[0].eventId,deliveries[1].eventId);
  const before=sent.length;
  await h.loop.consumeH47(evt("deliver",{evidenceRef:"d2",artifactRef:"a2",receiptText:"v2"},"om_k2_d2"));
  assert.equal(sent.length,before);
});

test("D知识事件端口异常被收容，不阻断八席执行状态机",async()=>{
  const h=harness({knowledgeSink:{ingestExecutionEvent:async()=>{throw new Error("feishu down");}}});
  const r=await h.loop.consumeH47(approvalEnvelope());
  assert.equal(r.status,"accepted");
  assert.equal(h.loop.snapshot().decisions[0].subtasks[0].status,"dispatched");
});

test("D知识事件反映实际任务状态、复核证据引用和06撤权身份，不硬编码林岚",async()=>{
  const sent=[];
  const needs=harness({
    approval:{async evaluate(){return {decision:"needs_human",reason:"等补批",missingScope:["x"]};}},
    knowledgeSink:{ingestExecutionEvent:async(event)=>{sent.push(event);return {status:"written"};}},
  });
  await needs.loop.consumeH47(approvalEnvelope());
  assert.equal(sent[0].payload.taskStatus,"needs_human","审批事件必须在状态落库后发出");

  sent.length=0;
  const h=harness({knowledgeSink:{ingestExecutionEvent:async(event)=>{sent.push(event);return {status:"written"};}}});
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{evidenceRef:"c"},"om_k3_c"));
  await h.loop.consumeH47(evt("deliver",{evidenceRef:"d",artifactRef:"a",receiptText:"v"},"om_k3_d"));
  await h.loop.consumeH47(evt("readback",{evidenceRef:"r",artifactRef:"a",readbackText:"v"},"om_k3_r"));
  await h.loop.consumeH47(evt("review",{reviewerSeat:"03",verdict:"pass",note:"复核意见正文",evidenceRef:"review-evidence-1"},"om_k3_rv"));
  const review=sent.find((x)=>x.kind==="review");
  assert.equal(review.sourceRefs.some((x)=>x.id==="复核意见正文"),false,"复核意见正文不能冒充证据编号");
  assert.equal(review.sourceRefs.some((x)=>x.type==="review-evidence"&&x.id==="review-evidence-1"),true);

  await h.loop.signalCommanderFailover({atMs:NOW+2000,reason:"林岚不可用",independentChannelVerified:true,channel:"06-independent-sidechat"});
  await h.loop.consumeH47(evt("revoke",{actorSeat:"06",commanderTerm:2,note:"主理人示意停止剩余授权",subtaskId:undefined},"om_k3_revoke"));
  const withdrawal=sent.find((x)=>x.kind==="withdrawal");
  assert.equal(withdrawal.actor.seat,"06");
});

test("C→D执行事件符合D实现需要的身份、scope、TaskRef与SourceRef形状",async()=>{
  const sent=[];
  const h=harness({knowledgeSink:{ingestExecutionEvent:async(event)=>{sent.push(event);return {status:"written"};}}});
  await h.loop.consumeH47(approvalEnvelope());
  const e=sent[0];
  assert.equal(e.actor.identity.verified,true,"虚构验收里 test-fixture 身份必须明确已验证，否则D实现会拒绝");
  assert.equal(e.actor.identity.verifier,"test-fixture");
  assert.equal(typeof e.actor.identity.verifiedAt,"number");
  assert.equal(typeof e.task.version,"number");
  assert.equal(e.task.decisionId,"D-H48-HARD");
  assert.equal(e.task.taskId,"ST-02");
  assert.deepEqual(Object.keys(e.scope).sort(),["channels","projectIds","seats","storeIds"]);
  assert.deepEqual(e.scope.seats,["02"]);
  assert.equal(e.sourceRefs.every((ref)=>typeof ref.type==="string"&&typeof ref.id==="string"&&ref.id.length>0),true);
});

test("复盘事件和知识登记写D失败进outbox，恢复flush后补写且不重复",async()=>{
  let fail=true;
  const executionWrites=[];
  const knowledgeWrites=[];
  const sink={
    async ingestExecutionEvent(event){if(fail)throw new Error("feishu event down");executionWrites.push(event);return {status:"written"};},
    async registerKnowledge(input){if(fail)throw new Error("feishu knowledge down");knowledgeWrites.push(input);return {status:"written"};},
  };
  const h=harness({knowledgeSink:sink});
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{evidenceRef:"c"},"om_out_c"));
  await h.loop.consumeH47(evt("deliver",{evidenceRef:"d",artifactRef:"a",receiptText:"v"},"om_out_d"));
  await h.loop.consumeH47(evt("readback",{evidenceRef:"r",artifactRef:"a",readbackText:"v"},"om_out_r"));
  await h.loop.consumeH47(evt("review",{reviewerSeat:"03",verdict:"pass",note:"通过",evidenceRef:"rv"},"om_out_rv"));
  await h.loop.consumeH47(evt("retrospect",{actorSeat:"linlan",outcome:"复盘：虚构样例有效",sampleSufficient:true},"om_out_retro"));
  const snap=h.loop.snapshot();
  assert.equal(Array.isArray(snap.knowledgeOutbox),true);
  assert.equal(snap.knowledgeOutbox.length>0,true,"失败事件必须留在可恢复outbox");
  assert.equal(snap.knowledgeSyncErrors.length>0,true);
  assert.equal(knowledgeWrites.length,0);

  fail=false;
  const flushed=await h.loop.flushKnowledgeEvents();
  assert.equal(flushed.pending,0);
  assert.equal(knowledgeWrites.length,1,"复盘后须登记一条可检索知识，不能只写执行事件");
  const uniqueEvents=new Set(executionWrites.map((x)=>x.eventId));
  assert.equal(uniqueEvents.size,executionWrites.length,"恢复重投不能重复写同一事件号");
  const eventCount=executionWrites.length;
  const knowledgeCount=knowledgeWrites.length;
  await h.loop.flushKnowledgeEvents();
  assert.equal(executionWrites.length,eventCount);
  assert.equal(knowledgeWrites.length,knowledgeCount);
});

test("复盘知识只引用当前修订版证据，旧版回读不得误判新版通过",async()=>{
  const knowledgeWrites=[];
  const h=harness({knowledgeSink:{
    async ingestExecutionEvent(){return {status:"written"};},
    async registerKnowledge(input){knowledgeWrites.push(input);return {status:"written"};},
  }});
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{evidenceRef:"c"},"om_cur_c"));
  await h.loop.consumeH47(evt("deliver",{evidenceRef:"d1",artifactRef:"a1",receiptText:"v1"},"om_cur_d1"));
  await h.loop.consumeH47(evt("readback",{evidenceRef:"r1",artifactRef:"a1",readbackText:"v1"},"om_cur_r1"));
  await h.loop.consumeH47(evt("review",{reviewerSeat:"03",verdict:"return",note:"退回",evidenceRef:"rv1"},"om_cur_rv1"));
  await h.loop.consumeH47(evt("deliver",{evidenceRef:"d2",artifactRef:"a2",receiptText:"v2"},"om_cur_d2"));
  await h.loop.consumeH47(evt("readback",{evidenceRef:"r2",artifactRef:"a2",readbackText:"v2"},"om_cur_r2"));
  await h.loop.consumeH47(evt("review",{reviewerSeat:"03",verdict:"pass",note:"新版通过",evidenceRef:"rv2"},"om_cur_rv2"));
  await h.loop.consumeH47(evt("retrospect",{actorSeat:"linlan",outcome:"复盘：只采纳第二版",sampleSufficient:true},"om_cur_retro"));
  assert.equal(knowledgeWrites.length,1);
  const k=knowledgeWrites[0];
  assert.equal(k.review.state,"verified");
  assert.equal(k.review.reviewerSeat,"03");
  const refs=JSON.stringify(k.sourceRefs);
  assert.equal(refs.includes("a2"),true);
  assert.equal(refs.includes("a1"),false,"v1旧原件不能作为v2通过证据");
  assert.equal(k.sourceRefs.some((x)=>x.type==="artifact"&&x.id==="a2"&&x.version==="r2"),true);
  assert.equal(refs.includes("rv2"),true);
  assert.equal(refs.includes("rv1"),false);
});

test("第二轮任务显式携带第一轮knowledgeId/version，审批、派单和D事件均保留复用证据",async()=>{
  const sent=[];
  const h=harness({knowledgeSink:{ingestExecutionEvent:async(event)=>{sent.push(event);return {status:"written"};}}});
  const env=approvalEnvelope({messageId:"om_reuse_approve"});
  env.loop.decisionId="D-H48-ROUND2";
  env.loop.subtasks[0].knowledgeRefs=[{knowledgeId:"K-D-H48-HARD-RETRO",version:1,sourceVersion:"r2"}];
  await h.loop.consumeH47(env);
  assert.deepEqual(h.approvalCalls[0].knowledgeRefs,[{knowledgeId:"K-D-H48-HARD-RETRO",version:1,sourceVersion:"r2"}]);
  assert.deepEqual(h.transportCalls[0].knowledgeRefs,[{knowledgeId:"K-D-H48-HARD-RETRO",version:1,sourceVersion:"r2"}]);
  for(const kind of ["approval","dispatch"]){
    const event=sent.find((x)=>x.kind===kind);
    assert.deepEqual(event.payload.knowledgeRefs,[{knowledgeId:"K-D-H48-HARD-RETRO",version:1,sourceVersion:"r2"}]);
    assert.equal(event.sourceRefs.some((x)=>x.type==="knowledge"&&x.id==="K-D-H48-HARD-RETRO"&&x.version==="1"),true);
  }
  const changed=approvalEnvelope({messageId:"om_reuse_changed"});
  changed.loop.decisionId="D-H48-ROUND2";
  changed.loop.subtasks[0].knowledgeRefs=[{knowledgeId:"K-D-H48-HARD-RETRO",version:2,sourceVersion:"r2"}];
  const conflict=await h.loop.consumeH47(changed);
  assert.equal(conflict.status,"conflict","引用证据版本变化属于业务键内容变化，不得静默去重");
});

test("B接口映射：审批预检和派单携带可信工单上下文、规则版本、会话与动作种类",async()=>{
  const h=harness();
  const env=approvalEnvelope({messageId:"om_bmap_approve"});
  env.loop.scope={
    ...env.loop.scope,
    workOrderId:"wo-b-1",groupId:"group-internal-1",sessionId:"session-b-1",deviceId:"device-b-1",
    actionKind:"internal_write",ruleVersion:"rv-7",accountKey:{providerId:"muse",uuid:"acc-fiction-02"},storeId:"store-id-b-1",
  };
  await h.loop.consumeH47(env);
  for(const req of [h.approvalCalls[0],h.transportCalls[0]]){
    assert.equal(req.workOrderId,"wo-b-1");
    assert.equal(req.groupId,"group-internal-1");
    assert.equal(req.sessionId,"session-b-1");
    assert.equal(req.deviceId,"device-b-1");
    assert.equal(req.ruleVersion,"rv-7");
    assert.equal(req.actionKind,"internal_write");
    assert.equal(req.storeId,"store-id-b-1","显式storeId必须优先于门店显示名/entity");
    assert.deepEqual(req.accountKey,{providerId:"muse",uuid:"acc-fiction-02"});
    assert.equal(req.originalRequestId,"D-H48-HARD:ST-02");
    assert.equal(req.requestDedupeId,"D-H48-HARD:ST-02","B DirectApprovalRequest 的业务幂等字段必须显式可映射");
    assert.equal(req.decisionId,"D-H48-HARD");
    assert.equal(req.subtaskId,"ST-02");
    assert.equal(req.seat,"02");
  }
});

test("B接口缺省映射：未给内部工单号时用业务幂等键，规则版本回退决策版本，动作种类只作协议提示",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope({messageId:"om_bmap_default"}));
  for(const req of [h.approvalCalls[0],h.transportCalls[0]]){
    assert.equal(req.workOrderId,"D-H48-HARD:ST-02");
    assert.equal(req.ruleVersion,"v1");
    assert.equal(req.groupId,"oc_acceptance");
    assert.equal(req.sessionId,"omt");
    assert.equal(req.actionKind,"read");
    assert.equal(req.storeId,"虚构店");
  }
});

test("复盘outbox随快照跨重启恢复，注入D端口后flush补写，不自动重派工单",async()=>{
  let fail=true;
  const knowledgeWrites=[];
  const makeSink=()=>({
    async ingestExecutionEvent(){if(fail)throw new Error("down");return {status:"written"};},
    async registerKnowledge(input){if(fail)throw new Error("down");knowledgeWrites.push(input);return {status:"written"};},
  });
  const first=harness({knowledgeSink:makeSink()});
  await first.loop.consumeH47(approvalEnvelope());
  await first.loop.consumeH47(evt("claim",{evidenceRef:"c"},"om_rs_c"));
  await first.loop.consumeH47(evt("deliver",{evidenceRef:"d",artifactRef:"a",receiptText:"v"},"om_rs_d"));
  await first.loop.consumeH47(evt("readback",{evidenceRef:"r",artifactRef:"a",readbackText:"v"},"om_rs_r"));
  await first.loop.consumeH47(evt("review",{reviewerSeat:"03",verdict:"pass",note:"通过",evidenceRef:"rv"},"om_rs_rv"));
  await first.loop.consumeH47(evt("retrospect",{actorSeat:"linlan",outcome:"复盘：重启恢复样例",sampleSufficient:true},"om_rs_retro"));
  const snap=first.loop.snapshot();
  assert.equal(snap.knowledgeOutbox.length>0,true);

  fail=false;
  const approvalCalls=[],transportCalls=[];
  const restored=p.restoreH48ExecutionLoop(snap,{
    now:()=>NOW,
    knowledgeSink:makeSink(),
    approval:{async evaluate(req){approvalCalls.push(req);return {decision:"allow_once",approvalId:"ap-restore"};}},
    transport:{async dispatch(req){transportCalls.push(req);return {accepted:true,receiptId:"tr-restore"};}},
  });
  const flushed=await restored.flushKnowledgeEvents();
  assert.equal(flushed.pending,0);
  assert.equal(knowledgeWrites.length,1);
  assert.equal(transportCalls.length,0,"恢复flush只补知识事件，不得二次派单");
  assert.equal(restored.snapshot().knowledgeOutbox.length,0);
});

test("闭环看板显示D知识同步待补写与最近失败原因，不把本地outbox冒充飞书已提交",async()=>{
  const h=harness({knowledgeSink:{
    async ingestExecutionEvent(){throw new Error("feishu event down");},
    async registerKnowledge(){throw new Error("feishu knowledge down");},
  }});
  await h.loop.consumeH47(approvalEnvelope());
  const html=p.renderH48LoopBoard(h.loop.snapshot());
  assert.match(html,/知识同步/);
  assert.match(html,/待补写/);
  assert.match(html,/feishu event down/);
  assert.match(html,/不能把本地outbox当正式提交/);
});

test("未注入D知识端口时看板明确未接入，不用0待补写误导为已同步",async()=>{
  const loop=p.createH48ExecutionLoop({now:()=>NOW});
  const html=p.renderH48LoopBoard(loop.snapshot());
  assert.match(html,/未接入D知识端口/);
  assert.doesNotMatch(html,/暂无失败/);
});

test("D scope项目号取拍板scope.projectId，缺省才用prism-h48，复盘权限同口径",async()=>{
  const events=[],knowledges=[];
  const h=harness({knowledgeSink:{
    async ingestExecutionEvent(event){events.push(event);return {status:"written"};},
    async registerKnowledge(input){knowledges.push(input);return {status:"written"};},
  }});
  const env=approvalEnvelope({messageId:"om_project_scope"});
  env.loop.scope.projectId="h48-isolated";
  env.loop.scope.store="门店显示名";
  env.loop.scope.storeId="store-id-d-1";
  await h.loop.consumeH47(env);
  assert.deepEqual(events[0].scope.projectIds,["h48-isolated"]);
  assert.deepEqual(events[0].scope.storeIds,["store-id-d-1"],"D storeIds应优先取稳定storeId而非显示名");
  await h.loop.consumeH47(evt("claim",{evidenceRef:"c"},"om_ps_c"));
  await h.loop.consumeH47(evt("deliver",{evidenceRef:"d",artifactRef:"a",receiptText:"v"},"om_ps_d"));
  await h.loop.consumeH47(evt("readback",{evidenceRef:"r",artifactRef:"a",readbackText:"v"},"om_ps_r"));
  await h.loop.consumeH47(evt("review",{reviewerSeat:"03",verdict:"pass",note:"通过",evidenceRef:"rv"},"om_ps_rv"));
  await h.loop.consumeH47(evt("retrospect",{actorSeat:"linlan",outcome:"复盘",sampleSufficient:true},"om_ps_retro"));
  assert.deepEqual(knowledges[0].applicability.projects,["h48-isolated"]);
  assert.deepEqual(knowledges[0].permission.projects,["h48-isolated"]);
  assert.deepEqual(knowledges[0].applicability.stores,["store-id-d-1"]);
  assert.deepEqual(knowledges[0].permission.stores,["store-id-d-1"]);
});

test("并发flush知识outbox串行化，同一事件号不会被双侧同时重投",async()=>{
  let fail=true;
  let release;
  const gate=new Promise((resolve)=>{release=resolve;});
  const executionWrites=[];
  const sink={
    async ingestExecutionEvent(event){
      if(fail)throw new Error("down");
      await gate;
      executionWrites.push(event.eventId);
      return {status:"written"};
    },
    async registerKnowledge(){if(fail)throw new Error("down");await gate;return {status:"written"};},
  };
  const h=harness({knowledgeSink:sink});
  await h.loop.consumeH47(approvalEnvelope());
  assert.equal(h.loop.snapshot().knowledgeOutbox.length>0,true);
  fail=false;
  const f1=h.loop.flushKnowledgeEvents();
  const f2=h.loop.flushKnowledgeEvents();
  await new Promise((resolve)=>setTimeout(resolve,0));
  release();
  await Promise.all([f1,f2]);
  assert.equal(new Set(executionWrites).size,executionWrites.length,"同一事件号不得因并发flush重复调用D");
});

test("未接D期间状态变化仍入脱敏outbox，重启注入后可补账且不清空为已执行以外状态",async()=>{
  const offline=harness();
  offline.loop=p.createH48ExecutionLoop({
    now:()=>NOW,
    approval:{async evaluate(){return {decision:"allow_once",approvalId:"ap-offline"};}},
    transport:{async dispatch(){return {accepted:true,receiptId:"tr-offline"};}},
  });
  await offline.loop.consumeH47(approvalEnvelope({messageId:"om_offline_approve"}));
  const snap=offline.loop.snapshot();
  assert.equal(snap.knowledgeOutbox.length,2,"审批与派单虽未接D也应留待补账");
  const writes=[];
  const restored=p.restoreH48ExecutionLoop(snap,{
    now:()=>NOW,
    knowledgeSink:{async ingestExecutionEvent(event){writes.push(event.eventId);return {status:"written"};}},
    approval:{async evaluate(){return {decision:"allow_once",approvalId:"ap-re"};}},
    transport:{async dispatch(){return {accepted:true,receiptId:"tr-re"};}},
  });
  const flushed=await restored.flushKnowledgeEvents();
  assert.equal(flushed.pending,0);
  assert.equal(writes.length,2);
  assert.equal(restored.snapshot().decisions[0].subtasks[0].status,"unknown","补账不得把恢复后的悬挂派单改回已执行");
  assert.equal(restored.snapshot().decisions[0].subtasks[0].needsCheck,true);
});

test("知识事件与复盘登记对敏感特征本地脱敏，outbox不先存明文手机号或token",async()=>{
  const sent=[];
  const h=harness({knowledgeSink:{
    async ingestExecutionEvent(event){sent.push(event);return {status:"written"};},
    async registerKnowledge(input){sent.push(input);return {status:"written"};},
  }});
  const env=approvalEnvelope({messageId:"om_sensitive_approve"});
  env.loop.scope.accountAlias="13800138000";
  await h.loop.consumeH47(env);
  await h.loop.consumeH47(evt("claim",{evidenceRef:"c-sensitive"},"om_s_c"));
  await h.loop.consumeH47(evt("deliver",{evidenceRef:"d-sensitive",artifactRef:"att-13800138000",receiptText:"v"},"om_s_d"));
  await h.loop.consumeH47(evt("readback",{evidenceRef:"r-sensitive",artifactRef:"att-13800138000",readbackText:"v"},"om_s_r"));
  await h.loop.consumeH47(evt("review",{reviewerSeat:"03",verdict:"pass",note:"联系13800138000，token=sk-abcdef123456",evidenceRef:"rv-sensitive"},"om_s_rv"));
  await h.loop.consumeH47(evt("retrospect",{actorSeat:"linlan",outcome:"复盘含cookie: abc 与手机号13800138000",sampleSufficient:true},"om_s_retro"));
  const serialized=JSON.stringify(sent)+JSON.stringify(h.loop.snapshot().knowledgeOutbox);
  assert.equal(serialized.includes("13800138000"),false,"手机号明文不得进知识载荷或outbox");
  assert.equal(serialized.includes("sk-abcdef123456"),false,"token明文不得进知识载荷或outbox");
  assert.equal(serialized.includes("cookie: abc"),false,"cookie明文不得进知识载荷或outbox");
  assert.equal(serialized.includes("[已脱敏]"),true,"必须保留已脱敏标记而不是静默删除");
});

test("审批适配返回畸形结论或无approvalId时fail-closed，不得派单",async()=>{
  for(const verdict of [null,{decision:"maybe"},{decision:"allow_once"},{decision:"allow_in_scope",approvalId:"  "}]){
    const h=harness({approval:{async evaluate(){return verdict;}}});
    const r=await h.loop.consumeH47(approvalEnvelope({messageId:"om_badverdict"}));
    assert.equal(r.status,"needs_human",`畸形审批 ${JSON.stringify(verdict)} 不得放行`);
    assert.equal(h.transportCalls.length,0);
    assert.equal(h.loop.snapshot().decisions[0].subtasks[0].status,"needs_human");
  }
});

test("D事件TaskRef保留拍板来源，当前闭环消息作为h47-event-message证据",async()=>{
  const sent=[];
  const h=harness({knowledgeSink:{ingestExecutionEvent:async(event)=>{sent.push(event);return {status:"written"};}}});
  await h.loop.consumeH47(approvalEnvelope({messageId:"om_src_approve"}));
  await h.loop.consumeH47(evt("claim",{evidenceRef:"c-src"},"om_src_claim"));
  await h.loop.consumeH47(evt("deliver",{evidenceRef:"d-src",artifactRef:"a-src",receiptText:"v"},"om_src_deliver"));
  assert.equal(sent.find((x)=>x.kind==="approval").task.sourceEventId,"om_src_approve");
  assert.equal(sent.find((x)=>x.kind==="claim").task.sourceEventId,"om_src_approve","TaskRef应保留任务来源，不伪装当前状态消息");
  assert.equal(sent.find((x)=>x.kind==="delivery").task.sourceEventId,"om_src_approve");
  assert.equal(sent.find((x)=>x.kind==="claim").sourceRefs.some((x)=>x.type==="h47-event-message"&&x.id==="om_src_claim"),true,"当前闭环消息必须作为事件证据引用");
  assert.equal(sent.find((x)=>x.kind==="delivery").sourceRefs.some((x)=>x.type==="h47-event-message"&&x.id==="om_src_deliver"),true);
});

test("复核事件跨端用actorSeat或seat表示03时仍按同一业务事件去重",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{actorSeat:"02",evidenceRef:"c-review-alias"},"om_ra_c"));
  await h.loop.consumeH47(evt("deliver",{actorSeat:"02",evidenceRef:"d-review-alias",artifactRef:"a-review-alias",receiptText:"v"},"om_ra_d"));
  await h.loop.consumeH47(evt("readback",{actorSeat:"system",evidenceRef:"r-review-alias",artifactRef:"a-review-alias",readbackText:"v"},"om_ra_r"));
  const first=evt("review",{actorSeat:"03",verdict:"pass",note:"复验通过",evidenceRef:"rv-alias"},"om_ra_rv1");
  assert.equal((await h.loop.consumeH47(first)).status,"accepted");
  const cross=evt("review",{actorSeat:undefined,reviewerSeat:undefined,seat:"03",verdict:"pass",note:"复验通过",evidenceRef:"rv-alias"},"om_ra_rv2");
  assert.equal((await h.loop.consumeH47(cross)).status,"deduped");
});

test("06独立任期使用m06别名发起撤权/复盘时按同一当班身份校验",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.signalCommanderFailover({atMs:NOW+2000,reason:"林岚不可用",independentChannelVerified:true,channel:"06-independent-sidechat"});
  const revoke=await h.loop.consumeH47(evt("revoke",{actorSeat:"m06",commanderTerm:2,note:"停止剩余授权",subtaskId:undefined},"om_m06_revoke"));
  assert.equal(revoke.status,"accepted");
});

test("撤权后决策保持stopped，尾部状态汇总不得改回进行中",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  await h.loop.consumeH47(evt("claim",{actorSeat:"02",evidenceRef:"c-stop"},"om_stop_c"));
  await h.loop.consumeH47(evt("deliver",{actorSeat:"02",evidenceRef:"d-stop",artifactRef:"a-stop",receiptText:"v"},"om_stop_d"));
  await h.loop.consumeH47(evt("readback",{actorSeat:"system",evidenceRef:"r-stop",artifactRef:"a-stop",readbackText:"v"},"om_stop_r"));
  await h.loop.consumeH47(evt("review",{reviewerSeat:"03",verdict:"pass",note:"通过",evidenceRef:"rv-stop"},"om_stop_rv"));
  const r=await h.loop.consumeH47(evt("revoke",{actorSeat:"owner",note:"停止剩余授权",subtaskId:undefined},"om_stop_status"));
  assert.equal(r.status,"accepted");
  assert.equal(h.loop.snapshot().decisions[0].status,"stopped");
});

test("补写前用可信身份提供方刷新当前身份，事件号与原业务动作保持不变",async()=>{
  const offline=offlineApprovalOnly();
  await offline.consumeH47(approvalEnvelope({messageId:"om_reauth_refresh"}));
  const snap=offline.snapshot();
  assert.equal(snap.knowledgeOutbox.length,2);
  const originalEventIds=snap.knowledgeOutbox.map((entry)=>entry.event.eventId);
  const writes=[],verifyCalls=[];
  const restored=p.restoreH48ExecutionLoop(snap,{
    now:()=>NOW,
    knowledgeSink:{async ingestExecutionEvent(event){writes.push(JSON.parse(JSON.stringify(event)));return {status:"written"};}},
    verifyKnowledgeActor:async(req)=>{
      verifyCalls.push(JSON.parse(JSON.stringify(req)));
      return validVerification(req,{identity:{verified:true,verifier:"lark-user",subjectId:`subject-${req.seat}`,verifiedAt:NOW+100,expiresAt:NOW+60000}});
    },
  });
  const summary=await restored.flushKnowledgeEvents();
  assert.equal(summary.written,2);
  assert.equal(verifyCalls.length,2,"每次补写都必须重新核验，不得直接沿用快照身份");
  assert.equal(verifyCalls[0].purpose,"execution-event");
  assert.deepEqual(verifyCalls[0].scope.projectIds,["prism-h48"]);
  assert.deepEqual(writes.map((event)=>event.eventId),originalEventIds,"刷新身份不得改变原业务事件号/去重键");
  assert.equal(writes[0].actor.identity.verifier,"lark-user");
  assert.equal(writes[0].actor.identity.verifiedAt,NOW+100);
  assert.equal(restored.snapshot().knowledgeOutbox.length,0);
});

test("身份认证不可用是可重试补写，不写D；恢复后同一业务事件只写一次",async()=>{
  const offline=offlineApprovalOnly();
  await offline.consumeH47(approvalEnvelope({messageId:"om_reauth_unavailable"}));
  const originalEventIds=offline.snapshot().knowledgeOutbox.map((entry)=>entry.event.eventId);
  let authDown=true;
  const writes=[];
  const restored=p.restoreH48ExecutionLoop(offline.snapshot(),{
    now:()=>NOW,
    knowledgeSink:{async ingestExecutionEvent(event){writes.push(JSON.parse(JSON.stringify(event)));return {status:"written"};}},
    verifyKnowledgeActor:async(req)=>{
      if(authDown)throw new Error("auth service down");
      return validVerification(req);
    },
  });
  const first=await restored.flushKnowledgeEvents();
  assert.equal(first.retryable,2);
  assert.equal(first.blocked,0);
  assert.equal(writes.length,0,"认证服务不可用不得拿历史身份硬写");
  assert.equal(restored.snapshot().knowledgeOutbox.every((entry)=>entry.authState==="retryable"),true);
  authDown=false;
  const second=await restored.flushKnowledgeEvents();
  assert.equal(second.written,2);
  assert.equal(writes.length,2);
  assert.deepEqual(writes.map((event)=>event.eventId),originalEventIds);
  assert.equal(restored.snapshot().knowledgeOutbox.length,0);
});

test("过期、撤销、席位/主体变化或仅管理员授权均被阻止，不沿用历史权限写D",async()=>{
  const cases=[
    ["身份过期",(req)=>validVerification(req,{identity:{verified:true,verifier:"lark-user",subjectId:`subject-${req.seat}`,verifiedAt:NOW-1000,expiresAt:NOW-1}}),/过期/],
    ["身份未验证",(req)=>validVerification(req,{identity:{verified:false,verifier:"lark-user",subjectId:`subject-${req.seat}`,verifiedAt:NOW,expiresAt:NOW+60000}}),/未验证|撤销/],
    ["授权显式撤销",async()=>({status:"blocked",reason:"席位授权已撤销"}),/撤销/],
    ["席位角色变化",(req)=>validVerification(req,{seat:"03"}),/席位|角色/],
    ["主体变化",(req)=>validVerification(req,{identity:{verified:true,verifier:"lark-user",subjectId:`other-${req.seat}`,verifiedAt:NOW,expiresAt:NOW+60000}}),/主体|角色/],
    ["仅管理员无明细授权",(req)=>validVerification(req,{grants:{admin:true}}),/授权|项目|门店|平台/],
  ];
  for(const [name,verify,reasonRe] of cases){
    const offline=offlineApprovalOnly({identityFor:(seat)=>({verified:true,verifier:"lark-user",subjectId:`subject-${seat}`,verifiedAt:NOW-1000,expiresAt:NOW+1000})});
    await offline.consumeH47(approvalEnvelope({messageId:`om_reauth_block_${name}`}));
    const writes=[];
    const restored=p.restoreH48ExecutionLoop(offline.snapshot(),{
      now:()=>NOW,
      knowledgeSink:{async ingestExecutionEvent(event){writes.push(event);return {status:"written"};}},
      verifyKnowledgeActor:verify,
    });
    const summary=await restored.flushKnowledgeEvents();
    assert.equal(summary.blocked,2,`${name} 应阻止两条待补写`);
    assert.equal(summary.retryable,0);
    assert.equal(writes.length,0,`${name} 不得调用D写入`);
    const entries=restored.snapshot().knowledgeOutbox;
    assert.equal(entries.every((entry)=>entry.authState==="blocked"),true,`${name} 应标记为需阻止`);
    assert.match(entries[0].authReason,reasonRe);
    assert.match(p.renderH48LoopBoard(restored.snapshot()),/需阻止 2 条/,`${name} 应在看板区分需阻止，不只写普通失败`);
  }
});

test("复盘知识补写也按当前项目/门店/平台授权重新核验，缺授权阻止后补足可补写",async()=>{
  const offline=offlineApprovalOnly();
  await offline.consumeH47(approvalEnvelope({messageId:"om_reauth_knowledge_approve"}));
  await offline.consumeH47(evt("claim",{actorSeat:"02",evidenceRef:"c-auth"},"om_auth_c"));
  await offline.consumeH47(evt("deliver",{actorSeat:"02",evidenceRef:"d-auth",artifactRef:"a-auth",receiptText:"v"},"om_auth_d"));
  await offline.consumeH47(evt("readback",{actorSeat:"system",evidenceRef:"r-auth",artifactRef:"a-auth",readbackText:"v"},"om_auth_r"));
  await offline.consumeH47(evt("review",{reviewerSeat:"03",verdict:"pass",note:"通过",evidenceRef:"rv-auth"},"om_auth_rv"));
  await offline.consumeH47(evt("retrospect",{actorSeat:"linlan",outcome:"虚构复盘",sampleSufficient:true},"om_auth_retro"));
  const snap=offline.snapshot();
  assert.equal(snap.knowledgeOutbox.some((entry)=>entry.kind==="knowledge"),true);
  let knowledgeAuthorized=false;
  const executionWrites=[],knowledgeWrites=[],knowledgeVerifyRequests=[];
  const restored=p.restoreH48ExecutionLoop(snap,{
    now:()=>NOW,
    knowledgeSink:{
      async ingestExecutionEvent(event){executionWrites.push(event);return {status:"written"};},
      async registerKnowledge(input){knowledgeWrites.push(input);return {status:"written"};},
    },
    verifyKnowledgeActor:async(req)=>{
      if(req.purpose==="knowledge-registration"){
        knowledgeVerifyRequests.push(JSON.parse(JSON.stringify(req)));
        if(!knowledgeAuthorized)return validVerification(req,{grants:{projectIds:["other-project"],storeIds:[],channels:[]}});
      }
      return validVerification(req);
    },
  });
  const first=await restored.flushKnowledgeEvents();
  assert.equal(first.blocked,1);
  assert.equal(knowledgeWrites.length,0,"缺项目/门店授权不得补写复盘知识");
  assert.equal(executionWrites.length>0,true,"执行事件不被复盘知识的独立授权失败牵连");
  assert.deepEqual(knowledgeVerifyRequests[0].scope.projectIds,["prism-h48"]);
  assert.deepEqual(knowledgeVerifyRequests[0].scope.storeIds,["虚构店"]);
  const blockedKnowledge=restored.snapshot().knowledgeOutbox.find((entry)=>entry.kind==="knowledge");
  assert.equal(blockedKnowledge.authState,"blocked");
  knowledgeAuthorized=true;
  const second=await restored.flushKnowledgeEvents();
  assert.equal(second.written,1);
  assert.equal(knowledgeWrites.length,1,"重新核验通过后可补写同一复盘知识，且不得重复");
  assert.equal(restored.snapshot().knowledgeOutbox.length,0);
});

test("真实模式未注入可信身份提供方时认证不可用，不默认测试夹具或管理员写D",async()=>{
  const offline=offlineApprovalOnly({simulatedOnly:false});
  await offline.consumeH47(approvalEnvelope({messageId:"om_reauth_real_missing"}));
  const writes=[];
  const restored=p.restoreH48ExecutionLoop(offline.snapshot(),{
    now:()=>NOW,
    simulatedOnly:false,
    knowledgeSink:{async ingestExecutionEvent(event){writes.push(event);return {status:"written"};}},
  });
  const summary=await restored.flushKnowledgeEvents();
  assert.equal(summary.retryable,2);
  assert.equal(summary.blocked,0);
  assert.equal(writes.length,0);
  const entries=restored.snapshot().knowledgeOutbox;
  assert.equal(entries.every((entry)=>entry.authState==="retryable"),true);
  assert.match(entries[0].authReason,/可信身份提供方|认证不可用/);
});

test("真实模式注入可信身份提供方和明细授权后可补写，发送D的是刷新身份而非test-fixture",async()=>{
  const offline=offlineApprovalOnly({
    simulatedOnly:false,
    identityFor:(seat)=>({verified:true,verifier:"lark-user",subjectId:`subject-${seat}`,verifiedAt:NOW-1000,expiresAt:NOW+1000}),
  });
  await offline.consumeH47(approvalEnvelope({messageId:"om_reauth_real_valid"}));
  const writes=[];
  const restored=p.restoreH48ExecutionLoop(offline.snapshot(),{
    now:()=>NOW,
    simulatedOnly:false,
    knowledgeSink:{async ingestExecutionEvent(event){writes.push(JSON.parse(JSON.stringify(event)));return {status:"written"};}},
    verifyKnowledgeActor:async(req)=>validVerification(req,{identity:{verified:true,verifier:"lark-user",subjectId:`subject-${req.seat}`,verifiedAt:NOW+200,expiresAt:NOW+60000}}),
  });
  const summary=await restored.flushKnowledgeEvents();
  assert.equal(summary.written,2);
  assert.equal(writes.length,2);
  assert.equal(writes.every((event)=>event.actor.identity.verifier==="lark-user"),true);
  assert.equal(writes.every((event)=>event.actor.identity.verifiedAt===NOW+200),true);
  assert.equal(restored.snapshot().knowledgeOutbox.length,0);
});

function offlineApprovalOnly(opts={}){
  return p.createH48ExecutionLoop({
    now:()=>NOW,
    simulatedOnly:opts.simulatedOnly,
    identityFor:opts.identityFor,
    approval:{async evaluate(){return {decision:"allow_once",approvalId:"ap-offline-auth"};}},
    transport:{async dispatch(){return {accepted:true,receiptId:"tr-offline-auth"};}},
  });
}

function validVerification(req,overrides={}){
  const scope=req.scope??{};
  const base={
    status:"allowed",
    seat:req.seat,
    identity:{verified:true,verifier:"lark-user",subjectId:`subject-${req.seat}`,verifiedAt:NOW,expiresAt:NOW+60000},
    grants:{
      projectIds:[...(scope.projectIds??[])],
      storeIds:[...(scope.storeIds??[])],
      channels:[...(scope.channels??[])],
    },
  };
  return {...base,...overrides};
}
