import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H48-C 红测：桌面消费端必须把 H47 入口转成受审批、可回执、可复核的执行闭环。
// 全部为虚构样例；测试不触达真实席位、飞书、Muse 或生产账号。
const result=await build({stdin:{contents:'export * from "./src/prism-h48-loop";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=Date.parse("2026-12-19T20:30:00+08:00");
function harness(opts={}){
  const approvalCalls=[];
  const transportCalls=[];
  const approval=opts.approval??{async evaluate(req){approvalCalls.push(req);return {decision:"allow_once",approvalId:"ap-"+approvalCalls.length};}};
  const transport=opts.transport??{async dispatch(req){transportCalls.push(req);return {accepted:true,receiptId:"tr-"+transportCalls.length};}};
  const loop=p.createH48ExecutionLoop({approval,transport,now:()=>NOW});
  return {loop,approvalCalls,transportCalls};
}
function approvalEnvelope(over={}){
  return {
    schema:"h47-envelope-v1",messageId:"om_h48_001",chatType:"group",chatId:"oc_acceptance",threadId:"omt_1",
    seats:["02"],contextKey:"ctx-h48-1",createTime:NOW,nonSensitive:true,
    text:"拍板：虚构套餐短片只制作不发布，02核商品事实。",
    loop:{
      action:"approve",decisionId:"D-H48-001",version:"v1",title:"虚构套餐短片内部制作",
      approvedBy:"owner",commanderTerm:1,
      scope:{analysisOnly:true,publish:false,store:"虚构店",accountAlias:"虚构抖音样例号",validUntilMs:NOW+3600000,maxActions:1},
      subtasks:[{subtaskId:"ST-02",seat:"02",action:"核商品事实",tool:"muse-read",resource:"虚构店商品页",deliverable:"商品事实摘要"}],
    },
    ...over,
  };
}
function loopEnvelope(action,fields={},messageId="om_h48_evt"){
  return {
    schema:"h47-envelope-v1",messageId,chatType:"group",chatId:"oc_acceptance",threadId:"omt_1",
    seats:[fields.seat??"02"],contextKey:"ctx-h48-1",createTime:NOW+1000,nonSensitive:true,
    text:"虚构闭环事件",
    loop:{action,decisionId:"D-H48-001",version:"v1",subtaskId:"ST-02",commanderTerm:1,...fields},
  };
}

test("H47拍板信封会真实调用执行传输，路由重放只消费一次",async()=>{
  const h=harness();
  const env=approvalEnvelope();
  const first=await h.loop.consumeH47(env);
  assert.equal(first.status,"accepted");
  assert.equal(h.transportCalls.length,1,"派单不能只写群消息，必须调用注入的执行传输");
  assert.equal(h.transportCalls[0].idempotencyKey,"D-H48-001:ST-02");
  assert.equal(h.transportCalls[0].seat,"02");
  assert.equal(h.approvalCalls.length,1,"派单前先经过B审批契约适配口");
  assert.equal(h.approvalCalls[0].decisionId,"D-H48-001");
  assert.equal(h.approvalCalls[0].subtaskId,"ST-02");
  assert.equal(h.approvalCalls[0].publish,false);
  const replay=await h.loop.consumeH47(env);
  assert.equal(replay.status,"deduped");
  assert.equal(h.transportCalls.length,1,"同一H47消息重放不得二次派单");
  const snap=h.loop.snapshot();
  assert.equal(snap.decisions[0].status,"dispatched");
  assert.equal(snap.decisions[0].subtasks[0].status,"dispatched");
  assert.equal(snap.decisions[0].subtasks[0].claim,undefined,"只有传输受理不能冒充席位领取");
  assert.equal(snap.decisions[0].subtasks[0].route.messageId,"om_h48_001");
});

test("不同H47消息携带同一业务决策号和子任务号时按业务键去重，冲突不覆盖",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  const sameBusiness=approvalEnvelope({messageId:"om_h48_retry"});
  const dup=await h.loop.consumeH47(sameBusiness);
  assert.equal(dup.status,"deduped");
  assert.equal(h.transportCalls.length,1,"跨消息重复拍板不得二次执行");
  const conflictEnv=approvalEnvelope({messageId:"om_h48_conflict"});
  conflictEnv.loop.subtasks=[{subtaskId:"ST-02",seat:"04",action:"改为小红书发布",tool:"muse-write",resource:"真实发布",deliverable:"发布"}];
  const conflict=await h.loop.consumeH47(conflictEnv);
  assert.equal(conflict.status,"conflict");
  assert.equal(h.transportCalls.length,1,"冲突不得覆盖原工单或再次派单");
  const snap=h.loop.snapshot();
  assert.equal(snap.decisions.length,1);
  assert.equal(snap.decisions[0].subtasks.length,1);
  assert.equal(snap.decisions[0].conflicts.length,1);
});

test("一次拍板到领取、交付、原件回读、异人复核、复盘、再提案全链状态可重建",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  assert.equal((await h.loop.consumeH47(loopEnvelope("claim",{seat:"02",actorSeat:"02",evidenceRef:"claim-1"},"om_claim"))).status,"accepted");
  assert.equal((await h.loop.consumeH47(loopEnvelope("claim",{seat:"02",actorSeat:"03",evidenceRef:"claim-x"},"om_claim_wrong"))).status,"rejected","他席不能代领");
  assert.equal((await h.loop.consumeH47(loopEnvelope("deliver",{seat:"02",actorSeat:"02",evidenceRef:"delivery-1",artifactRef:"att-fiction-1",receiptText:"虚构事实摘要"},"om_deliver"))).status,"accepted");
  assert.equal((await h.loop.consumeH47(loopEnvelope("review",{actorSeat:"03",reviewerSeat:"03",verdict:"pass",note:"抢在回读前复核"},"om_review_early"))).status,"rejected","未原件回读不能复核");
  assert.equal((await h.loop.consumeH47(loopEnvelope("readback",{actorSeat:"system",evidenceRef:"rb-1",artifactRef:"att-fiction-1",readbackText:"商品事实摘要逐字回读"},"om_readback"))).status,"accepted");
  assert.equal((await h.loop.consumeH47(loopEnvelope("review",{actorSeat:"02",reviewerSeat:"02",verdict:"pass",note:"自审"},"om_review_self"))).status,"rejected","执行人不得自审");
  assert.equal((await h.loop.consumeH47(loopEnvelope("review",{actorSeat:"03",reviewerSeat:"03",verdict:"pass",note:"03独立复核通过"},"om_review"))).status,"accepted");
  assert.equal((await h.loop.consumeH47(loopEnvelope("retrospect",{actorSeat:"linlan",outcome:"虚构观察：证据不足，先补样本",sampleSufficient:false},"om_retro"))).status,"accepted");
  const repro=await h.loop.consumeH47(loopEnvelope("reproposal",{actorSeat:"linlan",proposal:"下一轮只改开头三秒",newDecisionId:"D-H48-002"},"om_repro"));
  assert.equal(repro.status,"accepted");
  const snap=h.loop.snapshot();
  const task=snap.decisions[0].subtasks[0];
  assert.equal(task.status,"reviewed");
  assert.equal(task.readback.evidenceRef,"rb-1");
  assert.equal(snap.decisions[0].status,"reproposed");
  assert.equal(snap.decisions[0].reproposals[0].newDecisionId,"D-H48-002");
  assert.notEqual(snap.decisions[0].reproposals[0].newDecisionId,snap.decisions[0].decisionId);
});

test("B审批契约要求补人审时不派单；单次许可重放不重复评估或执行",async()=>{
  const h=harness({approval:{async evaluate(req){
    if(req.action.includes("发布"))return {decision:"deny",reason:"只批制作未批发布"};
    return {decision:"needs_human",reason:"需要主理人确认一次",missingScope:["tool:muse-read"]};
  }}});
  const r=await h.loop.consumeH47(approvalEnvelope());
  assert.equal(r.status,"needs_human");
  assert.equal(h.transportCalls.length,0,"未获单次许可不得执行");
  const snap=h.loop.snapshot();
  assert.equal(snap.decisions[0].subtasks[0].status,"needs_human");
  assert.equal(snap.decisions[0].subtasks[0].claim,undefined);
  const replay=await h.loop.consumeH47(approvalEnvelope());
  assert.equal(replay.status,"deduped");
  assert.equal(h.transportCalls.length,0);
});

test("林岚失效后仅验证过的06独立通道可接班，旧任期迟到事件不再生效",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  const bad=await h.loop.signalCommanderFailover({atMs:NOW+2000,reason:"林岚模型明确不可用",independentChannelVerified:false,channel:"06-independent-sidechat"});
  assert.equal(bad.status,"rejected");
  const ok=await h.loop.signalCommanderFailover({atMs:NOW+2000,reason:"林岚模型明确不可用",independentChannelVerified:true,channel:"06-independent-sidechat"});
  assert.equal(ok.status,"accepted");
  const stale=await h.loop.consumeH47(loopEnvelope("claim",{seat:"02",actorSeat:"02",evidenceRef:"late-old-term"},"om_late"));
  assert.equal(stale.status,"rejected");
  assert.match(stale.reason,/任期|旧任|过期/);
  const current=await h.loop.consumeH47(loopEnvelope("claim",{seat:"02",actorSeat:"02",evidenceRef:"claim-term2",commanderTerm:2},"om_claim_t2"));
  assert.equal(current.status,"accepted");
  const snap=h.loop.snapshot();
  assert.equal(snap.commander.commander,"m06-independent");
  assert.equal(snap.commander.term,2);
  assert.equal(snap.commander.channel,"06-independent-sidechat");
  assert.equal(Object.prototype.hasOwnProperty.call(snap.commander,"mainDialogue"),false,"不得记录或触碰06主对话");
});

test("无业务决策号或子任务号的普通中文群消息只列待澄清，不生成执行工单",async()=>{
  const h=harness();
  const env=approvalEnvelope();
  delete env.loop;
  env.text="请02看一下今天虚构门店情况";
  const r=await h.loop.consumeH47(env);
  assert.equal(r.status,"needs_clarification");
  assert.equal(h.transportCalls.length,0);
  assert.equal(h.loop.snapshot().decisions.length,0,"普通群消息不能冒充闭环业务工单");
});

test("文本兜底能提取决策号和子任务号；重启恢复不自动重派，悬挂态转结果待核",async()=>{
  const h=harness();
  const env=approvalEnvelope();
  delete env.loop;
  env.text="拍板 决策号:D-H48-001 版本:v1 子任务号:ST-02 席位:02 动作:核商品事实 工具:muse-read 对象:虚构店商品页 交付:商品事实摘要 只制作不发布";
  const first=await h.loop.consumeH47(env);
  assert.equal(first.status,"accepted");
  assert.equal(h.transportCalls.length,1);
  const snap=JSON.parse(JSON.stringify(h.loop.snapshot()));
  const restored=p.restoreH48ExecutionLoop(snap,{approval:{async evaluate(){return {decision:"allow_once",approvalId:"ap-r"};}},transport:harness().transport,now:()=>NOW+5000});
  assert.equal(restored.redispatchCount(),0,"恢复后不得自动重派");
  assert.equal(restored.snapshot().decisions[0].subtasks[0].status,"unknown");
  const again=await restored.consumeH47(env);
  assert.equal(again.status,"deduped");
  assert.equal(h.transportCalls.length,1,"恢复原事件重放仍不二次执行");
});

test("闭环看板按阶段展示，不虚构未发生回执",async()=>{
  const h=harness();
  await h.loop.consumeH47(approvalEnvelope());
  const html=p.renderH48LoopBoard(h.loop.snapshot());
  for(const label of ["拍板","派单","领取","原件回读","异人复核","复盘","再提案","虚构","未领取","已派单"])assert.match(html,new RegExp(label));
  assert.doesNotMatch(html,/席位已领取|已完成复核/);
});
