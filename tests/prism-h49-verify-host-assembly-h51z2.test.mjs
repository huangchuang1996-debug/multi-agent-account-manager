import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H51Z2 装配回归：G 评价=批次核对+终态适配只读转写（未证降级、恒不发送）；
// H 接管=完整三源实证端口优先、快照通道兜底；缺源诚实阻断。
const result=await build({stdin:{contents:'export {createH49ProductionVerifyPorts} from "./src/prism-h49-verify-host";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const DAY="2026-12-19";
function displayedLedger(){
  // 合成旧 Windows 台账行（真实 snake 平铺键名 + 嵌套形态各一）：
  // 一条已展示、一条 submission_unknown
  return {windowsLedger:[
    {platform:"douyin",store_id:"suhanghui",review_id:"rv-1",original_version:"v1",state:"displayed",updated_at:"2026-12-19T14:30:00Z",evidence:{path:"e.png"},sha256:"x"},
    {platform:"douyin",store_id:"suhanghui",review_id:"rv-2",original_version:"v1",status:"submission_unknown",unknown_at:"2026-12-19T14:35:00Z",sha256:"y"},
  ],batchDay:DAY};
}

test("G 装配：无可见探针时 displayed 降级 unproven、unknown 未证，全部 sendAllowed=false",async()=>{
  const ports=p.createH49ProductionVerifyPorts({loadReviewBatch:async()=>displayedLedger()});
  const out=await ports.reviews();
  assert.equal(out.batchDay,DAY);
  const e1=out.reviewsFeed.entries.find(e=>e.reviewId==="rv-1");
  const e2=out.reviewsFeed.entries.find(e=>e.reviewId==="rv-2");
  assert.ok(e1&&e2,`台账两键须进 entries（实得 ${out.reviewsFeed.entries.map(e=>e.reviewId).join(",")||"无"}；skipped=${JSON.stringify(out.skipped)}）`);
  for(const e of out.reviewsFeed.entries)assert.equal(e.sendAllowed,false,"面板恒不发送");
  // 无探针/无证明——两条都不得是 displayed 通过态
  assert.notEqual(e1.stage,"displayed","缺平台可见证据不得保持 displayed");
  const terminals=out.terminal.entries.map(t=>t.terminal);
  assert.ok(!terminals.includes("visible_confirmed"),"无证据不得证实可见");
  assert.ok(out.missing.some(m=>m.item==="terminal_unproven"),"未证须进 missing 阻断面");
  assert.equal(out.pass.ok,false,"零拒绝零阻塞才算通过——此处必不通过");
});

test("G 装配：人工已回证明的键终态核销不再待核",async()=>{
  const raw=displayedLedger();
  raw.recheckProofs=[
    {type:"manual_reply",storeId:"suhanghui",platform:"douyin",reviewId:"rv-1",atMs:Date.parse("2026-12-19T15:00:00Z"),batchDay:DAY,ref:"manual-1"},
    {type:"visible",storeId:"suhanghui",platform:"douyin",reviewId:"rv-1",observedAtMs:Date.parse("2026-12-19T15:05:00Z"),digest:"d1"},
  ];
  const ports=p.createH49ProductionVerifyPorts({loadReviewBatch:async()=>raw});
  const out=await ports.reviews();
  const t=out.terminal.entries.find(t=>t.reviewId==="rv-1");
  assert.ok(["manual_replied","visible_confirmed"].includes(t.terminal),"有证明须核销");
});

test("G 装配：发送路径恒断——装配安全断言下 terminal.resendAllowed 恒 false",async()=>{
  const ports=p.createH49ProductionVerifyPorts({loadReviewBatch:async()=>displayedLedger()});
  const out=await ports.reviews();
  assert.equal(out.terminal.resendAllowed,false);
  for(const e of out.terminal.entries)assert.equal(e.resendAllowed,false);
});

test("H 装配：collectTakeoverEvidence 优先走全证据端口",async()=>{
  let called=0;
  const ports=p.createH49ProductionVerifyPorts({
    collectTakeoverEvidence:async()=>{called++;return {snapshots:[]};},
    loadTakeoverSnapshots:async()=>{throw new Error("快照通道不应被调用");},
  });
  const out=await ports.takeovers();
  assert.equal(called,1,"收集器须被调用");
  assert.ok(out.takeovers?.keys,"全证据端口输出 takeovers.keys");
  assert.equal(out.simulated,false);
});

test("H 装配：仅快照装载器时走快照通道；缺源抛错诚实阻断",async()=>{
  const ports=p.createH49ProductionVerifyPorts({loadTakeoverSnapshots:async()=>[{snapshot:{}}]});
  const out=await ports.takeovers();
  assert.ok(out.takeovers,"快照通道须有输出");
  const bare=p.createH49ProductionVerifyPorts({});
  await assert.rejects(()=>bare.takeovers(),/无接管事件数据源/);
});

test("H 装配：快照通道传入探测数据即抛错——实证证据不得静默丢弃",async()=>{
  const ports=p.createH49ProductionVerifyPorts({loadTakeoverSnapshots:async()=>({snapshots:[],probes:[{x:1}]})});
  await assert.rejects(()=>ports.takeovers(),/改用 makeTakeoverVerifyFeedPort|快照通道/);
});
