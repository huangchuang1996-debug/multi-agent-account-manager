import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-hive-bridge";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

function makeSink(){
  const written=[]; let down=false;
  return {
    written,
    setDown(v){down=v;},
    async write(rec){ if(down)throw new Error("lark unreachable"); written.push(rec); return {ok:true}; },
  };
}

test("离线滞留：sink不可达时事件进outbox不丢，恢复后flush按序补写",async()=>{
  const sink=makeSink(); const b=p.createHiveBridge({sink});
  sink.setDown(true);
  await b.emit({decisionId:"D-001",kind:"decision",payload:{topic:"价格锚"},at:1});
  await b.emit({decisionId:"D-001",kind:"dispatch",payload:{assignee:"M02"},at:2});
  assert.equal(sink.written.length,0,"不可达时零写入");
  assert.equal(b.outbox().length,2,"两事件滞留不丢");
  sink.setDown(false);
  await b.flush();
  assert.equal(sink.written.length,2,"恢复后补写");
  assert.equal(sink.written[0].kind,"decision","按序：先拍板");
  assert.equal(sink.written[1].kind,"dispatch","后派单");
  assert.equal(b.outbox().length,0,"补写后清空");
});

test("补写部分失败：成功的不再重发，失败的滞留等下轮",async()=>{
  const sink=makeSink(); const b=p.createHiveBridge({sink});
  sink.setDown(true);
  await b.emit({decisionId:"D-002",kind:"decision",payload:{},at:1});
  await b.emit({decisionId:"D-002",kind:"dispatch",payload:{},at:2});
  await b.emit({decisionId:"D-002",kind:"delivery",payload:{},at:3});
  // 恢复但第二次 flush 时 sink 在写完第一条后又宕
  sink.setDown(false);
  const origWrite=sink.write.bind(sink); let n=0;
  sink.write=async(rec)=>{ n++; if(n===2)sink.setDown(true); if(sink.written.length>=1&&n>=2)throw new Error("flaky"); return origWrite(rec); };
  await b.flush();
  assert.equal(sink.written.length,1,"只成功第一条");
  assert.equal(b.outbox().length,2,"失败两条滞留");
  assert.equal(b.outbox()[0].kind,"dispatch","顺序保持");
  sink.setDown(false); sink.write=origWrite;
  await b.flush();
  assert.equal(sink.written.length,3,"全部补齐");
  assert.deepEqual(sink.written.map(w=>w.kind),["decision","dispatch","delivery"],"全局顺序不错乱");
});

test("滞留期间新事件不得插队：outbox未空前新emit必须排队，flush后严格按发生序",async()=>{
  const sink=makeSink(); const b=p.createHiveBridge({sink});
  sink.setDown(true);
  await b.emit({decisionId:"D-005",kind:"decision",payload:{},at:1});
  sink.setDown(false); // sink恢复但尚未flush
  await b.emit({decisionId:"D-005",kind:"dispatch",payload:{},at:2}); // 此时新事件到达
  assert.equal(sink.written.length,0,"新事件不得绕过滞留直写");
  await b.flush();
  assert.deepEqual(sink.written.map(w=>w.kind),["decision","dispatch"],"严格发生序");
});

test("幂等：同一事件重复emit（重试场景）只写一次",async()=>{
  const sink=makeSink(); const b=p.createHiveBridge({sink});
  const ev={decisionId:"D-003",kind:"decision",payload:{x:1},at:1,eventId:"ev-9"};
  await b.emit(ev);
  await b.emit(ev); // 网络重试导致的重复提交
  assert.equal(sink.written.length,1,"重复事件去重");
});

test("无eventId时按决策编号+kind+at派生幂等键，同键不双写",async()=>{
  const sink=makeSink(); const b=p.createHiveBridge({sink});
  await b.emit({decisionId:"D-004",kind:"review",payload:{},at:5});
  await b.emit({decisionId:"D-004",kind:"review",payload:{},at:5});
  await b.emit({decisionId:"D-004",kind:"review",payload:{verdict:"改"},at:6});
  assert.equal(sink.written.length,2,"同键去重、不同时刻各自有效");
});
