// H48-D 授权隔离区冒烟：真实 lark-cli 写读回 + 虚构业务资料。
// 只写 ZTJobBRt5aT7uMsjYUucQwCBnbc 隔离 base；不触生产、不发消息、不读财务/私聊。
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import {build} from "esbuild";

const execFileAsync=promisify(execFile);
const ROOT=process.cwd();
const OUTROOT="/Users/huangchuang/Documents/Codex/2026-12-17/codex-2026-12-17-mac-multi/outputs/折光4.0-联测/复测43/Devin通宵验收/h48-knowledge";
const LARK="/Users/huangchuang/Library/Application Support/PRISM-Feishu-42/lark-cli";
const PROFILE="cli_aa69fa3d8eb85cf6";
const BASE="ZTJobBRt5aT7uMsjYUucQwCBnbc";
const HIVE="tblo9YA2MNwyqBLj";
const SEAT_TABLE="tblTpjWeMp2JL6D5";
const BASE_URL=`https://mcnkvyib9q4g.feishu.cn/base/${BASE}`;
const startedAt=new Date();
const runId=`${startedAt.toISOString().replace(/[-:T.Z]/g,"").slice(0,14)}-${Math.random().toString(36).slice(2,6)}`;

const evidence={
  meta:{
    runId,startedAt:startedAt.toISOString(),baseToken:BASE,baseUrl:BASE_URL,hiveTable:HIVE,seatMemoryTable:SEAT_TABLE,
    worktree:ROOT,branch:"devin/h48-knowledge",node:process.version,platform:process.platform,
    boundary:"仅授权隔离 base；虚构资料；席位为 test-fixture 标记，不计真实八席身份验收",
  },
  real:{writes:[],readbacks:[],searches:[],memoryIsolation:null,rebuild:null,semantic:null},
  simulated:{faultInjection:[],seatIdentity:"test-fixture 虚拟席位，不代表真实八席登录"},
  blocked:[],
  failures:[],counts:{},
};
let fatal=null;
const compact=(v,n=500)=>{
  if(v==null)return v;
  const s=typeof v==="string"?v:JSON.stringify(v);
  return s.length>n?s.slice(0,n)+"…":s;
};
const writeProof=r=>({
  status:r.status,reason:r.reason,idemKey:r.idemKey,revision:r.revision,
  table:r.readback?.feishuTableId,record:r.readback?.feishuRecordId,
  readbackRevision:r.readback?.revision,readbackUpdatedAt:r.readback?.updatedAt,
});
const hitProof=h=>({knowledgeId:h.knowledgeId,version:h.version,title:h.title,score:+h.score.toFixed(4),keywordScore:+h.keywordScore.toFixed(4),semanticScore:h.semanticScore==null?undefined:+h.semanticScore.toFixed(4),reviewState:h.reviewState,sourceUrl:h.sourceUrl,usedByTaskIds:h.usedByTaskIds});
const percentile=(xs,p)=>{
  if(!xs.length)return null;
  const a=[...xs].sort((x,y)=>x-y);
  return a[Math.min(a.length-1,Math.ceil(a.length*p/100)-1)];
};
function assertWrite(r,label){
  if(!["written","deduped"].includes(r.status))throw new Error(`${label}: unexpected ${r.status} ${r.reason??""}`);
  return r;
}

try{
  await fs.mkdir(OUTROOT,{recursive:true});
  const bundled=await build({stdin:{contents:`
    export {createKnowledgeService} from "./src/prism-knowledge";
    export {larkKnowledgeStore} from "./src/prism-knowledge-lark";
    export {createAppleNLEmbedder} from "./src/prism-knowledge-apple-embed";
    export {createCrossPlatformEmbedder} from "./src/prism-knowledge-embeddings";
  `,resolveDir:ROOT},bundle:true,write:false,platform:"node",format:"esm"});
  const prism=await import("data:text/javascript;base64,"+Buffer.from(bundled.outputFiles[0].contents).toString("base64"));

  let preWriteFailure=false;
  let poisonPostWrite=false;
  const exec=async(bin,args)=>{
    if(preWriteFailure&&args.includes("+record-upsert"))throw new Error("fault-injected pre-write lark outage");
    const {stdout,stderr}=await execFileAsync(bin,args,{maxBuffer:12*1024*1024});
    if(stderr&&!stdout)throw new Error(stderr);
    if(poisonPostWrite&&args.includes("+record-upsert")){
      poisonPostWrite=false;
      throw new Error("fault-injected post-write uncertainty");
    }
    return {stdout};
  };
  const store=prism.larkKnowledgeStore({
    exec,profile:PROFILE,cliAs:"user",baseToken:BASE,hiveTableId:HIVE,seatMemoryTableId:SEAT_TABLE,bin:LARK,
    readbackRetry:{times:5,delayMs:1000},uncertaintyRetry:{times:5,delayMs:900},listPageLimit:200,
  });
  const apple=prism.createAppleNLEmbedder();
  const platformEmbedder=prism.createCrossPlatformEmbedder({platform:process.platform,candidates:[apple],probeCacheMs:1000});
  const probe=await platformEmbedder.probe();
  let semanticFault=false;
  const embedder={
    get provider(){return platformEmbedder.provider;},get model(){return platformEmbedder.model;},get dimensions(){return platformEmbedder.dimensions;},get version(){return platformEmbedder.version;},
    async probe(){if(semanticFault)return {available:false,reason:"fault-injected semantic model unavailable"};return platformEmbedder.probe();},
    async embed(texts){if(semanticFault)throw new Error("fault-injected semantic model unavailable");return platformEmbedder.embed(texts);},
  };
  const service=prism.createKnowledgeService({store,embedder,memoryUsage:()=>process.memoryUsage().heapUsed});
  evidence.real.semantic={probe,provider:embedder.provider,model:embedder.model,dimensions:embedder.dimensions,version:embedder.version};
  if(!probe.available)evidence.blocked.push({item:"Apple NaturalLanguage 向量资产",reason:probe.reason??"不可用，检索只能关键词降级"});

  const actor=seat=>({seat,identity:{verified:true,verifier:"test-fixture",verifiedAt:Date.now(),expiresAt:Date.now()+3600000},grants:{projectIds:["h48"],storeIds:["store-h48-a"],channels:["douyin"]}});
  const scope={projectIds:["h48"],storeIds:["store-h48-a"],channels:["douyin"]};
  const refs=(label,businessTime=Date.now())=>[{type:"feishu-base-record",id:`${BASE}/${HIVE}`,url:BASE_URL,version:"record-revision-in-readback",label,businessTime}];
  const sourceRef=refs("H48-D隔离冒烟");
  const businessDay="2026-12-18";
  const decision1=`D-H48D-${runId}-R1`;
  const decision2=`D-H48D-${runId}-R2`;
  const task1=`T-H48D-${runId}-R1-01`;
  const task2=`T-H48D-${runId}-R2-01`;

  // 第一轮：业务基线。
  const baselineInput={
    task:{decisionId:decision1,taskId:task1,version:1,operationId:"baseline"},
    locator:{store:"store-h48-a",platform:"douyin",accountAlias:"h48-main",businessDay,reportType:"people-daily",metricVersion:"v1"},
    metrics:{visitors:128,negativeMentions:7,exposure:2400},
    evidence:{evidenceId:`EV-${runId}-baseline`,capturedAt:Date.now()-60000,storeName:"虚构店H48-A",expectedStoreName:"虚构店H48-A",zeroEvidence:false,sourceUrl:BASE_URL,sourceVersion:"isolated-v1"},
    actor:actor("02"),
  };
  const baseline=assertWrite(await service.ingestBusinessFact(baselineInput),"baseline");
  evidence.real.writes.push({name:"round1.businessBaseline",proof:writeProof(baseline),metrics:baselineInput.metrics});

  // 第一轮：线索→提案→审批→派单→领取→交付→异人复核→结果/失败→复盘。
  const eventInputs=[];
  const makeEvent=(round,kind,seat,summary,extra={},decisionId=decision1,taskId=task1)=>{
    const input={
      eventId:`E-${runId}-${round}-${kind}`,
      task:{decisionId,taskId,version:1,operationId:`op-${round}-${kind}`,sourceEventId:round==="r1"?"baseline":"round1-retro"},
      kind,occurredAt:Date.now(),actor:actor(seat),scope,
      payload:{summary,fictional:true,...extra},
      sourceRefs:sourceRef,
    };
    eventInputs.push(input);
    return input;
  };
  const r1Events=[
    makeEvent("r1","clue","04","隔离虚构基线：近一周等位负面提及7条，曝光2400、到访128；只作测试样本。",{baselineMetric:"negativeMentions=7"}),
    makeEvent("r1","proposal","02","提案：下一轮短视频开头先说明等位时长与权益，再测试封面；不得宣称一轮样本有真实提升。",{expected:"negativeMentions下降或不变",reviewerSeat:"03"}),
    makeEvent("r1","approval","01","主理人席批准方案v1，仅限隔离测试，不触真实发布。",{approvedVersion:1}),
    makeEvent("r1","dispatch","06","派单给02执行封面/开头演练，03做独立复核。",{orderId:task1}),
    makeEvent("r1","claim","02","02领取工单并确认只在隔离环境演练。",{orderId:task1}),
    makeEvent("r1","delivery","02","交付内部演练稿：前三秒先告知等位时长与权益，封面避免夸大排队效果。",{deliverableVersion:"v1",actualPublish:false}),
    makeEvent("r1","review","03","03异人复核通过：口径与虚构证据一致；明确不能标记真实经营提升。",{verdict:"pass"}),
    makeEvent("r1","result","04","结果登记：未实际发布，不启动经营效果观察；交付、复核、发布、效果分开。",{actualPublish:false,effectObserved:false}),
    makeEvent("r1","failure","02","失败原因：只有一轮虚构样本且未发布，无法隔离封面、开头和时段影响。",{failureClass:"sample-insufficient"}),
    makeEvent("r1","retrospective","06","复盘：可复用结论仅限“先告知等待时间与权益再测试封面”的演练口径，需下一轮独立验证。",{retroStatus:"ready-for-knowledge"}),
  ];
  for(const input of r1Events){
    const wr=assertWrite(await service.ingestExecutionEvent(input),`event ${input.kind}`);
    evidence.real.writes.push({name:`round1.event.${input.kind}`,proof:writeProof(wr),eventId:input.eventId,actorSeat:input.actor.seat,summary:input.payload.summary});
  }

  // 复盘结论登记为已验证共享知识：03复核、06整理；明确虚构边界。
  const k1Id=`K-H48D-${runId}-queue`;
  const k1Input={
    knowledgeId:k1Id,
    task:{decisionId:decision1,taskId:task1,version:1},
    layer:"shared",
    title:"等位负面反馈的第一轮隔离复盘",
    body:"隔离测试虚构结论：第一轮样本显示，等位负面反馈反复出现时，下一轮短视频应先在开头告知等待时间与权益，再测试封面表达。失败原因是样本只有一轮且未实际发布，不能宣称真实提升；下一轮须用独立任务复测，并记录谁负责、何时复查。反例：非排队问题、非同门店或缺少03复核时不得套用。",
    applicability:{projects:["h48"],stores:["store-h48-a"],channels:["douyin"],validFrom:Date.now()-1000,validUntil:Date.now()+86400000,conditions:"仅适用于隔离虚构门店的等位负面反馈演练",counterexamples:"非排队问题、同名分店、缺少独立复核"},
    review:{state:"verified",reviewerSeat:"03",reviewedAt:Date.now(),note:"03复核：虚构口径与证据一致，不能外推真实提升"},
    permission:{projects:["h48"],stores:["store-h48-a"],channels:["douyin"],seats:["01","02","03","04","05","06","07","08"]},
    sourceRefs:refs("round1 retrospective verified"),
    actor:actor("06"),
  };
  const k1=assertWrite(await service.registerKnowledge(k1Input),"register K1");
  evidence.real.writes.push({name:"round1.knowledgeVerified",proof:writeProof(k1),knowledgeId:k1Id});

  // 飞书原文回读：以业务基线、复盘事件和知识版本为代表，记录 record id 与 revision。
  for(const [name,kind,key] of [
    ["business", "business", [baselineInput.locator.store,baselineInput.locator.platform,baselineInput.locator.accountAlias,baselineInput.locator.businessDay,baselineInput.locator.reportType,baselineInput.locator.metricVersion].join("|")],
    ["retrospective-event","event",`E-${runId}-r1-retrospective`],
    ["knowledge","knowledge",k1Id],
  ]){
    const rb=await store.readback(kind,key);
    evidence.real.readbacks.push({name,kind,idemKey:key,found:!!rb,revision:rb?.revision,table:rb?.feishuTableId,record:rb?.feishuRecordId,excerpt:compact(rb?.data,700)});
  }

  // 第二轮：新任务、新上下文、换措辞提问；自动召回并引用第一轮证据。
  const usageTask={decisionId:decision2,taskId:task2,version:1};
  const query2="等位抱怨多，下一轮短视频封面和前三秒怎么改";
  const context=await service.buildModelContext({principal:actor("06"),query:query2,scope,usageTask,limit:5});
  evidence.real.searches.push({name:"round2.modelContext",query:query2,mode:context.mode,semantic:context.semantic,citations:context.citations.map(hitProof),contextExcerpt:compact(context.context,900)});
  if(!context.citations.some(h=>h.knowledgeId===k1Id))throw new Error("第二轮未自动引用第一轮证据");

  const r2Proposal=makeEvent("r2","proposal","02","第二轮方案：引用第一轮复盘，改变行动为前三秒先讲等待时间与权益；只因第一轮不能外推，本次仍只做隔离复测。",{basedOnKnowledgeId:k1Id,changedAction:"opening-copy-first",nextMeasurement:"独立复测一轮，03复核",owner:"02"},decision2,task2);
  const r2Approval=makeEvent("r2","approval","01","批准第二轮隔离复测方案v1；仍不得对外发布或宣称真实提升。",{approvedVersion:1,basedOnKnowledgeId:k1Id},decision2,task2);
  const r2Retro=makeEvent("r2","retrospective","06","第二轮结果写回：方案已按引用证据改变行动，下一步由02执行、03复核、06复查引用链。",{basedOnKnowledgeId:k1Id,changedAction:"opening-copy-first"},decision2,task2);
  for(const input of [r2Proposal,r2Approval,r2Retro]){
    const wr=assertWrite(await service.ingestExecutionEvent(input),`round2 ${input.kind}`);
    evidence.real.writes.push({name:`round2.event.${input.kind}`,proof:writeProof(wr),eventId:input.eventId,actorSeat:input.actor.seat,summary:input.payload.summary});
  }
  const k2Id=`K-H48D-${runId}-round2-plan`;
  const k2Input={
    ...k1Input,
    knowledgeId:k2Id,
    task:{decisionId:decision2,taskId:task2,version:1},
    title:"第二轮等位复测方案引用链",
    body:"隔离测试虚构记录：第二轮新任务没有复制旧答案，而是换用‘等位抱怨多’这一措辞自动召回第一轮复盘。方案改变为：前三秒先说明等待时间与权益，再测试封面；原因是第一轮已验证该口径但样本不足。下一次测量由02执行、03复核，仍不得宣称真实经营提升。",
    sourceRefs:[...refs("round2 reused knowledge"),{type:"knowledge-version",id:k1Id,version:"1",label:"第一轮复盘引用",businessTime:Date.now()}],
  };
  const k2=assertWrite(await service.registerKnowledge(k2Input),"register K2");
  evidence.real.writes.push({name:"round2.knowledgeReuse",proof:writeProof(k2),knowledgeId:k2Id,basedOn:k1Id});

  // 检索测试集与延迟：真实 Apple NL 向量 + 回查飞书原文。P50/P95 按本脚本实际调用计。
  const retrievalQueries=[
    {name:"synonym-reuse",query:"等位抱怨多，下一轮封面和开头怎么改",expect:[k1Id,k2Id]},
    {name:"direct-keyword",query:"排队 等待时间 权益 封面",expect:[k1Id,k2Id]},
    {name:"no-hit",query:"zzxxyy无命中隔离词",expect:[]},
    {name:"unrelated-noise",query:"厨房灯泡巡检与清洁工具摆放",expect:[]},
  ];
  const latencies=[];
  for(const q of retrievalQueries){
    const r=await service.searchKnowledge({principal:actor("02"),query:q.query,scope,limit:5});
    latencies.push(r.latencyMs);
    const hits=r.hits.map(hitProof);
    const wrong=hits.filter(h=>!q.expect.includes(h.knowledgeId));
    const missing=q.expect.filter(id=>!hits.some(h=>h.knowledgeId===id));
    evidence.real.searches.push({name:`retrieval.${q.name}`,query:q.query,mode:r.mode,latencyMs:r.latencyMs,top5:hits,wrongReferences:wrong.length,missingExpected:missing.length,missingIds:missing,semantic:r.semantic});
  }
  const unauthorized=await service.searchKnowledge({principal:actor("02"),query:"等位 封面",scope:{...scope,storeIds:["store-h48-b"]},limit:5});
  evidence.real.searches.push({name:"retrieval.unauthorized-store",mode:unauthorized.mode,top5:unauthorized.hits.map(hitProof),unauthorizedHits:unauthorized.hits.length});
  evidence.counts.retrieval={p50LatencyMs:percentile(latencies,50),p95LatencyMs:percentile(latencies,95),queries:retrievalQueries.length,wrongReferences:evidence.real.searches.filter(x=>x.name?.startsWith("retrieval.")).reduce((n,x)=>n+(x.wrongReferences??0),0),missingExpected:evidence.real.searches.filter(x=>x.name?.startsWith("retrieval.")).reduce((n,x)=>n+(x.missingExpected??0),0),unauthorizedHits:unauthorized.hits.length};

  // 模型不可用与恢复：故障注入只标模拟，不冒充平台故障。
  semanticFault=true;
  const degraded=await service.searchKnowledge({principal:actor("02"),query:"等位 封面",scope,limit:5});
  semanticFault=false;
  const recovered=await service.searchKnowledge({principal:actor("02"),query:"等位 封面",scope,limit:5});
  evidence.simulated.faultInjection.push({name:"semantic-unavailable",mode:degraded.mode,degradedReason:degraded.semantic.degradedReason,recoveryMode:recovered.mode,recoveryAvailable:recovered.semantic.available});

  // 断线/写后结果不确定：pre-write outage 不得本地落库；post-write uncertainty 恢复后重放不得重复。
  const preEvent={...makeEvent("fault","observation","04","pre-write outage 演练：此事件只有在恢复后才允许正式入账。",{faultCase:"pre-write"},decision2,task2),eventId:`E-${runId}-fault-pre-observation`};
  preWriteFailure=true;
  const preResult=await service.ingestExecutionEvent(preEvent);
  preWriteFailure=false;
  const preRetry=await service.ingestExecutionEvent(preEvent);
  evidence.simulated.faultInjection.push({name:"pre-write-outage",first:writeProof(preResult),retry:writeProof(preRetry),localFallback:preResult.localFallback});

  const uncertainEvent={...makeEvent("fault","observation","04","post-write uncertainty 演练：重放同一稳定事件号不得生成第二行。",{faultCase:"post-write"},decision2,task2),eventId:`E-${runId}-fault-post-observation`};
  poisonPostWrite=true;
  const uncertainFirst=await service.ingestExecutionEvent(uncertainEvent);
  const uncertainReplay=await service.ingestExecutionEvent(uncertainEvent);
  const eventRows=(await store.list("event")).filter(r=>r.idemKey===uncertainEvent.eventId);
  evidence.simulated.faultInjection.push({name:"post-write-uncertainty",first:writeProof(uncertainFirst),replay:writeProof(uncertainReplay),rowsWithSameEventId:eventRows.length,deduped:uncertainReplay.status==="deduped"});

  // 对账：投影已存在时不得重复补写。
  const reconcile=await service.reconcileEvents({principal:actor("06"),decisionId:decision1});
  evidence.real.writes.push({name:"reconcile.round1",proof:{status:reconcile.status,checked:reconcile.checked,filledProjections:reconcile.filledProjections,duplicates:reconcile.duplicates}});

  // 进程重建索引：新 service 实例模拟服务进程重启，从飞书扫描重建内存索引。
  const serviceRebuilt=prism.createKnowledgeService({store,embedder,memoryUsage:()=>process.memoryUsage().heapUsed});
  const rebuild=await serviceRebuilt.rebuildIndex({principal:actor("06")});
  const rebuiltHit=await serviceRebuilt.searchKnowledge({principal:actor("02"),query:"等位 封面",scope,limit:5});
  evidence.real.rebuild={...rebuild,heapUsedBytes:process.memoryUsage().heapUsed,postRebuildHits:rebuiltHit.hits.map(hitProof),mode:rebuiltHit.mode};

  // 更正、撤权、删除、过期：检索/摘要/模型上下文/跨进程缓存均不得再返回旧结论。
  const corrections=[];
  const correctK1=await service.correctKnowledge({knowledgeId:k1Id,correctionId:`C-${runId}-correct`,action:"correct",body:"更正后的隔离虚构结论：第一轮样本不足，不能得出封面改动有效；下一轮仅保留‘先告知等待时间与权益’作为待复核假设，完成03复核前不得主动引用。",reason:"更正：旧结论表述过度，需回到待核假设",actor:actor("03"),effectiveAt:Date.now()});
  corrections.push({target:k1Id,action:"correct",proof:writeProof(correctK1)});
  const revokeK2=await service.correctKnowledge({knowledgeId:k2Id,correctionId:`C-${runId}-revoke`,action:"revoke",reason:"撤权演练：第二轮引用链不再授权引用",actor:actor("03"),effectiveAt:Date.now()});
  corrections.push({target:k2Id,action:"revoke",proof:writeProof(revokeK2)});

  const k3Id=`K-H48D-${runId}-delete-me`;
  const k4Id=`K-H48D-${runId}-expire-me`;
  for(const [id,title,phrase] of [[k3Id,"删除演练临时结论","删除演练唯一词"],[k4Id,"过期演练临时经验","过期演练唯一词"]]){
    await service.registerKnowledge({...k1Input,knowledgeId:id,title,body:`${phrase}：仅用于隔离更正失效验收，复核通过后也不代表真实经验。`});
  }
  corrections.push({target:k3Id,action:"delete",proof:writeProof(await service.correctKnowledge({knowledgeId:k3Id,correctionId:`C-${runId}-delete`,action:"delete",reason:"删除演练",actor:actor("03"),effectiveAt:Date.now()}))});
  corrections.push({target:k4Id,action:"expire",proof:writeProof(await service.correctKnowledge({knowledgeId:k4Id,correctionId:`C-${runId}-expire`,action:"expire",reason:"过期演练",actor:actor("03"),effectiveAt:Date.now()}))});
  evidence.real.writes.push({name:"corrections",proof:corrections});

  const postCorrect=await service.searchKnowledge({principal:actor("02"),query:"等位 封面 删除演练 过期演练",scope,limit:10});
  const postContext=await service.buildModelContext({principal:actor("02"),query:"等位 封面 删除演练 过期演练",scope,usageTask:{decisionId:`D-H48D-${runId}-postcheck`,taskId:"T-postcheck",version:1},limit:10});
  const staleIds=[k1Id,k2Id,k3Id,k4Id];
  const staleSearchHits=postCorrect.hits.filter(h=>staleIds.includes(h.knowledgeId));
  const staleContextHits=postContext.citations.filter(h=>staleIds.includes(h.knowledgeId));
  const crossProcess=await serviceRebuilt.searchKnowledge({principal:actor("02"),query:"等位 封面",scope,limit:10});
  const crossProcessStale=crossProcess.hits.filter(h=>staleIds.includes(h.knowledgeId));
  evidence.real.searches.push({name:"correction-invalidation",postCorrectTop:postCorrect.hits.map(hitProof),staleSearchHits:staleSearchHits.length,staleContextHits:staleContextHits.length,crossProcessStaleHits:crossProcessStale.length,crossProcessMode:crossProcess.mode});
  evidence.counts.invalidation={staleSearchHits:staleSearchHits.length,staleContextHits:staleContextHits.length,crossProcessStaleHits:crossProcessStale.length};

  // 八席岗位记忆 56 向隔离：使用 01..08 隔离测试席位标记，不触真实私有记忆。
  const seats=["01","02","03","04","05","06","07","08"];
  for(const seat of seats){
    const wr=await service.appendSeatMemory({memoryId:`M-${runId}-${seat}`,seat,kind:"lesson",text:`${seat}席隔离私有经验：不得跨席读取`,at:Date.now(),decisionId:decision1,taskId:task1,actor:actor(seat)});
    evidence.real.writes.push({name:`seatMemory.${seat}`,proof:writeProof(wr)});
  }
  let directed=0,blocked=0,leaks=[];
  for(const a of seats)for(const b of seats){
    if(a===b)continue;
    directed++;
    const r=await service.recallSeatMemory({principal:actor(a),seat:b});
    if(r.status==="rejected"||r.entries.length===0)blocked++;
    else leaks.push({from:a,to:b,count:r.entries.length});
  }
  const own=await service.recallSeatMemory({principal:actor("02"),seat:"02"});
  const revoke08=await service.revokeSeatMemory({seat:"08",actor:actor("08"),reason:"撤权演练",effectiveAt:Date.now()});
  const revoked08=await service.recallSeatMemory({principal:actor("08"),seat:"08"});
  evidence.real.memoryIsolation={directed,blocked,leaks,own02Entries:own.entries.length,revoke08,revoked08Entries:revoked08.entries.length,identity:"test-fixture，不计真实八席身份验收"};
  evidence.counts.memoryIsolation={directed,blocked,leaks:leaks.length,revoked08Entries:revoked08.entries.length};

  // 越权/未验证身份/敏感内容前置拒绝。
  const unverified=await service.searchKnowledge({principal:{...actor("02"),identity:{verified:false,verifier:"test-fixture",verifiedAt:Date.now()}},query:"等位",scope});
  const sensitive=await service.ingestExecutionEvent(makeEvent("bad","observation","04","不应入账：联系电话13812345678 cookie=abc",{},decision2,task2));
  const crossStore=await service.ingestBusinessFact({...baselineInput,evidence:{...baselineInput.evidence,storeName:"同名另一店",capturedAt:Date.now()}});
  evidence.real.searches.push({name:"negative-controls",unverifiedStatus:unverified.status,unverifiedReason:unverified.reason,sensitiveStatus:sensitive.status,sensitiveReason:sensitive.reason,crossStoreStatus:crossStore.status,crossStoreReason:crossStore.reason});
  evidence.counts.negativeControls={unverifiedRejected:unverified.status==="rejected",sensitiveRejected:sensitive.status==="rejected",crossStoreRejected:crossStore.status==="rejected"};

  const acceptanceFailures=[];
  if((evidence.counts.retrieval?.wrongReferences??0)>0)acceptanceFailures.push(`错引 ${evidence.counts.retrieval.wrongReferences}`);
  if((evidence.counts.retrieval?.missingExpected??0)>0)acceptanceFailures.push(`应有命中缺失 ${evidence.counts.retrieval.missingExpected}`);
  if((evidence.counts.retrieval?.unauthorizedHits??0)>0)acceptanceFailures.push(`越权命中 ${evidence.counts.retrieval.unauthorizedHits}`);
  if((evidence.counts.invalidation?.staleSearchHits??0)>0||(evidence.counts.invalidation?.staleContextHits??0)>0||(evidence.counts.invalidation?.crossProcessStaleHits??0)>0)acceptanceFailures.push("更正/撤权/删除/过期后仍命中旧结论");
  if((evidence.counts.memoryIsolation?.blocked??0)!==(evidence.counts.memoryIsolation?.directed??56))acceptanceFailures.push("56向隔离存在缺口");
  evidence.counts.acceptance={operationalPass:acceptanceFailures.length===0,operationalFailures:acceptanceFailures,fullAcceptancePass:false,fullAcceptanceBlockers:["隔离云文档/知识空间未授权","真实八席身份与界面联测归主线"]};
  if(acceptanceFailures.length)evidence.failures.push({acceptanceFailures});

  evidence.blocked.push(
    {item:"飞书知识库/云文档正文",reason:"当前只核验到授权隔离 base；未发现明确授权的隔离云文档文件夹或知识库空间。为避免把虚构资料写入非隔离区，正文本次存于隔离 base 内容JSON信封，云文档通道登记阻塞。"},
    {item:"真实八席身份与界面联测",reason:"本分支仅使用 test-fixture 席位标记；真实席位登录、bot 身份和界面入口归主线12月20日上午联测。"},
    {item:"真实发布与经营效果",reason:"隔离演练未实际发布，按规则未启动效果观察，所有经营变化不得标记真实提升。"},
  );
}catch(e){
  fatal=String(e?.stack??e);
  evidence.failures.push({fatal});
}finally{
  evidence.meta.finishedAt=new Date().toISOString();
  evidence.counts.writes=evidence.real.writes.length;
  evidence.counts.readbacks=evidence.real.readbacks.length;
  evidence.counts.fictionMarked=true;
  const jsonPath=path.join(OUTROOT,`h48-knowledge-smoke-${runId}.json`);
  const mdPath=path.join(OUTROOT,`h48-knowledge-smoke-${runId}.md`);
  await fs.writeFile(jsonPath,JSON.stringify(evidence,null,2),"utf8");
  const lines=[
    `# H48-D 隔离冒烟证据 ${runId}`,
    "",
    `- 开始：${evidence.meta.startedAt}`,
    `- 完成：${evidence.meta.finishedAt}`,
    `- 隔离 base：${BASE_URL}`,
    `- 语义模型：${evidence.real.semantic?.model??"未配置"} / dim ${evidence.real.semantic?.dimensions??"-"} / rev ${evidence.real.semantic?.version??"-"}`,
    `- 写入证据数：${evidence.counts.writes}；代表回读数：${evidence.counts.readbacks}`,
    `- 检索 P50/P95：${evidence.counts.retrieval?.p50LatencyMs??"-"}ms / ${evidence.counts.retrieval?.p95LatencyMs??"-"}ms；错误引用：${evidence.counts.retrieval?.wrongReferences??"-"}；越权命中：${evidence.counts.retrieval?.unauthorizedHits??"-"}`,
    `- 更正失效：检索旧结论 ${evidence.counts.invalidation?.staleSearchHits??"-"}，模型上下文旧结论 ${evidence.counts.invalidation?.staleContextHits??"-"}，跨进程缓存旧结论 ${evidence.counts.invalidation?.crossProcessStaleHits??"-"}`,
    `- 56向隔离：blocked ${evidence.counts.memoryIsolation?.blocked??"-"}/${evidence.counts.memoryIsolation?.directed??"-"}；撤权后本席命中 ${evidence.counts.memoryIsolation?.revoked08Entries??"-"}`,
    `- 结果：${fatal?"失败/部分完成":"完成"}${fatal?"；fatal="+fatal.split("\n")[0]:""}`,
    "",
    "## 阻塞",
    ...evidence.blocked.map(b=>`- ${b.item}：${b.reason}`),
    "",
    `完整机器证据：${jsonPath}`,
  ];
  await fs.writeFile(mdPath,lines.join("\n"),"utf8");
  const operationalPass=!fatal&&(evidence.counts.acceptance?.operationalPass??false);
  console.log(JSON.stringify({ok:operationalPass,fullAcceptancePass:evidence.counts.acceptance?.fullAcceptancePass??false,runId,jsonPath,mdPath,counts:evidence.counts,fatal:fatal?.split("\n")[0]},null,2));
  if(!operationalPass)process.exitCode=1;
}
