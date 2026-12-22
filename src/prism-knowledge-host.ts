// H49-D 正式宿主入口：把受信执行事件队列与 larkKnowledgeStore 接成主线可调用的最小组合。
// 不新建存储、不回落演练文件；lark-cli profile/--as/table 授权不齐时 flush 在领取前阻断，待回传保留。

import {larkKnowledgeStore,type ExecFn} from "./prism-knowledge-lark";
import {createKnowledgeService,type ActorRef,type BusinessFactInput,type KnowledgeCitationVerificationInput,type KnowledgeCitationVerificationResult,type Embedder,type KnowledgeCorrectionInput,type KnowledgeSearchInput,type KnowledgeSearchResult,type KnowledgeService,type KnowledgeStore,type ModelContextResult,type SeatMemoryResult,type StoredRecord,type TaskRef,type WriteResult} from "./prism-knowledge";
import {createTrustedExecutionEventQueue,type ExecutionEventEnqueueResult,type PendingReplayBufferHandle} from "./prism-knowledge-outbox-execution";
import type {PendingFlushReport,PendingReplayItem,ReplayAuthorizer} from "./prism-knowledge-outbox";
import {createReplayAwareKnowledgeService} from "./prism-knowledge-outbox";

export const TRUSTED_CLI_AS=new Set(["user","bot"]);
export type TrustedCliAs="user"|"bot";
export type TrustedIdentityVerifier=ActorRef["identity"]["verifier"];

export interface TrustedKnowledgeHostStore{
  profile:string;cliAs:string;baseToken:string;hiveTableId:string;seatMemoryTableId:string;
  identityVerifier?:TrustedIdentityVerifier;
  seatMemorySeats?:readonly string[];seatMemorySchemaCacheMs?:number;
  readbackRetry?:{times:number;delayMs:number};uncertaintyRetry?:{times:number;delayMs:number};listPageLimit?:number;bin?:string;
}
export interface TrustedKnowledgeHostOpts{
  key:string|Uint8Array;filePath:string;now?:()=>number;maxItems?:number;ownerId?:string;leaseMs?:number;
  lockTimeoutMs?:number;staleLockMs?:number;flushHeartbeat?:boolean;allowTestFixture?:boolean;
  exec?:ExecFn;store?:TrustedKnowledgeHostStore;embedder?:Embedder;
}
export interface TrustedKnowledgeHostFlushOpts{authorize:ReplayAuthorizer;limit?:number;businessKey?:string}
export type BusinessFactLocator=BusinessFactInput["locator"];
export interface BusinessFactOriginalSnapshot{
  found:boolean;businessDay?:string;store?:string;channel?:string;reportType?:string;metricVersion?:string;
  rowVersion?:number;feishuRecordId?:string;sourceVersion?:string;writtenAt?:number;updatedAt?:number;
  consistency:"stable"|"changing"|"missing"|"unreadable";reason?:string;
}
export interface BusinessFactExpect{businessDay?:string;store?:string;channel?:string;reportType?:string;metricVersion?:string;sourceVersion?:string;rowVersion?:number;requireExisting?:boolean}
export interface BusinessFactIngestResult{
  status:"confirmed"|"needs-check"|"rejected"|"missing-original";reason?:string;write?:WriteResult;
  original?:BusinessFactOriginalSnapshot;evidence?:Record<string,unknown>;pending?:boolean;
}
export interface BusinessFactCheckedItem{input:BusinessFactInput;expect?:BusinessFactExpect;allowMissing?:boolean}
export interface BusinessFactBatchResult{results:BusinessFactIngestResult[];processed:number;nextCursor:string;done:boolean;counts:Record<string,number>}
export type BusinessReceiptInput=Record<string,unknown>&{task?:BusinessFactInput["task"];businessDay?:string;store?:string;storeId?:string;channel?:string;platform?:string;accountAlias?:string;reportType?:string;metricVersion?:string;metrics?:Record<string,number|null>;evidence?:BusinessFactInput["evidence"];actor?:ActorRef;expect?:BusinessFactExpect;allowMissing?:boolean;locator?:BusinessFactLocator};
export type IntakeResult={routed:"execution-event"|"business-fact"|"rejected";result?:WriteResult|BusinessFactIngestResult;reason?:string};
export type BusinessFactVerifyResult={status:"match"|"mismatch"|"missing"|"unreadable"|"changing";reason?:string;original?:BusinessFactOriginalSnapshot;evidence?:Record<string,unknown>};
type FactEvidence=BusinessFactInput["evidence"]&{businessDay?:string;status?:string;paginationComplete?:boolean;simulated?:boolean;sourceKind?:string};
export interface TrustedKnowledgeHost{
  enqueueExecutionEvent(input:unknown):Promise<ExecutionEventEnqueueResult>;
  pending():Promise<PendingReplayItem[]>;
  list():Promise<PendingReplayItem[]>;
  flush(opts:TrustedKnowledgeHostFlushOpts):Promise<PendingFlushReport>;
  // 1341D 只续核验：对外部待回传 buffer（如工单入口 replayBuffer）按 businessKey 只跑核验链
  // （authorize→补传前读原件→幂等补写→写后读回），不 enqueue、不执行业务。授权不齐抛错不回落。
  verifyOnlyReplay(replayBuffer:PendingReplayBufferHandle,opts:TrustedKnowledgeHostFlushOpts):Promise<PendingFlushReport>;
  store():KnowledgeStore;
  service():KnowledgeService;
  readBusinessFactOriginal(locator:BusinessFactLocator):Promise<BusinessFactOriginalSnapshot>;
  ingestBusinessFactChecked(input:BusinessFactInput,opts?:{expect?:BusinessFactExpect;allowMissing?:boolean}):Promise<BusinessFactIngestResult>;
  ingestBusinessFactCheckedBatch(items:BusinessFactCheckedItem[],opts?:{cursor?:string;limit?:number}):Promise<BusinessFactBatchResult>;
  ingestBusinessReceipt(receipt:BusinessReceiptInput):Promise<BusinessFactIngestResult>;
  ingestIntake(raw:unknown):Promise<IntakeResult>;
  verifyBusinessFactOriginal(locator:BusinessFactLocator,expect?:BusinessFactExpect):Promise<BusinessFactVerifyResult>;
  // H53-DR 授权读回最小接线：identity 只来自主线授权服务产出的 grant，调用方不得自证；
  // 缺/撤/过期证据一律拒绝并列出字段，不默认通过、不降低权限。项目/岗位边界由检索层按主体执行。
  searchAuthorizedKnowledge(input:AuthorizedKnowledgeReadInput):Promise<KnowledgeSearchResult>;
  readAuthorizedKnowledgeContext(input:AuthorizedKnowledgeReadInput&{usageTask?:TaskRef}):Promise<ModelContextResult>;
  verifyAuthorizedKnowledgeCitations(input:AuthorizedKnowledgeCitationVerificationInput):Promise<KnowledgeCitationVerificationResult>;
  recallAuthorizedSeatMemory(input:AuthorizedSeatMemoryRecallInput):Promise<SeatMemoryResult>;
  // 撤权清理：知识更正（撤回/删除/过期/取代/更正）与席位记忆撤权，actor 一律由宿主按 grant 组装。
  correctAuthorizedKnowledge(input:AuthorizedKnowledgeCorrectionInput):Promise<WriteResult>;
  revokeAuthorizedSeatMemory(input:AuthorizedSeatMemoryRevokeInput):Promise<{status:"ok";changed:number}|{status:"rejected";reason:string}>;
}
export interface AuthorizedKnowledgeReadInput{
  seat:string;grant:AuthorizedIdentityGrant|undefined|null;
  grants?:ActorRef["grants"];accountAlias?:string;
  query:string;scope:KnowledgeSearchInput["scope"];limit?:number;
}
export interface AuthorizedKnowledgeCitationVerificationInput{
  seat:string;grant:AuthorizedIdentityGrant|undefined|null;
  grants?:ActorRef["grants"];accountAlias?:string;
  refs:KnowledgeCitationVerificationInput["refs"];scope:KnowledgeCitationVerificationInput["scope"];
}
export interface AuthorizedSeatMemoryRecallInput{
  seat:string;grant:AuthorizedIdentityGrant|undefined|null;accountAlias?:string;
  query?:string;decisionId?:string;limit?:number;
}
export interface AuthorizedSeatMemoryRevokeInput{
  seat:string;grant:AuthorizedIdentityGrant|undefined|null;accountAlias?:string;
  reason:string;effectiveAt:number;
}
export interface AuthorizedKnowledgeCorrectionInput{
  seat:string;grant:AuthorizedIdentityGrant|undefined|null;
  grants?:ActorRef["grants"];accountAlias?:string;
  correction:Omit<KnowledgeCorrectionInput,"actor">;
}

function text(v:unknown,max=200){const s=typeof v==="string"?v.trim():"";return s?s.slice(0,max):"";}
// 复用执行事件 actor.identity 的受信 verifier 选择 lark-cli --as；desktop-local/test-fixture 不映射飞书身份。
export function cliAsForVerifier(verifier:string):TrustedCliAs|null{
  if(verifier==="lark-user")return "user";
  if(verifier==="lark-bot")return "bot";
  return null;
}

const businessLocatorKey=(l:BusinessFactLocator)=>[l.store,l.platform,l.accountAlias,l.businessDay,l.reportType,l.metricVersion].join("|");

// 1332D 已授权身份接线：grant 必须由主线真实授权服务产出（已验证结果），
// 工单 payload.actorIdentity 等自证字段不得作为来源；缺授权精确列字段，不默认通过、不降低权限。
export interface AuthorizedIdentityGrant{verified?:boolean;verifier?:string;subjectId?:string;verifiedAt?:number;expiresAt?:number}
export interface AuthorizedIdentitySuccess{ok:true;identity:ActorRef["identity"];cliAs:TrustedCliAs}
export interface AuthorizedIdentityFailure{ok:false;missing:string[];reason:string}
export type AuthorizedIdentityResolution=AuthorizedIdentitySuccess|AuthorizedIdentityFailure;

export function resolveAuthorizedActorIdentity(grant:AuthorizedIdentityGrant|undefined|null,now=Date.now()):AuthorizedIdentityResolution{
  if(!grant)return {ok:false,missing:["authorizedIdentity"],reason:"缺已授权身份验证结果：需主线授权服务产出，不得用工单自证或默认通过"};
  const missing:string[]=[];
  if(grant.verified!==true)missing.push("verified");
  const verifier=String(grant.verifier??"");
  const cliAs=cliAsForVerifier(verifier);
  if(!cliAs)missing.push(verifier?`verifier:${verifier}`:"verifier");
  if(!String(grant.subjectId??"").trim())missing.push("subjectId");
  if(typeof grant.verifiedAt!=="number"||!Number.isFinite(grant.verifiedAt))missing.push("verifiedAt");
  if(typeof grant.expiresAt==="number"&&grant.expiresAt<=now)missing.push("expiresAt.expired");
  if(missing.length)return {ok:false,missing,reason:`授权身份不齐：${missing.join("、")}；不得默认通过或降低权限`};
  return {ok:true,cliAs:cliAs as TrustedCliAs,identity:{verified:true,verifier:verifier as ActorRef["identity"]["verifier"],subjectId:String(grant.subjectId).trim(),verifiedAt:grant.verifiedAt as number,...(typeof grant.expiresAt==="number"?{expiresAt:grant.expiresAt}:{})}};
}

// 由已授权身份组装执行人：seat/别名/授权范围由调用方按真实授权给出，identity 只来自 grant。
export function authorizedActor(seat:string,grant:AuthorizedIdentityGrant|undefined|null,opts?:{accountAlias?:string;grants?:ActorRef["grants"];now?:()=>number}):{ok:true;actor:ActorRef;cliAs:TrustedCliAs}|AuthorizedIdentityFailure{
  const r=resolveAuthorizedActorIdentity(grant,(opts?.now??Date.now)());
  if(!r.ok)return r;
  return {ok:true,cliAs:r.cliAs,actor:{seat,...(opts?.accountAlias?{accountAlias:opts.accountAlias}:{}),identity:r.identity,...(opts?.grants?{grants:opts.grants}:{})}};
}

// 宿主绑定：由已授权身份推出 cliAs+identityVerifier 的 store 配置；其余授权字段由主线配置接口给出。
// 不回落其他账号：grant 缺/撤/过期直接失败，调用方拿到 ok:false 就不得创建或复用宿主。
export function authorizedHostStore(
  base:{profile:string;baseToken:string;hiveTableId:string;seatMemoryTableId:string;seatMemorySeats?:readonly string[];seatMemorySchemaCacheMs?:number;readbackRetry?:{times:number;delayMs:number};uncertaintyRetry?:{times:number;delayMs:number};listPageLimit?:number;bin?:string},
  grant:AuthorizedIdentityGrant|undefined|null,now=Date.now(),
):{ok:true;store:TrustedKnowledgeHostStore;cliAs:TrustedCliAs}|AuthorizedIdentityFailure{
  const r=resolveAuthorizedActorIdentity(grant,now);
  if(!r.ok)return r;
  return {ok:true,cliAs:r.cliAs,store:{...base,cliAs:r.cliAs,identityVerifier:r.identity.verifier}};
}
function stableStringify(value:unknown):string{
  if(Array.isArray(value))return `[${value.map(stableStringify).join(",")}]`;
  if(value&&typeof value==="object"){
    const entries=Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b));
    return `{${entries.map(([k,v])=>`${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value)??"null";
}
function rowFingerprint(r:StoredRecord){return [r.feishuRecordId??"",r.revision,r.updatedAt,stableStringify(r.data)].join("|");}

export async function createTrustedKnowledgeHost(opts:TrustedKnowledgeHostOpts):Promise<TrustedKnowledgeHost>{
  const nowFn=opts.now??Date.now;
  const queue=await createTrustedExecutionEventQueue({
    key:opts.key,filePath:opts.filePath,now:nowFn,maxItems:opts.maxItems,ownerId:opts.ownerId,leaseMs:opts.leaseMs,
    lockTimeoutMs:opts.lockTimeoutMs,staleLockMs:opts.staleLockMs,flushHeartbeat:opts.flushHeartbeat,allowTestFixture:opts.allowTestFixture===true,
  });
  let handle:{store:KnowledgeStore;service:KnowledgeService;replayService:KnowledgeService;gatedService:KnowledgeService}|null=null;
  function storeMissing(){
    const miss:string[]=[];
    const s=opts.store;
    if(!s){miss.push("store");return miss;}
    if(typeof opts.exec!=="function")miss.push("exec");
    for(const [k,v] of [["profile",s.profile],["cliAs",s.cliAs],["baseToken",s.baseToken],["hiveTableId",s.hiveTableId],["seatMemoryTableId",s.seatMemoryTableId]] as const)
      if(!text(v))miss.push(k);
    if(text(s.cliAs)&&!TRUSTED_CLI_AS.has(text(s.cliAs)))miss.push("cliAs");
    if(s.identityVerifier&&cliAsForVerifier(s.identityVerifier)!==text(s.cliAs))miss.push("identityVerifier");
    return miss;
  }
  function factInputProblems(input:BusinessFactInput):string[]{
    const bad:string[]=[];const l=input?.locator;
    for(const [k,v] of [["businessDay",l?.businessDay],["store",l?.store],["platform",l?.platform],["accountAlias",l?.accountAlias],["reportType",l?.reportType],["metricVersion",l?.metricVersion]] as const)if(!String(v??"").trim())bad.push(`locator.${k}`);
    const metrics=input?.metrics as Record<string,unknown>|undefined;
    const keys=metrics&&typeof metrics==="object"&&!Array.isArray(metrics)?Object.keys(metrics):[];
    if(!keys.length)bad.push("metrics.empty");
    else if(!keys.some(k=>metrics![k]!==null))bad.push("metrics.allNull");
    for(const k of keys){const v=metrics![k];if(v!==null&&(typeof v!=="number"||!Number.isFinite(v)))bad.push(`metrics.${k}`);}
    const ev=input?.evidence as FactEvidence|undefined;
    if(!String(ev?.evidenceId??"").trim())bad.push("evidence.evidenceId");
    if(typeof ev?.capturedAt!=="number"||!Number.isFinite(ev.capturedAt)||ev.capturedAt>nowFn())bad.push("evidence.capturedAt");
    if(String(ev?.storeName??"").trim()!==String(ev?.expectedStoreName??"").trim())bad.push("evidence.storeName");
    if(ev?.businessDay&&String(ev.businessDay)!==String(l?.businessDay??""))bad.push("evidence.businessDay");
    if(ev?.simulated===true||ev?.sourceKind==="simulation")bad.push("evidence.simulated");
    if(!String(ev?.sourceUrl??"").trim()&&!String(ev?.sourceVersion??"").trim())bad.push("evidence.source");
    const verifier=String(input?.actor?.identity?.verifier??"");
    if(input?.actor?.identity?.verified!==true||!["lark-user","lark-bot"].includes(verifier))bad.push("actor.identity.verifier");
    return bad;
  }
  // 证据完整性只降级为待核：缺源日期、分页未完、零值无依据都不确认、不写正式层、不进可重放经营事实。
  function factReviewProblems(input:BusinessFactInput):string[]{
    const bad:string[]=[];const ev=input?.evidence as FactEvidence|undefined;
    if(!String(ev?.businessDay??"").trim())bad.push("evidence.businessDay.missing");
    if(ev?.paginationComplete===false||ev?.status==="partial")bad.push("evidence.paginationIncomplete");
    const metrics=input?.metrics as Record<string,unknown>|undefined;
    const keys=metrics&&typeof metrics==="object"&&!Array.isArray(metrics)?Object.keys(metrics):[];
    if(keys.some(k=>metrics![k]===0)&&ev?.zeroEvidence!==true)bad.push("metrics.zeroEvidence");
    return bad;
  }
  function getStore(){
    if(handle)return handle;
    const miss=storeMissing();
    if(miss.length)throw new Error(`正式宿主授权不齐：${miss.join("、")}；待回传保留，不回落其他账号或演练文件`);
    const s=opts.store!;const exec=opts.exec!;const cliAs=text(s.cliAs) as TrustedCliAs;
    const store=larkKnowledgeStore({
      exec,profile:text(s.profile),cliAs,baseToken:text(s.baseToken),hiveTableId:text(s.hiveTableId),seatMemoryTableId:text(s.seatMemoryTableId),
      ...(s.seatMemorySeats?{seatMemorySeats:s.seatMemorySeats}:{}),
      ...(s.seatMemorySchemaCacheMs!==undefined?{seatMemorySchemaCacheMs:s.seatMemorySchemaCacheMs}:{}),
      ...(s.readbackRetry?{readbackRetry:s.readbackRetry}:{}),
      ...(s.uncertaintyRetry?{uncertaintyRetry:s.uncertaintyRetry}:{}),
      ...(s.listPageLimit!==undefined?{listPageLimit:s.listPageLimit}:{}),
      ...(s.bin?{bin:s.bin}:{}),
    });
    const service=createKnowledgeService({store,now:nowFn,...(opts.embedder?{embedder:opts.embedder}:{})});
    const replayService=createReplayAwareKnowledgeService(service,{buffer:queue.buffer()});
    const gatedService:KnowledgeService={...replayService,ingestBusinessFact:async(input)=>{
      const bad=factInputProblems(input);if(bad.length)return {status:"rejected",reason:`经营事实证据未核实：${bad.join("、")}`};
      const review=factReviewProblems(input);if(review.length)return {status:"needs-check",reason:`经营事实证据待核：${review.join("、")}`,localFallback:false};
      return replayService.ingestBusinessFact(input);
    }};
    handle={store,service,replayService,gatedService};
    return handle;
  }
  // 读回授权证据统一校验：actor 只能由宿主组装；缺证据原因精确列字段，与写侧同一口径。
  function authorizedReader(seat:string,grant:AuthorizedIdentityGrant|undefined|null,opts?:{grants?:ActorRef["grants"];accountAlias?:string}){
    return authorizedActor(seat,grant,{grants:opts?.grants,accountAlias:opts?.accountAlias,now:nowFn});
  }
  function readRejectReason(r:AuthorizedIdentityFailure){
    return `知识读回缺授权证据：${r.missing.join("、")}；不得默认通过或降低权限`;
  }
  function rejectedSearch(reason:string):KnowledgeSearchResult{
    return {status:"rejected",reason,mode:"keyword-degraded",semantic:{available:false,degradedReason:reason},hits:[],latencyMs:0,index:{}};
  }
  function rejectedContext(reason:string):ModelContextResult{
    return {status:"rejected",reason,mode:"keyword-degraded",context:"",citations:[],semantic:{available:false,degradedReason:reason}};
  }
  async function readOriginal(locator:BusinessFactLocator):Promise<BusinessFactOriginalSnapshot>{
    const h=getStore();
    const key=businessLocatorKey(locator);
    const base={businessDay:locator.businessDay,store:locator.store,channel:locator.platform,reportType:locator.reportType,metricVersion:locator.metricVersion};
    let first:StoredRecord|null;let second:StoredRecord|null;
    try{first=await h.store.read("business",key);second=await h.store.read("business",key);}
    catch{return {...base,found:false,consistency:"unreadable",reason:"飞书原件读回失败"};}
    if(!first&&!second)return {...base,found:false,consistency:"missing",reason:"飞书原件不存在"};
    if(!first||!second)return {...base,found:true,consistency:"changing",reason:"两次原件读回不一致"};
    const data=first.data as {locator?:BusinessFactLocator;evidence?:{sourceVersion?:string};updatedAt?:number};
    const loc=data.locator??locator;
    const stable=rowFingerprint(first)===rowFingerprint(second);
    return {
      found:true,businessDay:loc.businessDay,store:loc.store,channel:loc.platform,reportType:loc.reportType,metricVersion:loc.metricVersion,
      rowVersion:first.revision,feishuRecordId:first.feishuRecordId,sourceVersion:data.evidence?.sourceVersion,writtenAt:data.updatedAt,updatedAt:first.updatedAt,
      consistency:stable?"stable":"changing",reason:stable?"两次原件读回一致":"两次原件读回不一致",
    };
  }
  function expectMismatch(s:BusinessFactOriginalSnapshot,e?:BusinessFactExpect){
    if(!e)return null;
    for(const k of ["businessDay","store","channel","reportType","metricVersion","sourceVersion"] as const)
      if(e[k]!==undefined&&s[k]!==e[k])return `${k}不符`;
    if(e.rowVersion!==undefined&&s.rowVersion!==e.rowVersion)return "rowVersion不符";
    return null;
  }
  function evidenceOf(s:BusinessFactOriginalSnapshot){return {found:s.found,businessDay:s.businessDay,store:s.store,channel:s.channel,reportType:s.reportType,metricVersion:s.metricVersion,rowVersion:s.rowVersion,feishuRecordId:s.feishuRecordId,sourceVersion:s.sourceVersion,updatedAt:s.updatedAt,consistency:s.consistency,reason:s.reason,checkedAt:nowFn()};}
  function batchKey(input:BusinessFactInput){
    const l=input?.locator;const cap=Number.isFinite(input?.evidence?.capturedAt)?input.evidence.capturedAt:0;
    return [l?.platform??"",businessLocatorKey(l as BusinessFactLocator),String(9_999_999_999_999-Math.max(0,Math.floor(cap))).padStart(13,"0"),input?.evidence?.evidenceId??""].join("|");
  }
  async function checked(input:BusinessFactInput,opts:{expect?:BusinessFactExpect;allowMissing?:boolean}={}):Promise<BusinessFactIngestResult>{
    const locator=input?.locator;
    if(!locator)return {status:"rejected",reason:"业务事实缺定位"};
    const bad=factInputProblems(input);
    if(bad.length)return {status:"rejected",reason:`经营事实证据未核实：${bad.join("、")}`};
    const review=factReviewProblems(input);
    if(review.length)return {status:"needs-check",reason:`经营事实证据待核：${review.join("、")}`,pending:false};
    const before=await readOriginal(locator);
    const mismatch=expectMismatch(before,opts.expect);
    if(mismatch)return {status:"rejected",reason:`经营回执与飞书原件不符：${mismatch}`,original:before,evidence:evidenceOf(before)};
    if(before.consistency==="missing"&&opts.expect?.requireExisting!==false)
      return {status:"missing-original",reason:"经营回执要求原件已存在或显式声明 requireExisting:false，未核实不确认",original:before,evidence:evidenceOf(before)};
    if(before.consistency==="unreadable"||before.consistency==="changing")
      return {status:"needs-check",reason:"飞书原件未核实，不确认",original:before,evidence:evidenceOf(before)};
    const wr=await getStore().replayService.ingestBusinessFact(input);
    if(wr.status==="rejected")return {status:"rejected",reason:wr.reason,write:wr,original:before,evidence:evidenceOf(before)};
    const after=await readOriginal(locator);
    const ev=evidenceOf(after);
    if(wr.status==="written"||wr.status==="deduped"||wr.status==="skipped"){
      if(after.consistency!=="stable")return {status:"needs-check",reason:"写入后原件未核实，不确认",write:wr,original:after,evidence:ev,pending:false};
      return {status:"confirmed",write:wr,original:after,evidence:ev};
    }
    const innerSeen=after.consistency==="stable"&&before.found&&after.rowVersion!==undefined&&before.rowVersion!==undefined&&after.rowVersion>before.rowVersion;
    return {status:"needs-check",reason:innerSeen?"外层未确认但原件已见新修订，待回传保留":"外层未确认且原件未核实，不确认",write:wr,original:after,evidence:ev,pending:innerSeen};
  }
  function receiptToFact(r:BusinessReceiptInput):{ok:true;input:BusinessFactInput}|{ok:false;missing:string[]}{
    const missing:string[]=[];
    const status=String((r as {status?:unknown}).status??"ok");
    if(!["ok","verified","confirmed","success"].includes(status))missing.push(`status:${status}`);
    const ev=r.evidence as FactEvidence|undefined;
    if((r as {simulated?:unknown}).simulated===true||ev?.simulated===true||ev?.sourceKind==="simulation")missing.push("simulated");
    const store=String(r.store??r.storeId??"").trim(),channel=String(r.channel??r.platform??"").trim(),accountAlias=String(r.accountAlias??"").trim();
    const businessDay=String(r.businessDay??"").trim(),reportType=String(r.reportType??"").trim(),metricVersion=String(r.metricVersion??"v1").trim();
    for(const [k,v] of [["task",r.task],["store",store],["channel",channel],["accountAlias",accountAlias],["businessDay",businessDay],["reportType",reportType],["metrics",r.metrics],["evidence",r.evidence],["actor",r.actor]] as const)if(v===undefined||v===null||(typeof v==="string"&&!v.trim()))missing.push(k);
    if(!missing.length){
      const metrics=r.metrics as Record<string,unknown>;
      const keys=Object.keys(metrics);
      if(!keys.length)missing.push("metrics.empty");
      for(const k of keys){const v=metrics[k];if(v!==null&&(typeof v!=="number"||!Number.isFinite(v)))missing.push(`metrics.${k}`);}
      if(ev?.businessDay&&String(ev.businessDay)!==businessDay)missing.push("evidence.businessDay");
      if(!String(ev?.sourceUrl??"").trim()&&!String(ev?.sourceVersion??"").trim())missing.push("evidence.source");
      const verifier=String((r.actor as ActorRef|undefined)?.identity?.verifier??"");
      if(verifier!=="lark-user"&&verifier!=="lark-bot")missing.push("actor.identity.verifier");
    }
    if(missing.length)return {ok:false,missing};
    const locator=r.locator??{store,platform:channel,accountAlias,businessDay,reportType,metricVersion};
    return {ok:true,input:{task:r.task!,locator,metrics:r.metrics!,evidence:r.evidence!,actor:r.actor!}};
  }
  return {
    enqueueExecutionEvent:queue.enqueueExecutionEvent,
    pending:queue.pending,
    list:queue.list,
    async flush(flushOpts){
      if(typeof flushOpts?.authorize!=="function")throw new Error("flush 需要 authorize 核权回调，授权不齐不得补传");
      const h=getStore();
      return queue.flush(h.service,h.store,{authorize:flushOpts.authorize,limit:flushOpts.limit,businessKey:flushOpts.businessKey});
    },
    async verifyOnlyReplay(replayBuffer,verifyOpts){
      if(typeof verifyOpts?.authorize!=="function")throw new Error("verifyOnlyReplay 需要 authorize 核权回调，授权不齐不得补传");
      const h=getStore();
      return replayBuffer.flush(h.service,h.store,{authorize:verifyOpts.authorize,limit:verifyOpts.limit,businessKey:verifyOpts.businessKey});
    },
    store(){return getStore().store;},
    service(){return getStore().gatedService;},
    readBusinessFactOriginal:readOriginal,
    async verifyBusinessFactOriginal(locator,expect){
      const s=await readOriginal(locator);const ev=evidenceOf(s);const mismatch=expectMismatch(s,expect);
      if(mismatch)return {status:"mismatch",reason:mismatch,original:s,evidence:ev};
      if(s.consistency==="missing")return {status:"missing",reason:s.reason,original:s,evidence:ev};
      if(s.consistency==="unreadable")return {status:"unreadable",reason:s.reason,original:s,evidence:ev};
      if(s.consistency==="changing")return {status:"changing",reason:s.reason,original:s,evidence:ev};
      return {status:"match",original:s,evidence:ev};
    },
    ingestBusinessFactChecked:checked,
    async ingestBusinessFactCheckedBatch(items,opts={}){
      const limit=Math.max(1,Math.min(opts?.limit??50,200));
      const decorated=(items??[]).map((it,i)=>({it,key:batchKey(it.input),i})).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:a.i-b.i);
      const cursor=opts?.cursor;
      const start=cursor?decorated.findIndex(x=>x.key>cursor):0;
      const from=start<0?decorated.length:start;
      const slice=decorated.slice(from,from+limit);
      const results:BusinessFactIngestResult[]=[];const counts:Record<string,number>={};
      for(const d of slice){const r=await checked(d.it.input,d.it);results.push(r);counts[r.status]=(counts[r.status]??0)+1;}
      return {results,processed:slice.length,nextCursor:slice.at(-1)?.key??opts?.cursor??"",done:from+slice.length>=decorated.length,counts};
    },
    async ingestBusinessReceipt(receipt){
      const n=receiptToFact(receipt);
      if(!n.ok)return {status:"rejected",reason:`经营回执缺字段：${n.missing.join("、")}`};
      return checked(n.input,{expect:receipt.expect});
    },
    async ingestIntake(raw){
      if(raw&&typeof raw==="object"&&!Array.isArray(raw)){
        const r=raw as BusinessReceiptInput;
        const hasReceipt=Boolean(r.businessDay||r.store||r.storeId||r.channel||r.platform||r.reportType||r.metricVersion||r.locator);
        const hasFact=Boolean(r.locator&&r.metrics&&r.evidence);
        if(hasFact||hasReceipt){
          const n=receiptToFact(r);
          const result=n.ok?await checked(n.input,{expect:r.expect,allowMissing:r.allowMissing===true}):{status:"rejected" as const,reason:`经营回执缺字段：${n.missing.join("、")}`};
          return {routed:"business-fact",result};
        }
        const e=raw as {eventId?:unknown;kind?:unknown;sourceRefs?:unknown;occurredAt?:unknown;status?:unknown};
        if(e.eventId||e.kind||e.sourceRefs||e.occurredAt){
          const status=String(e.status??"ok");
          if(!["ok","verified","confirmed","success"].includes(status))return {routed:"rejected",reason:`执行回执状态未知：${status}`};
          const result=await getStore().replayService.ingestExecutionEvent(raw as never);
          return {routed:"execution-event",result};
        }
      }
      return {routed:"rejected",reason:"无法分流：缺 execution-event 或经营回执必填字段"};
    },
    async searchAuthorizedKnowledge(input){
      const a=authorizedReader(input?.seat,input?.grant,{grants:input?.grants,accountAlias:input?.accountAlias});
      if(!a.ok)return rejectedSearch(readRejectReason(a));
      return getStore().replayService.searchKnowledge({principal:a.actor,query:input.query,scope:input.scope,limit:input.limit});
    },
    async readAuthorizedKnowledgeContext(input){
      const a=authorizedReader(input?.seat,input?.grant,{grants:input?.grants,accountAlias:input?.accountAlias});
      if(!a.ok)return rejectedContext(readRejectReason(a));
      const read:KnowledgeSearchInput&{usageTask?:TaskRef}={principal:a.actor,query:input.query,scope:input.scope,limit:input.limit};
      if(input.usageTask)read.usageTask=input.usageTask;
      return getStore().replayService.buildModelContext(read);
    },
    async verifyAuthorizedKnowledgeCitations(input){
      const a=authorizedReader(input?.seat,input?.grant,{grants:input?.grants,accountAlias:input?.accountAlias});
      if(!a.ok)return {status:"rejected",reason:readRejectReason(a),citations:[],mismatches:[]};
      return getStore().replayService.verifyKnowledgeCitations({principal:a.actor,refs:input.refs,scope:input.scope});
    },
    async recallAuthorizedSeatMemory(input){
      const a=authorizedReader(input?.seat,input?.grant,{accountAlias:input?.accountAlias});
      if(!a.ok)return {status:"rejected",reason:readRejectReason(a),entries:[]};
      return getStore().replayService.recallSeatMemory({principal:a.actor,seat:input.seat,query:input.query,decisionId:input.decisionId,limit:input.limit});
    },
    async correctAuthorizedKnowledge(input){
      const a=authorizedReader(input?.seat,input?.grant,{grants:input?.grants,accountAlias:input?.accountAlias});
      if(!a.ok)return {status:"rejected",reason:readRejectReason(a)};
      return getStore().replayService.correctKnowledge({...input.correction,actor:a.actor});
    },
    async revokeAuthorizedSeatMemory(input){
      const a=authorizedReader(input?.seat,input?.grant,{accountAlias:input?.accountAlias});
      if(!a.ok)return {status:"rejected",reason:readRejectReason(a)};
      return getStore().replayService.revokeSeatMemory({seat:input.seat,actor:a.actor,reason:input.reason,effectiveAt:input.effectiveAt});
    },
  };
}
