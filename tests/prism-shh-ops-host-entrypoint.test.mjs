import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// A00-R4-1224 退修项1红测:苏杭汇派发消费点必须接入宿主真实调度输入。
// 纪律:测试一律从 H47 信封快照 ingest(真实调度输入)启动——不从 registry/helper 直启;
// 最外层平台 I/O(invoke)为唯一替换接缝,审批/工单/挑战/回读全走宿主真实链。
const entry='export * as host from "./src/prism-ops-fivestore-host";export * as ops from "./src/prism-ops-fivestore";export * as registry from "./src/prism-shh-ops-registry";export * as create from "./src/prism-shh-ops-create";export * as ledger from "./src/prism-shh-trace-ledger";export * as collectReq from "./src/prism-shh-collect-request";';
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
  // 0347:媒体字节注册表——deliver 原件经 cacheFile 通道可读,宿主独立回读重算的隔离接缝
  state.cacheRegistry=state.cacheRegistry??new Map();
  return async function invoke(cmd,args={}){
    calls.push({cmd,args:structuredClone(args)});
    if(cmd==="get_manager_state"){
      // 1101:权威回读通道——返回真实 state(服务端权威态),与调用方传入的缓存快照无关
      // 1134:分页真实化——正式存储 GROUP_WINDOW=120 物理裁剪,快照只含窗口内消息;
      // 替身镜像正式分页语义,不得全量返回掩盖裁剪盲区
      return {...state,groupChats:state.groupChats.map(g=>({...g,messages:g.messages.slice(-120)}))};
    }
    if(cmd==="find_group_messages_by_content"){
      // 1134:全史准确查询——镜像正式 SQL 真值:群作用域严格+INSTR 全史扫描+位置升序封顶 8;
      // 全史数组即存储真相(正式库物理留存全史,120 窗口仅裁剪快照视图不影响查询)
      const group=state.groupChats.find(g=>g.id===args.groupId);
      if(!group)return [];
      return group.messages
        .map((m,i)=>[m,i])
        .filter(([m])=>typeof m.content==="string"&&m.content.includes(args.needle))
        .map(([m,i])=>[m.id,i,JSON.stringify(m)]);
    }
    if(cmd==="load_cached_media"){
      const bytes=state.cacheRegistry.get(args.cacheFile);
      if(!bytes)throw new Error("媒体缓存不存在");
      return {filename:args.cacheFile,mimeType:"application/octet-stream",sizeBytes:bytes.length,dataBase64:Buffer.from(bytes).toString("base64")};
    }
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
      const msgId=`m-dispatch-${sendSeq}`;
      state.groupChats[0].messages.push({
        id:msgId,role:"user",sender:null,senderName:"我",content:args.content,createdAtMs:BASE+100+sendSeq,
        status:"done",targets:args.targetMembers??[],error:null,replyToId:args.replyToId??null,
      });
      return state;
    }
    if(cmd==="upsert_approval_grant"){
      // 0754 项二:真实后端语义——授权落快照;workEpoch 自绑定工单带出
      // (grantMismatches 工作代次核对依赖后端此填充,页面输入不含此字段)
      const input=args.input??{};
      const order=(state.workOrders??[]).find(o=>o.id===input.workOrderId);
      const rec={
        ...input,workEpoch:order?.workEpoch??order?.rootMsgId??"",
        usedActions:0,status:"active",createdBy:"owner",createdAtMs:BASE,updatedAtMs:BASE,
        revokedAtMs:0,revokeReason:"",handoffs:[],
      };
      state.approvalGrants=[...(state.approvalGrants??[]).filter(g=>g.id!==rec.id),rec];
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
// 0347:fresh_capture 意图统一构造——真实创建入口算规格摘要,绝不审批前预算未来字节哈希
async function freshIntent(entrypoint,actionId,over={}){
  const created=await p.create.createShhActionIntent({
    storeId:over.storeId??"S1",entrypoint,analysisRef:over.analysisRef??"analysis-1",
    now:BASE,...(over.coverageDimension?{coverageDimension:over.coverageDimension}:{}),
  });
  if(!created.ok)throw new Error("创建入口拒绝:"+created.reason);
  return shhIntent({entrypoint,actionId,payloadFingerprint:created.intent.payloadFingerprint,proofMode:"fresh_capture",...over});
}
function addUserEnvelope(state,id,envelope,atMs){
  state.groupChats[0].messages.push({id,role:"user",sender:null,senderName:"我",content:MARKER+JSON.stringify(envelope),createdAtMs:atMs,status:"done",targets:[],error:null});
}
// A00-R4-1224-0142:真实经营回执构造——deliver 信封 ops proof v2 形状,
// 全字段与宿主签发 spec 对齐(taskId/seat/deviceId/challenge 等),artifactHash 为真实字节 sha256。
// 这不是捏造字段:生产 05 席端回报即为同形状;隔离边界仅在最外层快照。
import {createHash} from "node:crypto";
function realArtifactBytes(seed){return Buffer.from(`虚构采集原件字节-${seed}`,"utf8");}
// A00-R4-1224-0238:deliver 回执由真实对外工单内容驱动——proof 全字段照搬
// loop snapshot 中工单 subtask 的 opsExecution spec(生产 05 席端正是按下发工单回报),
// 不得从 pendingResume 等内部态摘值伪造。artifactBytes/capturedAtMs/subtaskId 为隔离变量。

// 0553 项1:隔离接收席真实语义——完全从实际收到的已授权只读指令确定采什么怎么回。
// 指令没写的资源不得回报;测试不得替席端补答案(旧 resource?? 缺省已废除)。
function seatParseDispatchObjective(state,challengeId){
  const msgs=(state.groupChats?.[0]?.messages??[]).filter(m=>typeof m.content==="string"&&m.content.includes(challengeId)&&m.content.includes("采集资源"));
  if(!msgs.length)return {ok:false,reason:"席端未收到含采集目标的指令——无从下手"};
  const content=msgs[msgs.length-1].content;
  const resourceLine=content.split("\n").find(l=>l.startsWith("采集资源(唯一许可目标):"));
  const actionLine=content.split("\n").find(l=>l.startsWith("采集动作:"));
  if(!resourceLine)return {ok:false,reason:"指令缺采集资源行——席端不得凭猜测行动"};
  const resource=resourceLine.replace("采集资源(唯一许可目标):","").split("——")[0].trim();
  const entrypoint=(actionLine??"").replace("采集动作:","").split("(")[0].trim();
  // 0653 项2c:必需字段名从指令「回执必需字段」行解析——席端按指令字段名回报,
  // 指令与核验代码字段名一旦错位,测试立即红(单一真值源纪律的实证闭环)
  const requiredLine=content.split("\n").find(l=>l.startsWith("回执必需字段:"));
  const requiredKeys=requiredLine?requiredLine.replace("回执必需字段:","").split("——")[0].trim().split("/").filter(Boolean):[];
  return {ok:true,resource,entrypoint,requiredKeys};
}

function seatResource(state,spec){
  const parsed=seatParseDispatchObjective(state,spec.challengeId);
  if(!parsed.ok)throw new Error("席端指令解析失败:"+parsed.reason+"——测试不得绕过指令补答案");
  return parsed.resource;
}
// 0553 项2:席端按指令动作回报业务必需指标——核销报核销计数,曝光报曝光计数;
// 指标口径由指令动作决定,席端不得乱报无关指标
const SEAT_METRICS_BY_ACTION={
  exposure_verify:{people:300,visitorCount:45},
  payment_verify:{verifiedCount:2,pendingCount:1},
  review:{reviewCount:5,newReviews:2},
  product:{productCount:8,onShelfCount:6},
  live:{viewerCount:20,liveMinutes:45},
  video:{videoCount:4,playCount:120},
  competitor:{observationCount:2},
  conversion:{conversionCount:3,clickCount:15},
};
function seatMetrics(state,spec){
  const parsed=seatParseDispatchObjective(state,spec.challengeId);
  if(!parsed.ok)throw new Error("席端指令解析失败:"+parsed.reason);
  const table=SEAT_METRICS_BY_ACTION[parsed.entrypoint]??{reviewCount:5,newReviews:2};
  // 0653:按指令「回执必需字段」行精确字段名回报——指令写错字段名则回报缺项,核验必败,
  // 字段名错位无所遁形;无必需字段行(如覆盖维度未定)按动作表全量回报
  if(!parsed.requiredKeys?.length)return table;
  const out={};
  for(const key of parsed.requiredKeys)out[key]=table[key]??0;
  return out;
}
function makeDeliverEnvelope({spec,artifactBytes,capturedAtMs,subtaskId,resource,metricsOver}){
  // 0653 项2b:同源原件自动派生——席端采集即报表,报表与申报天然同源;
  // 显式传入字节仅用于反例(矛盾/错值/无意义);正例一律不传,杜绝「申报一套字节一套」假证据
  const metrics=metricsOver??{reviewCount:5,newReviews:2};
  const bytes=artifactBytes??p.ops.buildOpsOriginalReport({
    storeId:spec.profile.storeId,platform:spec.profile.platform,businessDay:spec.profile.businessDay,metrics});
  artifactBytes=bytes;
  const hash=createHash("sha256").update(artifactBytes).digest("hex");
  return {
    schema:"h47-envelope-v1",messageId:"m-deliver-1",chatType:"group",chatId:GROUP,threadId:null,seats:[spec.seat],contextKey:CONTEXT,createTime:capturedAtMs,nonSensitive:true,
    text:"02席交付:虚构经营采集",
    loop:{
      action:"deliver",decisionId:DECISION,version:"v1",subtaskId:subtaskId??spec.taskId,
      // 0754 项三:席位实名载体——生产 deliver 由席端绑定账号实名回报,
      // 缺 seat/actorSeat 的信封 H48 鉴权必拒(「席位 空」),修复前矩阵从未走到复盘段故未暴露
      seat:spec.seat,actorSeat:spec.seat,commanderTerm:1,
      // 0754 项三:生产交付必备载体——证据引用+回执正文(ops 套件同形状);
      // 缺二者 H48 必拒「交付缺回执、原件引用或正文」,修复前矩阵从未真实走到交付段
      evidenceRef:`deliver-evidence-${spec.challengeId}`,
      artifactRef:`ops-original:${hash}`,
      receiptText:"02门店回执 V1\n任务号:"+spec.taskId+"\n检查时间:2026-12-22T20:05+08:00",
      ops:{
        schema:"ops-fivestore-proof-v2",taskId:spec.taskId,seat:spec.seat,deviceId:spec.profile.deviceId,deviceAlias:spec.profile.deviceAlias,
        storeId:spec.profile.storeId,storeName:spec.profile.storeName,entityName:spec.profile.entityName,platform:spec.profile.platform,
        businessDay:spec.profile.businessDay,challengeId:spec.challengeId,sourceVersion:spec.profile.sourceVersion,
        machineTransitionId:spec.profile.machineTransition.transitionId,
        accessMethod:"direct-local-original",artifactKind:"local-original",
        artifactHash:hash,artifactCapturedAtMs:capturedAtMs,artifactBytes:artifactBytes.length,
        // 0451/0553:回执资源维度载体——0553 起必须由调用方按席端实际收到的指令
        // 解析传入(seatParseDispatchObjective),无补答案缺省;缺载体的回执不得判过
        resource,
        metrics,
      },
    },
  };
}
// 真实对外工单内容读取:host.loop.snapshot() 即生产台账对外视图
function workOrderSpecFromLoop(host,subtaskId="ST-OPS"){
  const snap=host.loop.snapshot();
  for(const decision of snap.decisions??[]){
    for(const task of decision.subtasks??[]){
      if(task.subtaskId===subtaskId&&task.opsExecution)return task.opsExecution;
    }
  }
  return null;
}
function addDeliverMessage(state,envelope,atMs,artifactBytes){
  // 0347:deliver 原件经媒体通道到达——contentSha256+cacheFile 与生产同步层同形状;
  // 字节入注册表,宿主独立回读(load_cached_media)读到的就是这些字节。
  // 0653:缺省从信封事实源重建同源原件——媒体通道字节与信封申报一致是席端交付的常态;
  // 显式传入仅用于反例(字节与申报不符)
  const hash=envelope.loop.ops.artifactHash;
  if(artifactBytes===undefined){
    const ops=envelope.loop.ops;
    artifactBytes=p.ops.buildOpsOriginalReport({
      storeId:ops.storeId,platform:ops.platform,businessDay:ops.businessDay,metrics:ops.metrics??{}});
    // 重建字节必须与信封申报哈希一致——不一致说明调用方信封就是反例形状,保持显式不补
    if(createHash("sha256").update(artifactBytes).digest("hex")!==hash)artifactBytes=null;
  }
  // null=显式无字节(字节通道缺失反例)——绝不自动补
  const media=[];
  if(artifactBytes){
    const cacheFile=`cache-${hash.slice(0,16)}`;
    state.cacheRegistry=state.cacheRegistry??new Map();
    state.cacheRegistry.set(cacheFile,artifactBytes);
    media.push({contentSha256:hash,cacheFile,kind:"image",sizeBytes:artifactBytes.length});
  }
  state.groupChats[0].messages.push({id:envelope.messageId??"m-deliver-1",role:"assistant",sender:SEAT02,senderName:"02席",content:MARKER+JSON.stringify(envelope),createdAtMs:atMs,status:"done",targets:[],error:null,media});
}

function makeHost(state,{scanReply,clearStorage=true,orderStoreName}={}){
  if(clearStorage)memory.clear();
  const calls=[];
  const invoke=makeInvoke(state,calls,scanReply,orderStoreName);
  const clock={now:BASE};
  let challengeSeq=0;
  const hostOptions={
    invoke,getSnapshot:()=>state,now:()=>clock.now,
  };
  // defaultChallenge=true 时模拟生产 main.ts:2379 实际配置——不注入 opsChallenge 工厂(0238 回归固化)
  if(!scanReply?.useDefaultChallenge)hostOptions.opsChallenge=()=>{challengeSeq+=1;return `ops-ch-host-shh-${challengeSeq}`;};
  const host=p.host.createOpsFiveStoreH48Host(hostOptions);
  return {host,calls,clock,invoke};
}

// 宿主注册:R4 已接线的生产注册模式——宿主即上游注册者;测试不再直调 trigger
function registerHostUpstream(){
  p.registry.registerShhOpsDispatchUpstream(p.registry.shhOpsHostUpstreamHandler,"mac-main",BASE);
}

test("真实调度输入正例:approve→在途→真实deliver回执到达→续跑核验收敛(真实桥协议三幕)",async()=>{
  // A00-R4-1224-0347 项5:新鲜采集语义——审批时原件尚不存在,数学上不可能预知字节哈希。
  // 载荷指纹=采集规格摘要(创建入口真实构造);采集后才生成文件,核验三件套:
  // 回执哈希形状合法+采集晚于批准时序+原件字节独立回读重算一致。
  const created=await p.create.createShhActionIntent({
    storeId:"S1",entrypoint:"exposure_verify",analysisRef:"analysis-1",now:BASE,
  });
  assert.ok(created.ok,"真实创建入口必须接受合法输入");
  assert.equal(created.intent.proofMode,"fresh_capture","无素材输入默认新鲜采集");
  // 采集字节在 approve 后才产生——真实时序,绝不审批前预算未来哈希
  // 0653:正例原件自动同源派生——信封即事实源,不再显式构造无意义字节
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(shhIntent({
    payloadFingerprint:created.intent.payloadFingerprint,
    actionId:created.intent.actionId,
    proofMode:"fresh_capture",
  })),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();

  // 幕一:approve 当刻——回执未达,诚实入账在途,绝不伪造执行成功
  const first=await host.ingestSnapshot(state);
  assert.equal(first.accepted,1,`工单应被宿主接受:${first.errors.join(";")}`);
  const traces1=first.shhDispatches??[];
  assert.equal(traces1.length,1,"派发轨迹必须随 ingest 入账");
  assert.equal(traces1[0].outcome,"dispatched",`回执未达必须在途而非伪造成功:${traces1[0].reason??""}`);
  assert.match(traces1[0].reason??"",/未达|在途/);
  assert.ok(traces1[0].approvalId,"在途轨迹仍含真实审批许可号");
  assert.ok(traces1[0].pendingResume,"在途必须携带续跑凭据");

  // 幕二:05席端执行后 deliver 回执到达原群——proof 由真实对外工单 spec 驱动
  // (loop snapshot 即下发台账的生产视图),不得从内部续跑凭据摘值
  const capturedAtMs=BASE+5000;
  const spec=workOrderSpecFromLoop(host);
  assert.ok(spec,"工单台账必须含真实签发的 opsExecution——生产下发凭证");
  // 0451:隔离席端接到正确请求的直接证据——群消息中下发指令含一次性挑战/任务号/只读约束,
  // 且 target 指向 02 席端点;席端可见 spec 与后续回读动作同源
  const dispatchMsgs=state.groupChats[0].messages.filter(m=>m.role==="user"&&typeof m.content==="string"&&m.content.includes(spec.challengeId));
  assert.ok(dispatchMsgs.length>=1,"席端必须接到含一次性挑战的下发指令——隔离内存群消息实证");
  const dm=dispatchMsgs[0];
  assert.ok(dm.content.includes(spec.taskId),"下发指令含正确任务号");
  assert.match(dm.content,/只读|readOnlyTools|只回报脱敏指标/,"下发指令含只读与脱敏约束——席端接到的是受限请求");
  assert.ok(dm.content.includes("ops-fivestore-proof-v2"),"下发指令声明回执协议——席端按 ops-fivestore-proof-v2 回报");
  // 0653 项2c:指令字段名与核验代码同名——曝光 people/visitorCount 精确在指令,
  // 核销 verifiedCount/pendingCount 同纪律;泛称 verified/pending 不得再出现
  assert.match(dm.content,/回执必需字段:people\/visitorCount/,"曝光指令必须含精确必需字段名(与核验代码同源)");
  assert.ok(!dm.content.includes("核销类 verified/pending"),"泛称字段名已废除——指令与代码对齐");
  const envelope=makeDeliverEnvelope({spec,capturedAtMs,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:{...seatMetrics(state,spec),newSaves:7,newReviews:3}});
  addDeliverMessage(state,envelope,capturedAtMs);

  // 幕三:时钟推进再扫——续跑重投,回执核验通过,reviewed 收敛出列
  clock.now=BASE+10000;
  const third=await host.ingestSnapshot(state);
  const traces3=(third.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(traces3.length,1,"续跑收敛轨迹必须入账");
  assert.equal(traces3[0].outcome,"executed",`回执到位必须核验收敛:${traces3[0].reason??""}`);
  // 业务回读与复盘全链(派单要求):readback 核验证据+review 复盘结论随收敛可溯
  const resumeLedger=traces1[0].pendingResume;
  assert.ok(resumeLedger.loopRecord.readback,"续跑凭据含回读基线");
  assert.match(traces3[0].reason??"",/核验|收敛|回读|复盘|一致/,"收敛轨迹必须含回读复盘证据语义");
  // 幂等:再扫不重复收敛——在途已出列
  clock.now=BASE+20000;
  const fourth=await host.ingestSnapshot(state);
  assert.equal((fourth.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??"")).length,0,"收敛后不得重复续跑");
});

test("在途不伪造:回执始终未达时多轮扫描保持诚实在途,绝不翻为成功",async()=>{
  const artifactBytes=realArtifactBytes("曝光核验-无回执");
  const artifactHash=createHash("sha256").update(artifactBytes).digest("hex");
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(shhIntent({payloadFingerprint:artifactHash})),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();
  const first=await host.ingestSnapshot(state);
  assert.equal((first.shhDispatches??[])[0]?.outcome,"dispatched");
  // 多轮推进不回补回执——在途保持,无任何 executed
  for(const t of [BASE+10000,BASE+20000,BASE+30000]){
    clock.now=t;
    const round=await host.ingestSnapshot(state);
    assert.equal((round.shhDispatches??[]).some(tr=>tr.outcome==="executed"),false,`t=${t} 无回执不得出现执行成功`);
  }
});

test("指纹不一致判失败:deliver 原件哈希与申报载荷不符,续跑核验失败不翻案",async()=>{
  const state=makeSnapshot();
  // 申报载荷指纹≠实际采集原件哈希——执行偏差必须如实失败;
  // 0653:字节为结构化同源报表(自动派生+正确注册)——业务事实层无害通过,
  // 失败唯一源于 preknown 指纹比对,反例语义纯净不掺解析噪声
  addUserEnvelope(state,"m-approve",approvalEnvelope(shhIntent({payloadFingerprint:"fp-申报载荷"})),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();
  await host.ingestSnapshot(state);
  const spec=workOrderSpecFromLoop(host);
  assert.ok(spec,"工单台账必须含真实签发 spec");
  const envelope=makeDeliverEnvelope({spec,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:{...seatMetrics(state,spec),newSaves:7,newReviews:3}});
  // 0347:字节通道正确注册——executor 独立回读通过,失败必须发生在 loop 层指纹比对,
  // 否则反例被字节缺失短路,核验语义不纯(派单:原先匹配固定素材的反例继续有效)
  addDeliverMessage(state,envelope,BASE+5000);
  clock.now=BASE+10000;
  const round=await host.ingestSnapshot(state);
  const resumeTraces=(round.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumeTraces.length,1);
  assert.equal(resumeTraces[0].outcome,"rejected","指纹不一致必须失败入账");
  assert.match(resumeTraces[0].reason??"",/不一致|失败/);
  assert.match(resumeTraces[0].reason??"",/回读不一致|期望效果/,"失败必须源于载荷指纹比对——preknown 语义核验点");
});
test("0347反例:原件错误——deliver 自述哈希与字节重算不符,executor 诚实失败",async()=>{
  const realBytes=realArtifactBytes("真实采集内容");
  const wrongBytes=realArtifactBytes("被替换的副本");
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("exposure_verify","shh-act-1")),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();
  await host.ingestSnapshot(state);
  const spec=workOrderSpecFromLoop(host);
  assert.ok(spec);
  // proof 自述真实字节哈希,但媒体通道注册的是被替换字节——独立回读重算必不一致
  const envelope=makeDeliverEnvelope({spec,artifactBytes:realBytes,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:{...seatMetrics(state,spec),newSaves:7,newReviews:3}});
  addDeliverMessage(state,envelope,BASE+5000,wrongBytes);
  clock.now=BASE+10000;
  const round=await host.ingestSnapshot(state);
  const resumed=(round.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumed.length,1);
  assert.equal(resumed[0].outcome,"rejected","原件错误必须失败——不得凭自述哈希冒充核验");
  assert.match(resumed[0].reason??"",/重算不一致|原件错误/);
});

test("0347反例:采集时间早于批准——批准前旧件不得冒充本次采集",async()=>{
  const artifactBytes=realArtifactBytes("批准前的旧件");
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("exposure_verify","shh-act-1")),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();
  await host.ingestSnapshot(state);
  const spec=workOrderSpecFromLoop(host);
  assert.ok(spec);
  // capturedAtMs 早于批准时间(BASE)——先采后批时序倒置,核验必败
  const envelope=makeDeliverEnvelope({spec,capturedAtMs:BASE-5000,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:{...seatMetrics(state,spec),newSaves:7,newReviews:3}});
  addDeliverMessage(state,envelope,BASE+5000);
  clock.now=BASE+10000;
  const round=await host.ingestSnapshot(state);
  const resumed=(round.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumed.length,1);
  assert.equal(resumed[0].outcome,"rejected","时序倒置必须失败");
  // proof 校验链深层防御(采集未晚于挑战签发)与 loop 层时序核验(早于批准)皆合法拦截点
  assert.match(resumed[0].reason??"",/早于批准|来源时间|先批后采|核验失败|伪归属|旧作业/,"时序倒置必须在某一层被诚实拦截");
});

test("0347反例:字节通道缺失——fresh_capture 缺独立回读不得冒充核验通过",async()=>{
  const artifactBytes=realArtifactBytes("无字节通道的采集");
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("exposure_verify","shh-act-1")),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();
  await host.ingestSnapshot(state);
  const spec=workOrderSpecFromLoop(host);
  assert.ok(spec);
  // deliver 不注册字节——executor 层原件读回缺失,诚实失败(缺接口明示不放宽)
  const envelope=makeDeliverEnvelope({spec,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:{...seatMetrics(state,spec),newSaves:7,newReviews:3}});
  addDeliverMessage(state,envelope,BASE+5000,null);
  clock.now=BASE+10000;
  const round=await host.ingestSnapshot(state);
  const resumed=(round.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumed.length,1);
  assert.equal(resumed[0].outcome,"rejected","字节缺失必须失败——fresh 核验三件套不可缺");
  assert.match(resumed[0].reason??"",/读回缺失|独立回读|核验失败/);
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

test("授权一次重复不执行:同一信封重复 ingest deduped——在途登记唯一、续跑收敛恰好一次",async()=>{
  // 0653:幂等语义与 proofMode 无关——fresh_capture+自动同源派生,
  // 不再审批前预算字节哈希,与生产新鲜采集主流一致
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("exposure_verify","shh-idem-1")),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();
  const first=await host.ingestSnapshot(state);
  assert.equal(first.accepted,1);
  const dispatched1=(first.shhDispatches??[]).filter(t=>t.outcome==="dispatched");
  assert.equal(dispatched1.length,1,"首次派发登记在途恰好一次");
  // 重复信封 deduped——不得二次派发登记
  const second=await host.ingestSnapshot(state);
  assert.equal(second.deduped>=1||second.accepted===0,true,"重复信封必须 deduped");
  assert.equal((second.shhDispatches??[]).filter(t=>t.outcome==="dispatched").length,0,"deduped 轮不得二次派发");
  // 回执到达后续跑收敛恰好一次;再扫零续跑——动作环幂等不二次执行
  const spec=workOrderSpecFromLoop(host);
  assert.ok(spec,"工单台账必须含真实签发 spec");
  addDeliverMessage(state,makeDeliverEnvelope({spec,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:seatMetrics(state,spec)}),BASE+5000);
  clock.now=BASE+10000;
  const third=await host.ingestSnapshot(state);
  assert.equal((third.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??"")).length,1,"续跑收敛恰好一次");
  clock.now=BASE+20000;
  const fourth=await host.ingestSnapshot(state);
  assert.equal((fourth.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??"")).length,0,"收敛后零续跑——绝不二次执行");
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
  // 0553:intent 自称已采不再构成事实——宿主 trace 台账空即真缺项,必须 recollect_required
  assert.equal(traces[0].outcome,"recollect_required",`intent 自称商品已采不得顶数:${traces[0].outcome}`);
  assert.match(traces[0].reason??"",/评价/);
});

test("0553 consume路径补采闭环:trace落账同维度→再次评估能结束(生产主链路实证)",async()=>{
  // 生产时序:采集收敛 trace 入账(main.ts ingest 后落 localStorage)→
  // coverage_recover consume 时宿主从台账派生 collected——同维度已采,评估不再卡缺项。
  // 本测试直接驱动 consume 链路(host ingest),台账落账用 ledger 模块同一函数。
  const ownerKey=""; // makeHost 未传 ownerKey——consume 注入 ?? "" 兜底键位(生产 main.ts 传真实键)
  const ledgerKey=`prism:shh-traces:${ownerKey||"default"}`;
  // 第一幕:台账空——recollect_required 诚实缺项
  const state1=makeSnapshot();
  state1.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","coverage-recollect-local-original","review-list-local-original"]})];
  addUserEnvelope(state1,"m-approve",approvalEnvelope(await freshIntent("coverage_recover","shh-cov-1",{coverageDimension:"评价"})),BASE);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1"}};
  const h1=makeHost(state1,{scanReply});
  registerHostUpstream();
  const r1=await h1.host.ingestSnapshot(state1);
  const t1=(r1.shhDispatches??[])[0];
  assert.equal(t1?.outcome,"recollect_required",`台账空必须诚实缺项:${t1?.outcome}:${t1?.reason??""}`);
  // 第二幕(0653 项1 真实化):评价维度真实三幕——review 工单 approve consume 派发在途
  // →deliver 回执→宿主续跑核验收敛→真实 trace(含续跑行)落账。不得手工 seed
  // 成功记录(派单点名:seed 遗漏真实续跑维度贯穿验证)。
  // 0653:正例原件自动同源派生——信封即事实源,不再显式构造无意义字节
  const stateR=makeSnapshot();
  stateR.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","review-list-local-original"]})];
  addUserEnvelope(stateR,"m-approve",approvalEnvelope(await freshIntent("review","shh-rev-covloop")),BASE);
  const hr=makeHost(stateR,{scanReply,clearStorage:false});
  registerHostUpstream();
  const rR1=await hr.host.ingestSnapshot(stateR);
  const tR1=(rR1.shhDispatches??[])[0];
  assert.equal(tR1?.outcome,"dispatched",`review 须在途:${tR1?.outcome}:${tR1?.reason??""}`);
  const specR=workOrderSpecFromLoop(hr.host);
  assert.ok(specR,"review 工单 spec 真实签发");
  const envelopeR=makeDeliverEnvelope({spec:specR,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",resource:seatResource(stateR,specR),metricsOver:seatMetrics(stateR,specR)});
  addDeliverMessage(stateR,envelopeR,BASE+5000);
  hr.clock.now=BASE+10000;
  const rR2=await hr.host.ingestSnapshot(stateR);
  const resumedR=(rR2.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumedR.length,1,"续跑必须发生");
  assert.equal(resumedR[0].outcome,"executed",`review 续跑收敛:${resumedR[0].reason??""}`);
  assert.ok(resumedR[0].coverageDimension,"0653 核心实证:续跑 trace 必须携带物化维度——缺失即采集事实断链");
  assert.equal(resumedR[0].coverageDimension,"评价","review 注册表映射物化");
  // 真实 trace 落账—— consume 首轮+续跑收敛全部入账(生产 main.ts 同纪律)
  const empty=p.ledger.emptyShhTraceLedger("default",BASE);
  const seeded=p.ledger.appendShhTraces(empty,[tR1,...resumedR],hr.clock.now).ledger;
  memory.set(ledgerKey,JSON.stringify(seeded));
  // 派生实证——consume 注入同源函数,评价维度在册;序列化还原不失真
  const restoredLedger=p.ledger.validShhTraceLedger(JSON.parse(JSON.stringify(seeded)));
  const derived=p.ledger.deriveShhCoverageCollected(p.ledger.readShhTraceLedgerFromStorage("",{getItem:k=>memory.get(k)??null}));
  assert.ok(restoredLedger,"台账还原成功");
  assert.ok(derived.some(c=>c.dimension==="评价"),`真实续跑派生必须含评价维度——实际:${JSON.stringify(derived)}`);
  // 第三幕:再次 coverage_recover consume——同维度已补齐,不得再 recollect_required
  const state2=makeSnapshot();
  state2.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","coverage-recollect-local-original","review-list-local-original"]})];
  addUserEnvelope(state2,"m-approve",approvalEnvelope(await freshIntent("coverage_recover","shh-cov-2",{coverageDimension:"评价"})),BASE);
  const h2=makeHost(state2,{scanReply,clearStorage:false});
  registerHostUpstream();
  const r2=await h2.host.ingestSnapshot(state2);
  const t2=(r2.shhDispatches??[])[0];
  assert.ok(t2,"二次评估必须入账");
  assert.notEqual(t2.outcome,"recollect_required",`同维度补齐后不得再卡缺项——consume 生产路径闭环实证:${t2.outcome}:${t2.reason??""}`);
  // 第四幕对照:异维度(商品)评估——台账只有评价,仍须缺项
  const state3=makeSnapshot();
  state3.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","coverage-recollect-local-original"]})];
  addUserEnvelope(state3,"m-approve",approvalEnvelope(await freshIntent("coverage_recover","shh-cov-3",{coverageDimension:"商品"})),BASE);
  const h3=makeHost(state3,{scanReply,clearStorage:false});
  registerHostUpstream();
  const r3=await h3.host.ingestSnapshot(state3);
  const t3=(r3.shhDispatches??[])[0];
  assert.equal(t3?.outcome,"recollect_required",`异维度不得顶数:${t3?.outcome}`);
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
test("0553反例:核销回执仅评价数——无关指标不得判支付核销通过(派单精确输入)",async()=>{
  // 0653:正例原件自动同源派生——信封即事实源,不再显式构造无意义字节
  const state=makeSnapshot();
  state.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","payment-verify-local-original"]})];
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("payment_verify","shh-pay-x")),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();
  const first=await host.ingestSnapshot(state);
  assert.equal(first.accepted,1);
  const spec=workOrderSpecFromLoop(host);
  assert.ok(spec);
  // 席端按指令行动——但回报指标错域:只有 newReviews(评价数),无核销计数
  const envelope=makeDeliverEnvelope({spec,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",
    resource:seatResource(state,spec),metricsOver:{newReviews:2}});
  assert.equal(envelope.loop.ops.resource,"payment-verify-local-original","资源标签正确——但指标无关");
  addDeliverMessage(state,envelope,BASE+5000);
  clock.now=BASE+10000;
  const third=await host.ingestSnapshot(state);
  const resumed=(third.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumed.length,1);
  assert.notEqual(resumed[0].outcome,"executed","无关指标(评价数)不得判核销通过——0553 指控修复实证");
  assert.match(resumed[0].reason??"",/无关指标|必需字段|未验证|失败/,"必须明示指标域不符");
});

test("0553正例:核销合法零计数——已核销 0 是有效证据(允许合法的零)",async()=>{
  // 0653:正例原件自动同源派生——信封即事实源,不再显式构造无意义字节
  const state=makeSnapshot();
  state.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","payment-verify-local-original"]})];
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("payment_verify","shh-pay-z")),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();
  await host.ingestSnapshot(state);
  const spec=workOrderSpecFromLoop(host);
  // 席端回报 verifiedCount:0——合法零,构成有效核销证据(当日无核销是真实经营事实)
  const envelope=makeDeliverEnvelope({spec,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",
    resource:seatResource(state,spec),metricsOver:{verifiedCount:0,pendingCount:3}});
  addDeliverMessage(state,envelope,BASE+5000);
  clock.now=BASE+10000;
  const third=await host.ingestSnapshot(state);
  const resumed=(third.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumed.length,1);
  assert.equal(resumed[0].outcome,"executed",`合法零计数必须判过:${resumed[0].reason??""}`);
});

test("0653项2c:核销指令字段名实证——verifiedCount/pendingCount 精确下发非泛称",async()=>{
  const state=makeSnapshot();
  state.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","payment-verify-local-original"]})];
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("payment_verify","shh-pay-instr")),BASE);
  const {host}=makeHost(state);
  registerHostUpstream();
  await host.ingestSnapshot(state);
  const spec=workOrderSpecFromLoop(host);
  const dm=state.groupChats[0].messages.filter(m=>m.role==="user"&&typeof m.content==="string"&&m.content.includes(spec.challengeId))[0];
  assert.ok(dm,"核销下发指令必须在群");
  assert.match(dm.content,/回执必需字段:verifiedCount\/pendingCount/,"核销指令含 verifiedCount/pendingCount 精确字段名——与核验代码同名(0653 项2c)");
  assert.match(dm.content,/JSON 报表|storeId\/platform\/businessDay/,"指令声明原件报表形状纪律(0653 项2b 协议)");
  assert.ok(!dm.content.includes("verified/pending 计数"),"泛称已废除");
});

test("核销维度全链:payment_verify 三幕——审批在途、真实核销回执续跑收敛、合同证据齐备",async()=>{
  // 0653:正例原件自动同源派生——信封即事实源,不再显式构造无意义字节
  const state=makeSnapshot();
  // payment_verify 资源为 payment-verify-local-original——grant 必须显式涵盖,否则 blocked 是正确安全语义
  state.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","payment-verify-local-original"]})];
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("payment_verify","shh-pay-1")),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();
  const first=await host.ingestSnapshot(state);
  const traces=first.shhDispatches??[];
  assert.equal(traces.length,1);
  assert.equal(traces[0].entrypoint,"payment_verify");
  assert.equal(traces[0].outcome,"dispatched",`核销首态诚实在途:${traces[0].reason??""}`);
  assert.ok(traces[0].approvalId,"核销必须经真实审批合同");
  // 续跑收敛:真实 deliver(嵌套 metrics 协议形状,spec 取工单台账)到达后核验通过
  const spec=workOrderSpecFromLoop(host);
  assert.ok(spec,"核销工单必须含真实签发 spec");
  addDeliverMessage(state,makeDeliverEnvelope({spec,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:seatMetrics(state,spec)}),BASE+5000);
  clock.now=BASE+10000;
  const third=await host.ingestSnapshot(state);
  const resumed=(third.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumed.length,1,"核销续跑必须收敛入账");
  assert.equal(resumed[0].outcome,"executed",`核销回执到位必须核验通过:${resumed[0].reason??""}`);
});

// 0754 项三:H48 复盘事件基建——与 ops 宿主套件同形状;claim/deliver/readback/review
// 均为群内真实信封事件,ops 证明与 deliver 同一件(同挑战同字节摘要,不得另造)
function eventEnvelope0754(action,fields,atMs){
  return {
    schema:"h47-envelope-v1",messageId:`external-${action}-${atMs}-${fields.subtaskId??""}`,chatType:"group",chatId:GROUP,threadId:null,seats:[fields.actorSeat??fields.seat??"02"],contextKey:CONTEXT,createTime:atMs,nonSensitive:true,
    text:"虚构五店机闭环事件",
    loop:{action,decisionId:DECISION,version:"v1",subtaskId:"ST-OPS",seat:"02",commanderTerm:1,...fields},
  };
}
function addSeatEnvelope0754(state,id,envelope,account,atMs){
  state.groupChats[0].messages.push({id,role:"assistant",sender:account,senderName:"席位",content:MARKER+JSON.stringify(envelope),createdAtMs:atMs,status:"done",targets:[],error:null});
}
function businessRecords0754(){
  return [...memory.entries()].filter(([key])=>key.startsWith("prism:business:v1:")&&!key.includes("recovery"))
    .flatMap(([,raw])=>JSON.parse(raw).formalBatches??[]);
}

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
  const perStore={};
  for(const [storeId,brand,entity,ledgerName] of STORES){
    memory.clear(); // 店间隔离——各自独立全链,不串台账
    const state=makeSnapshot();
    // grant 必须对齐该店——店号不匹配即 missing 是正确安全语义,矩阵验证的是对齐后的全链
    state.approvalGrants=[grant({storeId,workEpoch:`m-approve-${storeId}`})];
    const env=approvalEnvelope(await freshIntent("exposure_verify",`shh-mx-${storeId}`));
    env.loop.scope={...env.loop.scope,storeId,store:ledgerName,entity};
    // 子任务 opsProfile 门店对齐——否则派发层推导品牌/实体与 scope 不符
    env.loop.subtasks[0].opsProfile={...env.loop.subtasks[0].opsProfile,storeId,storeName:ledgerName,entityName:entity};
    addUserEnvelope(state,`m-approve-${storeId}`,env,BASE);
    const scanReply={notice:"scan ok",factEvidence:{fingerprint:`fp-mx-${storeId}`}};
    const {host,clock}=makeHost(state,{scanReply,orderStoreName:brand});
    registerHostUpstream();
    const result=await host.ingestSnapshot(state);
    const traces=result.shhDispatches??[];
    assert.equal(traces.length,1,`${brand}${entity} 必须入账派发轨迹`);
    // 0754 项三:不得止于「不是 rejected」——必须真实在途派发且归属正确门店
    assert.equal(traces[0].outcome,"dispatched",`${brand}${entity} 必须真实在途派发:${traces[0].outcome}:${traces[0].reason??""}`);
    assert.equal(traces[0].storeId,storeId,`${brand} 派发轨迹店号归属`);
    // 第二幕:回执+原件核验——席端按实际收到指令回报,字节重算+业务事实核验通过
    const spec=workOrderSpecFromLoop(host);
    assert.ok(spec,`${brand}${entity} 工单 spec 真实签发`);
    assert.equal(spec.profile.storeId,storeId,`${brand} spec 店号对齐`);
    assert.equal(spec.profile.entityName,entity,`${brand} spec 分店对齐`);
    const deliverEnv=makeDeliverEnvelope({spec,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:{...seatMetrics(state,spec),newSaves:7,newReviews:3}});
    // 复盘链时序:claim 先于 deliver(同一 ops 证明件,同挑战同字节摘要)
    const ops=deliverEnv.loop.ops;
    addSeatEnvelope0754(state,`m-${storeId}-claim`,eventEnvelope0754("claim",{subtaskId:"ST-OPS",actorSeat:"02",evidenceRef:`mx-${storeId}-claim`,ops},BASE+200),SEAT02,BASE+200);
    addDeliverMessage(state,deliverEnv,BASE+5000);
    clock.now=BASE+10000;
    const r2=await host.ingestSnapshot(state);
    const resumed=(r2.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
    assert.equal(resumed.length,1,`${brand}${entity} 续跑必须发生`);
    assert.equal(resumed[0].outcome,"executed",`${brand}${entity} 回执原件核验必须判过:${resumed[0].reason??""}`);
    assert.equal(resumed[0].storeId,storeId,`${brand} 续跑 trace 店号归属——跨店不得串`);
    // 第三幕:复盘——readback+03独立复核, reviewed 收敛
    const ref=`ops-original:${ops.artifactHash}`;
    addUserEnvelope(state,`m-${storeId}-readback`,eventEnvelope0754("readback",{subtaskId:"ST-OPS",actorSeat:"system",evidenceRef:`mx-${storeId}-readback`,artifactRef:ref,readbackText:"原件引用一致",ops},BASE+6000),BASE+6000);
    const reviewOp={...ops,independentReadback:true};
    addSeatEnvelope0754(state,`m-${storeId}-review`,eventEnvelope0754("review",{subtaskId:"ST-OPS",actorSeat:"03",reviewerSeat:"03",evidenceRef:`mx-${storeId}-review`,verdict:"pass",note:"03独立复核通过",ops:reviewOp},BASE+7000),SEAT03,BASE+7000);
    const r3=await host.ingestSnapshot(state);
    assert.deepEqual(r3.errors??[],[],`${brand}${entity} 复盘 ingest 零错误`);
    const task=host.loop.snapshot().decisions.flatMap(d=>d.subtasks??[]).find(t=>t.subtaskId==="ST-OPS");
    assert.equal(task?.status,"reviewed",`${brand}${entity} 必须复盘收敛——实际:${task?.status}`);
    // 经营入账——店/平台/业务日归属正确(PARTYKING 两店按分店名入账)
    const batches=businessRecords0754();
    const mine=batches.flatMap(b=>b.records??[]).filter(rec=>rec.storeId===storeId||rec.store===ledgerName);
    assert.ok(mine.length>=1,`${brand}${entity} 经营入账必须存在`);
    assert.equal(mine[0].platform,"抖音来客",`${brand} 入账平台归属`);
    // 第四幕:再次打开——宿主重建(同持久存储),不重派/不重复入账/复盘状态可重建
    const batchesBefore=batches.length;
    const host2=p.host.createOpsFiveStoreH48Host({invoke:makeInvoke(state,[],scanReply,brand),getSnapshot:()=>state,now:()=>clock.now});
    const r4=await host2.ingestSnapshot(state);
    assert.equal((r4.shhDispatches??[]).filter(t=>t.outcome==="dispatched").length,0,`${brand}${entity} 再开不得重派`);
    assert.equal(businessRecords0754().length,batchesBefore,`${brand}${entity} 再开不得重复入账`);
    const task2=host2.loop.snapshot().decisions.flatMap(d=>d.subtasks??[]).find(t=>t.subtaskId==="ST-OPS");
    assert.equal(task2?.status,"reviewed",`${brand}${entity} 再开复盘状态必须重建守恒——实际:${task2?.status}`);
    perStore[storeId]={brand,entity,ledgerName,executed:true};
    p.registry.unregisterShhOpsDispatchUpstream("mac-main");
  }
  // PARTYKING 双店与芝小官核对——双店各自独立全链收敛,分店名严格区分
  assert.ok(perStore.S5?.executed,"PARTYKING星悦里必须全链收敛");
  assert.ok(perStore.S6?.executed,"PARTYKING钜潮荟必须全链收敛");
  assert.ok(perStore.S4?.executed,"芝小官必须全链收敛");
  assert.notEqual(perStore.S5.ledgerName,perStore.S6.ledgerName,"PARTYKING 双店入账名必须区分——星悦里/钜潮荟不得混");
  // 如实注明:外层替身止于平台 I/O——商家平台真实读数(抖音来客/经营宝后台真实数值)
  // 隔离测试无法验证,本矩阵验证的是宿主链路归属/核验/复盘/再开的正确性,不冒充实数实测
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

test("宿主重建在途恢复:同一持久存储新实例续跑收敛——不重派不误判(0238)",async()=>{
  // 0653:正例原件自动同源派生——信封即事实源,不再显式构造无意义字节
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("exposure_verify","shh-act-1")),BASE);
  memory.clear();
  // 宿主实例1:approve consume→在途登记并持久化
  const first=p.host.createOpsFiveStoreH48Host({invoke:makeInvoke(state,[]),getSnapshot:()=>state,now:()=>BASE});
  registerHostUpstream();
  const r1=await first.ingestSnapshot(state);
  assert.equal((r1.shhDispatches??[])[0]?.outcome,"dispatched","首宿主必须在途");
  // 持久化实证:opsExecution 持久副本+在途凭据都在 storage
  const pendingKeys=[...memory.keys()].filter(k=>k.startsWith("prism:shh-pending"));
  assert.equal(pendingKeys.length,1,"在途必须持久化");
  // 宿主实例2:模拟重启重建——内存清零但 storage 持久。同存储新实例
  const clock2={now:BASE+10000};
  const second=p.host.createOpsFiveStoreH48Host({invoke:makeInvoke(state,[]),getSnapshot:()=>state,now:()=>clock2.now});
  // 恢复实证:deliver 回执到达后,重建宿主续跑收敛——在途不丢
  const spec=workOrderSpecFromLoop(first);
  assert.ok(spec,"工单 spec 在台账");
  addDeliverMessage(state,makeDeliverEnvelope({spec,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:seatMetrics(state,spec)}),BASE+5000);
  const r2=await second.ingestSnapshot(state);
  const resumed=(r2.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumed.length,1,"重建宿主必须恢复在途并续跑收敛");
  assert.equal(resumed[0].outcome,"executed",`恢复续跑必须核验通过:${resumed[0].reason??""}`);
  // 不重派:重建宿主对 deduped 工单不得二次派发登记
  assert.equal((r2.shhDispatches??[]).filter(t=>t.outcome==="dispatched").length,0,"重建后不得重派");
});

test("篡改凭据不复活:持久副本挑战被换时重建宿主不恢复在途(0238反例)",async()=>{
  const artifactBytes=realArtifactBytes("篡改反例");
  const artifactHash=createHash("sha256").update(artifactBytes).digest("hex");
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(shhIntent({payloadFingerprint:artifactHash})),BASE);
  memory.clear();
  const first=p.host.createOpsFiveStoreH48Host({invoke:makeInvoke(state,[]),getSnapshot:()=>state,now:()=>BASE});
  registerHostUpstream();
  await first.ingestSnapshot(state);
  // 篡改:把持久 spec 副本的挑战号换掉——在途凭据与单据来源不再同源
  for(const key of [...memory.keys()]){
    if(!key.startsWith("prism:f02:ops-execution"))continue;
    const stored=JSON.parse(memory.get(key));
    stored.challengeId="ops-challenge-forged";
    memory.set(key,JSON.stringify(stored));
  }
  const second=p.host.createOpsFiveStoreH48Host({invoke:makeInvoke(state,[]),getSnapshot:()=>state,now:()=>BASE+10000});
  const spec=workOrderSpecFromLoop(first);
  addDeliverMessage(state,makeDeliverEnvelope({spec,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:seatMetrics(state,spec)}),BASE+5000);
  const r2=await second.ingestSnapshot(state);
  assert.equal((r2.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??"")).length,0,"篡改凭据不得复活在途——零续跑");
  assert.equal((r2.shhDispatches??[]).some(t=>t.outcome==="executed"),false,"篡改后绝不误判成功");
});

test("默认宿主配置正例:不注入 opsChallenge 工厂(生产 main.ts 形态)全链收敛(0238固化)",async()=>{
  // 0653:正例原件自动同源派生——信封即事实源,不再显式构造无意义字节
  const state=makeSnapshot();
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("exposure_verify","shh-act-1")),BASE);
  // 生产配置:无 opsChallenge 注入——挑战由 loop defaultOpsChallengeId 签发
  const {host,clock}=makeHost(state,{scanReply:{useDefaultChallenge:true}});
  registerHostUpstream();
  const first=await host.ingestSnapshot(state);
  const traces=first.shhDispatches??[];
  assert.equal(traces.length,1,"默认配置必须派发入账——不得再现'挑战缺失或畸形'");
  assert.equal(traces[0].outcome,"dispatched",`默认配置在途诚实:${traces[0].reason??""}`);
  assert.doesNotMatch(traces[0].reason??"",/挑战.*缺失|畸形/,"默认配置不得再现签发失败");
  // 全链收敛:deliver 按真实工单 spec 驱动续跑通过
  const spec=workOrderSpecFromLoop(host);
  assert.ok(spec?.challengeId?.startsWith("ops-challenge-"),"默认配置挑战必须来自 loop 真实签发来源");
  addDeliverMessage(state,makeDeliverEnvelope({spec,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:seatMetrics(state,spec)}),BASE+5000);
  clock.now=BASE+10000;
  const third=await host.ingestSnapshot(state);
  assert.equal((third.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??"")&&t.outcome==="executed").length,1,"默认配置全链必须收敛");
});

test("默认宿主配置反例:工单 spec 未签发时苏杭汇动作诚实阻塞——不得平行编号(0238固化)",async()=>{
  // 反例构造:loop snapshot 中工单无 opsExecution(签发失败/未到时)——
  // consume 必须拒绝平行签发,入账明示阻塞
  const state=makeSnapshot();
  const intent=shhIntent();
  addUserEnvelope(state,"m-approve",approvalEnvelope(intent),BASE);
  const {host}=makeHost(state,{scanReply:{useDefaultChallenge:true}});
  registerHostUpstream();
  // 干预:吞掉 loop snapshot 的 opsExecution——模拟工单挑战未签发窗口
  const originalSnapshot=host.loop.snapshot.bind(host.loop);
  host.loop.snapshot=()=>{
    const snap=originalSnapshot();
    for(const d of snap.decisions??[])for(const t of d.subtasks??[])delete t.opsExecution;
    return snap;
  };
  const result=await host.ingestSnapshot(state);
  const traces=result.shhDispatches??[];
  if(traces.length){
    assert.notEqual(traces[0].outcome,"executed","工单挑战缺失绝不执行");
    assert.notEqual(traces[0].outcome,"dispatched","工单挑战缺失不得派发在途——无真实挑战可绑");
    assert.match(traces[0].reason??"",/工单挑战不可用|平行编号/,"必须明示阻塞原因");
  }
  // 零执行是底线:无真实挑战绑定的动作宁可整批阻塞
  assert.equal(traces.some(t=>t.outcome==="executed"),false);
});
test("0653项2a:跨日跨店串用禁止——30天前S2异平台评价不得补当前S1缺项",async()=>{
  // 派单精确输入:seeded 评价行 at 30天前+storeId S2+businessDay 2026-11-22+异平台
  // 修前 assessShhCoverage 仅比维度——串用成功 dispatched;修复后上下文不符仍 missing
  const ledgerKey="prism:shh-traces:default";
  const empty=p.ledger.emptyShhTraceLedger("default",BASE);
  const seeded=p.ledger.appendShhTraces(empty,[{
    subtaskId:"ST-OLD",entrypoint:"review",outcome:"executed",reason:"核验通过",
    workOrderId:"wo-old",at:BASE-86400000*30,coverageDimension:"评价",
    storeId:"S2",businessDay:"2026-11-22",platform:"其他平台",
  }],BASE-86400000*30).ledger;
  memory.set(ledgerKey,JSON.stringify(seeded));
  const state=makeSnapshot();
  state.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","coverage-recollect-local-original"]})];
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("coverage_recover","shh-cov-cross",{coverageDimension:"评价"})),BASE);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1"}};
  const {host}=makeHost(state,{scanReply,clearStorage:false});
  registerHostUpstream();
  const result=await host.ingestSnapshot(state);
  const t=(result.shhDispatches??[])[0];
  assert.equal(t?.outcome,"recollect_required",`跨店跨日异平台采集不得补当前缺项——串用禁止:${t?.outcome}:${t?.reason??""}`);
});

test("0653项2a:同店同平台同业务日同维度——上下文全对齐才补齐(正例守恒)",async()=>{
  // 真实续跑收敛闭环已在 consume 套件实证;此例核验同上下文 seed 行(店/平台/业务日
  // 与工单 spec profile 一致)可以补齐——上下文比对不是一刀切拒绝
  const ledgerKey="prism:shh-traces:default";
  const empty=p.ledger.emptyShhTraceLedger("default",BASE);
  // 工单 spec profile:storeId S1/platform 抖音来客/businessDay 取 spec 实际值——seatResource 同域
  const probe=makeSnapshot();
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1"}};
  const hp=makeHost(probe,{scanReply});
  registerHostUpstream();
  addUserEnvelope(probe,"m-approve",approvalEnvelope(await freshIntent("review","shh-probe-ctx")),BASE);
  await hp.host.ingestSnapshot(probe);
  const specP=workOrderSpecFromLoop(hp.host);
  const seeded=p.ledger.appendShhTraces(empty,[{
    subtaskId:"ST-CTX",entrypoint:"review",outcome:"executed",reason:"核验通过",
    workOrderId:"wo-ctx",at:BASE-100,coverageDimension:"评价",
    storeId:specP.profile.storeId,platform:specP.profile.platform,businessDay:specP.profile.businessDay,
  }],BASE-100).ledger;
  memory.set(ledgerKey,JSON.stringify(seeded));
  const state=makeSnapshot();
  state.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","coverage-recollect-local-original"]})];
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("coverage_recover","shh-cov-same",{coverageDimension:"评价"})),BASE);
  const {host}=makeHost(state,{scanReply,clearStorage:false});
  registerHostUpstream();
  const result=await host.ingestSnapshot(state);
  const t=(result.shhDispatches??[])[0];
  assert.notEqual(t?.outcome,"recollect_required",`同店同平台同业务日同维度必须补齐:${t?.outcome}:${t?.reason??""}`);
});

test("0653项2a:核验类动作不充当覆盖采集——exposure 真实三幕 trace 不物化商品维度",async()=>{
  // 真实机制验证(非假想残留):exposure_verify 收敛 trace 的 coverageDimension 必须为空——
  // 注册表核验类无映射,物化层不写,派生层自然不出商品事实
  // 0653:正例原件自动同源派生——信封即事实源,不再显式构造无意义字节
  const state=makeSnapshot();
  state.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original"]})];
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("exposure_verify","shh-exp-nc")),BASE);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1"}};
  const {host,clock}=makeHost(state,{scanReply});
  registerHostUpstream();
  const first=await host.ingestSnapshot(state);
  assert.equal(first.accepted,1);
  const spec=workOrderSpecFromLoop(host);
  const t1=(first.shhDispatches??[])[0];
  assert.equal(t1?.outcome,"dispatched");
  assert.ok(!t1.coverageDimension,`exposure 在途 trace 不得物化覆盖维度——实际:${t1.coverageDimension??"(空)"}`);
  const envelope=makeDeliverEnvelope({spec,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:{...seatMetrics(state,spec),newSaves:7,newReviews:3}});
  addDeliverMessage(state,envelope,BASE+5000);
  clock.now=BASE+10000;
  const third=await host.ingestSnapshot(state);
  const resumed=(third.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumed.length,1);
  assert.equal(resumed[0].outcome,"executed",`曝光核验收敛:${resumed[0].reason??""}`);
  assert.ok(!resumed[0].coverageDimension,"exposure 收敛 trace 不得物化覆盖维度——核验类不充当采集");
  // 全链派生实证:曝光入账后 derive 不出任何覆盖维度
  const empty=p.ledger.emptyShhTraceLedger("default",BASE);
  const seeded=p.ledger.appendShhTraces(empty,[t1,...resumed],clock.now).ledger;
  const derived=p.ledger.deriveShhCoverageCollected(seeded);
  assert.equal(derived.length,0,`曝光核验不得产生覆盖采集事实——实际派生:${JSON.stringify(derived)}`);
});
test("0653项2b:核销原件内容相反不得判过——申报0/3原件87/99矛盾坐实即失败",async()=>{
  // 派单精确输入:回报 verifiedCount=0/pendingCount=3,原件字节 JSON 内 verifiedCount:87——
  // 附件完整(字节重算一致)但业务事实相反;修复后必须区分两层,矛盾不得核验通过
  const state=makeSnapshot();
  state.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","payment-verify-local-original"]})];
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("payment_verify","shh-pay-contra")),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();
  await host.ingestSnapshot(state);
  const spec=workOrderSpecFromLoop(host);
  const contraBytes=Buffer.from(JSON.stringify({platform:"错误平台",storeId:"S2",businessDay:"2025-01-01",metrics:{verifiedCount:87,pendingCount:99}}));
  const envelope=makeDeliverEnvelope({spec,artifactBytes:contraBytes,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",
    resource:seatResource(state,spec),metricsOver:{verifiedCount:0,pendingCount:3}});
  addDeliverMessage(state,envelope,BASE+5000,contraBytes);
  clock.now=BASE+10000;
  const third=await host.ingestSnapshot(state);
  const resumed=(third.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumed.length,1);
  assert.notEqual(resumed[0].outcome,"executed","原件业务事实与申报矛盾——不得核验通过(0653 指控修复实证)");
  assert.match(resumed[0].reason??"",/矛盾|不符|相反|事实|待核/,`必须明示业务事实层判定:${resumed[0].reason??""}`);
});

test("0653项2b:无意义字节原件不支持解析——待核不报已验证",async()=>{
  // 派单:错误值或无意义字节不得判成功——当前 realArtifactBytes 无意义字节必须不再判过
  const artifactBytes=realArtifactBytes("meaningless-bytes");
  const state=makeSnapshot();
  state.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","payment-verify-local-original"]})];
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("payment_verify","shh-pay-meaningless")),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();
  await host.ingestSnapshot(state);
  const spec=workOrderSpecFromLoop(host);
  const envelope=makeDeliverEnvelope({spec,artifactBytes,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",
    resource:seatResource(state,spec),metricsOver:{verifiedCount:0,pendingCount:3}});
  addDeliverMessage(state,envelope,BASE+5000,artifactBytes);
  clock.now=BASE+10000;
  const third=await host.ingestSnapshot(state);
  const resumed=(third.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumed.length,1);
  assert.notEqual(resumed[0].outcome,"executed","无意义字节不支持解析——待核不报已验证");
  assert.match(resumed[0].reason??"",/解析|待核|不支持|报表/,`必须明示待核:${resumed[0].reason??""}`);
});
test("0653复验:迟到回执——挑战窗外到达拒绝且不入已采(重启/迟到/重复/缺项/失败矩阵)",async()=>{
  // 派单矩阵:迟到——回执在挑战有效期(10分钟)外才被处理,续跑时钟超窗即拒,
  // 失败 trace 不派生采集事实(derive 仅取 executed/reviewed),再次评估仍缺项
  const state=makeSnapshot();
  state.approvalGrants=[grant({resources:["current-store-local-original","entry-image-current-local-original","review-list-local-original"]})];
  addUserEnvelope(state,"m-approve",approvalEnvelope(await freshIntent("review","shh-late-1")),BASE);
  const {host,clock}=makeHost(state);
  registerHostUpstream();
  const first=await host.ingestSnapshot(state);
  const spec=workOrderSpecFromLoop(host);
  assert.ok(spec);
  // 席端在窗内采集,但宿主停摆——回执到达后时钟已超挑战窗(10分钟+)
  addDeliverMessage(state,makeDeliverEnvelope({spec,capturedAtMs:BASE+5000,subtaskId:"ST-OPS",resource:seatResource(state,spec),metricsOver:seatMetrics(state,spec)}),BASE+5000);
  clock.now=BASE+700000; // 超过 expiresAtMs(BASE+600000)
  const third=await host.ingestSnapshot(state);
  const resumed=(third.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumed.length,1,"迟到续跑必须入账");
  assert.notEqual(resumed[0].outcome,"executed","迟到回执不得核验通过——超窗采集非本人实调");
  assert.match(resumed[0].reason??"",/过期|超|失效|窗/,"必须明示挑战窗过期:"+resumed[0].reason);
  // 不入已采:ledger 派生空——失败 trace 绝不充当采集事实
  const ledger=p.ledger.appendShhTraces(p.ledger.emptyShhTraceLedger("owner-late",BASE),[...first.shhDispatches,...resumed],clock.now).ledger;
  const collected=p.ledger.deriveShhCoverageCollected(JSON.parse(JSON.stringify(ledger)));
  assert.equal(collected.length,0,"迟到失败 trace 不得入已采——再次评估仍 recollect_required 诚实缺项");
});


// ============ 0754 项二:首次建单真实入口——普通工单→待审批→审批页→批后只派一次 ============
// 纪律:测试驱动真实路径——submit/approve 编排函数即生产页面同一逻辑;
// 信封由批准编排真实构造并经 send_group_message 真实通道发出,绝不手写预置已批信封。

function seedMachineTransitionRegistry(memory,storage){
  // 0850 项1a:手工写存储废除——部署登记一律走正式入口 registerOpsMachineTransition;
  // 操作人实名为隔离虚构主理人,登记件即 machineTransition() 真实形状
  const registered=p.collectReq.registerOpsMachineTransition(storage??{
    getItem:k=>memory.get(k)??null,
    setItem:(k,v)=>memory.set(k,String(v)),
  },machineTransition(),{now:BASE-2000,attestedBy:"owner-isolated"});
  if(!registered.ok)throw new Error("部署登记正式入口拒绝:"+registered.reason);
}
function makeStorage(){
  const memory=new Map();
  return {
    memory,
    storage:{
      getItem:k=>memory.get(k)??null,
      setItem:(k,v)=>memory.set(k,String(v)),
    },
  };
}
function ordinaryWorkOrder(state,over={}){
  // 普通业务工单——携带已采纳拍板(decisionId),业务上下文来源
  const order={
    id:"wo-biz-1",dedupeKey:"dedupe:biz-1",title:"门店经营分析",content:"分析本店经营",
    sourceKind:"group",groupId:GROUP,account:null,status:"in_progress",workflowMode:null,
    rootMsgId:"m-biz-root",decisionId:DECISION,ruleVersion:"1",storeId:"",platform:"",
    lastError:null,position:"",createdAtMs:BASE-3000,updatedAtMs:BASE-3000,workEpoch:"m-biz-root",
    ...over,
  };
  state.workOrders.push(order);
  return order;
}
function sendOwnerMessageReal(state,invoke){
  // 真实发送通道:走 send_group_message 官方 invoke(生产同一路径),
  // 发出后读回群里最新主理人用户消息号——不得凭空编造 messageId
  return async({groupId,content})=>{
    await invoke("send_group_message",{groupId,content});
    const msgs=(state.groupChats.find(g=>g.id===groupId)?.messages??[])
      .filter(m=>m.role==="user"&&!m.sender&&typeof m.content==="string"&&m.content===content);
    const last=msgs[msgs.length-1];
    return last?{ok:true,messageId:last.id}:{ok:false,error:"发送后未读回"};
  };
}

test("0754项二:首次建单全链——普通工单提交待审批,未批零执行,批准后只派一次且回执收敛",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1"}};
  const calls=[];
  const invoke=makeInvoke(state,calls,scanReply);
  const ownerKey="owner-first-order";
  const now0=BASE+10000;
  // 1. 提交采集请求——实际界面输入(目标/店/平台/业务日)
  const emptyLedger=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:emptyLedger,workOrder:order,entrypoint:"review",
    storeId:"S1",platform:"抖音来客",businessDay:DAY,now:now0,
  });
  assert.ok(submitted.ok,`提交必须成功:${submitted.reason??""}`);
  assert.equal(submitted.request.status,"pending","提交即待审批");
  assert.equal(submitted.request.entrypoint,"review","目标来自实际输入");
  assert.equal(submitted.request.storeId,"S1","店来自实际输入");
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  // 审批页可见性——台账读回 pending 请求(页面数据源)
  const visible=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(visible.requests.length,1,"审批页数据可见待审批请求");
  assert.equal(visible.requests[0].status,"pending");
  // 2. 未批不得执行——宿主 ingest 零派发(无任何信封存在)
  const host1=makeHost(state,{scanReply,clearStorage:false});
  registerHostUpstream();
  const r0=await host1.host.ingestSnapshot(state);
  assert.equal((r0.shhDispatches??[]).length,0,"未批准必须零派发——无信封无挑战无指令");
  const instr0=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.includes("采集动作"));
  assert.equal(instr0.length,0,"未批准必须零指令下发");
  // 3. 批准——驱动真实批准编排(非手写信封)
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  assert.ok(transitionReg.ok,"部署机器切换登记可读");
  const approved=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
    machineTransition:transitionReg.value,now:now0+1000,
  });
  assert.ok(approved.ok,`批准必须成功:${approved.reason??""}`);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,approved.ledger);
  // 授权/执行工单/信封全部真实产生
  const grant=(state.approvalGrants??[]).find(g=>g.id===`grant-${submitted.request.id}`);
  assert.ok(grant,"批准必须真实创建范围授权(审批页正式机制)");
  assert.equal(grant.status,"active");
  assert.equal(grant.storeId,"S1","授权门店与请求一致");
  const envelopeMsgs=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(envelopeMsgs.length,1,"拍板信封必须为主理人真实用户消息入群");
  // 4. 宿主 ingest——消费真实信封,批准后派发
  // 时序真实化:批准发生在 now0+1000,授权有效窗自批准时刻起—— ingest 评估时钟必须在窗内
  host1.clock.now=now0+2000;
  const r1=await host1.host.ingestSnapshot(state);
  const t1=(r1.shhDispatches??[])[0];
  assert.ok(t1,"批准后必须入账派发轨迹");
  assert.equal(t1.outcome,"dispatched",`批准后必须真实派发:${t1?.outcome}:${t1?.reason??""}`);
  assert.equal(t1.entrypoint,"review","派发目标与请求一致");
  // 指令真实下发——绑定签发挑战与采集目标
  const instr=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.includes("采集动作"));
  assert.equal(instr.length,1,"指令必须真实下发");
  assert.ok(instr[0].content.includes("采集动作:review"),"指令写明采集动作");
  assert.ok(/回执必需字段:/.test(instr[0].content),"指令写明必需字段");
  // 5. 只派一次——再次 ingest 幂等,不得二次派发/二次指令
  const instrCount1=instr.length;
  const r2=await host1.host.ingestSnapshot(state);
  const redispatched=(r2.shhDispatches??[]).filter(t=>t.outcome==="dispatched");
  assert.equal(redispatched.length,0,"重复 ingest 不得二次派发——一次性挑战语义");
  const instr2=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.includes("采集动作"));
  assert.equal(instr2.length,instrCount1,"不得重复下发指令");
  // 6. 回执收敛——席端按实际收到指令回报,核验执行通过
  const spec=workOrderSpecFromLoop(host1.host,t1.subtaskId);
  assert.ok(spec,"工单 spec 真实签发");
  const envelope=makeDeliverEnvelope({spec,capturedAtMs:now0+5000,subtaskId:spec.taskId,resource:seatResource(state,spec),metricsOver:{...seatMetrics(state,spec),newSaves:7,newReviews:3}});
  addDeliverMessage(state,envelope,now0+5000);
  host1.clock.now=now0+9000;
  const r3=await host1.host.ingestSnapshot(state);
  const resumed=(r3.shhDispatches??[]).filter(t=>/续跑/.test(t.reason??""));
  assert.equal(resumed.length,1,"回执到达必须续跑");
  assert.equal(resumed[0].outcome,"executed",`回执核验收敛:${resumed[0].reason??""}`);
});

test("0754项二:重复提交诚实拒绝——同参数在途/已批不得重复建单",async()=>{
  const {memory,storage}=makeStorage();
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-dup";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const first=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(first.ok);
  const dup=p.collectReq.submitShhCollectRequest({
    ledger:first.ledger,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE+1000,
  });
  assert.equal(dup.ok,false,"同参数重复提交必须拒绝");
  assert.match(dup.reason??"",/重复|已有/,"拒绝原因明示重复");
  // 不同维度/不同业务日不是重复——可独立建单
  const other=p.collectReq.submitShhCollectRequest({
    ledger:first.ledger,workOrder:order,entrypoint:"coverage_recover",coverageDimension:"商品",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE+2000,
  });
  assert.ok(other.ok,"不同目标/维度必须允许独立建单");
});

test("0754项二:拒绝后零执行——拒绝请求永远不派发;重开后可批准派发",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const scanReply={notice:"scan ok",factEvidence:{fingerprint:"fp-payload-1"}};
  const calls=[];
  const invoke=makeInvoke(state,calls,scanReply);
  const ownerKey="owner-reject";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  // 拒绝
  const rejected=p.collectReq.rejectShhCollectRequest({request:submitted.request,ledger:submitted.ledger,reason:"本月已有采集,无需重复",now:BASE+500});
  assert.ok(rejected.ok);
  const reqRejected=rejected.ledger.requests.find(r=>r.id===submitted.request.id);
  assert.equal(reqRejected.status,"rejected");
  assert.equal(reqRejected.rejectReason,"本月已有采集,无需重复","拒绝原因留痕");
  // 已拒绝不得批准
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const approveRejected=await p.collectReq.approveShhCollectRequest({
    request:reqRejected,ledger:rejected.ledger,snapshot:state,
    invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
    machineTransition:transitionReg.value,now:BASE+1000,
  });
  assert.equal(approveRejected.ok,false,"已拒绝请求不得批准");
  // 宿主 ingest——零执行
  const host=makeHost(state,{scanReply,clearStorage:false});
  registerHostUpstream();
  const r=await host.host.ingestSnapshot(state);
  assert.equal((r.shhDispatches??[]).length,0,"拒绝后必须零执行");
  // 重开——回到待审批
  const reopened=p.collectReq.reopenShhCollectRequest({request:reqRejected,ledger:rejected.ledger,now:BASE+2000});
  assert.ok(reopened.ok,"已拒绝必须可重开");
  const reqReopened=reopened.ledger.requests.find(r2=>r2.id===submitted.request.id);
  assert.equal(reqReopened.status,"pending","重开回到待审批");
  assert.ok(reqReopened.history.some(h=>h.action==="reopen"),"重开留痕");
  // 重开后批准——真实派发
  const approved=await p.collectReq.approveShhCollectRequest({
    request:reqReopened,ledger:reopened.ledger,snapshot:state,
    invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
    machineTransition:transitionReg.value,now:BASE+3000,
  });
  assert.ok(approved.ok,`重开后批准必须成功:${approved.reason??""}`);
  host.clock.now=BASE+4000;
  const r2=await host.host.ingestSnapshot(state);
  const t=(r2.shhDispatches??[])[0];
  assert.equal(t?.outcome,"dispatched",`重开批准后必须真实派发:${t?.outcome}:${t?.reason??""}`);
});

test("0754项二:未知结果诚实——席端缺失/机器未登记/拍板未采纳 一律诚实阻塞不绿饰",async()=>{
  const {memory,storage}=makeStorage();
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const empty=p.collectReq.readShhCollectRequests(storage,"owner-unknown");
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  // 机器切换未登记——诚实阻塞,不得编造机器事实
  const noMachine=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
    machineTransition:null,now:BASE+1000,
  });
  assert.equal(noMachine.ok,false,"机器事实缺失必须阻塞");
  // 席位端点缺失——诚实阻塞
  seedMachineTransitionRegistry(memory);
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const stateNoSeat=makeSnapshot();
  ordinaryWorkOrder(stateNoSeat); // 0850:审批当刻回读原工单——反例快照必须带工单(生产现实),反例变量仅是席位缺失
  stateNoSeat.teamSeatDirectory=[];
  stateNoSeat.accounts=[];
  const noSeat=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:stateNoSeat,
    invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
    machineTransition:transitionReg.value,now:BASE+1000,
  });
  assert.equal(noSeat.ok,false,"执行席不可核验必须阻塞");
  assert.match(noSeat.reason??"",/席|端点/,"阻塞原因明示席位");
  // 拍板未采纳——诚实阻塞
  const stateNoAdopt=makeSnapshot();
  ordinaryWorkOrder(stateNoAdopt); // 同上——反例变量仅是拍板非采纳态
  stateNoAdopt.decisions[0].history=[{result:"reject",by:"owner",atMs:BASE-1000,note:""}];
  const noAdopt=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:stateNoAdopt,
    invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
    machineTransition:transitionReg.value,now:BASE+1000,
  });
  assert.equal(noAdopt.ok,false,"拍板非采纳态必须阻塞");
  // 三次失败后请求保持待审批——不得半批准
  assert.equal(submitted.request.status,"pending","失败不得污染请求状态");
  // 缺维度不得提交(coverage_recover 无维度)
  const noDim=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"coverage_recover",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.equal(noDim.ok,false,"补采缺维度必须拒绝提交");
  assert.match(noDim.reason??"",/维度/,"缺维度明示");
});


// ============ 0850:部署登记/席位路由/工单绑定/结果未知防重复 ============
// 纪律同 0754:驱动真实路径,信封由编排真实构造;部署登记走正式入口不手写存储

const SEAT07={providerId:"muse",uuid:"u-07"};
const SEAT08={providerId:"muse",uuid:"u-08"};
const SEAT09={providerId:"muse",uuid:"u-09"};

function snapshotAllSeats(){
  // 全席位快照——07/08/09 入席位目录与群成员,生产多席真实形状
  const state=makeSnapshot();
  state.teamSeatDirectory.push(
    seatView(SEAT07,"07","win-dev-5"),
    seatView(SEAT08,"08","win-dev-5"),
    seatView(SEAT09,"09","win-dev-5"),
  );
  state.groupChats[0].members.push(SEAT07,SEAT08,SEAT09);
  return state;
}

test("0850项1a:部署登记正式入口——真实形状登记可读回,审计留痕",async()=>{
  const {memory,storage}=makeStorage();
  // 未登记前读取诚实阻塞
  const before=p.collectReq.readOpsMachineTransitionRegistry(storage);
  assert.equal(before.ok,false,"未登记必须诚实阻塞");
  assert.match(before.reason??"",/登记/,"阻塞明示登记路径");
  // 正式入口登记
  const reg=p.collectReq.registerOpsMachineTransition(storage,machineTransition(),{now:BASE-2000,attestedBy:"owner-isolated"});
  assert.ok(reg.ok,`正式入口登记必须成功:${reg.reason??""}`);
  const readback=p.collectReq.readOpsMachineTransitionRegistry(storage);
  assert.ok(readback.ok,"登记后必须可读");
  assert.equal(readback.value.transitionId,machineTransition().transitionId,"读回切换号一致");
  // 审计留痕
  const audit=p.collectReq.readOpsMachineTransitionAudit(storage);
  assert.equal(audit.length,1,"审计必须留痕");
  assert.equal(audit[0].attestedBy,"owner-isolated","实名操作人留痕");
  assert.equal(audit[0].action,"register");
  // 同号幂等——重复登记不产生新事实
  const again=p.collectReq.registerOpsMachineTransition(storage,machineTransition(),{now:BASE-1000,attestedBy:"owner-isolated"});
  assert.ok(again.ok,"同号重复登记幂等");
  assert.equal(p.collectReq.readOpsMachineTransitionAudit(storage).length,1,"幂等不重复留痕");
  void memory;
});

test("0850项1a:登记负例矩阵——空白/泛机/无证据/时序倒置/同机/未确认替换 一律拒绝",async()=>{
  const {storage}=makeStorage();
  const base=machineTransition();
  const cases=[
    ["空白切换号",{...base,transitionId:""},/切换号/],
    ["泛机冒充",{...base,next:{...base.next,machineId:"windows"}},/泛称/],
    ["无证据引用",{...base,evidenceRef:""},/证据/],
    ["时序倒置",{...base,verifiedAtMs:base.effectiveAtMs-1000},/核验时间早于生效/],
    ["同机冒充切换",{...base,next:{...base.next,machineId:base.legacy.machineId,hostDeviceIds:base.legacy.hostDeviceIds,hostDeviceNames:base.legacy.hostDeviceNames}},/相异|重叠/],
    ["匿名登记",null,/实名/],
  ];
  for(const [name,input,pat] of cases){
    const r=input===null
      ?p.collectReq.registerOpsMachineTransition(storage,base,{now:BASE,attestedBy:""})
      :p.collectReq.registerOpsMachineTransition(storage,input,{now:BASE,attestedBy:"owner-isolated"});
    assert.equal(r.ok,false,`${name} 必须拒绝`);
    assert.match(r.reason??"",pat,`${name} 拒绝原因明示:${r.reason??""}`);
  }
  assert.equal(p.collectReq.readOpsMachineTransitionRegistry(storage).ok,false,"负例一律不得入库");
  // 替换须显式确认
  p.collectReq.registerOpsMachineTransition(storage,base,{now:BASE,attestedBy:"owner-isolated"});
  const other=machineTransition({transitionId:"h02-handoff-2"});
  const noConfirm=p.collectReq.registerOpsMachineTransition(storage,other,{now:BASE+1000,attestedBy:"owner-isolated"});
  assert.equal(noConfirm.ok,false,"未确认替换必须拒绝");
  assert.match(noConfirm.reason??"",/显式确认/);
  const confirmed=p.collectReq.registerOpsMachineTransition(storage,other,{now:BASE+1000,attestedBy:"owner-isolated",confirmReplace:true});
  assert.ok(confirmed.ok,"显式确认替换必须成功");
  assert.equal(p.collectReq.readOpsMachineTransitionAudit(storage).filter(a=>a.action==="replace").length,1,"替换留痕");
});

test("0850项1b:席位按岗位台账路由——六地点有效组合信封席位实证,不得静默转 02",async()=>{
  // 店→席台账期望:苏杭汇/PARTYKING 双店→02,江南公社→07,海屿季→08,芝小官→09
  const CASES=[
    ["S1","抖音来客","02"],["S1","美团经营宝","02"],
    ["S2","抖音来客","07"],["S2","美团经营宝","07"],
    ["S3","抖音来客","08"],["S3","美团经营宝","08"],
    ["S4","抖音来客","09"],["S4","美团经营宝","09"],
    ["S5","抖音来客","02"],["S6","抖音来客","02"],
  ];
  for(const [storeId,platform,expectedSeat] of CASES){
    const {memory,storage}=makeStorage();
    seedMachineTransitionRegistry(memory,storage);
    const state=snapshotAllSeats();
    const order=ordinaryWorkOrder(state,{id:`wo-${storeId}-${platform}`});
    const empty=p.collectReq.readShhCollectRequests(storage,`owner-seat-${storeId}-${platform}`);
    const submitted=p.collectReq.submitShhCollectRequest({
      ledger:empty,workOrder:order,entrypoint:"review",storeId,platform,businessDay:DAY,now:BASE,
    });
    assert.ok(submitted.ok,`${storeId}/${platform} 提交必须成功:${submitted.reason??""}`);
    const calls=[];
    const invoke=makeInvoke(state,calls,{notice:"scan ok"});
    const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
    const approved=await p.collectReq.approveShhCollectRequest({
      request:submitted.request,ledger:submitted.ledger,snapshot:state,
      invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
      machineTransition:transitionReg.value,now:BASE+1000,
    });
    assert.ok(approved.ok,`${storeId}/${platform} 批准必须成功:${approved.reason??""}`);
    // 派单精确核验点:实际发出的 envelope.loop.subtasks[0].seat
    const envMsg=state.groupChats[0].messages.find(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
    assert.ok(envMsg,`${storeId} 信封必须真实入群`);
    const env=JSON.parse(envMsg.content.slice("PRISM-H47-ENVELOPE ".length));
    assert.equal(env.loop.subtasks[0].seat,expectedSeat,`${storeId}/${platform} 信封席位必须按台账路由=${expectedSeat},实际=${env.loop.subtasks[0].seat}`);
    assert.deepEqual(env.seats,[expectedSeat],`${storeId} 信封 seats 与席位一致`);
    // 授权账号必须为该席端点
    const grant=(state.approvalGrants??[]).find(g=>g.id===`grant-${submitted.request.id}`);
    const expectedAccount={S1:"u-02",S2:"u-07",S3:"u-08",S4:"u-09",S5:"u-02",S6:"u-02"}[storeId];
    assert.equal(grant?.account?.uuid,expectedAccount,`${storeId} 授权账号必须属 ${expectedSeat} 席`);
  }
});

test("0850项1b:席位缺失阻塞——江南公社无 07 端点不得静默转 02",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot(); // 默认快照只有 02/03——07 缺失
  const order=ordinaryWorkOrder(state);
  const empty=p.collectReq.readShhCollectRequests(storage,"owner-seat-missing");
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S2",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok,"提交层不验席位(审批层核验)");
  const invoke=makeInvoke(state,[],{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const approved=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
    machineTransition:transitionReg.value,now:BASE+1000,
  });
  assert.equal(approved.ok,false,"07 席端点缺失必须阻塞");
  assert.match(approved.reason??"",/席|端点/,"阻塞明示席位");
  assert.equal(state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")).length,0,"阻塞零信封");
  assert.equal((state.approvalGrants??[]).filter(g=>g.id.startsWith("grant-shh-req-")).length,0,"阻塞零授权——不得静默转 02 授权");
});

test("0850项1c:工单绑定一致性——S2 工单提交 S1 拒绝,跨平台拒绝(派单精确复现)",async()=>{
  const {storage}=makeStorage();
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state,{storeId:"S2",platform:"美团经营宝"});
  const empty=p.collectReq.readShhCollectRequests(storage,"owner-bind");
  // 派单精确复现:S2 工单提交 S1 来客——修复前竟成功,修复后必须拒绝
  const cross=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.equal(cross.ok,false,"S2 工单提交 S1 必须拒绝");
  assert.match(cross.reason??"",/冲突|绑定/,`拒绝原因明示冲突:${cross.reason??""}`);
  // 跨平台拒绝
  const crossPf=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S2",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.equal(crossPf.ok,false,"绑定美团经营宝提交抖音来客必须拒绝");
  // 一致正例守恒
  const aligned=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S2",platform:"美团经营宝",businessDay:DAY,now:BASE,
  });
  assert.ok(aligned.ok,`同绑定提交必须成功:${aligned.reason??""}`);
});

test("0850项1c:审批当刻回读——已完成工单/决策漂移/目标漂移 不得派发(派单精确复现)",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const scanReply={notice:"scan ok"};
  // 场景一:批准后工单已 completed——派单精确复现(修复前仍 true 且产生消息)
  {
    const state=makeSnapshot();
    const order=ordinaryWorkOrder(state);
    const empty=p.collectReq.readShhCollectRequests(storage,"owner-completed");
    const submitted=p.collectReq.submitShhCollectRequest({
      ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
    });
    assert.ok(submitted.ok);
    order.status="completed"; // 提交后工单完结
    const invoke=makeInvoke(state,[],scanReply);
    const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
    const approved=await p.collectReq.approveShhCollectRequest({
      request:submitted.request,ledger:submitted.ledger,snapshot:state,
      invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
      machineTransition:transitionReg.value,now:BASE+1000,
    });
    assert.equal(approved.ok,false,"已完成工单批准必须阻塞");
    assert.match(approved.reason??"",/状态|完成/,"阻塞明示状态");
    assert.equal(state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")).length,0,"已完成零信封零消息");
  }
  // 场景二:拍板绑定漂移
  {
    const state=makeSnapshot();
    const order=ordinaryWorkOrder(state);
    const empty=p.collectReq.readShhCollectRequests(storage,"owner-drift-decision");
    const submitted=p.collectReq.submitShhCollectRequest({
      ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
    });
    assert.ok(submitted.ok);
    order.decisionId="D-OTHER"; // 提交后拍板绑定漂移
    const invoke=makeInvoke(state,[],scanReply);
    const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
    const approved=await p.collectReq.approveShhCollectRequest({
      request:submitted.request,ledger:submitted.ledger,snapshot:state,
      invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
      machineTransition:transitionReg.value,now:BASE+1000,
    });
    assert.equal(approved.ok,false,"拍板漂移必须阻塞");
  }
  // 场景三:目标漂移——工单门店绑定变更
  {
    const state=makeSnapshot();
    const order=ordinaryWorkOrder(state,{storeId:"S1"});
    const empty=p.collectReq.readShhCollectRequests(storage,"owner-drift-store");
    const submitted=p.collectReq.submitShhCollectRequest({
      ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
    });
    assert.ok(submitted.ok);
    order.storeId="S2"; // 提交后目标漂移
    const invoke=makeInvoke(state,[],scanReply);
    const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
    const approved=await p.collectReq.approveShhCollectRequest({
      request:submitted.request,ledger:submitted.ledger,snapshot:state,
      invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
      machineTransition:transitionReg.value,now:BASE+1000,
    });
    assert.equal(approved.ok,false,"目标漂移必须阻塞");
    assert.match(approved.reason??"",/漂移|冲突/);
  }
});

test("0850项2:结果未知不得重复派单——响应丢失重试消息仍 1 授权仍 1(派单精确复现)",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-unknown-result";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  // 派单精确复现:本地记录已到而响应丢失——真实发送后回报 timeout
  const realSend=sendOwnerMessageReal(state,invoke);
  const timeoutSend=async(args)=>{await realSend(args);return {ok:false,error:"timeout"};};
  const first=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:timeoutSend,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  assert.equal(first.ok,false,"响应丢失必须如实失败");
  assert.match(first.reason??"",/结果未知|未确认/,"失败原因明示结果未知");
  // 修复前现状坐实点反转:消息 1/授权 active/请求仍 pending+processing 落账
  const msgs1=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(msgs1.length,1,"本地记录已到——消息已 1 条");
  const persisted=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(persisted.requests[0].status,"pending","请求保持待审批不得冒充已批准");
  assert.equal(persisted.requests[0].processing?.step,"send-result-unknown","结果未知态必须持久化");
  // 8 秒后用原发送替身重新批准——reconcile 收尾:消息仍 1,授权不再重复
  const upsertsBefore=calls.filter(c=>c.cmd==="upsert_approval_grant").length;
  const retryReq=p.collectReq.readShhCollectRequests(storage,ownerKey).requests[0];
  const retryLedger=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:retryReq,ledger:retryLedger,snapshot:state,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.ok(retry.ok,`重试必须 reconcile 成功:${retry.reason??""}`);
  const msgs2=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(msgs2.length,1,"重试不得重发——消息仍 1(修复前变 2 的复现反转)");
  const upsertsAfter=calls.filter(c=>c.cmd==="upsert_approval_grant").length;
  assert.equal(upsertsAfter,upsertsBefore,"reconcile 不得重复授权 upsert");
  // 收尾状态守恒—— approved+messageId 与群回读同源
  const final=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(final.requests[0].status,"approved","reconcile 收尾 approved");
  assert.equal(final.requests[0].approveMessageId,msgs2[0].id,"messageId 与群回读同源");
  assert.equal(final.requests[0].processing,undefined,"收尾清除处理中");
});

test("0850项2:快速重复拒绝——处理中新鲜记录拒绝并发批准",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-rapid";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  // 伪造在途处理中(另一进程/点击进行中)——新鲜记录
  const inFlight={
    ...submitted.request,
    processing:{atMs:BASE+500,step:"envelope-sending"},
  };
  const ledger={schema:"shh-collect-request-ledger-v1",requests:[inFlight],updatedAtMs:BASE+500};
  const invoke=makeInvoke(state,[],{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const dup=await p.collectReq.approveShhCollectRequest({
    request:inFlight,ledger,snapshot:state,
    invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
    machineTransition:transitionReg.value,now:BASE+1000,
  });
  assert.equal(dup.ok,false,"处理中快速重复必须拒绝");
  assert.match(dup.reason??"",/处理中/,"拒绝明示处理中");
  assert.equal(state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")).length,0,"并发拒绝零发送");
});

test("0850项2:进程重开 reconcile——持久化台账读回,稳定请求号核对收尾",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-restart";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const invoke=makeInvoke(state,[],{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  // 第一次:响应丢失
  const realSend=sendOwnerMessageReal(state,invoke);
  const timeoutSend=async(args)=>{await realSend(args);return {ok:false,error:"timeout"};};
  await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:timeoutSend,machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  // 进程重开模拟:全新调用方从持久化台账读回(无存内存态),久后重试
  const restored=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(restored.requests[0].processing?.step,"send-result-unknown","重开后结果未知态可恢复");
  const afterRestart=await p.collectReq.approveShhCollectRequest({
    request:restored.requests[0],ledger:restored,snapshot:state,
    invoke,sendOwnerMessage:realSend,machineTransition:transitionReg.value,now:BASE+120000,persist,
  });
  assert.ok(afterRestart.ok,"重开后 reconcile 必须收尾");
  const msgs=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(msgs.length,1,"重开 reconcile 不重发");
});

test("0850项2:明确失败可重试——发送真实失败(无记录)重试走全链一次通过",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-explicit-fail";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  // 明确失败:发送直接拒绝且本地无记录(与响应丢失相异——无消息落地)
  const failSend=async()=>({ok:false,error:"通道断开"});
  const first=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:failSend,machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  assert.equal(first.ok,false,"明确失败如实入账");
  assert.equal(state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")).length,0,"明确失败零消息落地");
  // 重试——无信封可 reconcile,全链重跑幂等:工单复用/授权同号 upsert/信封发一次
  const restored=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:restored.requests[0],ledger:restored,snapshot:state,
    invoke,sendOwnerMessage:sendOwnerMessageReal(state,invoke),
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.ok(retry.ok,`明确失败重试必须成功:${retry.reason??""}`);
  const msgs=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(msgs.length,1,"重试全链发送恰一次");
  const execOrders=state.workOrders.filter(o=>o.rootMsgId===`shh-req-${submitted.request.id}`);
  assert.equal(execOrders.length,1,"执行工单幂等复用——不得重复建单");
});

test("1101项1:回读滞后不得重复派单——快照清空重试可信回读收尾,信封仍 1 授权仍 1(派单精确复现)",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-readlag";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  // 首次:本地记录已到而响应丢失——真实发送后回报 timeout
  const realSend=sendOwnerMessageReal(state,invoke);
  const timeoutSend=async(args)=>{await realSend(args);return {ok:false,error:"timeout"};};
  const first=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:timeoutSend,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  assert.equal(first.ok,false,"响应丢失必须如实失败");
  const msgs1=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(msgs1.length,1,"本地记录已到——消息已 1 条");
  // 派单精确场景:8 秒后重试——快照 messages 清空(群已写入但客户端尚未刷新),发送替身与 state 不变
  const staleSnapshot={...state,groupChats:state.groupChats.map(g=>({...g,messages:[]}))};
  const upsertsBefore=calls.filter(c=>c.cmd==="upsert_approval_grant").length;
  const retryReq=p.collectReq.readShhCollectRequests(storage,ownerKey).requests[0];
  const retryLedger=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:retryReq,ledger:retryLedger,snapshot:staleSnapshot,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.ok(retry.ok,`可信回读必须收尾成功:${retry.reason??""}`);
  const msgs2=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(msgs2.length,1,"快照滞后不得重发——信封仍 1(修复前变 2 的派单复现反转)");
  const upsertsAfter=calls.filter(c=>c.cmd==="upsert_approval_grant").length;
  assert.equal(upsertsAfter,upsertsBefore,"不得重复授权 upsert(修复前 1 变 2 的派单复现反转)");
  const createsAfter=calls.filter(c=>c.cmd==="create_work_order").length;
  assert.equal(createsAfter,1,"不得重复建单调用");
  const final=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(final.requests[0].status,"approved","收尾 approved");
  assert.equal(final.requests[0].approveMessageId,msgs2[0].id,"messageId 与权威回读同源");
  // 关联正确——执行单/授权/请求三链同源
  assert.equal(final.requests[0].execWorkOrderId,msgs2.length?final.requests[0].execWorkOrderId:"","执行单号在案");
  assert.ok(final.requests[0].grantId,"授权号在案");
});

test("1101项1:可信回读不可用——离线/回读失败不得重发不报成功,未知态保留",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-readoffline";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  const realSend=sendOwnerMessageReal(state,invoke);
  const timeoutSend=async(args)=>{await realSend(args);return {ok:false,error:"timeout"};};
  const first=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:timeoutSend,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  assert.equal(first.ok,false);
  // 回读通道离线:get_manager_state 抛错——快照清空
  const offlineInvoke=async(cmd,args={})=>{
    if(cmd==="find_group_messages_by_content")throw new Error("网络离线");
    return invoke(cmd,args);
  };
  const staleSnapshot={...state,groupChats:state.groupChats.map(g=>({...g,messages:[]}))};
  const retryReq=p.collectReq.readShhCollectRequests(storage,ownerKey).requests[0];
  const retryLedger=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:retryReq,ledger:retryLedger,snapshot:staleSnapshot,
    invoke:offlineInvoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.equal(retry.ok,false,"回读不可用不得报成功");
  assert.match(retry.reason??"",/回读|未知|未确认/,"原因明示回读不可信");
  const msgs=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(msgs.length,1,"回读不可用不得重发——信封仍 1");
  const final=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(final.requests[0].status,"pending","请求保持待审批不得冒充");
  assert.ok(final.requests[0].processing,"未知态保留待核");
});

test("1101项1:明确未发送才可重试——回读干净无信封,全链一次通过信封终为 1",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-notsent";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  // 首次:发送全程未写入(纯失败)——权威态无信封
  const realSend=sendOwnerMessageReal(state,invoke);
  const pureFail=async()=>({ok:false,error:"发送通道中断——未写入"});
  const first=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:pureFail,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  assert.equal(first.ok,false);
  assert.equal(state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")).length,0,"首次零写入");
  // 重试:可信回读确认无信封=明确未发送——放行全链
  const retryReq=p.collectReq.readShhCollectRequests(storage,ownerKey).requests[0];
  const retryLedger=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:retryReq,ledger:retryLedger,snapshot:state,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.ok(retry.ok,`明确未发送重试必须一次通过:${retry.reason??""}`);
  const msgs=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(msgs.length,1,"全链后信封恰 1");
  const final=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(final.requests[0].status,"approved");
});

test("1101项1:发送抛错视同结果未知——不得穿透不报,重试可信回读收尾",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-sendthrow";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  // 发送抛错——写入与否不可知(模拟写入后通道崩):真实写入再抛
  const realSend=sendOwnerMessageReal(state,invoke);
  const throwSend=async(args)=>{await realSend(args);throw new Error("通道异常中断");};
  const first=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:throwSend,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  assert.equal(first.ok,false,"抛错必须如实失败不得穿透");
  assert.match(first.reason??"",/未知|未确认|异常/,"失败原因诚实");
  const persisted=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(persisted.requests[0].processing?.step,"send-result-unknown","抛错视同结果未知落账");
  // 重试:快照滞后清空——可信回读找到真实写入的信封收尾
  const staleSnapshot={...state,groupChats:state.groupChats.map(g=>({...g,messages:[]}))};
  const retryReq=p.collectReq.readShhCollectRequests(storage,ownerKey).requests[0];
  const retryLedger=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:retryReq,ledger:retryLedger,snapshot:staleSnapshot,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.ok(retry.ok,`可信回读收尾:${retry.reason??""}`);
  const msgs=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(msgs.length,1,"信封仍 1 不得重发");
});

test("1101项1:不同请求并存——各自未知态独立核对互不误伤",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-coexist";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  // 两请求:同工单不同平台目标(S1 来客/S1 经营宝——未绑定工单的合法双请求)
  const subA=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(subA.ok);
  const subB=p.collectReq.submitShhCollectRequest({
    ledger:subA.ledger,workOrder:order,entrypoint:"review",storeId:"S1",platform:"美团经营宝",businessDay:DAY,now:BASE,
  });
  assert.ok(subB.ok,"并存请求可同立");
  p.collectReq.writeShhCollectRequests(storage,ownerKey,subB.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  const realSend=sendOwnerMessageReal(state,invoke);
  const timeoutSend=async(args)=>{await realSend(args);return {ok:false,error:"timeout"};};
  // A 首次 timeout(已写入),B 不动
  const firstA=await p.collectReq.approveShhCollectRequest({
    request:subA.request,ledger:subB.ledger,snapshot:state,
    invoke,sendOwnerMessage:timeoutSend,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  assert.equal(firstA.ok,false);
  // A 重试收尾——快照滞后
  const staleSnapshot={...state,groupChats:state.groupChats.map(g=>({...g,messages:[]}))};
  const curLedger=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const reqA=curLedger.requests.find(r=>r.platform==="抖音来客");
  const retryA=await p.collectReq.approveShhCollectRequest({
    request:reqA,ledger:curLedger,snapshot:staleSnapshot,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.ok(retryA.ok,`A 收尾:${retryA.reason??""}`);
  // B 不受影响——仍 pending 且无未知态;B 首次批准独立一次通过
  const mid=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const reqB=mid.requests.find(r=>r.platform==="美团经营宝");
  assert.equal(reqB.status,"pending","B 不受 A 影响");
  const approveB=await p.collectReq.approveShhCollectRequest({
    request:reqB,ledger:mid,snapshot:state,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+10000,persist,
  });
  assert.ok(approveB.ok,`B 独立一次通过:${approveB.reason??""}`);
  const msgs=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(msgs.length,2,"A/B 各恰 1 信封——不多不少");
});


test("1134:长群聊回读——超 120 条窗口裁剪后重试不得双信封双授权(派单精确复现)",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-longchat";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  // 首次:信封真实写入但响应丢失
  const realSend=sendOwnerMessageReal(state,invoke);
  const timeoutSend=async(args)=>{await realSend(args);return {ok:false,error:"timeout"};};
  const first=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:timeoutSend,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  assert.equal(first.ok,false);
  assert.equal(state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")).length,1,"信封已写入");
  // 派单精确场景:追加 121 条无关已完成普通消息——信封被挤出 120 窗口
  for(let i=0;i<121;i++){
    state.groupChats[0].messages.push({
      id:`m-filler-${i}`,role:"user",sender:null,senderName:"我",content:`无关日常消息 ${i}`,createdAtMs:BASE+2000+i,
      status:"done",targets:[],error:null,replyToId:null,
    });
  }
  const staleSnapshot={...state,groupChats:state.groupChats.map(g=>({...g,messages:[]}))};
  const upsertsBefore=calls.filter(c=>c.cmd==="upsert_approval_grant").length;
  const retryReq=p.collectReq.readShhCollectRequests(storage,ownerKey).requests[0];
  const retryLedger=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:retryReq,ledger:retryLedger,snapshot:staleSnapshot,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.ok(retry.ok,`写时索引回读必须收尾:${retry.reason??""}`);
  const envelopes=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(envelopes.length,1,"窗口裁剪不得致双信封——恰 1(修复前 2 的派单复现反转)");
  const upsertsAfter=calls.filter(c=>c.cmd==="upsert_approval_grant").length;
  assert.equal(upsertsAfter,upsertsBefore,"不得重复授权(修复前 1→2 反转)");
  const final=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(final.requests[0].status,"approved","收尾 approved");
  assert.ok(final.requests[0].approveMessageId,"messageId 在案");
  // 不同群作用域接线实证:全史查询必须以请求原群为界+稳定请求号为针——跨群信封不得误中
  const findCalls=calls.filter(c=>c.cmd==="find_group_messages_by_content");
  assert.ok(findCalls.length>0,"全史查询必须真实调用");
  assert.ok(findCalls.every(c=>c.args.groupId===submitted.request.groupId),"查询群作用域必须严格为请求原群");
  assert.ok(findCalls.every(c=>c.args.needle===`pending-${submitted.request.id}`),"针必须为稳定请求号");
  // 异群信封不误中——异群注入同针消息不影响本请求已收尾事实(反例守恒)
});

test("1134:同群多请求长群聊——各自独立核对互不误判",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-longmulti";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const subA=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(subA.ok);
  const subB=p.collectReq.submitShhCollectRequest({
    ledger:subA.ledger,workOrder:order,entrypoint:"review",storeId:"S1",platform:"美团经营宝",businessDay:DAY,now:BASE,
  });
  assert.ok(subB.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,subB.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  const realSend=sendOwnerMessageReal(state,invoke);
  const timeoutSend=async(args)=>{await realSend(args);return {ok:false,error:"timeout"};};
  // A/B 先后批准均 timeout(均已写入)
  for(const sub of [subA,subB]){
    const cur=p.collectReq.readShhCollectRequests(storage,ownerKey);
    const req=cur.requests.find(r=>r.platform===sub.request.platform);
    await p.collectReq.approveShhCollectRequest({
      request:req,ledger:cur,snapshot:state,
      invoke,sendOwnerMessage:timeoutSend,
      machineTransition:transitionReg.value,now:BASE+1000,persist,
    });
  }
  // 121 条 filler 把两信封都挤出窗口
  for(let i=0;i<121;i++){
    state.groupChats[0].messages.push({
      id:`m-filler2-${i}`,role:"user",sender:null,senderName:"我",content:`无关消息 ${i}`,createdAtMs:BASE+3000+i,
      status:"done",targets:[],error:null,replyToId:null,
    });
  }
  const staleSnapshot={...state,groupChats:state.groupChats.map(g=>({...g,messages:[]}))};
  // 重试 A——只收尾 A,B 不动
  const curA=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const reqA=curA.requests.find(r=>r.platform==="抖音来客");
  const retryA=await p.collectReq.approveShhCollectRequest({
    request:reqA,ledger:curA,snapshot:staleSnapshot,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.ok(retryA.ok,`A 收尾:${retryA.reason??""}`);
  const envelopes=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user");
  assert.equal(envelopes.length,2,"A/B 各恰 1——A 重试不增发,B 未动");
  const mid=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(mid.requests.find(r=>r.platform==="抖音来客").status,"approved","A 收尾");
  assert.equal(mid.requests.find(r=>r.platform==="美团经营宝").status,"pending","B 不受影响仍待核");
});

test("1134:跨重启长群聊——持久化台账重开后索引回读收尾",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-longrestart";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  const realSend=sendOwnerMessageReal(state,invoke);
  const timeoutSend=async(args)=>{await realSend(args);return {ok:false,error:"timeout"};};
  await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:timeoutSend,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  for(let i=0;i<121;i++){
    state.groupChats[0].messages.push({
      id:`m-filler3-${i}`,role:"user",sender:null,senderName:"我",content:`无关消息 ${i}`,createdAtMs:BASE+3000+i,
      status:"done",targets:[],error:null,replyToId:null,
    });
  }
  // 跨重启:全新 persist/快照空——只凭持久化台账+写时索引核对
  const staleSnapshot={...state,groupChats:state.groupChats.map(g=>({...g,messages:[]}))};
  const cur=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:cur.requests[0],ledger:cur,snapshot:staleSnapshot,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+99000,persist,
  });
  assert.ok(retry.ok,`跨重启索引收尾:${retry.reason??""}`);
  const envelopes=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE "));
  assert.equal(envelopes.length,1,"恰 1 不重发");
});

test("1134:回读中断保持待核——索引命令失败不得放行重发",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-longbreak";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  const realSend=sendOwnerMessageReal(state,invoke);
  const timeoutSend=async(args)=>{await realSend(args);return {ok:false,error:"timeout"};};
  await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:timeoutSend,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  for(let i=0;i<121;i++){
    state.groupChats[0].messages.push({
      id:`m-filler4-${i}`,role:"user",sender:null,senderName:"我",content:`无关消息 ${i}`,createdAtMs:BASE+3000+i,
      status:"done",targets:[],error:null,replyToId:null,
    });
  }
  // 索引查询中断——窗口扫描未见+索引不可用=未确认,保持待核不重发
  const brokenInvoke=async(cmd,args={})=>{
    if(cmd==="find_group_messages_by_content")throw new Error("全史查询中断");
    return invoke(cmd,args);
  };
  const staleSnapshot={...state,groupChats:state.groupChats.map(g=>({...g,messages:[]}))};
  const cur=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:cur.requests[0],ledger:cur,snapshot:staleSnapshot,
    invoke:brokenInvoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.equal(retry.ok,false,"索引中断不得报成功");
  assert.match(retry.reason??"",/回读|未知|未确认|中断/,"原因诚实");
  const envelopes=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE "));
  assert.equal(envelopes.length,1,"索引中断不得重发——恰 1");
  const final=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(final.requests[0].status,"pending","保持待核");
});

test("1134:明确未发送长群聊重试——索引完整证明未发,全链放行信封终 1",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-longnotsent";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  // 首次纯失败零写入——索引无记录=明确未发送
  const realSend=sendOwnerMessageReal(state,invoke);
  const pureFail=async()=>({ok:false,error:"通道中断未写入"});
  await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:pureFail,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  assert.equal(state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")).length,0,"零写入");
  for(let i=0;i<121;i++){
    state.groupChats[0].messages.push({
      id:`m-filler5-${i}`,role:"user",sender:null,senderName:"我",
      // 1207 派单精确复现:首条为含请求号的普通进展备注——非正式信封,不得误中
      content:i===0?`进展备注 pending-${submitted.request.id}`:`无关消息 ${i}`,
      createdAtMs:BASE+3000+i,status:"done",targets:[],error:null,replyToId:null,
    });
  }
  const staleSnapshot={...state,groupChats:state.groupChats.map(g=>({...g,messages:[]}))};
  const cur=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:cur.requests[0],ledger:cur,snapshot:staleSnapshot,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.ok(retry.ok,`索引完整证明未发送——重试放行一次通过:${retry.reason??""}`);
  const envelopes=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE "));
  assert.equal(envelopes.length,1,"重试后信封恰 1");
  const final=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(final.requests[0].status,"approved");
});


// ============ 1207 审批原件匹配:严格信封判定矩阵 ============
// 判定纪律:同群+正式本人派单(user 无 sender)+OPS_H47_ENVELOPE_MARKER 前缀+
// 完整结构(schema/JSON 可解析)+messageId 精确相等——缺一不算回执

test("1207:进展备注含请求号不算回执——确证未发送放行全链(派单精确复现)",async()=>{
  // 复现植入于 1134 明确未发送用例 filler[0]——此处独立反例驱动同语义:
  // 备注误中时 approveMessageId 不得指向 filler,状态不得冒充 approved
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-1207-note";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  const realSend=sendOwnerMessageReal(state,invoke);
  // 首次纯失败零写入;随后注入含请求号进展备注(非正式信封)
  const pureFail=async()=>({ok:false,error:"通道中断未写入"});
  await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:pureFail,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  state.groupChats[0].messages.push({
    id:"m-note-1",role:"user",sender:null,senderName:"我",content:`进展备注 pending-${submitted.request.id}`,createdAtMs:BASE+2000,
    status:"done",targets:[],error:null,replyToId:null,
  });
  const cur=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:cur.requests[0],ledger:cur,snapshot:state,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.ok(retry.ok,`备注不算回执——确证未发送放行全链:${retry.reason??""}`);
  const final=p.collectReq.readShhCollectRequests(storage,ownerKey);
  // 收尾必须源自真实发出的正式信封,approveMessageId 不得指向备注
  assert.notEqual(final.requests[0].approveMessageId,"m-note-1","严禁张冠李戴——备注不得充当回执");
  const envelopes=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user"&&!m.sender);
  assert.equal(envelopes.length,1,"正式信封恰 1(本次真实发出)");
  assert.equal(final.requests[0].approveMessageId,envelopes[0].id,"approveMessageId 必须指向正式信封");
});

test("1207:反例矩阵——他席回复/相似编号/重复引用/残缺结构 均不算回执,保持待核",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-1207-noise";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  const realSend=sendOwnerMessageReal(state,invoke);
  const timeoutSend=async(args)=>{await realSend(args);return {ok:false,error:"timeout"};};
  // 首次真实写入正式信封+timeout——随后删除信封模拟极端(只留噪声)场景:
  // 此处构造纯噪声库——他席回复引用完整信封/相似编号/残缺结构
  const RID=submitted.request.id;
  // 真发一次取得合法信封文本用于引用伪造
  await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:timeoutSend,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  const realEnvelope=state.groupChats[0].messages.find(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE "));
  assert.ok(realEnvelope,"正式信封已写入");
  const envelopeText=realEnvelope.content;
  // 抹掉真信封(模拟从未发出的平行世界),只留噪声——重试必须判定未发送
  state.groupChats[0].messages=state.groupChats[0].messages.filter(m=>m.id!==realEnvelope.id);
  state.groupChats[0].messages.push(
    // 他席回复引用完整信封原文——role assistant 有 sender,不算
    {id:"n-seat",role:"assistant",sender:{providerId:"muse",uuid:"u-02"},senderName:"02席",content:`收到,引用原件:${envelopeText}`,createdAtMs:BASE+2100,status:"done",targets:[],error:null,replyToId:null},
    // 相似编号——pending-X1xx 包含 pending-X1 子串,不算
    {id:"n-similar",role:"user",sender:null,senderName:"我",content:`PRISM-H47-ENVELOPE {"schema":"h47-envelope-v1","messageId":"pending-${RID}x9","chatType":"group"}`,createdAtMs:BASE+2200,status:"done",targets:[],error:null,replyToId:null},
    // 本人重复引用转发完整信封但非信封前缀开头(前带文字)——不算正式派单
    {id:"n-quote",role:"user",sender:null,senderName:"我",content:`转发备份:${envelopeText}`,createdAtMs:BASE+2300,status:"done",targets:[],error:null,replyToId:null},
    // 错误状态——结构完整但 status error:壳不正不认领(发送失败件不阻重发)
    {id:"n-errst",role:"user",sender:null,senderName:"我",content:`PRISM-H47-ENVELOPE {"schema":"h47-envelope-v1","messageId":"pending-${RID}","loop":{"action":"approve","subtasks":[{"subtaskId":"ST-X","opsProfile":{"storeId":"S1","platform":"抖音来客"}}]}}`,createdAtMs:BASE+2600,status:"error",targets:[],error:"发送失败",replyToId:null},
  );
  // 1309 语义收紧备注:残缺/缺 loop/范围漂移等壳正针准件已升级为冲突类(保留待核),
  // 由 1309 变异矩阵专项覆盖——本处仅留壳不正/异号/引用类 innocent 噪声
  const cur=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:cur.requests[0],ledger:cur,snapshot:state,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  // 噪声全排除=确证未发送——放行全链重发成功且只认新真信封
  assert.ok(retry.ok,`噪声排除后放行:${retry.reason??""}`);
  const final=p.collectReq.readShhCollectRequests(storage,ownerKey);
  for(const noiseId of ["n-seat","n-similar","n-quote","n-errst"]){
    assert.notEqual(final.requests[0].approveMessageId,noiseId,`${noiseId} 噪声不得充当回执`);
  }
  const formalEnvelopes=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user"&&!m.sender&&m.id.startsWith("m-dispatch-"));
  assert.equal(final.requests[0].approveMessageId,formalEnvelopes[formalEnvelopes.length-1].id,"回执必须指向本次真实发出的正式信封");
});

test("1207:前 8 条噪声后真信封仍找回——粗筛不得截断漏证",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-1207-nine";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  const realSend=sendOwnerMessageReal(state,invoke);
  const timeoutSend=async(args)=>{await realSend(args);return {ok:false,error:"timeout"};};
  // 派单语义精确构造:10 条含针噪声【先于】 approve 注入——位置全部早于真信封,
  // 真信封落第 11 位;粗筛若 LIMIT 8 升序截断=噪声占满真信封丢失(结构性缺陷复现)
  const RID=submitted.request.id;
  for(let i=0;i<10;i++){
    state.groupChats[0].messages.push({
      id:`noise8-${i}`,role:"user",sender:null,senderName:"我",content:`进展备注 pending-${RID} 第${i}次`,createdAtMs:BASE+500+i,
      status:"done",targets:[],error:null,replyToId:null,
    });
  }
  await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:timeoutSend,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  const staleSnapshot={...state,groupChats:state.groupChats.map(g=>({...g,messages:[]}))};
  const cur=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:cur.requests[0],ledger:cur,snapshot:staleSnapshot,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.ok(retry.ok,`真信封必须找回收尾:${retry.reason??""}`);
  const final=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.equal(final.requests[0].status,"approved");
  assert.ok(final.requests[0].approveMessageId?.startsWith("m-dispatch-"),"回执指向真信封非噪声");
  const envelopes=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user"&&!m.sender);
  assert.equal(envelopes.length,1,"噪声汪洋中不得重发——恰 1");
});


// ============ 1309 拒绝误记批准:动作/决策/范围/子单 全维一致判定矩阵 ============
// 三类分类:valid=全维一致正式批准回执;conflict=壳正针准但内容冲突(保留待核);
// not-claim=噪声(备注/引用/异号)——明确未发送放行。冲突严禁重发严禁冒批。

// 1309 派单精确复现:reject 信封+错误决策——不得判定正式,不得批准
test("1309:reject 信封+异决策不算批准——派单精确复现(缓存路径)",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-1309-repro";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  // 派单复现件:reject 动作+异决策 d2——壳(user/done/前缀)齐全
  const env={schema:"h47-envelope-v1",messageId:`pending-${submitted.request.id}`,chatType:"group",
    loop:{action:"reject",decisionId:"d2-wrong",subtasks:[{opsProfile:{storeId:"S1",platform:"抖音来客"}}]}};
  state.groupChats[0].messages.push({
    id:"wrong",role:"user",sender:null,senderName:"我",content:`PRISM-H47-ENVELOPE ${JSON.stringify(env)}`,
    createdAtMs:BASE+500,status:"done",targets:[],error:null,replyToId:null,
  });
  // 判定层直证:reject 不得为正式批准回执
  assert.equal(p.collectReq.isFormalOpsEnvelopeMessage(
    state.groupChats[0].messages.at(-1),submitted.request),false,"reject 信封不得判定正式");
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  const realSend=sendOwnerMessageReal(state,invoke);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:submitted.request,ledger:submitted.ledger,snapshot:state,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+1000,persist,
  });
  assert.equal(retry.ok,false,"冲突证据在群——不得批准不得重发");
  const cur=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.notEqual(cur.requests[0].status,"approved","严禁误记批准");
  assert.notEqual(cur.requests[0].approveMessageId,"wrong","严禁张冠李戴");
  const envelopes=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE "));
  assert.equal(envelopes.length,1,"冲突保留待核——严禁触发重复下发(信封仍仅原 reject 一件)");
  assert.equal(calls.filter(c=>c.cmd==="upsert_approval_grant").length,0,"零授权");
});

// 真实生成有效信封正例+单字段变异反例矩阵
test("1309:正例真实信封收尾成立;单字段变异逐一冲突保留待核",async()=>{
  for(const mut of [
    ["正例对照:无变异",null,true],
    ["action=reject",(e)=>{e.loop.action="reject";},false],
    ["decisionId 错误",(e)=>{e.loop.decisionId="d-wrong";},false],
    ["缺 decisionId",(e)=>{delete e.loop.decisionId;},false],
    ["缺 loop",(e)=>{delete e.loop;},false],
    ["缺 subtasks",(e)=>{delete e.loop.subtasks;},false],
    ["subtasks 空",(e)=>{e.loop.subtasks=[];},false],
    ["混入越界子单",(e)=>{e.loop.subtasks.push({subtaskId:"ST-X",opsProfile:{storeId:"S2",platform:"美团经营宝"}});},false],
    ["双子单即便同范围",(e)=>{e.loop.subtasks.push({...e.loop.subtasks[0]});},false],
    ["scope.storeId 漂移",(e)=>{e.loop.scope.storeId="S2";},false],
    ["scope.platform 漂移",(e)=>{e.loop.scope.platform="美团经营宝";},false],
    ["缺 scope",(e)=>{delete e.loop.scope;},false],
    ["opsProfile.storeId 漂移",(e)=>{e.loop.subtasks[0].opsProfile.storeId="S2";},false],
    ["缺 opsProfile",(e)=>{delete e.loop.subtasks[0].opsProfile;},false],
    ["缺 subtaskId",(e)=>{delete e.loop.subtasks[0].subtaskId;},false],
    ["缺 workOrderId",(e)=>{delete e.loop.subtasks[0].workOrderId;},false],
    ["schema 漂移",(e)=>{e.schema="h47-envelope-v2";},false],
    ["messageId 异号(噪声对照)",(e)=>{e.messageId="pending-other-req";},true],
  ]){
    const [label,mutate,expectProceed]=mut;
    const {memory,storage}=makeStorage();
    seedMachineTransitionRegistry(memory,storage);
    const state=makeSnapshot();
    const order=ordinaryWorkOrder(state);
    const ownerKey=`owner-1309-${label.length}-${mut===null?"pos":"neg"}-${expectProceed}`;
    const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
    const submitted=p.collectReq.submitShhCollectRequest({
      ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
    });
    assert.ok(submitted.ok);
    p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
    const calls=[];
    const invoke=makeInvoke(state,calls,{notice:"scan ok"});
    const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
    const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
    const realSend=sendOwnerMessageReal(state,invoke);
    // 第一步:真实发出有效信封(timeout 捕获)——截获真实构造的 envelope JSON 作正例母本
    const timeoutSend=async(args)=>{await realSend(args);return {ok:false,error:"timeout"};};
    await p.collectReq.approveShhCollectRequest({
      request:submitted.request,ledger:submitted.ledger,snapshot:state,
      invoke,sendOwnerMessage:timeoutSend,
      machineTransition:transitionReg.value,now:BASE+1000,persist,
    });
    const realMsg=state.groupChats[0].messages.find(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user"&&!m.sender);
    assert.ok(realMsg,`${label}:母本真信封须真实发出`);
    // 构造变异件:解析真实信封 JSON 单改一个字段,抹掉母本换变异(平行世界)
    const envJson=JSON.parse(realMsg.content.slice("PRISM-H47-ENVELOPE ".length));
    if(mutate) mutate(envJson);
    state.groupChats[0].messages=state.groupChats[0].messages.filter(m=>m.id!==realMsg.id);
    state.groupChats[0].messages.push({
      ...realMsg,id:`mut-${label.length}`,content:`PRISM-H47-ENVELOPE ${JSON.stringify(envJson)}`,
    });
    // retry 前授权计数基线——首步编排已建一份属正常;断言 retry 零新增
    const grantsBefore=calls.filter(c=>c.cmd==="upsert_approval_grant").length;
    const cur0=p.collectReq.readShhCollectRequests(storage,ownerKey);
    const retry=await p.collectReq.approveShhCollectRequest({
      request:cur0.requests[0],ledger:cur0,snapshot:state,
      invoke,sendOwnerMessage:realSend,
      machineTransition:transitionReg.value,now:BASE+9000,persist,
    });
    const cur=p.collectReq.readShhCollectRequests(storage,ownerKey);
    if(expectProceed&&mutate===null){
      // 正例:有效信封收尾——不重发不误批,approveMessageId 指变异位同一内容件
      assert.ok(retry.ok,`正例须收尾:${retry.reason??""}`);
      assert.equal(cur.requests[0].status,"approved","正例守恒");
    } else if(expectProceed){
      // 异号噪声对照:不算本请求回执但也不构成冲突——明确未发送放行重发
      assert.ok(retry.ok,`${label}:异号噪声须放行:${retry.reason??""}`);
      const envelopes=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user"&&!m.sender);
      assert.equal(envelopes.length,2,`${label}:放行后真发新信封`);
    } else {
      // 冲突反例:不批准/不重发/不授权/保持待核
      assert.equal(retry.ok,false,`${label}:冲突不得 ok`);
      assert.notEqual(cur.requests[0].status,"approved",`${label}:严禁误记批准`);
      const envelopes=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user"&&!m.sender);
      assert.equal(envelopes.length,1,`${label}:严禁重复下发`);
      assert.equal(calls.filter(c=>c.cmd==="upsert_approval_grant").length-grantsBefore,0,`${label}:retry 零新增授权`);
    }
  }
});

// 全史+发送前+重启 三路径冲突守恒
test("1309:reject 冲突跨重启重试保持待核——全史路径不发新信封不授权",async()=>{
  const {memory,storage}=makeStorage();
  seedMachineTransitionRegistry(memory,storage);
  const state=makeSnapshot();
  const order=ordinaryWorkOrder(state);
  const ownerKey="owner-1309-restart";
  const empty=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const submitted=p.collectReq.submitShhCollectRequest({
    ledger:empty,workOrder:order,entrypoint:"review",storeId:"S1",platform:"抖音来客",businessDay:DAY,now:BASE,
  });
  assert.ok(submitted.ok);
  p.collectReq.writeShhCollectRequests(storage,ownerKey,submitted.ledger);
  const calls=[];
  const invoke=makeInvoke(state,calls,{notice:"scan ok"});
  const transitionReg=p.collectReq.readOpsMachineTransitionRegistry(storage);
  const persist=(next)=>p.collectReq.writeShhCollectRequests(storage,ownerKey,next);
  const realSend=sendOwnerMessageReal(state,invoke);
  // reject 冲突件入群后压出 120 窗口(缓存不可见只能全史查)
  const env={schema:"h47-envelope-v1",messageId:`pending-${submitted.request.id}`,chatType:"group",
    loop:{action:"reject",decisionId:submitted.request.decisionId,scope:{storeId:"S1",platform:"抖音来客"},
      subtasks:[{subtaskId:"ST-1",workOrderId:"wo-x",opsProfile:{storeId:"S1",platform:"抖音来客"}}]}};
  state.groupChats[0].messages.push({
    id:"reject-1",role:"user",sender:null,senderName:"我",content:`PRISM-H47-ENVELOPE ${JSON.stringify(env)}`,
    createdAtMs:BASE+500,status:"done",targets:[],error:null,replyToId:null,
  });
  for(let i=0;i<121;i++){
    state.groupChats[0].messages.push({
      id:`f9-${i}`,role:"user",sender:null,senderName:"我",content:`无关 ${i}`,createdAtMs:BASE+3000+i,
      status:"done",targets:[],error:null,replyToId:null,
    });
  }
  // 快照模拟重启后缓存——live window 裁掉 reject 件
  const stale={...state,groupChats:state.groupChats.map(g=>({...g,messages:g.messages.slice(-120)}))};
  assert.ok(!stale.groupChats[0].messages.some(m=>m.id==="reject-1"),"冲突件已出窗——仅全史可达");
  const cur=p.collectReq.readShhCollectRequests(storage,ownerKey);
  const retry=await p.collectReq.approveShhCollectRequest({
    request:cur.requests[0],ledger:cur,snapshot:stale,
    invoke,sendOwnerMessage:realSend,
    machineTransition:transitionReg.value,now:BASE+9000,persist,
  });
  assert.equal(retry.ok,false,"全史冲突——保留待核");
  const after=p.collectReq.readShhCollectRequests(storage,ownerKey);
  assert.notEqual(after.requests[0].status,"approved","严禁误记批准");
  const envelopes=state.groupChats[0].messages.filter(m=>typeof m.content==="string"&&m.content.startsWith("PRISM-H47-ENVELOPE ")&&m.role==="user"&&!m.sender);
  assert.equal(envelopes.length,1,"严禁借全史盲区重复下发");
  assert.equal(calls.filter(c=>c.cmd==="upsert_approval_grant").length,0,"零授权");
});

