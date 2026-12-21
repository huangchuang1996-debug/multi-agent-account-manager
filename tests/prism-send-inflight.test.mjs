import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-send-inflight";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

test("inFlight去重：同消息发送中第二次enter拒绝，leave后允许",()=>{
  const f=p.createInFlightSet();
  assert.equal(f.enter("m1"),true,"首次占位");
  assert.equal(f.enter("m1"),false,"发送中拒绝并发——防双击双发");
  assert.equal(f.enter("m2"),true,"不同消息互不影响");
  f.leave("m1");
  assert.equal(f.enter("m1"),true,"完成后释放");
});

test("超时占槽：UI超时后原发送仍占槽直至传输落定，迟到结果回调修正状态",async()=>{
  const attempts=p.createDeliveryAttempts();
  const a1=attempts.begin("k1");
  assert.ok(a1,"首次开槽");
  assert.equal(attempts.begin("k1"),undefined,"占用中不开第二槽");
  assert.equal(attempts.isCurrent("k1",a1),true);
  // 模拟超时后迟来完成
  attempts.finish("k1",a1);
  assert.equal(attempts.begin("k1")!==undefined,true,"落定后释放可重试");
});

test("finish串扰防护：旧槽token不得清掉新槽（超时重试交错场景）",()=>{
  const attempts=p.createDeliveryAttempts();
  const a1=attempts.begin("k1");
  attempts.finish("k1",a1);
  const a2=attempts.begin("k1"); // 重试新槽
  attempts.finish("k1",a1); // 旧token迟到finish
  assert.equal(attempts.isCurrent("k1",a2),true,"新槽不被旧token误清");
});

test("withTimeout迟到修正：超时reject但迟到结果经onLate回调，调用方修正已展示状态",async()=>{
  let lateOutcome=null;
  const slow=new Promise(r=>setTimeout(()=>r("迟到的送达确认"),50));
  await assert.rejects(
    p.withTimeout(slow,10,o=>{lateOutcome=o;}),
    /超时|timeout/i,"超时即reject"
  );
  await new Promise(r=>setTimeout(r,80));
  assert.deepEqual(lateOutcome,{ok:true,value:"迟到的送达确认"},"迟到结果仍回调——修正而非重发");
});

test("withTimeout正常路径：时限内resolve不触发onLate",async()=>{
  let lateCalled=false;
  const fast=new Promise(r=>setTimeout(()=>r("快"),5));
  const v=await p.withTimeout(fast,100,()=>{lateCalled=true;});
  assert.equal(v,"快");
  assert.equal(lateCalled,false,"时限内无迟到回调");
});
