import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// R76-1548-F02 宿主绑定验收：真实工单/审批授权/群传输/正式经营入账适配。
// 受限夜班验收由外层注入只读 Git 对象解析插件；本文件不触达真实设备或生产网络。
const entry='export * as h48 from "./src/prism-h48-loop";export * as ops from "./src/prism-ops-fivestore";export * as host from "./src/prism-ops-fivestore-host";';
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
    tools:["desktop_ui_tree"],resources:["current-store-local-original"],actions:["read"],
    publishAllowed:false,externalSendAllowed:false,validFromMs:BASE-1000,expiresAtMs:BASE+3600000,
    maxActions:4,usedActions:0,status:"active",createdBy:"owner",createdAtMs:BASE-1000,updatedAtMs:BASE-1000,
    revokedAtMs:0,revokeReason:"",handoffs:[],workEpoch:ROOT_ID,
    ...over,
  };
}
function makeSnapshot({withGrant=true}={}){
  const state={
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
  return state;
}
function makeInvoke(state,calls){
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
          decisionId:"",ruleVersion:"",storeId:"",platform:"",lastError:null,position:args.position,createdAtMs:BASE,updatedAtMs:BASE,workEpoch:args.rootMsgId,
        };
        state.workOrders.push(order);
      }
      return state;
    }
    if(cmd==="set_work_order_approval_scope"){
      const order=state.workOrders.find(o=>o.id===args.workOrderId);
      assert.ok(order,"scope binding must target an existing work order");
      order.decisionId=args.decisionId;order.ruleVersion=args.ruleVersion;order.storeId=args.storeId;order.platform=args.platform;order.updatedAtMs=BASE+1;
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
    throw new Error(`unexpected command ${cmd}`);
  };
}
test("H47 信封缺必需结构时明确拒绝，不按可信信封继续消费",()=>{
  const line=MARKER+JSON.stringify({schema:"prism-h47-envelope",messageId:"m-incomplete"});
  const parsed=p.host.parseOpsH47EnvelopeLine(line);
  assert.equal(parsed.envelope,undefined);
  assert.match(parsed.error??"",/缺必需结构|字段类型/);
});

function approvalEnvelope(){
  return {
    schema:"h47-envelope-v1",messageId:"external-approve",chatType:"group",chatId:GROUP,threadId:null,seats:["02"],contextKey:CONTEXT,createTime:BASE,nonSensitive:true,
    text:"拍板：虚构五店机经营读取",
    loop:{
      action:"approve",decisionId:DECISION,version:"v1",title:"虚构五店机经营读取",approvedBy:"owner",commanderTerm:1,
      scope:{analysisOnly:true,publish:false,readWrite:"read",storeId:"S1",store:"苏杭汇",entity:"昆山首创奥特莱斯店",platform:"抖音来客",validUntilMs:BASE+3600000,maxActions:2},
      subtasks:[{subtaskId:"ST-OPS",seat:"02",action:"读取并核验当前店本地经营原件",tool:"desktop_ui_tree",resource:"current-store-local-original",deliverable:"脱敏经营指标与原件哈希",opsProfile:profile()}],
    },
  };
}
function lineEnvelope(envelope){
  return MARKER+JSON.stringify(envelope);
}
function addUserEnvelope(state,id,envelope,atMs){
  state.groupChats[0].messages.push({id,role:"user",sender:null,senderName:"我",content:lineEnvelope(envelope),createdAtMs:atMs,status:"done",targets:[],error:null});
}
function addSeatEnvelope(state,id,envelope,account,atMs){
  state.groupChats[0].messages.push({id,role:"assistant",sender:account,senderName:"席位",content:lineEnvelope(envelope),createdAtMs:atMs,status:"done",targets:[],error:null});
}
function eventEnvelope(action,fields,atMs){
  return {
    schema:"h47-envelope-v1",messageId:`external-${action}-${atMs}`,chatType:"group",chatId:GROUP,threadId:null,seats:[fields.actorSeat??fields.seat??"02"],contextKey:CONTEXT,createTime:atMs,nonSensitive:true,
    text:"虚构五店机闭环事件",
    loop:{action,decisionId:DECISION,version:"v1",subtaskId:"ST-OPS",seat:"02",commanderTerm:1,...fields},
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
    schema:"ops-fivestore-proof-v2",taskId:spec.taskId,seat:spec.seat,deviceId:spec.profile.deviceId,deviceAlias:spec.profile.deviceAlias,
    machineTransitionId:spec.profile.machineTransition.transitionId,
    storeId:spec.profile.storeId,storeName:spec.profile.storeName,entityName:spec.profile.entityName,platform:spec.profile.platform,
    businessDay:spec.profile.businessDay,challengeId:spec.challengeId,sourceVersion:spec.profile.sourceVersion,
    accessMethod:"direct-local-original",artifactKind:"local-original",artifactHash:artifactHash(spec),artifactCapturedAtMs:spec.issuedAtMs+1,
    artifactBytes:4096,metrics:{people:42,newSaves:7,newReviews:3},summary:"虚构脱敏经营摘要",...over,
  };
}
function makeHost(state,{withGrant=true,clearStorage=true,getSnapshot,challengePrefix=""}={}){
  if(clearStorage)memory.clear();
  const calls=[];
  const invoke=makeInvoke(state,calls);
  const clock={now:BASE};
  let challengeSeq=0;
  const host=p.host.createOpsFiveStoreH48Host({
    invoke,getSnapshot:getSnapshot??(()=>state),now:()=>clock.now,
    opsChallenge(){challengeSeq+=1;return `ops-ch-host-${challengePrefix}${challengeSeq}`;},
  });
  if(!withGrant)state.approvalGrants=[];
  return {host,calls,clock};
}
function addInitialApproval(state){
  addUserEnvelope(state,ROOT_ID,approvalEnvelope(),BASE);
}
function opsTask(host,subtaskId="ST-OPS",decisionId=DECISION){
  return host.loop.snapshot().decisions.find(d=>d.decisionId===decisionId)?.subtasks.find(t=>t.subtaskId===subtaskId);
}
async function completeThroughReview(state,host,{subtaskId="ST-OPS",idPrefix="",clock,reviewAccount=SEAT03}={}){
  const task=opsTask(host,subtaskId);
  const spec=task.opsExecution;
  if(clock)clock.now=Math.max(clock.now,spec.issuedAtMs+10);
  const op=proof(spec);
  const ref=p.ops.expectedOpsArtifactRef(op.artifactHash);
  addSeatEnvelope(state,`m-${idPrefix}claim`,eventEnvelope("claim",{subtaskId,actorSeat:"02",evidenceRef:`host-${idPrefix}claim`,ops:op},BASE+200),SEAT02,BASE+200);
  addSeatEnvelope(state,`m-${idPrefix}deliver`,eventEnvelope("deliver",{subtaskId,actorSeat:"02",evidenceRef:`host-${idPrefix}deliver`,artifactRef:ref,receiptText:"02门店回执 V1\n任务号：host\n检查时间：2026-12-22T20:00+08:00",ops:op},BASE+300),SEAT02,BASE+300);
  addUserEnvelope(state,`m-${idPrefix}readback`,eventEnvelope("readback",{subtaskId,actorSeat:"system",evidenceRef:`host-${idPrefix}readback`,artifactRef:ref,readbackText:"原件引用一致",ops:op},BASE+400),BASE+400);
  const reviewOp={...op,independentReadback:true};
  addSeatEnvelope(state,`m-${idPrefix}review`,eventEnvelope("review",{subtaskId,actorSeat:"03",reviewerSeat:"03",evidenceRef:`host-${idPrefix}review-independent`,verdict:"pass",note:"03独立复核通过",ops:reviewOp},BASE+500),reviewAccount,BASE+500);
  return host.ingestSnapshot(state);
}
function ledgerEntries(){
  return [...memory.entries()].filter(([key])=>key.startsWith("prism:business:v1:")&&!key.includes("recovery"));
}
function formalBatches(){
  return ledgerEntries().flatMap(([,raw])=>JSON.parse(raw).formalBatches??[]);
}

test("生产宿主绑定正例：可信工单、范围授权、原群传输、03独审与正式经营入账连成一路",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const {host,calls,clock}=makeHost(state);
  const first=await host.ingestSnapshot(state);
  assert.deepEqual(first.errors,[]);
  assert.equal(opsTask(host)?.status,"dispatched");

  const commandNames=calls.map(c=>c.cmd);
  assert.deepEqual(commandNames,["create_work_order","set_work_order_approval_scope","send_group_message"]);
  const order=state.workOrders[0];
  assert.equal(order.id,ORDER_ID);
  assert.equal(order.sourceKind,"group");
  assert.equal(order.groupId,GROUP);
  assert.equal(order.rootMsgId,ROOT_ID);
  assert.equal(order.position,"ops-executor");
  assert.equal(order.decisionId,DECISION);
  assert.equal(order.ruleVersion,"1");
  assert.equal(order.storeId,"S1");
  assert.equal(order.platform,"抖音来客");
  assert.deepEqual(order.account,SEAT02);

  const send=calls.find(c=>c.cmd==="send_group_message");
  assert.equal(send.args.groupId,GROUP);
  assert.deepEqual(send.args.targetMembers,[SEAT02]);
  assert.equal(send.args.replyToId,ROOT_ID);
  assert.deepEqual(opsTask(host)?.opsExecution?.readOnlyTools,["desktop_ui_tree"]);
  assert.doesNotMatch(send.args.content,/desktop_screenshot|desktop_browser/,"派单不得扩大为未授权只读工具");
  assert.match(send.args.content,/PRISM-F02-OPS-DISPATCH/);
  assert.match(send.args.content,/ops-ch-host-1/);
  assert.match(send.args.content,/SHA-256/);
  assert.match(send.args.content,/ops-fivestore-proof-v2/);
  assert.doesNotMatch(send.args.content,/ops-fivestore-proof-v1/);
  assert.match(send.args.content,/只读/);
  assert.match(send.args.content,/转发附件/);
  assert.match(send.args.content,/禁止任意路径、任意命令/);
  assert.match(send.args.content,/不得回报 cookie\/token\/密码\/验证码/);
  assert.doesNotMatch(send.args.content,/cookie\s*[:=]|token\s*[:=]|密码\s*[:=]|验证码\s*[:=]/i);

  const completed=await completeThroughReview(state,host,{clock});
  assert.deepEqual(completed.errors,[]);
  assert.equal(opsTask(host)?.status,"reviewed");
  const ledgers=ledgerEntries();
  assert.equal(ledgers.length,1);
  const ledger=JSON.parse(ledgers[0][1]);
  assert.equal(ledger.formalBatches.length,1);
  assert.equal(ledger.formalBatches[0].key,`ops-fivestore:${DECISION}:ST-OPS`);
  assert.equal(ledger.formalBatches[0].records[0].platform,"抖音来客");
  assert.equal(ledger.formalBatches[0].records[0].people,42);
});

test("宿主扫描重放同一批原群信封：不重派、不重复创建工单、不重复入账",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const {host,calls,clock}=makeHost(state);
  await host.ingestSnapshot(state);
  await completeThroughReview(state,host,{clock});
  const sendCount=calls.filter(c=>c.cmd==="send_group_message").length;
  const createCount=calls.filter(c=>c.cmd==="create_work_order").length;
  const ledgerCount=JSON.parse(ledgerEntries()[0][1]).formalBatches.length;
  assert.equal(sendCount,1);
  assert.equal(createCount,1);
  assert.equal(ledgerCount,1);

  const replay=await host.ingestSnapshot(state);
  assert.equal(replay.deduped>=5,true,JSON.stringify(replay));
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,sendCount);
  assert.equal(calls.filter(c=>c.cmd==="create_work_order").length,createCount);
  assert.equal(JSON.parse(ledgerEntries()[0][1]).formalBatches.length,1);
  assert.equal(state.workOrders.length,1);
});

test("缺范围授权先待人审且不派单；授权出现后宿主按快照变化恢复同一工单",async()=>{
  const state=makeSnapshot({withGrant:false});
  addInitialApproval(state);
  const {host,calls}=makeHost(state);
  const first=await host.ingestSnapshot(state);
  assert.deepEqual(first.errors,[]);
  assert.equal(opsTask(host)?.status,"needs_human");
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,0);
  assert.equal(state.workOrders.length,1,"宿主仍应先建可信工单供主理人授权");

  state.approvalGrants.push(grant());
  const second=await host.ingestSnapshot(state);
  assert.deepEqual(second.errors,[]);
  assert.equal(opsTask(host)?.status,"dispatched");
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,1);
  assert.equal(state.workOrders.length,1);
});

test("错席账号代发领取回执不被宿主采信，正确 02 席回执才推进",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const {host}=makeHost(state);
  await host.ingestSnapshot(state);
  const spec=opsTask(host).opsExecution;
  const op=proof(spec);
  addSeatEnvelope(state,"m-wrong-claim",eventEnvelope("claim",{actorSeat:"02",evidenceRef:"wrong-seat-claim",ops:op},BASE+200),SEAT03,BASE+200);
  const wrong=await host.ingestSnapshot(state);
  assert.equal(wrong.rejected>=1,true);
  assert.equal(opsTask(host)?.status,"dispatched");

  addSeatEnvelope(state,"m-right-claim",eventEnvelope("claim",{actorSeat:"02",evidenceRef:"right-seat-claim",ops:op},BASE+300),SEAT02,BASE+300);
  const right=await host.ingestSnapshot(state);
  assert.equal(right.results.some(r=>r.messageId==="m-right-claim"&&r.status==="accepted"),true,JSON.stringify(right));
  assert.equal(opsTask(host)?.status,"claimed");
});

test("其他可信工单上的范围授权不得挪用到当前经营工单",async()=>{
  const state=makeSnapshot();
  state.approvalGrants=[grant({id:"grant-other-order",workOrderId:"wo-other"})];
  addInitialApproval(state);
  const {host,calls}=makeHost(state);
  const first=await host.ingestSnapshot(state);
  assert.equal(opsTask(host)?.status,"needs_human",JSON.stringify(first));
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,0);

  state.approvalGrants=[grant()];
  const second=await host.ingestSnapshot(state);
  assert.equal(opsTask(host)?.status,"dispatched",JSON.stringify(second));
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,1);
});

test("派单后席位宿主漂移离开五店机，经营回执不得被宿主采信",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const {host}=makeHost(state);
  await host.ingestSnapshot(state);
  assert.equal(opsTask(host)?.status,"dispatched");
  const seat02=state.teamSeatDirectory.find(s=>s.alias.startsWith("02 ·"));
  seat02.hostDeviceName="办公室其他电脑";
  seat02.hostDeviceId="office-other";

  const spec=opsTask(host).opsExecution;
  const op=proof(spec);
  addSeatEnvelope(state,"m-drift-claim",eventEnvelope("claim",{actorSeat:"02",evidenceRef:"drift-claim",ops:op},BASE+200),SEAT02,BASE+200);
  const drift=await host.ingestSnapshot(state);
  assert.equal(drift.rejected>=1,true);
  assert.match(drift.results.find(r=>r.messageId==="m-drift-claim")?.reason??"",/宿主|设备/);
  assert.equal(opsTask(host)?.status,"dispatched");

  seat02.hostDeviceName="五店机";
  seat02.hostDeviceId="win-dev-5";
  addSeatEnvelope(state,"m-back-claim",eventEnvelope("claim",{actorSeat:"02",evidenceRef:"back-claim",ops:op},BASE+300),SEAT02,BASE+300);
  const back=await host.ingestSnapshot(state);
  assert.equal(back.results.some(r=>r.messageId==="m-back-claim"&&r.status==="accepted"),true,JSON.stringify(back));
  assert.equal(opsTask(host)?.status,"claimed");
});

test("经营范围本身非法时宿主不得先创建可信工单副作用",async()=>{
  const state=makeSnapshot();
  const bad=approvalEnvelope();
  bad.loop.subtasks[0].opsProfile=profile("抖音来客",{entityName:"奥特莱斯店"});
  addUserEnvelope(state,ROOT_ID,bad,BASE);
  const {host,calls}=makeHost(state);
  const result=await host.ingestSnapshot(state);
  assert.equal(result.rejected>=1,true,JSON.stringify(result));
  assert.equal(state.workOrders.length,0,"非法经营范围不得先落工单");
  assert.equal(calls.filter(c=>c.cmd==="create_work_order").length,0);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,0);
});

test("拍板记录存在但当前并非已采纳时，宿主不得建单或派单",async()=>{
  const state=makeSnapshot();
  state.decisions[0].history=[{result:"reject",by:"owner",atMs:BASE-1000,note:"虚构拒绝"}];
  addInitialApproval(state);
  const {host,calls}=makeHost(state);
  const result=await host.ingestSnapshot(state);
  assert.equal(result.rejected>=1,true,JSON.stringify(result));
  assert.equal(state.workOrders.length,0);
  assert.equal(calls.filter(c=>c.cmd==="create_work_order").length,0);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,0);
});

test("拍板记录属于其他群时，宿主不得跨项目绑定经营工单",async()=>{
  const state=makeSnapshot();
  state.decisions[0].groupId="oc_other_project";
  addInitialApproval(state);
  const {host,calls}=makeHost(state);
  const result=await host.ingestSnapshot(state);
  assert.equal(result.rejected>=1,true,JSON.stringify(result));
  assert.equal(state.workOrders.length,0);
  assert.equal(calls.filter(c=>c.cmd==="create_work_order").length,0);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,0);
});

test("席位显示别名变化不改变同一拍板业务指纹，不同传输副本仍只去重",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const {host,calls}=makeHost(state);
  await host.ingestSnapshot(state);
  assert.equal(opsTask(host)?.status,"dispatched");
  const sendCount=calls.filter(c=>c.cmd==="send_group_message").length;
  state.teamSeatDirectory.find(s=>s.account.uuid===SEAT02.uuid).alias="02 · 按店经营（夜班别名）";
  addUserEnvelope(state,"m-approve-copy",approvalEnvelope(),BASE+50);
  const replay=await host.ingestSnapshot(state);
  assert.equal(replay.results.find(r=>r.messageId==="m-approve-copy")?.status,"deduped",JSON.stringify(replay));
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,sendCount);
  assert.equal(opsTask(host)?.status,"dispatched");
});

test("同一拍板拆分苏杭汇来客与经营宝两个子任务时，宿主分别绑定可信工单并派单",async()=>{
  const state=makeSnapshot();
  state.approvalGrants=[
    grant(),
    grant({id:"grant-ops-2",workOrderId:"wo-ops-2",platform:"美团经营宝"}),
  ];
  const multi=approvalEnvelope();
  const firstSubtask=multi.loop.subtasks[0];
  const secondSubtask=structuredClone(firstSubtask);
  secondSubtask.subtaskId="ST-OPS-JYB";
  secondSubtask.opsProfile=profile("美团经营宝");
  multi.loop.subtasks.push(secondSubtask);
  delete multi.loop.scope.platform;
  addUserEnvelope(state,ROOT_ID,multi,BASE);

  const {host,calls,clock}=makeHost(state);
  const result=await host.ingestSnapshot(state);
  assert.deepEqual(result.errors,[]);
  assert.equal(state.workOrders.length,2,JSON.stringify(state.workOrders.map(o=>[o.id,o.platform,o.content])));
  assert.equal(state.workOrders[0].id,"wo-ops-1");
  assert.equal(state.workOrders[1].id,"wo-ops-2");
  assert.equal(state.workOrders[0].platform,"抖音来客");
  assert.equal(state.workOrders[1].platform,"美团经营宝");
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,2);
  const decision=host.loop.snapshot().decisions.find(d=>d.decisionId===DECISION);
  assert.equal(decision?.subtasks.length,2);
  assert.deepEqual(decision?.subtasks.map(t=>t.status),["dispatched","dispatched"]);
  assert.deepEqual(decision?.subtasks.map(t=>t.opsExecution?.profile.platform),["抖音来客","美团经营宝"]);
  assert.notEqual(decision?.subtasks[0]?.opsExecution?.challengeId,decision?.subtasks[1]?.opsExecution?.challengeId);

  memory.clear();
  const firstClose=await completeThroughReview(state,host,{subtaskId:"ST-OPS",idPrefix:"lk-",clock});
  assert.deepEqual(firstClose.errors,[]);
  assert.equal(opsTask(host,"ST-OPS")?.status,"reviewed");
  assert.equal(formalBatches().length,1,JSON.stringify(ledgerEntries()));
  const secondClose=await completeThroughReview(state,host,{subtaskId:"ST-OPS-JYB",idPrefix:"jyb-",clock});
  assert.deepEqual(secondClose.errors,[]);
  assert.equal(opsTask(host,"ST-OPS-JYB")?.status,"reviewed");
  assert.equal(formalBatches().length,2,JSON.stringify(ledgerEntries()));
  const platforms=formalBatches().flatMap(batch=>batch.records.map(record=>record.platform)).sort();
  assert.deepEqual(platforms,["抖音来客","美团经营宝"].sort());
});

test("重启后重扫原群历史：恢复同一挑战，不重复派单、不重复入账并能重建 reviewed",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const firstHarness=makeHost(state);
  await firstHarness.host.ingestSnapshot(state);
  assert.equal(opsTask(firstHarness.host)?.status,"dispatched");
  const firstSpec=opsTask(firstHarness.host)?.opsExecution;
  const firstClose=await completeThroughReview(state,firstHarness.host,{clock:firstHarness.clock});
  assert.deepEqual(firstClose.errors,[]);
  assert.equal(opsTask(firstHarness.host)?.status,"reviewed");
  assert.equal(formalBatches().length,1);
  const dispatchCount=state.groupChats[0].messages.filter(m=>m.content.includes("PRISM-F02-OPS-DISPATCH")).length;
  assert.equal(dispatchCount,1);

  const secondHarness=makeHost(state,{clearStorage:false});
  secondHarness.clock.now=firstHarness.clock.now;
  const replay=await secondHarness.host.ingestSnapshot(state);
  assert.deepEqual(replay.errors,[]);
  assert.equal(opsTask(secondHarness.host)?.status,"reviewed",JSON.stringify(replay));
  assert.equal(opsTask(secondHarness.host)?.opsExecution?.challengeId,firstSpec?.challengeId);
  assert.equal(opsTask(secondHarness.host)?.opsExecution?.issuedAtMs,firstSpec?.issuedAtMs);
  assert.equal(secondHarness.calls.filter(c=>c.cmd==="send_group_message").length,0,"重启重扫不得二次外发");
  assert.equal(state.groupChats[0].messages.filter(m=>m.content.includes("PRISM-F02-OPS-DISPATCH")).length,1);
  assert.equal(formalBatches().length,1,"正式批次仍按业务键幂等，不双写");
});

test("恢复出的过期一次性挑战不得外发；下一尝试重签新挑战后再派单",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const {host,calls,clock}=makeHost(state,{withGrant:false});
  const first=await host.ingestSnapshot(state);
  assert.equal(first.needsHuman,1,JSON.stringify(first));
  const firstSpec=opsTask(host)?.opsExecution;
  assert.ok(firstSpec);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,0);

  state.approvalGrants=[grant()];
  clock.now=firstSpec.expiresAtMs+1;
  const expiredRetry=await host.ingestSnapshot(state);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,0,JSON.stringify(expiredRetry));
  assert.equal(opsTask(host)?.status,"dispatch_blocked");
  assert.match(opsTask(host)?.dispatch?.lastError??"",/过期|有效期/);

  state.approvalGrants[0].updatedAtMs+=1;
  clock.now+=1;
  const renewed=await host.ingestSnapshot(state);
  assert.equal(opsTask(host)?.status,"dispatched",JSON.stringify(renewed));
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,1);
  assert.notEqual(opsTask(host)?.opsExecution?.challengeId,firstSpec.challengeId);
});

test("重启后曾因宿主漂移被隔离的回执仍不得翻案",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const firstHarness=makeHost(state);
  await firstHarness.host.ingestSnapshot(state);
  assert.equal(opsTask(firstHarness.host)?.status,"dispatched");
  const seat02=state.teamSeatDirectory.find(s=>s.alias.startsWith("02 ·"));
  const spec=opsTask(firstHarness.host).opsExecution;
  const op=proof(spec);
  seat02.hostDeviceName="办公室其他电脑";
  seat02.hostDeviceId="office-other";
  addSeatEnvelope(state,"m-drift-claim",eventEnvelope("claim",{actorSeat:"02",evidenceRef:"drift-claim",ops:op},BASE+200),SEAT02,BASE+200);
  const drift=await firstHarness.host.ingestSnapshot(state);
  assert.equal(drift.results.find(r=>r.messageId==="m-drift-claim")?.status,"rejected");

  seat02.hostDeviceName="五店机";
  seat02.hostDeviceId="win-dev-5";
  const secondHarness=makeHost(state,{clearStorage:false});
  secondHarness.clock.now=firstHarness.clock.now;
  const replay=await secondHarness.host.ingestSnapshot(state);
  assert.equal(replay.results.find(r=>r.messageId==="m-drift-claim")?.status,"rejected",JSON.stringify(replay));
  assert.match(replay.results.find(r=>r.messageId==="m-drift-claim")?.reason??"",/隔离|宿主|设备/);
  assert.equal(opsTask(secondHarness.host)?.status,"dispatched");
});

test("席位目录中相同编号别名但非 Muse 提供方时，宿主不得当作经营执行席",async()=>{
  const state=makeSnapshot();
  const dot02={providerId:"dot",uuid:"u-02"};
  state.teamSeatDirectory.find(s=>s.alias.startsWith("02 ·")).account=dot02;
  state.groupChats[0].members=state.groupChats[0].members.map(member=>member.uuid===SEAT02.uuid?dot02:member);
  addInitialApproval(state);
  const {host,calls}=makeHost(state);
  const result=await host.ingestSnapshot(state);
  assert.equal(result.rejected>=1,true,JSON.stringify(result));
  assert.equal(state.workOrders.length,0);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,0);
});

test("create_work_order 返回新快照但 manager getter 仍旧对象时，宿主内部必须使用已读回的新快照",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const staleSnapshot=structuredClone(state);
  const {host,calls}=makeHost(state,{getSnapshot:()=>staleSnapshot});
  const result=await host.ingestSnapshot(state);
  assert.deepEqual(result.errors,[]);
  assert.equal(opsTask(host)?.status,"dispatched",JSON.stringify(result));
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,1);
});

test("同一轮扫描中相同拍板信封出现两条消息副本时，也不得先重复创建可信工单",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const duplicate={...state.groupChats[0].messages[0],id:"m-approve-copy"};
  state.groupChats[0].messages.push(duplicate);
  const inputSnapshot=structuredClone(state);
  const {host,calls}=makeHost(state);
  const result=await host.ingestSnapshot(inputSnapshot);
  assert.equal(calls.filter(c=>c.cmd==="create_work_order").length,1,JSON.stringify({result,calls:calls.map(c=>c.cmd)}));
  assert.equal(state.workOrders.length,1);
  assert.equal(result.deduped>=1,true,JSON.stringify(result));
});



test("重启间拍板规则版本前进时，不得沿用旧规则挑战或把旧派单当作新规则已派",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const firstHarness=makeHost(state);
  await firstHarness.host.ingestSnapshot(state);
  assert.equal(opsTask(firstHarness.host)?.status,"dispatched");
  const oldSpec=opsTask(firstHarness.host)?.opsExecution;
  assert.ok(oldSpec);

  state.decisions[0].history.push({result:"adopt",by:"owner",atMs:BASE+50,note:"修订后重新采纳"});
  state.workOrders[0].status="done";
  state.approvalGrants=[grant({ruleVersion:"2",workOrderId:"wo-ops-2",updatedAtMs:BASE+60})];
  const secondHarness=makeHost(state,{clearStorage:false,challengePrefix:"rule2-"});
  secondHarness.clock.now=firstHarness.clock.now;
  const replay=await secondHarness.host.ingestSnapshot(state);
  assert.deepEqual(replay.errors,[]);
  const newSpec=opsTask(secondHarness.host)?.opsExecution;
  assert.ok(newSpec);
  assert.notEqual(newSpec.challengeId,oldSpec.challengeId,"规则版本变化必须重签一次性挑战");
  assert.equal(newSpec.ruleVersion,"2");
  const sends=secondHarness.calls.filter(c=>c.cmd==="send_group_message");
  assert.equal(sends.length,1,"新规则必须重新形成可读回派单，不得吃旧派单");
  assert.match(sends[0].args.content,/拍板\/规则：D-F02-HOST \/ 2/);
  assert.match(sends[0].args.content,new RegExp(newSpec.challengeId));
});

test("持久化挑战工具清单被篡改时不得静默扩权或继续外发",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const firstHarness=makeHost(state);
  await firstHarness.host.ingestSnapshot(state);
  assert.equal(opsTask(firstHarness.host)?.status,"dispatched");
  const storageKey=[...memory.keys()].find(key=>key.startsWith("prism:f02:ops-execution:v1:"));
  assert.ok(storageKey,"必须先有持久化挑战副本");
  const stored=JSON.parse(memory.get(storageKey));
  stored.readOnlyTools=[...stored.readOnlyTools,"desktop_browser"];
  memory.set(storageKey,JSON.stringify(stored));
  state.groupChats[0].messages=state.groupChats[0].messages.filter(message=>!message.content.includes("PRISM-F02-OPS-DISPATCH"));

  const secondHarness=makeHost(state,{clearStorage:false});
  secondHarness.clock.now=firstHarness.clock.now;
  const replay=await secondHarness.host.ingestSnapshot(state);
  assert.equal(secondHarness.calls.filter(c=>c.cmd==="send_group_message").length,0,JSON.stringify(replay));
  assert.equal(opsTask(secondHarness.host)?.status,"dispatch_blocked");
  assert.match(opsTask(secondHarness.host)?.dispatch?.lastError??"",/工具|不符|禁止重签/);
});

test("同一毫秒内的回原群回执按群内原始顺序重放，不按随机消息号字典序颠倒",async()=>{
  const state=makeSnapshot();
  addInitialApproval(state);
  const {host,clock}=makeHost(state);
  await host.ingestSnapshot(state);
  const spec=opsTask(host)?.opsExecution;
  assert.ok(spec);
  clock.now=spec.issuedAtMs+10;
  const op=proof(spec);
  const ref=p.ops.expectedOpsArtifactRef(op.artifactHash);
  const sameMs=spec.issuedAtMs+20;
  addSeatEnvelope(state,"z-claim",eventEnvelope("claim",{actorSeat:"02",evidenceRef:"same-ms-claim",ops:op},sameMs),SEAT02,sameMs);
  addSeatEnvelope(state,"a-deliver",eventEnvelope("deliver",{actorSeat:"02",evidenceRef:"same-ms-deliver",artifactRef:ref,receiptText:"02门店回执 V1\n任务号：same-ms\n检查时间：2026-12-22T20:00+08:00",ops:op},sameMs),SEAT02,sameMs);
  const result=await host.ingestSnapshot(state);
  assert.deepEqual(result.errors,[]);
  assert.equal(opsTask(host)?.status,"delivered",JSON.stringify(result));
});

test("同一 Muse 账号兼任 02 与 03 别名时，不得冒充03独立复核",async()=>{
  const state=makeSnapshot();
  state.teamSeatDirectory.find(s=>s.alias.startsWith("03 ·")).account=SEAT02;
  addInitialApproval(state);
  const {host,clock}=makeHost(state);
  await host.ingestSnapshot(state);
  const result=await completeThroughReview(state,host,{clock,reviewAccount:SEAT02});
  const reviewResult=result.results.find(r=>r.messageId==="m-review");
  assert.equal(reviewResult?.status,"rejected",JSON.stringify(result));
  assert.match(reviewResult?.reason??"",/独立|自审|相异|同一账号/);
  assert.notEqual(opsTask(host)?.status,"reviewed");
  assert.equal(formalBatches().length,0);
});

test("07席在五店机目录中有唯一 Muse 端点时，宿主同样建可信工单并派单",async()=>{
  const seat07={providerId:"muse",uuid:"u-07"};
  const state=makeSnapshot();
  state.teamSeatDirectory[0]=seatView(seat07,"07","win-dev-5");
  state.groupChats[0].members=state.groupChats[0].members.map(member=>member.uuid===SEAT02.uuid?seat07:member);
  state.approvalGrants[0].account=seat07;
  const env=approvalEnvelope();
  env.seats=["07"];
  env.loop.subtasks[0].seat="07";
  env.loop.subtasks[0].opsProfile=profile("抖音来客",{deviceId:"Lenovo"});
  addUserEnvelope(state,ROOT_ID,env,BASE);
  const {host,calls}=makeHost(state);
  const result=await host.ingestSnapshot(state);
  assert.deepEqual(result.errors,[]);
  assert.equal(opsTask(host)?.status,"dispatched",JSON.stringify(result));
  assert.equal(state.workOrders.length,1);
  assert.equal(state.workOrders[0].account.uuid,"u-07");
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,1);
});

function clonedApprovalEnvelope(decisionId,mutate=(env)=>env){
  const env=structuredClone(approvalEnvelope());
  env.messageId=`external-approve-${decisionId}`;
  env.loop.decisionId=decisionId;
  mutate(env);
  return env;
}
function addDecisionRecord(state,decisionId){
  state.decisions.push({id:decisionId,submittedBy:"owner",createdAtMs:BASE-2000,groupId:GROUP,sourceId:null,brief:{title:"虚构机器交接",area:"经营",evidence:"",proposal:"",impact:"",question:""},history:[{result:"adopt",by:"owner",atMs:BASE-1000,note:""}]});
}
function partyProfile(storeId,over={}){
  const row=storeId==="S5"
    ?{storeId:"S5",storeName:"PARTYKING星悦里",entityName:"工业园区星悦里"}
    :{storeId:"S6",storeName:"PARTYKING钜潮荟",entityName:"昆山钜潮荟"};
  return profile("抖音来客",row);
}

test("H02 经核切换后原机 084 不得继续签发或外发经营挑战",async()=>{
  const state=makeSnapshot();
  state.teamSeatDirectory[0].hostDeviceId="084";
  state.teamSeatDirectory[0].hostDeviceName="原机084";
  const env=approvalEnvelope();
  env.loop.subtasks[0].opsProfile=profile("抖音来客",{deviceId:"084",deviceAlias:"原机084"});
  addUserEnvelope(state,ROOT_ID,env,BASE);
  const {host,calls}=makeHost(state);
  const result=await host.ingestSnapshot(state);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,0,JSON.stringify(result));
  assert.equal(opsTask(host)?.status,"dispatch_blocked");
  assert.match(opsTask(host)?.dispatch?.lastError??"",/切换|原机|签发/);
});

test("H02 切换前后同一店平台业务日不得跨机重复接单；原挑战过期后才允许新机补接",async()=>{
  const state=makeSnapshot();
  state.approvalGrants[0].validFromMs=SWITCH-7200000;
  state.approvalGrants[0].expiresAtMs=BASE+7200000;
  state.teamSeatDirectory[0].hostDeviceId="084";
  state.teamSeatDirectory[0].hostDeviceName="原机084";
  const legacyDecision="D-H02-LEGACY";
  const lenovoDecision="D-H02-LENOVO";
  addDecisionRecord(state,legacyDecision);
  addDecisionRecord(state,lenovoDecision);
  state.approvalGrants.push({...grant({id:"grant-lenovo-dup",decisionId:lenovoDecision,workOrderId:"wo-ops-2",workEpoch:"m-approve-lenovo",validFromMs:SWITCH-7200000,expiresAtMs:BASE+7200000})});
  state.approvalGrants[0].decisionId=legacyDecision;
  state.approvalGrants[0].workEpoch="m-approve-legacy";

  const legacyEnv=clonedApprovalEnvelope(legacyDecision,(env)=>{
    env.loop.subtasks[0].opsProfile=profile("抖音来客",{deviceId:"084",deviceAlias:"原机084"});
  });
  addUserEnvelope(state,"m-approve-legacy",legacyEnv,SWITCH-300000);
  const {host,calls,clock}=makeHost(state);
  clock.now=SWITCH-300000;
  const first=await host.ingestSnapshot(state);
  assert.deepEqual(first.errors,[]);
  assert.equal(opsTask(host,"ST-OPS",legacyDecision)?.status,"dispatched",JSON.stringify(first));
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,1);

  state.teamSeatDirectory[0].hostDeviceId="win-dev-5";
  state.teamSeatDirectory[0].hostDeviceName="Lenovo五店机";
  const lenovoEnv=clonedApprovalEnvelope(lenovoDecision,(env)=>{
    env.loop.subtasks[0].opsProfile=profile("抖音来客",{deviceId:"Lenovo",deviceAlias:"Lenovo五店机"});
  });
  addUserEnvelope(state,"m-approve-lenovo",lenovoEnv,SWITCH+60000);
  clock.now=SWITCH+60000;
  const second=await host.ingestSnapshot(state);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,1,JSON.stringify(second));
  const dupTask=host.loop.snapshot().decisions.find(d=>d.decisionId===lenovoDecision)?.subtasks[0];
  assert.equal(dupTask?.status,"needs_human");
  assert.match(dupTask?.approval?.reason??"",/重复接单|同一店|业务日|切换/);

  clock.now=SWITCH+700000;
  const rescanned=await host.ingestSnapshot(state);
  assert.deepEqual(rescanned.errors,[]);
  assert.equal(host.loop.snapshot().decisions.find(d=>d.decisionId===lenovoDecision)?.subtasks[0]?.status,"dispatch_blocked",`${JSON.stringify(rescanned)} last=${host.loop.snapshot().decisions.find(d=>d.decisionId===lenovoDecision)?.subtasks[0]?.dispatch?.lastError}`);
  assert.match(host.loop.snapshot().decisions.find(d=>d.decisionId===lenovoDecision)?.subtasks[0]?.dispatch?.lastError??"",/过期|有效期/);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,1,"过期旧挑战不得外发");
  const renewed=await host.ingestSnapshot(state);
  assert.deepEqual(renewed.errors,[]);
  assert.equal(host.loop.snapshot().decisions.find(d=>d.decisionId===lenovoDecision)?.subtasks[0]?.status,"dispatched",`${JSON.stringify(renewed)} last=${host.loop.snapshot().decisions.find(d=>d.decisionId===lenovoDecision)?.subtasks[0]?.dispatch?.lastError}`);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,2);
});

test("H02 PARTYKING 共享登录 S5/S6 必须串行：第二店先阻断，首店03通过后同 decision 可补派",async()=>{
  const state=makeSnapshot();
  state.approvalGrants=[
    grant({id:"grant-s5",subtaskId:"ST-S5",storeId:"S5",workOrderId:"wo-ops-1"}),
    grant({id:"grant-s6",subtaskId:"ST-S6",storeId:"S6",workOrderId:"wo-ops-2"}),
  ];
  const env=approvalEnvelope();
  delete env.loop.scope.storeId;
  delete env.loop.scope.store;
  delete env.loop.scope.entity;
  env.loop.subtasks=[
    {subtaskId:"ST-S5",seat:"02",action:"读取并核验当前店本地经营原件",tool:"desktop_ui_tree",resource:"current-store-local-original",deliverable:"脱敏经营指标与原件哈希",opsProfile:partyProfile("S5")},
    {subtaskId:"ST-S6",seat:"02",action:"读取并核验当前店本地经营原件",tool:"desktop_ui_tree",resource:"current-store-local-original",deliverable:"脱敏经营指标与原件哈希",opsProfile:partyProfile("S6")},
  ];
  addUserEnvelope(state,ROOT_ID,env,BASE);
  const {host,calls,clock}=makeHost(state);
  const first=await host.ingestSnapshot(state);
  assert.deepEqual(first.errors,[]);
  assert.equal(opsTask(host,"ST-S5")?.status,"dispatched",JSON.stringify(first));
  assert.equal(opsTask(host,"ST-S6")?.status,"needs_human");
  assert.match(opsTask(host,"ST-S6")?.approval?.reason??"",/共享登录|串行/);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,1);

  const reviewed=await completeThroughReview(state,host,{subtaskId:"ST-S5",idPrefix:"s5-",clock});
  assert.deepEqual(reviewed.errors,[]);
  assert.equal(opsTask(host,"ST-S5")?.status,"reviewed");
  if(opsTask(host,"ST-S6")?.status!=="dispatched"){
    const retry=await host.loop.retrySubtask(DECISION,"ST-S6");
    assert.equal(retry.status,"accepted",JSON.stringify(retry));
  }
  assert.equal(opsTask(host,"ST-S6")?.status,"dispatched");
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,2);
});

test("H02 直播优先任务在途时经营采集不得抢占机器",async()=>{
  const state=makeSnapshot();
  state.workOrders.push({
    id:"wo-live-1",dedupeKey:"live-1",title:"抖音直播护航",content:"直播进行中和直播后复盘优先",sourceKind:"group",groupId:GROUP,
    account:SEAT02,status:"in_progress",workflowMode:"live-special",rootMsgId:"live-root",decisionId:"",ruleVersion:"",storeId:"S1",platform:"抖音来客",
    lastError:null,position:"ops-live",createdAtMs:BASE-1000,updatedAtMs:BASE-1000,
  });
  state.approvalGrants[0].workOrderId="wo-ops-2";
  addInitialApproval(state);
  const {host,calls}=makeHost(state);
  const result=await host.ingestSnapshot(state);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,0,JSON.stringify(result));
  assert.equal(opsTask(host)?.status,"needs_human");
  assert.match(opsTask(host)?.approval?.reason??"",/直播|抢占|优先/);
});

test("H02 已03通过的同店同平台同业务日不得借机器切换重复接单；必须显式撤销或修订原任务",async()=>{
  const state=makeSnapshot();
  state.approvalGrants[0].validFromMs=SWITCH-7200000;
  state.approvalGrants[0].expiresAtMs=BASE+7200000;
  state.teamSeatDirectory[0].hostDeviceId="084";
  state.teamSeatDirectory[0].hostDeviceName="原机084";
  const legacyDecision="D-H02-LEGACY-DONE";
  const lenovoDecision="D-H02-LENOVO-DUP-DONE";
  addDecisionRecord(state,legacyDecision);
  addDecisionRecord(state,lenovoDecision);
  state.approvalGrants[0].decisionId=legacyDecision;
  state.approvalGrants[0].workEpoch="m-approve-legacy-done";
  state.approvalGrants.push({...grant({id:"grant-lenovo-after-done",decisionId:lenovoDecision,workOrderId:"wo-ops-2",workEpoch:"m-approve-lenovo-after-done",validFromMs:SWITCH-7200000,expiresAtMs:BASE+7200000})});

  const legacyEnv=clonedApprovalEnvelope(legacyDecision,(env)=>{
    env.loop.subtasks[0].opsProfile=profile("抖音来客",{deviceId:"084",deviceAlias:"原机084"});
  });
  addUserEnvelope(state,"m-approve-legacy-done",legacyEnv,SWITCH-300000);
  const {host,calls,clock}=makeHost(state);
  clock.now=SWITCH-300000;
  const first=await host.ingestSnapshot(state);
  assert.deepEqual(first.errors,[]);
  const legacyTask=opsTask(host,"ST-OPS",legacyDecision);
  assert.equal(legacyTask?.status,"dispatched",JSON.stringify(first));
  const spec=legacyTask.opsExecution;
  const op=proof(spec,{artifactCapturedAtMs:spec.issuedAtMs+1});
  const ref=p.ops.expectedOpsArtifactRef(op.artifactHash);
  const ev=(action,fields,atMs)=>{
    const env=eventEnvelope(action,{subtaskId:"ST-OPS",...fields},atMs);
    env.loop.decisionId=legacyDecision;
    return env;
  };
  addSeatEnvelope(state,"m-legacy-done-claim",ev("claim",{actorSeat:"02",evidenceRef:"legacy-done-claim",ops:op},SWITCH-240000),SEAT02,SWITCH-240000);
  addSeatEnvelope(state,"m-legacy-done-deliver",ev("deliver",{actorSeat:"02",evidenceRef:"legacy-done-deliver",artifactRef:ref,receiptText:"02门店回执 V1\n任务号：legacy-done\n检查时间：2026-12-22T18:56+08:00",ops:op},SWITCH-230000),SEAT02,SWITCH-230000);
  addUserEnvelope(state,"m-legacy-done-readback",ev("readback",{actorSeat:"system",evidenceRef:"legacy-done-readback",artifactRef:ref,readbackText:"原件引用一致",ops:op},SWITCH-220000),SWITCH-220000);
  clock.now=SWITCH-220000;
  const executed=await host.ingestSnapshot(state);
  assert.deepEqual(executed.errors,[]);
  assert.equal(opsTask(host,"ST-OPS",legacyDecision)?.status,"readback",JSON.stringify(executed));

  state.teamSeatDirectory[0].hostDeviceId="win-dev-5";
  state.teamSeatDirectory[0].hostDeviceName="Lenovo五店机";
  clock.now=SWITCH+60000;
  addSeatEnvelope(state,"m-legacy-done-review",ev("review",{actorSeat:"03",reviewerSeat:"03",evidenceRef:"legacy-done-review-independent",verdict:"pass",note:"03切换后复核",ops:{...op,independentReadback:true}},SWITCH+50000),SEAT03,SWITCH+50000);
  const reviewed=await host.ingestSnapshot(state);
  assert.deepEqual(reviewed.errors,[]);
  assert.equal(opsTask(host,"ST-OPS",legacyDecision)?.status,"reviewed",JSON.stringify(reviewed));

  const lenovoEnv=clonedApprovalEnvelope(lenovoDecision,(env)=>{
    env.loop.subtasks[0].opsProfile=profile("抖音来客",{deviceId:"Lenovo",deviceAlias:"Lenovo五店机"});
  });
  addUserEnvelope(state,"m-approve-lenovo-after-done",lenovoEnv,SWITCH+60000);
  const dup=await host.ingestSnapshot(state);
  const dupTask=host.loop.snapshot().decisions.find(d=>d.decisionId===lenovoDecision)?.subtasks[0];
  assert.equal(dupTask?.status,"needs_human",JSON.stringify(dup));
  assert.match(dupTask?.approval?.reason??"",/重复接单|同一店|业务日|已完成|03/);
  assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,1,"已03通过的逻辑格不得再次派单");
});

test("H02 直播优先识别沿用既有采集事实源：live/realtime/实时窗口也算在途直播优先",async()=>{
  for(const workflowMode of ["live","realtime","实时"]){
    const state=makeSnapshot();
    state.workOrders.push({
      id:`wo-live-${workflowMode}`,dedupeKey:`live-${workflowMode}`,title:"窗口采集",content:"非日报窗口优先",sourceKind:"group",groupId:GROUP,
      account:SEAT02,status:"in_progress",workflowMode,rootMsgId:"live-root",decisionId:"",ruleVersion:"",storeId:"S1",platform:"抖音来客",
      lastError:null,position:"ops-live",createdAtMs:BASE-1000,updatedAtMs:BASE-1000,
    });
    state.approvalGrants[0].workOrderId="wo-ops-2";
    addInitialApproval(state);
    const {host,calls}=makeHost(state);
    const result=await host.ingestSnapshot(state);
    assert.equal(calls.filter(c=>c.cmd==="send_group_message").length,0,`${workflowMode}:${JSON.stringify(result)}`);
    assert.match(opsTask(host)?.approval?.reason??"",/直播|抢占|优先/);
  }
});

test("H02 重启后跨切换重扫：切换前084合法执行证据不得因席位当前在Lenovo而被误杀",async()=>{
  const state=makeSnapshot();
  state.approvalGrants[0].validFromMs=SWITCH-7200000;
  state.approvalGrants[0].expiresAtMs=BASE+7200000;
  state.teamSeatDirectory[0].hostDeviceId="084";
  state.teamSeatDirectory[0].hostDeviceName="原机084";
  const legacyDecision="D-H02-LEGACY-RESTART";
  addDecisionRecord(state,legacyDecision);
  state.approvalGrants[0].decisionId=legacyDecision;
  state.approvalGrants[0].workEpoch="m-approve-legacy-restart";
  const legacyEnv=clonedApprovalEnvelope(legacyDecision,(env)=>{
    env.loop.subtasks[0].opsProfile=profile("抖音来客",{deviceId:"084",deviceAlias:"原机084"});
  });
  addUserEnvelope(state,"m-approve-legacy-restart",legacyEnv,SWITCH-300000);
  const firstHarness=makeHost(state);
  firstHarness.clock.now=SWITCH-300000;
  const first=await firstHarness.host.ingestSnapshot(state);
  assert.deepEqual(first.errors,[]);
  const spec=opsTask(firstHarness.host,"ST-OPS",legacyDecision)?.opsExecution;
  assert.ok(spec);
  const op=proof(spec,{artifactCapturedAtMs:spec.issuedAtMs+1});
  const ref=p.ops.expectedOpsArtifactRef(op.artifactHash);
  const ev=(action,fields,atMs)=>{
    const env=eventEnvelope(action,{subtaskId:"ST-OPS",...fields},atMs);
    env.loop.decisionId=legacyDecision;
    return env;
  };
  addSeatEnvelope(state,"m-legacy-restart-claim",ev("claim",{actorSeat:"02",evidenceRef:"legacy-restart-claim",ops:op},SWITCH-240000),SEAT02,SWITCH-240000);
  addSeatEnvelope(state,"m-legacy-restart-deliver",ev("deliver",{actorSeat:"02",evidenceRef:"legacy-restart-deliver",artifactRef:ref,receiptText:"02门店回执 V1\n任务号：legacy-restart\n检查时间：2026-12-22T18:56+08:00",ops:op},SWITCH-230000),SEAT02,SWITCH-230000);
  addUserEnvelope(state,"m-legacy-restart-readback",ev("readback",{actorSeat:"system",evidenceRef:"legacy-restart-readback",artifactRef:ref,readbackText:"原件引用一致",ops:op},SWITCH-220000),SWITCH-220000);
  firstHarness.clock.now=SWITCH-220000;
  const executed=await firstHarness.host.ingestSnapshot(state);
  assert.deepEqual(executed.errors,[]);
  assert.equal(opsTask(firstHarness.host,"ST-OPS",legacyDecision)?.status,"readback");

  state.teamSeatDirectory[0].hostDeviceId="win-dev-5";
  state.teamSeatDirectory[0].hostDeviceName="Lenovo五店机";
  addSeatEnvelope(state,"m-legacy-restart-review",ev("review",{actorSeat:"03",reviewerSeat:"03",evidenceRef:"legacy-restart-review-independent",verdict:"pass",note:"03切换后复核",ops:{...op,independentReadback:true}},SWITCH+50000),SEAT03,SWITCH+50000);
  const restarted=makeHost(state,{clearStorage:false});
  restarted.clock.now=SWITCH+60000;
  const replay=await restarted.host.ingestSnapshot(state);
  assert.deepEqual(replay.errors,[]);
  assert.equal(opsTask(restarted.host,"ST-OPS",legacyDecision)?.status,"reviewed",JSON.stringify(replay));
});
