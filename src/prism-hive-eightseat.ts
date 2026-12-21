// H53-DP 八席闭环最小宿主接线适配：真实工单→拍板→独立实收→复核。
// 组合既有 firstRound/hive/bot-delivery，不改动其内部实现。三条纪律：
//   1) 五席实验面板（prism-hive-panel 实验室链）不计正式收件——本适配是唯一正式入口，
//      外部铸造的议题/工单注入一律拒收；
//   2) 身份去重——按真实账号主体（identity）去重，同一人持多个成员号不得跨角色混用；
//   3) 只用登记的旁聊——闭环每个动作须由该席登记的独立旁聊发出，未登记一律拒绝。
// 独立实收为新增环节：交付后须由身份独立于执行人/认领人的席位确认实收（delivered→readback），
// 复核必须先实收——补齐 firstRound 中 readback 态不可达的缺口。

import {firstRound,restoreFirstRound} from "./prism-first-round";
import type {Topic,Proposal,HostOwnerApprovalPort} from "./prism-first-round";
import type {HiveMember} from "./prism-hive";
import type {WorkOrder} from "./prism-bot-delivery";
import type {FeishuAdapter} from "./prism-feishu-store";

export const EIGHT_SEAT_IDS=["01","02","03","04","05","06","Dot","Grok"] as const;
export type EightSeatId=(typeof EIGHT_SEAT_IDS)[number];

export type EightSeatRegistration={
  memberId:string;   // 蜂巢成员号
  seat:string;       // 席位（八席之一）
  identity:string;   // 真实账号主体——身份去重键
  sidechatId:string; // 登记的独立旁聊标识
};

export type EightSeatRoster={
  members:HiveMember[];
  registrations:EightSeatRegistration[];
  identityOf(memberId:string):string|null;
  seatOf(memberId:string):string|null;
  memberOfSeat(seat:string):string|null;
  isRegisteredSidechat(memberId:string,sidechatId:string):boolean;
};

export function createEightSeatRoster(regs:EightSeatRegistration[]):
  {ok:true;roster:EightSeatRoster}|{ok:false;errors:string[]}{
  const errors:string[]=[];
  const seats=new Set<string>();const identities=new Map<string,string>();const sidechats=new Set<string>();const memberIds=new Set<string>();
  for(const r of regs){
    if(!(EIGHT_SEAT_IDS as readonly string[]).includes(r.seat))errors.push(`席位${r.seat}不在八席名册`);
    if(seats.has(r.seat))errors.push(`席位${r.seat}重复登记`);
    seats.add(r.seat);
    if(memberIds.has(r.memberId))errors.push(`成员号${r.memberId}重复登记`);
    memberIds.add(r.memberId);
    if(!r.identity.trim())errors.push(`成员号${r.memberId}缺真实账号主体`);
    else if(identities.has(r.identity))errors.push(`身份${r.identity}同时占用${identities.get(r.identity)}与${r.memberId}——身份去重拒绝`);
    else identities.set(r.identity,r.memberId);
    if(!r.sidechatId.trim())errors.push(`成员号${r.memberId}缺登记旁聊`);
    else if(sidechats.has(r.sidechatId))errors.push(`旁聊${r.sidechatId}重复登记`);
    else sidechats.add(r.sidechatId);
  }
  for(const seat of EIGHT_SEAT_IDS)if(!seats.has(seat))errors.push(`八席缺${seat}席`);
  if(errors.length)return {ok:false,errors};
  const byId=new Map(regs.map(r=>[r.memberId,r]));
  return {ok:true,roster:{
    members:regs.map(r=>({id:r.memberId,name:r.seat==="Dot"?"Dot":r.seat==="Grok"?"Grok":r.seat,seat:r.seat})),
    registrations:regs.map(r=>({...r})),
    identityOf:id=>byId.get(id)?.identity??null,
    seatOf:id=>byId.get(id)?.seat??null,
    memberOfSeat:seat=>regs.find(r=>r.seat===seat)?.memberId??null,
    isRegisteredSidechat:(id,sc)=>byId.get(id)?.sidechatId===sc,
  }};
}

type Receipt={receiver:string;receiverIdentity:string;at:number;note:string};
type LoopDeps={
  feishu:FeishuAdapter;roster:EightSeatRoster;store:string;now:()=>number;
  projectId?:string; hostApprovals?:HostOwnerApprovalPort;
};

type Chain=ReturnType<typeof firstRound>;
function buildLoop(chain:Chain,deps:LoopDeps,
  provenance:Map<string,{mintedBy:string;mintedAt:number;source:"eightseat-formal"}>,
  receipts:Map<string,Receipt>,
){
  // 正式收件索引：按工单号登记，以链内活体对象核验——快照/拷贝件不得冒充正式工单。
  const formalOrderIds=new Set<string>();
  for(const t of chain._topics.values())for(const o of t.orders)formalOrderIds.add(o.id);

  function authorize(actorMemberId:string,sidechatId:string):{ok:true;identity:string}|{ok:false;reason:string}{
    if(!deps.roster.identityOf(actorMemberId))return {ok:false,reason:`${actorMemberId}未登记于八席名册`};
    if(!deps.roster.isRegisteredSidechat(actorMemberId,sidechatId))
      return {ok:false,reason:`${actorMemberId}未使用登记的独立旁聊——闭环只用登记旁聊`};
    return {ok:true,identity:deps.roster.identityOf(actorMemberId) as string};
  }
  // 正式收件门禁：只认本适配铸造的议题与工单——实验面板等外部对象注入一律拒收。
  function formalTopic(t:Topic):Topic|null{
    try{return provenance.has(t.decisionId)?chain._topics.get(t.decisionId)??null:null;}
    catch{return null;}
  }
  function liveOrder(order:WorkOrder):WorkOrder|null{
    for(const t of chain._topics.values()){
      const hit=t.orders.find(o=>o.id===order.id);
      if(hit)return hit;
    }
    return null;
  }
  function formalOrder(order:WorkOrder):boolean{
    return formalOrderIds.has(order.id)&&liveOrder(order)===order;
  }

  return {
    // ① 真实工单入口：登记席位经登记旁聊铸造正式议题（一个决策编号贯穿全程）
    async openFormalIntake(actor:string,sidechat:string,init:{title:string;evidence:string}){
      const auth=authorize(actor,sidechat);if(!auth.ok)return {ok:false as const,reason:auth.reason};
      const topic=await chain.openAnomalyTopic(init);
      provenance.set(topic.decisionId,{mintedBy:actor,mintedAt:deps.now(),source:"eightseat-formal"});
      return {ok:true as const,topic};
    },
    isFormalIntake(decisionId:string){return provenance.get(decisionId)??null;},

    // 讨论与提案（席位动作，同样要求登记旁聊）
    postToTopic(t:Topic,text:string,author:string){
      if(!formalTopic(t))return {ok:false as const,reason:"非正式收件议题——实验面板产物不计正式收件",wake:[] as string[]};
      return {ok:true as const,wake:chain.postToTopic(t,text,author)};
    },
    submitToTopic(t:Topic,memberId:string,text:string,sidechat:string){
      const auth=authorize(memberId,sidechat);if(!auth.ok)return {ok:false as const,reason:auth.reason};
      if(!formalTopic(t))return {ok:false as const,reason:"非正式收件议题"};
      try{return {ok:true as const,submitted:chain.submitToTopic(t,memberId,text)};}
      catch(e){return {ok:false as const,reason:(e as Error).message};}
    },
    topicVisibility(t:Topic,memberId:string){return chain.topicVisibility(t,memberId);},
    propose(t:Topic,p:{executor:string;reviewer:string|null;metric:string;hours:number;actions:string[]},actor:string,sidechat:string){
      const auth=authorize(actor,sidechat);if(!auth.ok)return {ok:false as const,reason:auth.reason};
      if(!formalTopic(t))return {ok:false as const,reason:"非正式收件议题"};
      // 闭环角色须在册：执行人/复核人必须是八席登记成员，席位锁定才有意义
      if(!deps.roster.identityOf(p.executor))return {ok:false as const,reason:"执行人未登记于八席名册"};
      if(p.reviewer&&!deps.roster.identityOf(p.reviewer))return {ok:false as const,reason:"复核人未登记于八席名册"};
      // 身份去重前置：执行人与复核人同真实主体即拒（哪怕成员号不同）
      if(p.reviewer&&deps.roster.identityOf(p.executor)===deps.roster.identityOf(p.reviewer))
        return {ok:false as const,reason:"执行人与复核人同一真实身份，身份去重拒绝"};
      try{return {ok:true as const,proposal:chain.propose(t,p)};}
      catch(e){return {ok:false as const,reason:(e as Error).message};}
    },

    // ② 拍板：正式执行只认宿主核验的主理人原审批。席位号、旁聊自称、客户端布尔标志均不构成授权。
    // 01 是视频剪辑席，不是销售系统主理人。幂等与版本纪律由 firstRound 保证。
    async adopt(t:Topic,proposal:Proposal,device:string,by:string,sidechat:string,clientFlags?:unknown){
      if(!formalTopic(t))return {ok:false,reason:"非正式收件议题——实验面板产物不得拍板派单",workOrders:[] as WorkOrder[]};
      if(!deps.hostApprovals)
        return {ok:false,reason:"正式拍板须宿主核验的主理人原审批记录",workOrders:[] as WorkOrder[]};
      // 登记席位若发起拍板请求，仍须走登记旁聊；旁聊本身不能代替主理人原审批。
      if(deps.roster.identityOf(by)){
        const auth=authorize(by,sidechat);if(!auth.ok)return {ok:false,reason:auth.reason,workOrders:[] as WorkOrder[]};
      }
      if(deps.roster.identityOf(proposal.executor)&&deps.roster.identityOf(proposal.executor)===deps.roster.identityOf(proposal.reviewer??""))
        return {ok:false,reason:"执行人与复核人同一真实身份，身份去重拒绝",workOrders:[] as WorkOrder[]};
      const topic=formalTopic(t)!;
      const rec=deps.hostApprovals.readVerifiedOwnerApproval({
        decisionId:topic.decisionId,proposalVersion:proposal.version,
        store:deps.store,projectId:deps.projectId??"",actions:proposal.actions,
      });
      if(rec&&deps.roster.registrations.some(r=>r.identity===rec.ownerSubjectId))
        return {ok:false,reason:"席位真实身份不得冒充销售系统主理人原审批",workOrders:[] as WorkOrder[]};
      const session=deps.hostApprovals.currentOwnerSubject();
      if(session&&deps.roster.registrations.some(r=>r.identity===session))
        return {ok:false,reason:"席位真实身份不得冒充销售系统主理人原审批",workOrders:[] as WorkOrder[]};
      const r=await chain.adopt(t,proposal,device,by,clientFlags);
      if(r.ok){
        if(r.demoOnly)return {ok:false,reason:"实验演示拍板不得进入正式派单",workOrders:[] as WorkOrder[]};
        for(const o of r.workOrders)formalOrderIds.add(o.id);
      }
      return r;
    },
    countOrders(t:Topic){try{return chain.countOrders(t);}catch{return 0;}},
    ordersOf(t:Topic){try{return chain.ordersOf(t);}catch{return [] as WorkOrder[];}},

    // ③ 领单与交付：席位锁定+登记旁聊；附件落盘核验如实传入
    claimOrder(order:WorkOrder,memberId:string,revision:number,sidechat:string){
      const auth=authorize(memberId,sidechat);if(!auth.ok)return {ok:false,reason:auth.reason};
      if(!formalOrder(order))return {ok:false,reason:"非正式收件工单——实验面板工单不得进入正式闭环"};
      return chain.claimOrder(order,memberId,revision);
    },
    deliverOrder(order:WorkOrder,memberId:string,text:string,attachmentRef:string,attachmentPersisted:boolean|undefined,sidechat:string){
      const auth=authorize(memberId,sidechat);if(!auth.ok)return {status:"rejected" as const,reason:auth.reason};
      if(!formalOrder(order))return {status:"rejected" as const,reason:"非正式收件工单"};
      return chain.deliverOrder(order,memberId,text,attachmentRef,attachmentPersisted);
    },

    // ④ 独立实收：新增环节。交付态工单由身份独立于执行人/认领人的登记席位确认实收，
    //    delivered→readback；幂等——重复实收拒收，不重计。
    confirmReceipt(order:WorkOrder,receiver:string,sidechat:string,note:string){
      const auth=authorize(receiver,sidechat);if(!auth.ok)return {ok:false as const,reason:auth.reason};
      if(!formalOrder(order))return {ok:false as const,reason:"非正式收件工单"};
      if(order.state!=="delivered")return {ok:false as const,reason:receipts.has(order.id)?"本单已实收，重复实收拒绝":"工单未达交付态，不得实收"};
      if(receipts.has(order.id))return {ok:false as const,reason:"本单已实收，重复实收拒绝"};
      if(!note.trim())return {ok:false as const,reason:"实收须附核验说明"};
      const claimant=(order as WorkOrder&{claimant?:string}).claimant;
      const receiverIdentity=auth.identity;
      if(claimant&&deps.roster.identityOf(claimant)===receiverIdentity)
        return {ok:false as const,reason:"实收人与认领人同一真实身份，身份去重拒绝——实收必须独立"};
      order.state="readback";
      order.revision++;
      receipts.set(order.id,{receiver,receiverIdentity,at:deps.now(),note});
      return {ok:true as const};
    },
    receiptOf(order:WorkOrder){return receipts.get(order.id)??null;},

    // ⑤ 复核：正式闭环要求先独立实收（readback）再复核；指定复核人+身份独立+登记旁聊
    reviewOrder(order:WorkOrder,memberId:string,verdict:"pass"|"return",note:string,sidechat:string){
      const auth=authorize(memberId,sidechat);if(!auth.ok)return {ok:false,reason:auth.reason};
      if(!formalOrder(order))return {ok:false,reason:"非正式收件工单"};
      if(order.state!=="readback")
        return {ok:false,reason:"正式闭环须先独立实收再复核——未实收不得复核"};
      const claimant=(order as WorkOrder&{claimant?:string}).claimant;
      if(claimant&&deps.roster.identityOf(claimant)===auth.identity)
        return {ok:false,reason:"复核人与执行人同一真实身份，身份去重拒绝"};
      return chain.reviewOrder(order,memberId,verdict,note);
    },

    // ⑥ 复盘关闭：全部工单复核毕才可关闭（firstRound 纪律），登记旁聊发出
    retrospect(t:Topic,r:{outcome:string;sampleSufficient:boolean},actor:string,sidechat:string){
      const auth=authorize(actor,sidechat);if(!auth.ok)return {ok:false,reason:auth.reason};
      if(!formalTopic(t))return {ok:false,reason:"非正式收件议题"};
      return chain.retrospect(t,r);
    },

    snapshot(){
      return {
        chain:chain.snapshot(),
        receipts:[...receipts.entries()].map(([orderId,r])=>({orderId,...r})),
        provenance:[...provenance.entries()].map(([decisionId,p])=>({decisionId,...p})),
      };
    },
    _chain:chain,
  };
}

export function createEightSeatLoop(deps:LoopDeps){
  const chain=firstRound({
    feishu:deps.feishu,members:deps.roster.members,store:deps.store,now:deps.now(),
    projectId:deps.projectId,hostApprovals:deps.hostApprovals,approvalClock:deps.now,
  });
  return buildLoop(chain,deps,new Map(),new Map());
}

// 恢复：中断态转结果未知，无自动重派；实收与正式收件索引随快照还原，重放仍拒。
export function restoreEightSeatLoop(snap:ReturnType<ReturnType<typeof createEightSeatLoop>["snapshot"]>,deps:LoopDeps){
  const chain=restoreFirstRound(snap.chain,{
    feishu:deps.feishu,members:deps.roster.members,store:deps.store,now:deps.now(),
    projectId:deps.projectId,hostApprovals:deps.hostApprovals,approvalClock:deps.now,
  });
  const provenance=new Map(snap.provenance.map(p=>[p.decisionId,{mintedBy:p.mintedBy,mintedAt:p.mintedAt,source:p.source}]));
  const receipts=new Map(snap.receipts.map(r=>[r.orderId,{receiver:r.receiver,receiverIdentity:r.receiverIdentity,at:r.at,note:r.note}]));
  return {...buildLoop(chain,deps,provenance,receipts),redispatchCount:chain.redispatchCount};
}
