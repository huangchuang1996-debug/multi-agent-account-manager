// Bot 投递状态机与工单持久化（Grok/02/05/Dot 通用）。
// 状态语义改造复用 BotArk（MIT，固定提交 d45490e）delivery.ts 与
// replyWatchdog.ts：已受理永不标 failed、超时不等于未送达、占槽防双发、
// 迟到结果修正而非重发。Copyright (c) BotArk authors, MIT License——
// 本文件为语义重写实现，未复制上游源码。
//
// 阶段：待派 → 已提交 → 已受理 → 目标席位确认 → 执行中 → 成果已回传
// → 飞书读回成功 → 03 验收。异常：待登录/待人工/结果未知/退回补做/已撤销。

export type OrderState =
  |"pending"|"submitted"|"accepted"|"seat-confirmed"|"executing"
  |"delivered"|"readback"|"reviewed"|"unknown"
  |"needs-login"|"needs-human"|"returned"|"revoked";
export type WorkOrder = {
  id:string; seat:string; scope:string; store:string; marker:string;
  state:OrderState; attempts:number; revision:number;
  receiptText?:string; attachmentRef?:string; attachmentGap?:boolean;
  attachmentsLost?:boolean; duplicateReceipts?:number;
};
let orderSeq=0;
export function createWorkOrder(init:{seat:string;scope:string;store:string;marker:string}):WorkOrder{
  if(!/^[\w][\w-]{1,31}$/.test(init.marker))throw new Error("唯一标记须为 2-32 位编号");
  return {...init,id:`wo-${Date.now().toString(36)}-${++orderSeq}`,state:"pending",attempts:0,revision:0};
}
// 先写工单再发：beginAttempt 只可在工单持久存在后调用；重试沿用原工单号。
export function beginAttempt(order:WorkOrder){
  if(order.state==="revoked")throw new Error("工单已撤销");
  if(!["pending","submitted","accepted","unknown"].includes(order.state))
    throw new Error("当前阶段不得重新发起发送");
  order.attempts++;
  order.state="submitted";
  order.revision++;
  return {orderId:order.id,attempt:order.attempts};
}
export function markAccepted(order:WorkOrder){if(order.state==="submitted"){order.state="accepted";order.revision++;}}
export function markSeatConfirmed(order:WorkOrder){if(order.state==="accepted"){order.state="seat-confirmed";order.revision++;}}
export function markExecuting(order:WorkOrder){if(order.state==="seat-confirmed"){order.state="executing";order.revision++;}}

// BotArk 核心规则：平台一旦受理，重试就是双发——只能标 no-reply 并先核查。
export function deliveryAfterError(order:WorkOrder,_err:{kind:"timeout"|"interrupted"|"no-reply"|"other";detail?:string}){
  const accepted=["accepted","seat-confirmed","executing","delivered"].includes(order.state);
  if(!accepted){
    order.state="unknown";
    order.revision++;
    return {delivery:"failed" as const,retrySafe:true,
      hint:"发送超时，可能已经送达；重试前先确认对方是否收到"};
  }
  order.state="unknown";
  order.revision++;
  return {delivery:"no-reply" as const,retrySafe:false,
    hint:"已受理后中断；先查原任务确认对方是否已回复，禁止盲重发"};
}

export function displayStage(order:WorkOrder):string{
  const map:Record<OrderState,string>={
    "pending":"待派","submitted":"已提交","accepted":"已受理",
    "seat-confirmed":"目标席位确认","executing":"执行中",
    "delivered":"成果已回传","readback":"飞书读回成功","reviewed":"03 验收",
    "unknown":"结果未知","needs-login":"待登录","needs-human":"待人工",
    "returned":"退回补做","revoked":"已撤销",
  };
  return map[order.state];
}

export type BotReceipt={
  marker:string; seat:string; text:string;
  attachmentRef?:string; attachmentPersisted?:boolean;
};
export function matchReceipt(order:WorkOrder,receipt:BotReceipt){
  if(receipt.marker!==order.marker)return {status:"rejected" as const,reason:"唯一标记不符"};
  if(receipt.seat!==order.seat)return {status:"rejected" as const,reason:"席位不符"};
  if(order.state==="delivered"||order.state==="readback"||order.state==="reviewed"){
    order.duplicateReceipts=(order.duplicateReceipts??0)+1;
    return {status:"duplicate" as const};
  }
  if(!["accepted","seat-confirmed","executing","unknown"].includes(order.state))
    return {status:"rejected" as const,reason:"工单不在可收回执阶段"};
  const attachmentGap=!!receipt.attachmentRef&&receipt.attachmentPersisted===false;
  order.receiptText=receipt.text;
  order.attachmentRef=receipt.attachmentRef;
  order.attachmentGap=attachmentGap;
  order.state="delivered";
  order.revision++;
  return {status:"accepted" as const,attachmentGap};
}

// BotArk createInFlightSet 语义：同一消息同一时刻只许一个在途发送。
export function createInFlightSet(){
  const ids=new Set<string>();
  return {
    enter(id:string){if(ids.has(id))return false;ids.add(id);return true;},
    leave(id:string){ids.delete(id);},
  };
}

// 重启恢复：已提交未确认的转「结果未知」，绝不自动重发；附件字节未持久化标丢失。
export function restoreDelivery(persisted:{orders:WorkOrder[];attachmentsPersisted:boolean}){
  const orders=persisted.orders.map(o=>{
    const copy={...o};
    if(["submitted","accepted","seat-confirmed","executing"].includes(copy.state))copy.state="unknown";
    if(!persisted.attachmentsPersisted&&copy.attachmentRef)copy.attachmentsLost=true;
    copy.revision++;
    return copy;
  });
  return {orders,autoResend:[] as string[]};
}

// BotArk replyWatchdog 分档语义：idle 三分钟、busy 十五分钟。
export const REPLY_IDLE_LIMIT_MS=3*60_000;
export const REPLY_BUSY_LIMIT_MS=15*60_000;
export function isReplyStalled(lastEventAt:number,now:number,busy:boolean){
  return now-lastEventAt>=(busy?REPLY_BUSY_LIMIT_MS:REPLY_IDLE_LIMIT_MS);
}
