import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-seat-memory";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

test("席位记忆追加：按席位分区隔离，各自独立演进不串",()=>{
  const m=p.createSeatMemory();
  m.append({seat:"grok",kind:"answer",text:"价格锚合规边界X",at:1,decisionId:"D-1"});
  m.append({seat:"m02",kind:"delivery",text:"拆解报告",at:2,decisionId:"D-1"});
  m.append({seat:"grok",kind:"answer",text:"趋势补充Y",at:3,decisionId:"D-2"});
  assert.equal(m.recall({seat:"grok"}).length,2,"grok两条");
  assert.equal(m.recall({seat:"m02"}).length,1,"m02一条");
  assert.deepEqual(m.recall({seat:"grok"}).map(e=>e.text),["价格锚合规边界X","趋势补充Y"],"时间序");
});

test("回忆窗口：按决策编号过滤+最近N条上限，席位查自己历史不越权看他席",()=>{
  const m=p.createSeatMemory();
  for(let i=1;i<=8;i++)m.append({seat:"grok",kind:"answer",text:`t${i}`,at:i,decisionId:`D-${i%3}`});
  assert.equal(m.recall({seat:"grok",limit:5}).length,5,"上限5");
  assert.deepEqual(m.recall({seat:"grok",limit:5}).map(e=>e.text),["t4","t5","t6","t7","t8"],"取最近");
  const byD=m.recall({seat:"grok",decisionId:"D-0"});
  assert.deepEqual(byD.map(e=>e.text),["t3","t6"],"按决策过滤");
  assert.equal(m.recall({seat:"dot"}).length,0,"他席为空不串席");
});

test("容量纪律：超上限淘汰最旧，撤权席位记忆冻结不可再写（离席不留后门）",()=>{
  const m=p.createSeatMemory({perSeatCap:3});
  for(let i=1;i<=5;i++)m.append({seat:"grok",kind:"answer",text:`t${i}`,at:i,decisionId:"D-1"});
  assert.deepEqual(m.recall({seat:"grok"}).map(e=>e.text),["t3","t4","t5"],"淘汰最旧保留3");
  m.freeze("grok","撤权");
  const r=m.append({seat:"grok",kind:"answer",text:"撤权后偷写",at:6,decisionId:"D-9"});
  assert.equal(r.ok,false,"冻结拒写");
  assert.equal(m.recall({seat:"grok"}).length,3,"记忆未污染");
});
