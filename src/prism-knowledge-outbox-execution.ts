// H49-D 执行事件正式待回传入口。主线只调用本模块的高层 API，
// 不手写 payloadCipher/iv/tag，也不直接 transact PendingReplayStore。
// 本模块不保存业务正文到网页进程；加密与文件锁由受信本机 Node 进程完成。

import type {
  ActorRef,
  EventKind,
  ExecutionEventInput,
  KnowledgeService,
  KnowledgeStore,
  ScopeRef,
  SourceRef,
  TaskRef,
} from "./prism-knowledge";
import {
  createPendingReplayBuffer,
  createPendingReplayFileStore,
} from "./prism-knowledge-outbox";
import type {
  PendingFlushReport,
  PendingReplayItem,
  ReplayAuthorizer,
} from "./prism-knowledge-outbox";

export type PendingReplayBufferHandle=Awaited<ReturnType<typeof createPendingReplayBuffer>>;

export type ExecutionEventEnqueueResult=
  |{status:"queued";businessKey:string;item:PendingReplayItem}
  |{status:"duplicate";businessKey:string;item:PendingReplayItem}
  |{status:"conflict";businessKey:string;reason:string;item:PendingReplayItem}
  |{status:"rejected";businessKey:string;reason:string};

export interface ExecutionEventOutbox{
  enqueueExecutionEvent(input:unknown):Promise<ExecutionEventEnqueueResult>;
  pending():Promise<PendingReplayItem[]>;
  list():Promise<PendingReplayItem[]>;
  buffer():PendingReplayBufferHandle;
  flush(service:KnowledgeService,store:KnowledgeStore,flushOpts:{authorize:ReplayAuthorizer;limit?:number;businessKey?:string}):Promise<PendingFlushReport>;
}

const EVENT_KINDS=new Set<EventKind>([
  "clue","proposal","approval","dispatch","claim","delivery","review","result","failure","retrospective","observation","next-action","correction","withdrawal",
]);
const IDENTITY_VERIFIERS=new Set(["lark-user","lark-bot","desktop-local","test-fixture"]);
const ENVELOPE_KEYS=new Set(["payloadCipher","iv","tag","keyHash","operationKind","operation","payloadCipherText"]);
const BAD_ID_RE=/[\s|\u0000-\u001F\u007F]/;
const PLACEHOLDER_KEY_RE=/placeholder|changeme|example|dummy|redacted|your[-_ ]?key/i;

function isObject(v:unknown):v is Record<string,unknown>{return typeof v==="object"&&v!==null&&!Array.isArray(v);}
function str(v:unknown,max=200){return typeof v==="string"?v.trim().slice(0,max):"";}
function okString(v:unknown,max=200){const s=str(v,max);return s&&!BAD_ID_RE.test(s)?s:"";}
function refString(v:unknown,max=200){const s=str(v,max);return s&&!/[\s\u0000-\u001F\u007F]/.test(s)?s:"";}
function int(v:unknown){return typeof v==="number"&&Number.isInteger(v)?v:0;}
function stringArray(v:unknown,max=50){
  if(v===undefined)return undefined;
  if(!Array.isArray(v)||v.length>max)return null;
  const out:string[]=[];
  for(const x of v){const s=str(x,120);if(!s||BAD_ID_RE.test(s))return null;out.push(s);}
  return out;
}
function looksAbsolute(p:string){return p.startsWith("/")||/^[A-Za-z]:[\\/]/.test(p)||p.startsWith("\\\\");}
function hasEvidence(payload:Record<string,unknown>,sourceRefs:SourceRef[]){
  if(sourceRefs.length===0)return false;
  const meaningful=Object.values(payload).some(v=>{
    if(v===undefined||v===null)return false;
    if(typeof v==="string")return v.trim().length>0;
    if(Array.isArray(v))return v.length>0;
    if(typeof v==="object")return Object.keys(v as Record<string,unknown>).length>0;
    return true;
  });
  return meaningful;
}

function normalizeExecutionEventInput(raw:unknown,now:number,allowTestFixture:boolean):{ok:true;input:ExecutionEventInput}|{ok:false;reason:string;eventId:string}{
  if(!isObject(raw))return {ok:false,reason:"执行事件入队载荷必须是对象",eventId:""};
  for(const k of Object.keys(raw))if(ENVELOPE_KEYS.has(k))return {ok:false,reason:"禁止把待回传信封/占位字段当执行事件入队",eventId:str(raw.eventId)};
  const eventId=okString(raw.eventId,200);
  if(!eventId)return {ok:false,reason:"执行事件缺稳定 eventId，不能进入断连待回传",eventId:""};
  if(!isObject(raw.task))return {ok:false,reason:"执行事件缺统一任务标识",eventId};
  const task:TaskRef={
    decisionId:okString(raw.task.decisionId,120),taskId:okString(raw.task.taskId,120),version:int(raw.task.version),
    ...(str(raw.task.operationId,120)?{operationId:str(raw.task.operationId,120)}:{}),
    ...(str(raw.task.sourceEventId,120)?{sourceEventId:str(raw.task.sourceEventId,120)}:{}),
  };
  if(!task.decisionId||!task.taskId||task.version<=0)return {ok:false,reason:"执行事件任务编号或版本非法",eventId};
  const kind=str(raw.kind,40) as EventKind;
  if(!EVENT_KINDS.has(kind))return {ok:false,reason:"执行事件 kind 非法",eventId};
  const occurredAt=typeof raw.occurredAt==="number"?raw.occurredAt:NaN;
  if(!Number.isFinite(occurredAt)||occurredAt<=0)return {ok:false,reason:"执行事件时间非法",eventId};
  if(occurredAt>now+300_000)return {ok:false,reason:"执行事件时间在未来，拒绝入队",eventId};
  if(!isObject(raw.actor))return {ok:false,reason:"执行事件缺执行身份",eventId};
  const seat=okString(raw.actor.seat,40);
  if(!seat)return {ok:false,reason:"执行事件缺执行身份席位",eventId};
  if(!isObject(raw.actor.identity))return {ok:false,reason:"执行事件身份未验证",eventId};
  const verifier=str(raw.actor.identity.verifier,40);
  const verifiedAt=typeof raw.actor.identity.verifiedAt==="number"?raw.actor.identity.verifiedAt:NaN;
  const expiresAt=raw.actor.identity.expiresAt;
  if(raw.actor.identity.verified!==true||!IDENTITY_VERIFIERS.has(verifier)||!Number.isFinite(verifiedAt))
    return {ok:false,reason:"执行事件身份未验证或验证人非法",eventId};
  if(typeof expiresAt==="number"&&expiresAt<=now)return {ok:false,reason:"执行事件身份验证已过期",eventId};
  if(verifier==="test-fixture"&&!allowTestFixture)return {ok:false,reason:"测试身份不能作为真实业务身份入队",eventId};
  const actor:ActorRef={
    seat,
    ...(str(raw.actor.accountAlias,120)?{accountAlias:str(raw.actor.accountAlias,120)}:{}),
    identity:{
      verified:true,verifier:verifier as ActorRef["identity"]["verifier"],verifiedAt,
      ...(str(raw.actor.identity.subjectId,160)?{subjectId:str(raw.actor.identity.subjectId,160)}:{}),
      ...(typeof expiresAt==="number"?{expiresAt}:{}),
    },
  };
  if(isObject(raw.actor.grants)){
    const g=raw.actor.grants;
    const grants:NonNullable<ActorRef["grants"]>={};
    for(const k of ["projectIds","storeIds","channels"] as const){
      const arr=stringArray(g[k]);
      if(arr===null)return {ok:false,reason:"执行事件授权范围非法",eventId};
      if(arr)grants[k]=arr;
    }
    if(typeof g.admin==="boolean")grants.admin=g.admin;
    actor.grants=grants;
  }
  let scope:ScopeRef|undefined;
  if(raw.scope!==undefined){
    if(!isObject(raw.scope))return {ok:false,reason:"执行事件范围非法",eventId};
    scope={};
    for(const k of ["projectIds","storeIds","channels","seats"] as const){
      const arr=stringArray(raw.scope[k]);
      if(arr===null)return {ok:false,reason:"执行事件范围非法",eventId};
      if(arr)scope[k]=arr;
    }
  }
  if(!isObject(raw.payload))return {ok:false,reason:"执行事件缺 payload",eventId};
  if(!Array.isArray(raw.sourceRefs)||raw.sourceRefs.length===0)return {ok:false,reason:"执行事件缺证据引用，拒绝无证据假成功",eventId};
  const sourceRefs:SourceRef[]=[];
  for(const r of raw.sourceRefs){
    if(!isObject(r))return {ok:false,reason:"执行事件证据引用非法",eventId};
    const type=str(r.type,60),id=str(r.id,160);
    if(!type||!id)return {ok:false,reason:"执行事件证据引用缺 type/id",eventId};
    sourceRefs.push({
      type,id,
      ...(str(r.url,500)?{url:str(r.url,500)}:{}),
      ...(str(r.version,80)?{version:str(r.version,80)}:{}),
      ...(str(r.label,160)?{label:str(r.label,160)}:{}),
      ...(typeof r.businessTime==="number"?{businessTime:r.businessTime}:{}),
    });
  }
  const payload=JSON.parse(JSON.stringify(raw.payload)) as Record<string,unknown>;
  if(!hasEvidence(payload,sourceRefs))return {ok:false,reason:"执行事件缺可核验证据内容，拒绝无证据假成功",eventId};
  const expectedRevision=raw.expectedRevision===undefined?undefined:int(raw.expectedRevision);
  if(expectedRevision!==undefined&&expectedRevision<=0)return {ok:false,reason:"执行事件 expectedRevision 非法",eventId};
  let relations:ExecutionEventInput["relations"];
  if(raw.relations!==undefined){
    if(!isObject(raw.relations))return {ok:false,reason:"执行事件关联字段非法",eventId};
    const r=raw.relations;
    const knowledgeIds=stringArray(r.knowledgeIds,20);
    const nextTaskId=okString(r.nextTaskId,160);
    const resultRef=refString(r.resultRef,160);
    if(r.knowledgeIds!==undefined&&(!knowledgeIds||knowledgeIds.length===0))return {ok:false,reason:"执行事件关联知识编号非法",eventId};
    if(r.nextTaskId!==undefined&&!nextTaskId)return {ok:false,reason:"执行事件下一单编号非法",eventId};
    if(r.resultRef!==undefined&&!resultRef)return {ok:false,reason:"执行事件结果回写引用非法",eventId};
    const parsed:NonNullable<ExecutionEventInput["relations"]>={};
    if(knowledgeIds&&knowledgeIds.length)parsed.knowledgeIds=knowledgeIds;
    if(nextTaskId)parsed.nextTaskId=nextTaskId;
    if(resultRef)parsed.resultRef=resultRef;
    if(Object.keys(parsed).length)relations=parsed;
  }
  return {ok:true,input:{
    eventId,task,kind,occurredAt,actor,scope:scope??{},payload,sourceRefs,
    ...(expectedRevision?{expectedRevision}:{}),
    ...(relations?{relations}:{}),
  }};
}

export function createExecutionEventOutbox(opts:{buffer:PendingReplayBufferHandle;now?:()=>number;allowTestFixture?:boolean}):ExecutionEventOutbox{
  const nowFn=opts.now??Date.now;
  const allowTestFixture=opts.allowTestFixture===true;
  return {
    async enqueueExecutionEvent(input:unknown){
      const n=normalizeExecutionEventInput(input,nowFn(),allowTestFixture);
      if(!n.ok)return {status:"rejected" as const,businessKey:n.eventId?`execution-event|${n.eventId}`:"",reason:n.reason};
      return opts.buffer.enqueue({kind:"execution-event",input:n.input});
    },
    pending(){return opts.buffer.pending();},
    list(){return opts.buffer.list();},
    buffer(){return opts.buffer;},
    flush(service,store,flushOpts){return opts.buffer.flush(service,store,flushOpts);},
  };
}

export async function createTrustedExecutionEventQueue(opts:{
  key:string|Uint8Array;filePath:string;now?:()=>number;maxItems?:number;ownerId?:string;leaseMs?:number;
  lockTimeoutMs?:number;staleLockMs?:number;flushHeartbeat?:boolean;allowTestFixture?:boolean;
}):Promise<ExecutionEventOutbox>{
  if(typeof opts.key==="string"&&(!opts.key.trim()||PLACEHOLDER_KEY_RE.test(opts.key)))throw new Error("待回传加密密钥缺失或为占位值，必须由受信本机进程注入");
  if(opts.key instanceof Uint8Array&&opts.key.length!==32)throw new Error("待回传加密密钥必须是 32 字节或由字符串派生");
  if(typeof opts.filePath!=="string"||!opts.filePath.trim()||!looksAbsolute(opts.filePath.trim()))throw new Error("待回传文件必须是受信本机绝对路径");
  const store=createPendingReplayFileStore(opts.filePath,{
    ...(opts.lockTimeoutMs!==undefined?{lockTimeoutMs:opts.lockTimeoutMs}:{}),
    ...(opts.staleLockMs!==undefined?{staleLockMs:opts.staleLockMs}:{}),
    ...(opts.flushHeartbeat!==undefined?{flushHeartbeat:opts.flushHeartbeat}:{}),
  });
  return createExecutionEventOutbox({
    buffer:await createPendingReplayBuffer({
      key:opts.key,store,now:opts.now,maxItems:opts.maxItems,ownerId:opts.ownerId,leaseMs:opts.leaseMs,
    }),
    now:opts.now,
    allowTestFixture:opts.allowTestFixture===true,
  });
}
