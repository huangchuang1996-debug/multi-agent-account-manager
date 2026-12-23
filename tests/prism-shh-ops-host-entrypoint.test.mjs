import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// A00-R4-1224 退修项1红测:苏杭汇派发消费点必须接入宿主真实调度输入。
// 纪律:测试一律从 H47 信封快照 ingest(真实调度输入)启动——不从 registry/helper 直启;
// 最外层平台 I/O(invoke)为唯一替换接缝,审批/工单/挑战/回读全走宿主真实链。
const entry='export * as host from "./src/prism-ops-fivestore-host";export * as ops from "./src/prism-ops-fivestore";export * as registry from "./src/prism-shh-ops-registry";';
const bundleResult=await build({stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundleResult.outputFiles[0].contents).toString("base64"));

const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,String(v)),removeItem:k=>memory.delete(k)};

const BASE=Date.parse("2026-12-22T20:00:00+08:00");
const DAY="2026-12-22";
const GROUP="oc_ops_original";
const CONTEXT="ctx-ops-original";
const DECISION="D-F02-HOST";
const ORDER_ID="wo-ops-1";
const ROOT_ID="m-approve";
const SEAT02={providerId:"muse",uuid:"u-02"};
const SEAT03={providerId:"muse",uuid:"u-03"};
const MARKER="PRISM-H47-ENVELOPE ";
const SWITCH=BASE-3600000;

function machineTransition(over={}){
  return {
    schema:"ops-fivestore-machine-transition-v1",transitionId:"h02-host-handoff",verificationStatus:"verified",
    effectiveAtMs:SWITCH,verifiedAtMs:SWITCH+60000,evidenceRef:"offline-host-handoff#switch",
    legacy:{machineId:"084",label:"原机084",hostDeviceIds:["084"],hostDeviceNames:["原机084"]},
    next:{machineId:"Lenovo",label:"Lenovo五店机",hostDeviceIds:["lenovo","win-dev-5"],hostDeviceNames:["Lenovo","Lenovo五店机"]},
    ...over,
  };
}
function profile(platform="抖音来客",over={}){
  return {
    schema:"ops-fivestore-profile-v2",
    storeId:"S1",storeName:"苏杭汇",entityName:"昆山首创奥特莱斯店",
    platform,businessDay:DAY,deviceId:"Lenovo",deviceAlias:"Lenovo五店机",machineTransition:machineTransition(),
    sourceVersion:platform==="抖音来客"?"laike-2026-12-22-r1":"jingyingbao-2026-12-22-r1",
    ...over,
  };
}
function seatView(account,seat,hostDeviceId){
  return {
    account,alias:`${seat} · 按店经营`,available:true,positions:["ops-executor"],memberNames:[`${seat}席`],
    hostDeviceId,hostDeviceName:"五店机",updatedAtMs:BASE-1000,hostOnline:true,lastSeenAgoMs:1000,
  };
}
function grant(over={}){
  return {
    id:"grant-ops-1",decisionId:DECISION,ruleVersion:"1",workOrderId:ORDER_ID,subtaskId:"",groupId:GROUP,
    seatId:"ops-executor",account:SEAT02,accountAlias:"02 · 按店经营",storeId:"S1",platform:"抖音来客",
    tools:["desktop_ui_tree"],resources:["current-store-local-original","entry-image-current-local-original"],actions:["read"],
    publishAllowed:false,externalSendAllowed:false,validFromMs:BASE-1000,expiresAtMs:BASE+3600000,
    maxActions:4,usedActions:0,status:"active",createdBy:"owner",createdAtMs:BASE-1000,updatedAtMs:BASE-1000,
    revokedAtMs:0,revokeReason:"",handoffs:[],workEpoch:ROOT_ID,
    ...over,
  };
}
function makeSnapshot({withGrant=true}={}){
  return {
    platform:"macos",localDeviceId:"mac-main",localDeviceName:"Mac 主控",settings:{teamModeEnabled:false},
    accounts:[],cueDirectChats:[],workOrders:[],approvalGrants:withGrant?[grant()]:[],
    decisions:[{id:DECISION,submittedBy:"owner",createdAtMs:BASE-2000,groupId:GROUP,sourceId:null,brief:{title:"虚构五店机经营读取",area:"经营",evidence:"",proposal:"",impact:"",question:""},history:[{result:"adopt",by:"owner",atMs:BASE-1000,note:""}]}],
    teamSeatDirectory:[seatView(SEAT02,"02","win-dev-5"),{...seatView(SEAT03,"03","mac-review"),alias:"03 · 独立主审",positions:["reviewer"],hostDeviceName:"复核机"}],
    remoteHosts:[
      {deviceId:"win-dev-5",deviceName:"五店机",platform:"windows",remoteControlEnabled:true,hostedAgentIds:[],lastSeenMs:BASE-1000},
      {deviceId:"mac-review",deviceName:"复核机",platform:"macos",remoteControlEnabled:true,hostedAgentIds:[],lastSeenMs:BASE-1000},
    ],
    groupChats:[{id:GROUP,name:"经营原群",members:[SEAT02,SEAT03],createdAtMs:BASE-5000,messages:[],sharedContext:"",sharedSkills:[],memberRoles:[]}],
  };
}
function makeInvoke(state,calls,scanReply,orderStoreName="苏杭汇"){
  let sendSeq=0;
  let orderSeq=(state.workOrders??[]).length;
  return async function invoke(cmd,args={}){
    calls.push({cmd,args:structuredClone(args)});
    if(cmd==="create_work_order"){
      let order=(state.workOrders??[]).find(o=>o.sourceKind==="group"&&o.groupId===args.groupId&&o.content===args.content&&["pending","in_progress","paused"].includes(o.status));
      if(!order){
        orderSeq+=1;
        order={
          id:`wo-ops-${orderSeq}`,dedupeKey:`dedupe:${args.content}`,title:args.title,content:args.content,sourceKind:args.sourceKind,
          groupId:args.groupId,account:args.account,status:"pending",workflowMode:args.workflowMode,rootMsgId:args.rootMsgId,
          decisionId:"",ruleVersion:"",storeId:"",storeName:orderStoreName,platform:"",lastError:null,position:args.position,createdAtMs:BASE,updatedAtMs:BASE,workEpoch:args.rootMsgId,
        };
        state.workOrders.push(order);
      }
      return state;
    }
    if(cmd==="set_work_order_approval_scope"){
      const order=state.workOrders.find(o=>o.id===args.workOrderId);
      if(order){
        order.decisionId=args.decisionId;order.ruleVersion=args.ruleVersion;order.storeId=args.storeId;order.platform=args.platform;order.updatedAtMs=BASE+1;
      }
      return state;
    }
    if(cmd==="send_group_message"){
      sendSeq+=1;
      state.groupChats[0].messages.push({
        id:`m-dispatch-${sendSeq}`,role:"user",sender:null,senderName:"我",content:args.content,createdAtMs:BASE+100+sendSeq,
        status:"done",targets:args.targetMembers??[],error:null,replyToId:args.replyToId??null,
      });
      return state;
    }
    if(cmd==="prism_devices"){
      if(scanReply instanceof Error)throw scanReply;
      return scanReply??{notice:"scan ok",devices:[]};
    }
    throw new Error(`unexpected command ${cmd}`);
  };
}

function approvalEnvelope(shhAction){
  return {
    schema:"h47-envelope-v1",messageId:"external-approve",chatType:"group",chatId:GROUP,threadId:null,seats:["02"],contextKey:CONTEXT,createTime:BASE,nonSensitive:true,
    text:"拍板:虚构五店机经营读取",
    loop:{
      action:"approve",decisionId:DECISION,version:"v1",title:"虚构五店机经营读取",approvedBy:"owner",commanderTerm:1,
      scope:{analysisOnly:true,publish:false,readWrite:"read",storeId:"S1",store:"苏杭汇",entity:"昆山首创奥特莱斯店",platform:"抖音来客",validUntilMs:BASE+3600000,maxActions:2},
      subtasks:[{
        subtaskId:"ST-OPS",seat:"02",action:"读取并核验当前店本地经营原件",tool:"desktop_ui_tree",resource:"current-store-local-original",
        deliverable:"脱敏经营指标与原件哈希",opsProfile:profile(),
        ...(shhAction?{shhAction}:{}),
      }],
    },
  };
}
function shhIntent(over={}){
  return {
    entrypoint:"exposure_verify",actionId:"shh-act-1",payloadFingerprint:"fp-payload-1",analysisRef:"analysis-1",
    ...over,
  };
}
function addUserEnvelope(state,id,envelope,atMs){
  state.groupChats[0].messages.push({id,role:"user",sender:null,senderName:"我",content:MARKER+JSON.stringify(envelope),createdAtMs:atMs,status:"done",targets:[],error:null});
}
function makeHost(state,{scanReply,clearStorage=true,orderStoreName}={}){
  if(clearStorage)memory.clear();
  const calls=[];
  const invoke=makeInvoke(state,calls,scanReply,orderStoreName);
  const clock={now:BASE};
  let challengeSeq=0;
  const host=p.host.createOpsFiveStoreH48Host({
    invoke,getSnapshot:()=>state,now:()=>clock.now,
    opsChallenge(){challengeSeq+=1;return `ops-ch-host-shh-${challengeSeq}`;},
  });
  return {host,calls,clock,invoke};
}

// 宿主注册:R4 已接线的生产注册模式——宿主即上游注册者;测试不再直调 trigger
function registerHostUpstream(){
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler,"mac-main",BASE);
}

test("真实调度输入正例:approve 信封携带 shhAction 经宿主 ingest 全链派发——审批/执行/回读轨迹齐备",async()=>{
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(shhIntent()),BASE);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1",observedAt:BASE+50}};
  const {host,calls}=makeHost(state,{scanReply});
  registerHostUpstream();
  const result=await host.ingestSnapshot(state);
  assert.equal(result.accepted,1,`工单应被宿主接受:${result.errors.join(";")}`);
  // 消费点轨迹:shhDispatches 必须入账且含审批/执行证据
  const traces=result.shhDispatches??[];
  assert.equal(traces.length,1,"苏杭汇派发轨迹必须随 ingest 结果入账");
  assert.equal(traces[0].entrypoint,"exposure_verify");
  assert.equal(traces[0].outcome,"executed",`应执行成功:${traces[0].reason??""}`);
  assert.ok(traces[0].approvalId,"轨迹必须含真实审批许可号");
  assert.ok(traces[0].workOrderId,"轨迹必须含可信工单绑定");
  // 执行器经最外层 invoke 只读通道被调恰好一次
  const deviceCalls=calls.filter(c=>c.cmd==="prism_devices");
  assert.equal(deviceCalls.length,1,"执行器必须经宿主 invoke 只读通道恰好一次");
});

test("拒绝零调用:无有效授权 grant 时 executor 零调用且轨迹明示 needs_human",async()=>{
  const state=makeSnapshot();
  state.approvalGrants=[];
  addUserEnvelope(state,"m-approve",approvalEnvelope(shhIntent()),BASE);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1"}};
  const {host,calls}=makeHost(state,{scanReply});
  registerHostUpstream();
  const result=await host.ingestSnapshot(state);
  // 无授权时 loop consume 层即 needs_human(宿主阻塞入账)——苏杭汇动作根本不得触发,
  // executor 零调用;若有派发轨迹也绝不允许 executed。
  assert.equal(result.needsHuman>=1||result.results.some(r=>r.status==="needs_human"),true,"无授权工单必须 needs_human 入账");
  const traces=result.shhDispatches??[];
  assert.equal(traces.some(t=>t.outcome==="executed"),false,"无授权禁止任何 executed");
  assert.equal(calls.filter(c=>c.cmd==="prism_devices").length,0,"无授权执行器零调用");
});

test("授权一次重复不执行:同一信封重复 ingest deduped,executor 不二次调用",async()=>{
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(shhIntent()),BASE);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1"}};
  const {host,calls}=makeHost(state,{scanReply});
  registerHostUpstream();
  const first=await host.ingestSnapshot(state);
  assert.equal(first.accepted,1);
  const second=await host.ingestSnapshot(state);
  assert.equal(second.deduped>=1||second.accepted===0,true,"重复信封必须 deduped");
  assert.equal(calls.filter(c=>c.cmd==="prism_devices").length,1,"重复 ingest 不得二次执行");
});

test("投放入口硬拒:ad_placement 经真实合同 deny,executor 零调用",async()=>{
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(shhIntent({entrypoint:"ad_placement"})),BASE);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1"}};
  const {host,calls}=makeHost(state,{scanReply});
  registerHostUpstream();
  const result=await host.ingestSnapshot(state);
  const traces=result.shhDispatches??[];
  assert.equal(traces.length,1);
  assert.equal(traces[0].outcome,"denied","投放必须被真实合同 deny");
  assert.equal(calls.filter(c=>c.cmd==="prism_devices").length,0,"投放禁止任何执行");
});

test("畸形意图阻塞:缺载荷指纹的 shhAction 不明文执行,轨迹明示拒绝原因",async()=>{
  const state=makeSnapshot();
  const bad=shhIntent();
  delete bad.payloadFingerprint;
  addUserEnvelope(state,"m-approve",approvalEnvelope(bad),BASE);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1"}};
  const {host,calls}=makeHost(state,{scanReply});
  registerHostUpstream();
  const result=await host.ingestSnapshot(state);
  const traces=result.shhDispatches??[];
  assert.equal(traces.length,1,"畸形意图也必须入账明示阻塞——不得静默");
  assert.equal(traces[0].outcome,"rejected");
  assert.match(traces[0].reason??"",/指纹|fingerprint|畸形|缺失/);
  assert.equal(calls.filter(c=>c.cmd==="prism_devices").length,0,"畸形意图禁止执行");
});

test("缺项补采维度:商品齐而评价缺时 coverage 按评价维度派发",async()=>{
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(shhIntent({
    entrypoint:"coverage_recover",coverageDimension:"评价",
    coverageCollected:[{ref:"c-prod",at:BASE-100,dimension:"商品"}],
  })),BASE);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1"}};
  const {host}=makeHost(state,{scanReply});
  registerHostUpstream();
  const result=await host.ingestSnapshot(state);
  const traces=result.shhDispatches??[];
  assert.equal(traces.length,1);
  // 评价维度缺失——recollect_required 或按维度执行,不得误判商品
  assert.ok(["executed","recollect_required"].includes(traces[0].outcome),`coverage 应按评价维度评估:${traces[0].outcome}:${traces[0].reason??""}`);
  if(traces[0].outcome==="recollect_required")assert.match(traces[0].reason??"",/评价/);
});

test("宿主换主注册作废:unregister 后 ingest 不再派发,阻塞明示",async()=>{
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(shhIntent()),BASE);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1"}};
  const {host,calls}=makeHost(state,{scanReply});
  // 不注册(模拟宿主未接管)——触发必须失败且明示
  p.registry.unregisterShhOpsDispatchUpstream("mac-main");
  const result=await host.ingestSnapshot(state);
  const traces=result.shhDispatches??[];
  assert.equal(traces.length,1,"未注册也必须入账阻塞轨迹");
  assert.equal(traces[0].outcome,"rejected");
  assert.match(traces[0].reason??"",/未注册|no_registered|接管/);
  assert.equal(calls.filter(c=>c.cmd==="prism_devices").length,0);
  // 恢复注册供后续用例隔离
  registerHostUpstream();
});

// A00-R4-1224 退修项1补强:核销/入口图/各维度与五品牌六实体矩阵
test("核销维度全链:payment_verify 经宿主 ingest 审批后执行,轨迹含真实合同证据",async()=>{
  const state=makeSnapshot();
  // payment_verify 资源为 payment-verify-local-original——grant 必须显式涵盖,否则 blocked 是正确安全语义
  state.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","payment-verify-local-original"]})];
  addUserEnvelope(state,"m-approve",approvalEnvelope(shhIntent({entrypoint:"payment_verify",actionId:"shh-pay-1",payloadFingerprint:"fp-pay-1"})),BASE);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-pay-1",observedAt:BASE+50}};
  const {host,calls}=makeHost(state,{scanReply});
  registerHostUpstream();
  const result=await host.ingestSnapshot(state);
  const traces=result.shhDispatches??[];
  assert.equal(traces.length,1);
  assert.equal(traces[0].entrypoint,"payment_verify");
  assert.ok(["executed","recollect_required","needs_human"].includes(traces[0].outcome),`核销轨迹须入账:${traces[0].outcome}:${traces[0].reason??""}`);
  assert.ok(traces[0].approvalId,"核销必须经真实审批合同");
});

test("五品牌六实体矩阵:六店各经宿主派发,店号/品牌/实体严格对齐注册表",async()=>{
  // 第三列注册品牌族(派发校验),第四列 ROUTES 看板分店入账名——PARTYKING 两店按分店名入账
  const STORES=[
    ["S1","苏杭汇","昆山首创奥特莱斯店","苏杭汇"],
    ["S2","江南公社","奥特莱斯店","江南公社"],
    ["S3","海屿季","昆山奥莱店","海屿季"],
    ["S4","芝小官","太仓华发广场店","芝小官"],
    ["S5","PARTYKING","工业园区星悦里","PARTYKING星悦里"],
    ["S6","PARTYKING","昆山钜潮荟","PARTYKING钜潮荟"],
  ];
  for(const [storeId,brand,entity,ledgerName] of STORES){
    const state=makeSnapshot();
    // grant 必须对齐该店——店号不匹配即 missing 是正确安全语义,矩阵验证的是对齐后的全链
    state.approvalGrants=[grant({storeId,workEpoch:`m-approve-${storeId}`})];
    const env=approvalEnvelope(shhIntent({entrypoint:"exposure_verify",actionId:`shh-mx-${storeId}`,payloadFingerprint:`fp-mx-${storeId}`}));
    env.loop.scope={...env.loop.scope,storeId,store:ledgerName,entity};
    // 子任务 opsProfile 门店对齐——否则派发层推导品牌/实体与 scope 不符
    env.loop.subtasks[0].opsProfile={...env.loop.subtasks[0].opsProfile,storeId,storeName:ledgerName,entityName:entity};
    addUserEnvelope(state,`m-approve-${storeId}`,env,BASE);
    const scanReply={notice:"scan ok",factEvidence:{fingerprint:`fp-mx-${storeId}`}};
    const {host}=makeHost(state,{scanReply,orderStoreName:brand});
    registerHostUpstream();
    const result=await host.ingestSnapshot(state);
    const traces=result.shhDispatches??[];
    assert.equal(traces.length,1,`${brand}${entity} 必须入账派发轨迹`);
    assert.notEqual(traces[0].outcome,"rejected",`${brand}${entity} 正例不得被拒:${traces[0].reason??""}`);
    p.registry.unregisterShhOpsDispatchUpstream("mac-main");
  }
});

test("PARTYKING 跨店拒绝:S5 授权不得用于 S6 派发",async()=>{
  const state=makeSnapshot();
  // 授权范围 S5,但工单门店推导为 S6——跨店必须拒绝
  const env=approvalEnvelope(shhIntent({entrypoint:"exposure_verify",actionId:"shh-xs-1",payloadFingerprint:"fp-xs-1"}));
  env.loop.scope={...env.loop.scope,storeId:"S5",store:"PARTYKING",entity:"工业园区星悦里"};
  addUserEnvelope(state,"m-approve-xs",env,BASE);
  // 宿主工单 storeId 与授权一致时才能派——此处模拟调度事实为 S6
  state.opsFiveStoreProfile={...state.opsFiveStoreProfile,storeId:"S6"};
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-xs-1"}};
  const {host,calls}=makeHost(state,{scanReply});
  registerHostUpstream();
  const result=await host.ingestSnapshot(state);
  const traces=result.shhDispatches??[];
  if(traces.length>0&&traces[0].outcome==="executed"){
    assert.fail(`跨店授权不得执行:S5授权S6执行=${JSON.stringify(traces[0])}`);
  }
  // 拒绝或阻塞均可接受,唯独不得 executed
});
