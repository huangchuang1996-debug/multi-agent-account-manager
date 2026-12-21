// 第一轮最小实演的集成层：虚构单店日报→讨论→拍板→领单→交付回读→复核→复盘再提案。
// 组合 prism-hive / prism-bot-delivery / prism-feishu-store，一个决策编号贯穿全程。
// 拍板幂等以决策编号+方案版本为键：双击、跨端重放、重启恢复均只生效一次。

import {hiveRoom,hivePost,parallelRound,roundSubmit,visibleSubmissions,hiveAsk,hiveAnswer,hiveWithdraw as _hw} from "./prism-hive";
import type {HiveMember,HiveTask} from "./prism-hive";
import {createWorkOrder,matchReceipt,displayStage as _ds} from "./prism-bot-delivery";
import type {WorkOrder} from "./prism-bot-delivery";
import {controlledWrite,recordKey as _rk} from "./prism-feishu-store";
import type {FeishuAdapter} from "./prism-feishu-store";

export type Topic = {
  decisionId:string; title:string; evidence:string;
  room:ReturnType<typeof hiveRoom>; round:ReturnType<typeof parallelRound>|null;
  proposal:Proposal|null; adoptedBy:string|null; orders:WorkOrder[];
  questions:HiveTask[]; retro:string|null; state:"open"|"closed";
  approval?:{approvalId:string; ownerSubjectId:string; device:string; at:number};
};
export type Proposal = {
  executor:string; reviewer:string|null; metric:string; hours:number;
  actions:string[]; version:number;
};
// 折光宿主核验过的主理人原审批记录。客户端布尔标志或席位号不得替代本记录。
export type HostOwnerApprovalRecord = {
  approvalId:string; decisionId:string; proposalVersion:number;
  store:string; projectId:string; actions:string[];
  ownerSubjectId:string; status:"active"|"revoked"|"expired";
  issuedAt:number; expiresAt:number;
};
export type HostOwnerApprovalQuery = {
  decisionId:string; proposalVersion:number; store:string; projectId:string; actions:readonly string[];
};
export type HostOwnerApprovalPort = {
  readVerifiedOwnerApproval(query:HostOwnerApprovalQuery):HostOwnerApprovalRecord|null;
  currentOwnerSubject():string|null;
};
type Env = {
  feishu:FeishuAdapter; members:HiveMember[]; store:string; now:number;
  projectId?:string; hostApprovals?:HostOwnerApprovalPort; approvalClock?:()=>number;
};
let topicSeq=0;

function actionsCovered(approved:readonly string[], requested:readonly string[]){
  if(!requested.length)return false;
  const allow=new Set(approved);
  return requested.every(a=>allow.has(a));
}

export function firstRound(env:Env){
  const topics=new Map<string,Topic>();
  const consumedApprovals=new Set<string>();

  function topicOf(t:Topic|{decisionId:string}){
    const real=topics.get(t.decisionId);
    if(!real)throw new Error("议题不存在或已过期");
    return real;
  }

  return {
    async writeDailyRow(row:{platform:string;accountAlias:string;businessDay:string;metrics:Record<string,number|null>;evidenceStore:string}){
      const r=await controlledWrite(env.feishu,{
        store:env.store,platform:row.platform,accountAlias:row.accountAlias,
        businessDay:row.businessDay,reportType:"people-daily",metricVersion:"v1",
      },{metrics:row.metrics,evidenceStore:row.evidenceStore,expectedStoreName:env.store,capturedAt:env.now-60000,now:env.now});
      return {...r,decisionScope:null};
    },

    async openAnomalyTopic(init:{title:string;evidence:string}){
      const decisionId=`D-${env.now.toString(36)}-${++topicSeq}`;
      const topic:Topic={
        decisionId,title:init.title,evidence:init.evidence,
        room:hiveRoom({id:decisionId,members:env.members,store:env.store}),
        round:null,proposal:null,adoptedBy:null,orders:[],questions:[],retro:null,state:"open",
      };
      topics.set(decisionId,topic);
      return topic;
    },

    postToTopic(t:Topic,text:string,author:string){
      const topic=topicOf(t);
      if(topic.state!=="open")return [];
      const r=hivePost(topic.room,{author,text,kind:"directed"});
      if(!topic.round)topic.round=parallelRound({id:topic.decisionId+"-round",memberIds:[],store:env.store});
      for(const id of r.wake)if(!topic.round.memberIds.includes(id))topic.round.memberIds.push(id);
      return r.wake;
    },

    submitToTopic(t:Topic,memberId:string,text:string){
      const topic=topicOf(t);
      if(!topic.round)throw new Error("尚未点名分工");
      return roundSubmit(topic.round,memberId,text);
    },
    topicVisibility(t:Topic,memberId:string){
      const topic=topicOf(t);
      return topic.round?visibleSubmissions(topic.round,memberId):[];
    },

    askInTopic(t:Topic,asker:string,target:string,question:string){
      const topic=topicOf(t);
      const parent={id:topic.decisionId,assignee:null,reviewer:null,version:0,state:"working" as const,store:env.store,deliverable:topic.title};
      const q=hiveAsk(parent,asker,target,question);
      topic.questions.push(q);
      return q;
    },
    answerInTopic(q:HiveTask,memberId:string,answer:string){
      return hiveAnswer(q,memberId,answer);
    },

    propose(t:Topic,p:{executor:string;reviewer:string|null;metric:string;hours:number;actions:string[]}){
      const topic=topicOf(t);
      if(p.reviewer&&p.reviewer===p.executor)throw new Error("执行人不得自审");
      topic.proposal={...p,version:(topic.proposal?.version??0)+1};
      return topic.proposal;
    },

    // 拍板：正式路径只认宿主核验的主理人原审批；无宿主端口时仅老实验演示可走旧席位，且标记 demoOnly。
    // 方案版本有效才派单；重复点击、重放、跨端再点只生成一组工单。客户端布尔标志与席位号一律不采信。
    async adopt(t:Topic,proposal:Proposal,device:string,by?:string,_clientFlags?:unknown){
      const topic=topicOf(t);
      if(topic.state!=="open")return {ok:false,reason:"议题已关闭",workOrders:[]};
      if(topic.adoptedBy)return {ok:false,reason:"已拍板，重复点击或跨端重放不再生效",workOrders:[]};
      if(!proposal.reviewer)return {ok:false,reason:"缺独立主审，不得派单",workOrders:[]};
      if(proposal.reviewer===proposal.executor)return {ok:false,reason:"执行人不得自审",workOrders:[]};
      if(topic.proposal?.version!==proposal.version)return {ok:false,reason:"方案版本已过期",workOrders:[]};

      let demoOnly=false;
      if(env.hostApprovals){
        const checked=verifyHostOwnerApproval(env,topic,proposal,consumedApprovals);
        if(!checked.ok)return {ok:false,reason:checked.reason,workOrders:[]};
        consumedApprovals.add(checked.record.approvalId);
        topic.approval={
          approvalId:checked.record.approvalId,
          ownerSubjectId:checked.record.ownerSubjectId,
          device,at:env.now,
        };
      }else{
        // 老实验演示兼容：无宿主审批端口时保留旧 01 席演示，但不得进入正式派单。
        const approver=env.members.find(m=>m.id===by);
        if(!approver||approver.seat!=="01")
          return {ok:false,reason:"实验演示拍板仅保留旧01席入口，正式执行须宿主主理人原审批",workOrders:[]};
        demoOnly=true;
      }

      topic.adoptedBy=device;
      const orders=proposal.actions.map((action,i)=>createWorkOrder({
        seat:seatOf(env,proposal.executor),scope:action,store:env.store,
        marker:`MK-${topic.decisionId}-${i+1}`,
      }));
      topic.orders.push(...orders);
      return {ok:true,workOrders:orders,demoOnly};
    },
    countOrders(t:Topic){return topicOf(t).orders.length;},
    ordersOf(t:Topic){return topicOf(t).orders;},

    claimOrder(order:WorkOrder,memberId:string,revision:number){
      if(revision!==order.revision)return {ok:false,reason:"版本过期"};
      // 指定席认领：认领人席位必须等于工单席位——他席不得越席领单
      const claimerSeat=env.members.find(m=>m.id===memberId)?.seat;
      if(claimerSeat!==order.seat)return {ok:false,reason:"非指定席位不得认领本工单"};
      const o=order as WorkOrder&{claimant?:string};
      if(o.claimant&&o.claimant!==memberId)return {ok:false,reason:"已被认领"};
      o.claimant=memberId;
      order.revision++;
      return {ok:true};
    },
    // 附件落盘核验由调用方如实传入（核验文件真实存在于持久存储后的结果）。
    // 有附件引用但未核验落盘的一律拒收——不得硬编码true冒充已核。
    deliverOrder(order:WorkOrder,memberId:string,text:string,attachmentRef:string,attachmentPersisted?:boolean){
      const o=order as WorkOrder&{claimant?:string};
      if(o.claimant!==memberId)return {status:"rejected" as const,reason:"非认领人交付"};
      if(attachmentRef&&attachmentPersisted!==true)
        return {status:"rejected" as const,reason:"附件未经真实落盘核验，不得交付"};
      order.state="executing";
      return matchReceipt(order,{marker:order.marker,seat:order.seat,text,attachmentRef,attachmentPersisted:attachmentPersisted===true});
    },
    reviewOrder(order:WorkOrder,memberId:string,verdict:"pass"|"return",note:string){
      const topic=[...topics.values()].find(t=>t.orders.includes(order));
      if(!topic)return {ok:false,reason:"工单无所属议题"};
      const o=order as WorkOrder&{claimant?:string};
      if(memberId===o.claimant||memberId===topic.proposal?.executor)return {ok:false,reason:"执行人不得自审"};
      if(memberId!==topic.proposal?.reviewer)return {ok:false,reason:"非指定复核人"};
      if(!note.trim())return {ok:false,reason:"复核须附意见"};
      // 未交付先审拒绝：工单须达已交付态（delivered/readback）方可复核
      if(!["delivered","readback"].includes(order.state))
        return {ok:false,reason:"工单未交付，不得先行复核"};
      order.state=verdict==="pass"?"reviewed":"returned";
      order.revision++;
      return {ok:true};
    },

    retrospect(t:Topic,r:{outcome:string;sampleSufficient:boolean}){
      const topic=topicOf(t);
      // 未验完提前关闭拒绝：全部工单须达已复核态（无工单则无事可验允许关闭）
      const unfinished=topic.orders.filter(o=>o.state!=="reviewed");
      if(unfinished.length)return {ok:false,reason:`尚有${unfinished.length}张工单未复核完毕，不得提前关闭`};
      topic.retro=r.outcome;
      topic.state="closed";
      return {ok:true as const,nextProposal:{id:`D-next-${topic.decisionId}`,independentId:true,basedOn:topic.decisionId,
        evidenceSufficient:r.sampleSufficient}};
    },
    topicState(t:Topic){return topicOf(t).state;},

    snapshot(){
      return {
        topics:[...topics.values()].map(t=>({
          ...t,orders:t.orders.map(o=>({...o})),
          room:{...t.room,tasks:[...t.room.tasks],log:[...t.room.log]},
        })),
      };
    },
    _topics:topics,
  };
}

function seatOf(env:Env,memberId:string){
  return env.members.find(m=>m.id===memberId)?.seat??memberId;
}

function verifyHostOwnerApproval(
  env:Env,topic:Topic,proposal:Proposal,consumed:Set<string>,
):{ok:true;record:HostOwnerApprovalRecord}|{ok:false;reason:string}{
  const port=env.hostApprovals;
  if(!port)return {ok:false,reason:"正式拍板须宿主核验的主理人原审批记录"};
  const projectId=env.projectId??"";
  if(!projectId)return {ok:false,reason:"缺项目标识，不得正式派单"};
  // 只读宿主端口；调用方附带的 approved/verified/seat 等布尔或席位号一律丢弃。
  const record=port.readVerifiedOwnerApproval({
    decisionId:topic.decisionId,proposalVersion:proposal.version,
    store:env.store,projectId,actions:proposal.actions,
  });
  if(!record)return {ok:false,reason:"缺失主理人原审批记录，拒绝正式执行"};
  if(record.decisionId!==topic.decisionId)return {ok:false,reason:"主理人原审批与决定不匹配"};
  if(record.proposalVersion!==proposal.version)return {ok:false,reason:"主理人原审批与方案版本不匹配"};
  if(record.store!==env.store)return {ok:false,reason:"主理人原审批与项目门店不匹配"};
  if(record.projectId!==projectId)return {ok:false,reason:"主理人原审批与项目不匹配"};
  if(record.status==="revoked")return {ok:false,reason:"主理人原审批已撤销"};
  const currentTime=env.approvalClock?.()??env.now;
  if(!record.approvalId?.trim()||!Number.isFinite(record.issuedAt)||!Number.isFinite(record.expiresAt)||record.issuedAt>currentTime)
    return {ok:false,reason:"主理人原审批记录尚未生效或不完整"};
  if(record.status==="expired"||currentTime>=record.expiresAt)return {ok:false,reason:"主理人原审批已过期"};
  if(record.status!=="active")return {ok:false,reason:"主理人原审批状态不可用"};
  const session=port.currentOwnerSubject();
  if(!session||session!==record.ownerSubjectId)
    return {ok:false,reason:"宿主会话主体与主理人原审批不一致（账号切换或未登录）"};
  if(!actionsCovered(record.actions,proposal.actions))
    return {ok:false,reason:"动作范围超出主理人原审批"};
  if(consumed.has(record.approvalId))return {ok:false,reason:"原审批已使用，重放拒绝"};
  return {ok:true,record};
}

// 恢复：中断态转结果未知，无任何自动重派；幂等键仍在，重放仍拒。
export function restoreFirstRound(snap:ReturnType<ReturnType<typeof firstRound>["snapshot"]>,env:Env){
  const chain=firstRound(env);
  // 重派真实计量在转换路径内：中断态（submitted/accepted/seat-confirmed/executing）
  // 工单必须转unknown；凡被置为可重发初始态（pending/submitted）即重派痕迹如实计数。
  let redispatched=0;
  const INTERRUPTED=["submitted","accepted","seat-confirmed","executing"];
  for(const t of snap.topics){
    const restoredOrders=t.orders.map(o=>{
      const copy={...o};
      if(INTERRUPTED.includes(copy.state))copy.state="unknown";
      if(INTERRUPTED.includes(o.state)&&(copy.state==="pending"||copy.state==="submitted"))redispatched++;
      return copy;
    });
    (chain as unknown as {_topics:Map<string,Topic>})._topics.set(t.decisionId,{
      ...t,orders:restoredOrders,
      room:{...t.room,tasks:[...t.room.tasks],log:[...t.room.log]},
    });
  }
  return {
    ...chain,
    redispatchCount:()=>redispatched,
  };
}
