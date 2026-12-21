// 蜂巢动作→桥事件接线层：hive 核心动作自动产出决策事件进桥，
// 由桥统一幂等/滞留/补写到飞书。广播不产事件；at 单调递增保证顺序可重建。

export interface WiredDeps{
  hive:{
    hivePost(room:unknown,msg:{author:string;text:string;kind:string}):{wake:string[];dispatched:{id:string;assignee:string|null}[]};
    hiveDeliver(task:{id:string},memberId:string,deliverable:string):{ok:boolean;reason?:string};
    hiveWithdraw(task:{id:string},by:string):void;
    hiveAsk(parent:{id:string},asker:string,target:string,question:string):{id:string};
    hiveAnswer(q:{id:string},memberId:string,answer:string):{ok:boolean;reason?:string};
  };
  room:{tasks:{id:string;state?:string;assignee?:string|null}[];members:{id:string;seat?:string}[];[k:string]:unknown};
  bridge:{emit(e:{decisionId:string;kind:string;payload:Record<string,unknown>;at:number}):Promise<unknown>};
  decisionId:string;
}
export function wireHive(deps:WiredDeps){
  let clock=0;
  const tick=()=>++clock;
  const reviewedSet=new Set<string>();
  const questions=new Map<string,{target:string}>();
  const reproposeCount=new Map<string,number>(); // 复盘循环计数（按任务链）
  const REPROPOSE_CAP=2; // 达上限锁死须主理人解锁——对齐dsh-Go改派上限防空转
  const taskById=(id:string)=>(deps.room.tasks as {id:string}[]).find(t=>t.id===id);
  return {
    async post(msg:{author:string;text:string;kind:string}){
      const r=deps.hive.hivePost(deps.room,msg);
      for(const t of r.dispatched){
        await deps.bridge.emit({decisionId:deps.decisionId,kind:"dispatch",
          payload:{taskId:t.id,assignee:t.assignee,by:msg.author},at:tick()});
      }
      return r;
    },
    async deliver(taskId:string,memberId:string,deliverable:string){
      const task=taskById(taskId);
      if(!task)return {ok:false,reason:"任务不存在"};
      const r=deps.hive.hiveDeliver(task as {id:string},memberId,deliverable);
      if(r.ok){
        await deps.bridge.emit({decisionId:deps.decisionId,kind:"delivery",
          payload:{taskId,assignee:memberId},at:tick()});
      }
      return r;
    },
    async withdraw(taskId:string,by:string){
      const task=taskById(taskId);
      if(!task)return;
      deps.hive.hiveWithdraw(task as {id:string},by);
      await deps.bridge.emit({decisionId:deps.decisionId,kind:"decision",
        payload:{sub:"withdraw",taskId,by},at:tick()});
    },
    // 复核：仅限已交付任务；复核人不得为执行人（独立主审硬约束）。
    async review(taskId:string,reviewer:string,verdict:"pass"|"fail",note:string){
      const task=taskById(taskId) as {id:string;state?:string;assignee?:string|null}|undefined;
      if(!task)return {ok:false,reason:"任务不存在"};
      if(task.state!=="done")return {ok:false,reason:"任务未交付，不得复核"};
      if(reviewer===task.assignee)return {ok:false,reason:"执行人不得自审"};
      reviewedSet.add(taskId);
      await deps.bridge.emit({decisionId:deps.decisionId,kind:"review",
        payload:{taskId,reviewer,verdict,note:note.slice(0,120)},at:tick()});
      return {ok:true,verdict};
    },
    // 复盘再提案：仅限已有复核结论的任务，挂原任务链形成下一轮循环入口。
    async repropose(taskId:string,proposer:string,proposal:string){
      const task=taskById(taskId);
      if(!task)return {ok:false,reason:"任务不存在"};
      if(!reviewedSet.has(taskId))return {ok:false,reason:"未复核不得再提案"};
      const count=reproposeCount.get(taskId)??0;
      if(count>=REPROPOSE_CAP)return {ok:false,reason:`复盘已达上限${REPROPOSE_CAP}次，须主理人解锁防无限空转`};
      reproposeCount.set(taskId,count+1);
      await deps.bridge.emit({decisionId:deps.decisionId,kind:"reproposal",
        payload:{originTaskId:taskId,proposer,proposal:proposal.slice(0,200),round:count+1},at:tick()});
      return {ok:true};
    },
    // 主理人（01总控席）专属解锁：非主理人解锁无效。
    async unlockRepropose(taskId:string,by:string){
      const boss=deps.room.members.find(m=>(m as {seat?:string}).seat==="01");
      if(!boss||(by as string)!==(boss as {id:string}).id)return {ok:false,reason:"仅主理人可解锁复盘上限"};
      reproposeCount.delete(taskId);
      return {ok:true};
    },
    // 互问：目标须为蜂巢成员；答复仅被问者可发，空答复拒发事件。
    async ask(parentTaskId:string,asker:string,target:string,question:string){
      const parent=taskById(parentTaskId);
      if(!parent)return {ok:false,reason:"父任务不存在"};
      if(!deps.room.members.some(m=>m.id===target))return {ok:false,reason:"被问者非蜂巢成员"};
      if(!question.trim())return {ok:false,reason:"问题为空"};
      const q=deps.hive.hiveAsk(parent as {id:string},asker,target,question);
      questions.set(q.id,{target});
      await deps.bridge.emit({decisionId:deps.decisionId,kind:"ask",
        payload:{questionId:q.id,parentTaskId,asker,target,question:question.slice(0,200)},at:tick()});
      return {ok:true,questionId:q.id};
    },
    async answer(questionId:string,memberId:string,answer:string){
      const q=questions.get(questionId);
      if(!q)return {ok:false,reason:"问题不存在"};
      if(memberId!==q.target)return {ok:false,reason:"非被问者不得代答"};
      if(!answer.trim())return {ok:false,reason:"答复为空"};
      await deps.bridge.emit({decisionId:deps.decisionId,kind:"answer",
        payload:{questionId,answerer:memberId,answer:answer.slice(0,200)},at:tick()});
      return {ok:true};
    },
  };
}
