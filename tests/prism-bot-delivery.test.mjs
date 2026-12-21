import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// H2 投递状态机与工单持久化：BotArk MIT 固定版本语义改造复用
const result=await build({stdin:{contents:'export * from "./src/prism-bot-delivery";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

test("先写工单再发：工单号在发送前存在，重试沿用原号另记尝试号",()=>{
  const o=p.createWorkOrder({seat:"Grok",scope:"公开反例",store:"测试店",marker:"MK-001"});
  assert.ok(o.id,"发送前工单号已存在");
  assert.equal(o.state,"pending");
  const a1=p.beginAttempt(o);
  assert.equal(a1.attempt,1);
  assert.equal(o.state,"submitted");
  const a2=p.beginAttempt(o);
  assert.equal(a2.attempt,2,"重试沿用原工单号，尝试号递增");
  assert.equal(a2.orderId,o.id);
});
test("已受理永不标失败：受理后中断只标 no-reply，防止重试双发",()=>{
  const o=p.createWorkOrder({seat:"Grok",scope:"x",store:"测试店",marker:"MK-002"});
  p.beginAttempt(o);
  p.markAccepted(o);
  const r=p.deliveryAfterError(o,{kind:"timeout"});
  assert.equal(r.delivery,"no-reply");
  assert.equal(r.retrySafe,false,"受理后不得盲重发");
  assert.match(r.hint,/先确认|查原任务/);
});
test("受理前超时与受理后中断分开：前者可核查后重发，后者只读核查",()=>{
  const o1=p.createWorkOrder({seat:"Grok",scope:"x",store:"测试店",marker:"MK-003"});
  p.beginAttempt(o1);
  const early=p.deliveryAfterError(o1,{kind:"timeout"});
  assert.equal(early.delivery,"failed","受理前超时标失败");
  assert.equal(early.retrySafe,true,"确认未送达后可重发");
  assert.match(early.hint,/先确认对方是否收到/);
  const o2=p.createWorkOrder({seat:"Grok",scope:"x",store:"测试店",marker:"MK-004"});
  p.beginAttempt(o2);p.markAccepted(o2);
  const late=p.deliveryAfterError(o2,{kind:"interrupted"});
  assert.equal(late.delivery,"no-reply");
  assert.equal(late.retrySafe,false);
});
test("受理但未开工与执行中分开：仅凭工具确认才能推进阶段",()=>{
  const o=p.createWorkOrder({seat:"Grok",scope:"x",store:"测试店",marker:"MK-005"});
  p.beginAttempt(o);p.markAccepted(o);
  assert.equal(p.displayStage(o),"已受理");
  assert.notEqual(p.displayStage(o),"执行中","受理≠开工");
  p.markSeatConfirmed(o);
  assert.equal(p.displayStage(o),"目标席位确认");
  p.markExecuting(o);
  assert.equal(p.displayStage(o),"执行中");
});
test("唯一标记回传匹配：错工单、错席位、重复回执分别处理，不重复计数",()=>{
  const o=p.createWorkOrder({seat:"Grok",scope:"x",store:"测试店",marker:"MK-006"});
  p.beginAttempt(o);p.markAccepted(o);p.markSeatConfirmed(o);p.markExecuting(o);
  const good={marker:"MK-006",seat:"Grok",text:"反例三条（虚构）",attachmentRef:"att-local-1"};
  const first=p.matchReceipt(o,good);
  assert.equal(first.status,"accepted");
  assert.equal(p.displayStage(o),"成果已回传");
  const dup=p.matchReceipt(o,good);
  assert.equal(dup.status,"duplicate","重复回执不重复计数");
  const wrongSeat=p.matchReceipt(o,{...good,marker:"MK-006-X",seat:"Dot"});
  assert.equal(wrongSeat.status,"rejected");
  const other=p.createWorkOrder({seat:"Dot",scope:"y",store:"测试店",marker:"MK-007"});
  const cross=p.matchReceipt(other,good);
  assert.equal(cross.status,"rejected","跨工单回执拒绝");
});
test("附件丢失：附件字节未持久化的回执标缺口，不冒充入库",()=>{
  const o=p.createWorkOrder({seat:"Grok",scope:"x",store:"测试店",marker:"MK-008"});
  p.beginAttempt(o);p.markAccepted(o);p.markSeatConfirmed(o);p.markExecuting(o);
  const r=p.matchReceipt(o,{marker:"MK-008",seat:"Grok",text:"成果",attachmentRef:"att-lost",attachmentPersisted:false});
  assert.equal(r.status,"accepted");
  assert.equal(r.attachmentGap,true,"附件缺口单列");
  assert.notEqual(p.displayStage(o),"飞书读回成功");
});
test("重启恢复：in-flight 不重复发送，未持久化附件标记丢失",()=>{
  const o=p.createWorkOrder({seat:"Grok",scope:"x",store:"测试店",marker:"MK-009"});
  p.beginAttempt(o);
  const inflight=p.createInFlightSet();
  assert.equal(inflight.enter(o.id),true);
  assert.equal(inflight.enter(o.id),false,"双击重试不双发");
  const restored=p.restoreDelivery({orders:[{...o,state:"submitted",attachmentRef:"att-out-1"}],attachmentsPersisted:false});
  assert.equal(restored.orders[0].state,"unknown","重启后已提交未确认转结果未知");
  assert.equal(restored.orders[0].attachmentsLost,true);
  assert.equal(restored.autoResend.length,0,"恢复不自动重发");
});
test("停滞分档：idle 与 busy 不同阈值，只标停滞不误判失败",()=>{
  assert.equal(p.isReplyStalled(1000,1000+180001,false),true,"idle 3 分钟停滞");
  assert.equal(p.isReplyStalled(1000,1000+180001,true),false,"busy 3 分钟不停滞");
  assert.equal(p.isReplyStalled(1000,1000+900001,true),true,"busy 15 分钟停滞");
});
