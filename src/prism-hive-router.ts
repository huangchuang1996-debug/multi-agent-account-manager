// H50-P 蜂巢自主群调度路由：点名消息接入 H49 真实席位路由状态机。
// 行为语义参照 dsh-Go（AGPL，零代码搬运）与 BotArk（MIT，固定提交 d45490e）；
// 本文件只按行为独立实现，不发送消息、不调用模型/平台/飞书等真实服务。
// 身份分岗、授权、能力与额度判定保留在 prism-h49-team.ts；本模块不复制或替换该规则。

import {
  hivePost,
  parallelRound,
  type HiveMsg,
  type HivePostResult,
  type HiveRoom,
  type HiveRound,
  type HiveTask,
} from "./prism-hive";
import {
  decideH49Commander,
  type H49Capability,
  type H49ChannelState,
  type H49CommanderDecision,
  type H49RouteDecision,
  type H49RouteTask,
  type H49Scope,
  type H49SeatId,
  type H49TeamScheduler,
} from "./prism-h49-team";

export interface HiveCommanderDecisionInput {
  linlan:H49ChannelState;
  m06:H49ChannelState;
  m06IndependentSidechatRegistered?:boolean;
  term?:number;
}
export interface HiveCommanderResolution {
  decision:H49CommanderDecision;
  m06Sidechat:"not-needed"|"unavailable"|"accepted"|"rejected-unregistered";
}

// 林岚优先是总控纪律；06接管只承认显式登记的独立旁聊。未登记时不猜、不碰06主对话，
// 直接落入 H49 已有的非模型固定规则语义。
export function decideHiveCommander(input:HiveCommanderDecisionInput):HiveCommanderResolution{
  const registered=input.m06IndependentSidechatRegistered===true;
  const m06Usable=input.m06==="available"&&registered;
  const decision=decideH49Commander({linlan:input.linlan,m06:m06Usable?"available":"unavailable",term:input.term});
  if(input.linlan==="available")return {decision,m06Sidechat:"not-needed"};
  if(input.m06!=="available")return {decision,m06Sidechat:"unavailable"};
  if(!registered){
    decision.reason="06独立旁聊未登记，禁止接管；按非模型固定规则降级";
    return {decision,m06Sidechat:"rejected-unregistered"};
  }
  return {decision,m06Sidechat:"accepted"};
}

export interface Hive06SidechatRegistration {
  channel:"06-independent-sidechat";
  independent:true;
  registeredAt:number;
  evidenceRef?:string;
}

export interface HiveRouterMessage extends HiveMsg {
  capability?:H49Capability;
  scope?:H49Scope;
  generation?:number;
  allowFallback?:boolean;
  fallbackSeats?:H49SeatId[];
}

export interface HiveDispatchMeta {
  taskId:string;
  memberId:string;
  seat:H49SeatId;
  capability:H49Capability;
  generation:number;
  checkpointKey:string;
  scope?:H49Scope;
  allowFallback:boolean;
  fallbackSeats:H49SeatId[];
}
export interface HiveQueuedDispatch extends HiveDispatchMeta {
  queueId:string;
  status:"queued";
  enqueuedAt:number;
  reason:string;
  source:"commander-rule"|"route-blocked";
  routeStatus?:H49RouteDecision["status"];
}
export interface HiveRouteTargetDecision {
  taskId:string;
  memberId:string;
  seat:H49SeatId|null;
  status:"routed"|"queued"|"continued"|"blocked";
  route?:H49RouteDecision;
  routeStatus?:H49RouteDecision["status"];
  queueId?:string;
  reason?:string;
}
export interface HiveRouterPostResult extends HivePostResult {
  decisions:HiveRouteTargetDecision[];
  commander:HiveCommanderResolution;
  parallel?:{id:string;memberIds:string[];mode:"independent";round:HiveRound};
}
export interface HiveRecoveredDispatch {
  taskId:string;
  queueId:string;
  route:H49RouteDecision;
}
export interface HiveRecoverResult {
  routed:HiveRecoveredDispatch[];
  stillQueued:HiveQueuedDispatch[];
  skipped:{taskId:string;reason:string}[];
}
export interface HiveDispatchRouterSnapshot {
  schema:"hive-dispatch-router-v1";
  commander:HiveCommanderResolution;
  queue:HiveQueuedDispatch[];
  m06IndependentSidechat?:Hive06SidechatRegistration;
}
export interface HiveDispatchRouterDeps {
  room:HiveRoom;
  scheduler:Pick<H49TeamScheduler,"routeTask"|"recordTaskProgress">;
  now?:()=>number;
  defaultCapability?:H49Capability;
  commander?:{linlan:H49ChannelState;m06:H49ChannelState;term?:number};
}

const H49_SEATS=new Set<string>(["01","02","03","04","05","06","07","08","09","Dot","Grok"]);
const RETRYABLE_ROUTE_STATUSES=new Set<H49RouteDecision["status"]>(["pending-binding","authorization-blocked","quota-blocked","retryable","unavailable"]);
const clone=<T>(value:T):T=>value==null?value:JSON.parse(JSON.stringify(value)) as T;
const asH49Seat=(seat:string):H49SeatId|null=>H49_SEATS.has(seat)?seat as H49SeatId:null;
const queueable=(status:H49RouteDecision["status"])=>RETRYABLE_ROUTE_STATUSES.has(status);

export function createHiveDispatchRouter(deps:HiveDispatchRouterDeps){
  const now=deps.now??(()=>Date.now());
  const defaultCapability=deps.defaultCapability??"text-inference";
  let channels={linlan:deps.commander?.linlan??"unavailable" as H49ChannelState,m06:deps.commander?.m06??"unavailable" as H49ChannelState,term:deps.commander?.term};
  let registration:Hive06SidechatRegistration|undefined;
  let commander=decideHiveCommander({...channels,m06IndependentSidechatRegistered:false});
  const metadata=new Map<string,HiveDispatchMeta>();
  const queue=new Map<string,HiveQueuedDispatch>();
  let roundSeq=0;
  let queueSeq=0;

  function refreshCommander(){
    const previous=commander;
    const next=decideHiveCommander({...channels,m06IndependentSidechatRegistered:!!registration});
    const sameCommander=next.decision.commander===previous.decision.commander&&next.decision.channel===previous.decision.channel;
    if(sameCommander)next.decision.term=previous.decision.term;
    else if(next.decision.term<=previous.decision.term)next.decision.term=previous.decision.term+1;
    commander=next;
    return clone(commander);
  }
  function memberById(id:string){
    return deps.room.members.find(member=>member.id===id);
  }
  function enqueue(meta:HiveDispatchMeta,reason:string,source:HiveQueuedDispatch["source"],routeStatus?:H49RouteDecision["status"]){
    const existing=queue.get(meta.taskId);
    if(existing){
      existing.reason=reason;
      existing.routeStatus=routeStatus;
      return existing;
    }
    const item:HiveQueuedDispatch={
      ...clone(meta),
      queueId:`${deps.room.id}-q${++queueSeq}`,
      status:"queued",
      enqueuedAt:now(),
      reason,
      source,
      routeStatus,
    };
    queue.set(meta.taskId,item);
    return item;
  }
  function routeInput(meta:HiveDispatchMeta):H49RouteTask{
    return {
      taskId:meta.taskId,
      capability:meta.capability,
      requiredSeat:meta.seat,
      scope:meta.scope?clone(meta.scope):undefined,
      generation:meta.generation,
      checkpointKey:meta.checkpointKey,
      allowFallback:meta.allowFallback,
      fallbackSeats:[...meta.fallbackSeats],
    };
  }
  function markSuperseded(tasks:HiveTask[]){
    for(const task of tasks){
      queue.delete(task.id);
      const meta=metadata.get(task.id);
      if(!meta)continue;
      deps.scheduler.recordTaskProgress({
        taskId:task.id,
        generation:meta.generation,
        checkpointKey:meta.checkpointKey,
        stage:"failed",
        at:now(),
        note:"用户插话打断，旧任务不再恢复派单",
      });
    }
  }
  function continuedDecision(task:HiveTask):HiveRouteTargetDecision{
    const memberId=task.assignee??"";
    const member=memberById(memberId);
    const meta=metadata.get(task.id);
    return {
      taskId:task.id,
      memberId,
      seat:meta?.seat??(member?asH49Seat(member.seat):null),
      status:"continued",
      reason:"用户插话沿用活动任务，不重复派单",
    };
  }
  async function routeNewTask(task:HiveTask,memberId:string,msg:HiveRouterMessage):Promise<HiveRouteTargetDecision>{
    const member=memberById(memberId);
    const seat=member?asH49Seat(member.seat):null;
    const base={taskId:task.id,memberId,seat};
    if(!member||!seat){
      return {...base,status:"blocked",reason:"点名对象未登记为H49席位，不能进入真实路由"};
    }
    const generation=msg.generation??1;
    const meta:HiveDispatchMeta={
      taskId:task.id,
      memberId,
      seat,
      capability:msg.capability??defaultCapability,
      generation,
      checkpointKey:`${task.id}:g${generation}`,
      scope:msg.scope?clone(msg.scope):undefined,
      allowFallback:msg.allowFallback===true,
      fallbackSeats:[...new Set(msg.fallbackSeats??[])],
    };
    metadata.set(task.id,meta);
    if(commander.decision.mode==="rule"){
      const item=enqueue(meta,`指挥模型不足，按队列降级等待恢复：${commander.decision.reason}`,"commander-rule");
      return {...base,status:"queued",queueId:item.queueId,reason:item.reason};
    }
    const decision=await deps.scheduler.routeTask(routeInput(meta));
    if(decision.status==="routed"||decision.status==="deduped"){
      return {...base,status:"routed",route:decision,routeStatus:decision.status};
    }
    if(queueable(decision.status)){
      const item=enqueue(meta,decision.reason??`真实路由暂不可用：${decision.status}`,"route-blocked",decision.status);
      return {...base,status:"queued",route:decision,routeStatus:decision.status,queueId:item.queueId,reason:item.reason};
    }
    return {...base,status:"blocked",route:decision,routeStatus:decision.status,reason:decision.reason??`真实路由不可恢复阻断：${decision.status}`};
  }

  return {
    register06IndependentSidechat(input:{channel:string;independent:boolean;evidenceRef?:string}){
      if(input.channel!=="06-independent-sidechat"){
        return {status:"rejected" as const,reason:"只允许登记06独立旁聊；06主对话禁止用于接管"};
      }
      if(input.independent!==true){
        return {status:"rejected" as const,reason:"登记通道必须明确为独立旁聊"};
      }
      registration={channel:"06-independent-sidechat",independent:true,registeredAt:now(),evidenceRef:input.evidenceRef};
      refreshCommander();
      return {status:"registered" as const,registration:clone(registration)};
    },
    setCommanderChannels(input:{linlan:H49ChannelState;m06:H49ChannelState;term?:number}){
      channels={...channels,...input};
      return refreshCommander();
    },
    pendingQueue(){
      return clone([...queue.values()]);
    },
    snapshot():HiveDispatchRouterSnapshot{
      return {
        schema:"hive-dispatch-router-v1",
        commander:clone(commander),
        queue:clone([...queue.values()]),
        m06IndependentSidechat:registration?clone(registration):undefined,
      };
    },
    async post(msg:HiveRouterMessage):Promise<HiveRouterPostResult>{
      const posted=hivePost(deps.room,msg);
      markSuperseded(posted.superseded);

      const decisionByTask=new Map<string,HiveRouteTargetDecision>();
      for(const task of posted.continued)decisionByTask.set(task.id,continuedDecision(task));

      const newWork=posted.dispatched.map(task=>({task,memberId:task.assignee??""}));
      const routed=await Promise.all(newWork.map(item=>routeNewTask(item.task,item.memberId,msg)));
      for(const decision of routed)decisionByTask.set(decision.taskId,decision);

      const decisions:HiveRouteTargetDecision[]=[];
      for(const memberId of posted.wake){
        const task=[...posted.continued,...posted.dispatched].find(item=>item.assignee===memberId);
        const decision=task?decisionByTask.get(task.id):undefined;
        if(decision)decisions.push(decision);
      }

      const collaborative=[...posted.continued,...posted.dispatched];
      let parallel:HiveRouterPostResult["parallel"];
      if(collaborative.length>1){
        const memberIds=[...new Set(collaborative.map(task=>task.assignee).filter((id):id is string=>!!id))];
        const round=parallelRound({id:`${deps.room.id}-co${++roundSeq}`,memberIds,store:deps.room.store});
        parallel={id:round.id,memberIds:[...round.memberIds],mode:"independent",round};
      }
      return {...posted,decisions,commander:clone(commander),parallel};
    },
    async recoverQueued():Promise<HiveRecoverResult>{
      const result:HiveRecoverResult={routed:[],stillQueued:[],skipped:[]};
      if(commander.decision.mode==="rule"){
        result.stillQueued=clone([...queue.values()]);
        return result;
      }
      for(const item of [...queue.values()]){
        const task=deps.room.tasks.find(candidate=>candidate.id===item.taskId);
        if(!task||task.state==="failed"||task.state==="withdrawn"||task.state==="done"||task.state==="answered"){
          queue.delete(item.taskId);
          result.skipped.push({taskId:item.taskId,reason:"蜂巢任务已终态或不存在，队列不复活"});
          continue;
        }
        if(task.state==="needs-check"){
          result.stillQueued.push(clone(item));
          continue;
        }
        const decision=await deps.scheduler.routeTask(routeInput(item));
        if(decision.status==="routed"||decision.status==="deduped"){
          queue.delete(item.taskId);
          result.routed.push({taskId:item.taskId,queueId:item.queueId,route:decision});
          continue;
        }
        if(queueable(decision.status)){
          item.reason=decision.reason??item.reason;
          item.routeStatus=decision.status;
          result.stillQueued.push(clone(item));
          continue;
        }
        queue.delete(item.taskId);
        result.skipped.push({taskId:item.taskId,reason:decision.reason??`真实路由不可恢复阻断：${decision.status}`});
      }
      return result;
    },
  };
}
