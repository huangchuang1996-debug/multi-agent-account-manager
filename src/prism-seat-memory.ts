// 席位独立岗位记忆：按席位分区、时间序演进、回忆窗口与决策过滤、
// 容量淘汰最旧、撤权冻结拒写（离席不留后门——对齐十渠道撤权语义）。

export type SeatEntry={seat:string;kind:string;text:string;at:number;decisionId:string};
export function createSeatMemory(opts?:{perSeatCap?:number}){
  const cap=opts?.perSeatCap??200;
  const bySeat=new Map<string,SeatEntry[]>();
  const frozen=new Map<string,string>();
  return {
    append(e:SeatEntry){
      if(frozen.has(e.seat))return {ok:false,reason:`席位已冻结(${frozen.get(e.seat)})`};
      const arr=bySeat.get(e.seat)??[];
      arr.push({...e});
      while(arr.length>cap)arr.shift(); // 淘汰最旧
      bySeat.set(e.seat,arr);
      return {ok:true};
    },
    recall(q:{seat:string;limit?:number;decisionId?:string}):SeatEntry[]{
      let arr=[...(bySeat.get(q.seat)??[])];
      if(q.decisionId)arr=arr.filter(e=>e.decisionId===q.decisionId);
      if(q.limit&&arr.length>q.limit)arr=arr.slice(arr.length-q.limit);
      return arr;
    },
    freeze(seat:string,reason:string){ frozen.set(seat,reason); },
    unfrozen(seat:string){ return !frozen.has(seat); },
  };
}

// 事件流自动归档：蜂巢事件按角色归入对应席位记忆。
// delivery→执行人；answer→答复者（原文入记忆）；review→复核人；ask→提问双方各记一笔。
// 撤权冻结席位由 append 拒写天然保护。decision/withdraw/reproposal 归主理人侧不入席位。
export function autoFeed(mem:ReturnType<typeof createSeatMemory>,e:{
  decisionId:string;kind:string;payload:Record<string,unknown>;at:number;
}):void{
  const p=e.payload;
  const feed=(seat:string,kind:string,text:string)=>{
    if(seat)mem.append({seat,kind,text:text.slice(0,300),at:e.at,decisionId:e.decisionId});
  };
  if(e.kind==="delivery")feed(String(p.assignee??""),"delivery",`交付任务 ${p.taskId??""}`);
  else if(e.kind==="answer")feed(String(p.answerer??""),"answer",String(p.answer??""));
  else if(e.kind==="review")feed(String(p.reviewer??""),"review",`${p.verdict??""}: ${p.note??""}`);
  else if(e.kind==="ask"){
    feed(String(p.asker??""),"ask",`问${p.target??""}: ${p.question??""}`);
  }
}
