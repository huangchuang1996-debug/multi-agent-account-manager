// H49-D 1215D 可复用文件队列适配：主线工单入口必须用持久化文件队列，
// 不得用 createMemoryPendingReplayStore 冒充重启后待回传。知识宿主仍需真实 exec/store；
// 未接入时只允许 execution-event 入队/回查，经营事实必须 rejected/needs-check，不得伪报 confirmed。
import {createTrustedExecutionEventQueue,type ExecutionEventOutbox} from "./prism-knowledge-outbox-execution";
import {createPendingReplayBuffer,createPendingReplayFileStore} from "./prism-knowledge-outbox";
import type {PendingOperation,PendingFlushReport,PendingReplayItem} from "./prism-knowledge-outbox";
import type {PendingReplayBufferHandle} from "./prism-knowledge-outbox-execution";

export {createPendingReplayFileStore,createPendingReplayBuffer};
export type {PendingReplayBufferHandle,ExecutionEventOutbox};

export interface TrustedWorkOrderKnowledgeQueueOpts{
  key:string|Uint8Array;filePath:string;now?:()=>number;maxItems?:number;ownerId?:string;leaseMs?:number;
  lockTimeoutMs?:number;staleLockMs?:number;flushHeartbeat?:boolean;allowTestFixture?:boolean;
}
export interface TrustedWorkOrderKnowledgeQueue extends ExecutionEventOutbox{
  replayBuffer():PendingReplayBufferHandle;
}

// 1215D: 主线 h49-work-order-entry 的 replayBuffer 与 knowledge 队列共用同一受信文件队列语义。
// execution-event 可入队/回查/补传；business-fact 只有在宿主接入真实 exec/store 后才允许，
// 本入口不提供虚构 store，未接入时 ingestBusinessFactChecked 仍走宿主授权不齐阻断。
export async function createTrustedWorkOrderKnowledgeQueue(opts:TrustedWorkOrderKnowledgeQueueOpts):Promise<TrustedWorkOrderKnowledgeQueue>{
  const queue=await createTrustedExecutionEventQueue(opts);
  return {...queue,replayBuffer:()=>queue.buffer()};
}

// 便捷工厂：只建持久化 PendingReplayBuffer（主线 replayBuffer 用），不含知识宿主授权。
export async function createTrustedPendingReplayBuffer(opts:{key:string|Uint8Array;filePath:string;now?:()=>number;maxItems?:number;ownerId?:string;leaseMs?:number;lockTimeoutMs?:number;staleLockMs?:number;flushHeartbeat?:boolean}){
  return createPendingReplayBuffer({key:opts.key,store:createPendingReplayFileStore(opts.filePath,{lockTimeoutMs:opts.lockTimeoutMs,staleLockMs:opts.staleLockMs,flushHeartbeat:opts.flushHeartbeat}),now:opts.now,maxItems:opts.maxItems,ownerId:opts.ownerId,leaseMs:opts.leaseMs});
}

// 1242D 重启语义：主线入口在跑 runH49WorkOrder 之前必须先核待回传业务键。
// 同一工单号已有 execution-event 待回传时返回 pending，入口直接 short-circuit——
// 不得二次执行预览/采集，也不得再 enqueue。sealed 与否仍由主线台账判定，本函数只报队列事实。
export function workOrderEventBusinessKey(orderId:string){return `execution-event|h49-${orderId}`;}

export interface WorkOrderReplayLookup{
  status:"pending"|"absent";
  businessKey:string;
  item?:import("./prism-knowledge-outbox").PendingReplayItem;
}
export async function lookupWorkOrderReplay(buffer:PendingReplayBufferHandle,orderId:string):Promise<WorkOrderReplayLookup>{
  const businessKey=workOrderEventBusinessKey(orderId);
  const pending=await buffer.pending();
  const item=pending.find(x=>x.businessKey===businessKey);
  return item?{status:"pending",businessKey,item}:{status:"absent",businessKey};
}

// 1245D 跨进程原子占位：lookup/pending 是无锁快照，两进程可同时读到 absent 后双双执行。
// 执行前必须 claimWorkOrderReplay 在文件锁事务内抢占 `execution-event|h49-<orderId>`：
// claimed 才可执行（stolen=接管崩溃持有者）；claimed-by-other/already-pending/rejected/conflict 一律不得执行。
// 执行完成 finalizeWorkOrderReplay 转正为可重放 pending；执行失败 releaseWorkOrderReplay 释放不占位。
export function workOrderClaimOperation(orderId:string,actorSeat="h49-orchestrator",now=Date.now(),opts?:{businessHash?:string}):PendingOperation{
  return {kind:"execution-event",input:{
    eventId:`h49-${orderId}`,
    task:{decisionId:`${orderId}-preflight`,taskId:orderId,version:1},
    kind:"claim",occurredAt:now,
    actor:{seat:actorSeat,identity:{verified:true,verifier:"desktop-local",verifiedAt:now}},
    scope:{storeIds:[]},
    payload:{claimOnly:true,orderId,...(opts?.businessHash?{businessHash:opts.businessHash}:{})},
    sourceRefs:[],
  }};
}

// 1321D 同业务键身份与不可变业务内容校验：同工单号下 metrics/businessDay/storeId/
// platform/accountAlias/metricVersion/reportType/kind/capability 任一变化都是真实变更，
// pid/进程时间/verifiedAt 等易变字段不计入。指纹随占位与正式 op 一起入队供比对。
export function workOrderBusinessFingerprint(order:{orderId:string;storeId:string;platform?:string;capability?:string;kind?:string;payload?:Record<string,unknown>}):string{
  const p=(order.payload??{}) as Record<string,unknown>;
  const metrics=(p.metrics&&typeof p.metrics==="object"&&!Array.isArray(p.metrics)?p.metrics:{}) as Record<string,unknown>;
  const metricPairs=Object.keys(metrics).sort().map(k=>[k,metrics[k]]);
  return JSON.stringify({
    orderId:order.orderId,storeId:order.storeId,platform:order.platform??"",
    capability:order.capability??"",kind:order.kind??"",
    accountAlias:p.accountAlias??"",businessDay:p.businessDay??"",metricVersion:p.metricVersion??"",
    reportType:p.reportType??order.capability??"",metrics:metricPairs,
  });
}
export type ReplayBusinessVerdict="match"|"mismatch"|"undeclared";
// verdict 语义：match=同业务内容可恢复；mismatch=同键不同业务内容=真实冲突，不得 resumed_replay；
// undeclared=既有记录未声明 businessHash（旧批次），不能证明同一意图，按待核处理不得当 match。
export function replayBusinessVerdict(op:PendingOperation|undefined,fingerprint:string):ReplayBusinessVerdict{
  if(!op||op.kind!=="execution-event")return "undeclared";
  const h=(op.input.payload as Record<string,unknown>|undefined)?.businessHash;
  if(typeof h!=="string"||!h)return "undeclared";
  return h===fingerprint?"match":"mismatch";
}

export async function claimWorkOrderReplay(buffer:PendingReplayBufferHandle,orderId:string,opts?:{actorSeat?:string;leaseMs?:number;now?:()=>number;businessHash?:string}){
  const claim=await buffer.claim(workOrderClaimOperation(orderId,opts?.actorSeat??"h49-orchestrator",(opts?.now??Date.now)(),{businessHash:opts?.businessHash}),{leaseMs:opts?.leaseMs});
  const businessVerdict:ReplayBusinessVerdict="item" in claim?replayBusinessVerdict(claim.item?.operation,opts?.businessHash??""):"match";
  return {...claim,businessVerdict};
}
export async function finalizeWorkOrderReplay(buffer:PendingReplayBufferHandle,op:PendingOperation){
  return buffer.finalizeClaim(op);
}
export async function releaseWorkOrderReplay(buffer:PendingReplayBufferHandle,orderId:string){
  return buffer.releaseClaim(workOrderEventBusinessKey(orderId));
}

// 1341D 只续核验（resumed_replay 唯一允许的重试路径）：
// 已执行工单 outbox queued、knowledge blocked（缺已授权飞书身份/授权撤销）后重跑，
// 只允许对该业务键重试核验链（authorize→补传前读原件→幂等补写→写后读回），
// 不得重做 runH49WorkOrder、不得再 enqueue。absent=该键无待回传（调用方不得据此重执行业务）。
export interface WorkOrderVerifyOnlyDeps{
  pending():Promise<PendingReplayItem[]>;
  verifyOnly(businessKey:string):Promise<PendingFlushReport>;
}
export interface WorkOrderVerifyOnlyResult{
  status:"absent"|"verify-only";
  businessKey:string;
  result?:{businessKey:string;status:"confirmed"|"rejected"|"needs-check";reason?:string;revision?:number};
}
export async function resumeWorkOrderVerifyOnly(orderId:string,deps:WorkOrderVerifyOnlyDeps):Promise<WorkOrderVerifyOnlyResult>{
  const businessKey=workOrderEventBusinessKey(orderId);
  const item=(await deps.pending()).find(x=>x.businessKey===businessKey);
  if(!item)return {status:"absent",businessKey};
  const report=await deps.verifyOnly(businessKey);
  return {status:"verify-only",businessKey,result:report.results.find(r=>r.businessKey===businessKey)};
}
