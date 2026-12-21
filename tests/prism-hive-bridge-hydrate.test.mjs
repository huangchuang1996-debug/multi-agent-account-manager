import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-hive-bridge";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

// 模拟飞书sink：追加行语义（真实飞书upsert不带record-id即新建——冗余写必成双行）。
// listKeys回读已写入幂等键（hive话题表通道）。
function durableSink(){
  const rows=[]; let down=false; let listDown=false;
  return {
    rows,
    get size(){return rows.length;},
    setDown(v){down=v;},
    setListDown(v){listDown=v;},
    async write(rec){ if(down)throw new Error("down"); rows.push(rec); return {ok:true}; },
    async listKeys(){ if(down||listDown)throw new Error("down"); return rows.map(r=>r.idemKey); },
  };
}

test("重启不双写：新bridge实例hydrate后重放已同步事件被去重，飞书行数不增",async()=>{
  const sink=durableSink();
  const b1=p.createHiveBridge({sink});
  await b1.emit({decisionId:"D-400",kind:"decision",payload:{},at:1});
  await b1.emit({decisionId:"D-400",kind:"dispatch",payload:{},at:2});
  assert.equal(sink.size,2,"首轮写入两条");
  // 模拟进程重启：全新bridge实例，seen为空
  const b2=p.createHiveBridge({sink});
  await b2.hydrate(); // 启动时从sink回读已同步键
  await b2.emit({decisionId:"D-400",kind:"decision",payload:{},at:1}); // 重放（如恢复流程重放日志）
  await b2.emit({decisionId:"D-400",kind:"dispatch",payload:{},at:2});
  assert.equal(sink.size,2,"重放不双写");
  // 新事件仍可写
  await b2.emit({decisionId:"D-400",kind:"delivery",payload:{},at:3});
  assert.equal(sink.size,3,"新事件正常写入");
});

test("hydrate时sink不可达：保守策略——emit一律排队不直写，防恢复窗口双写",async()=>{
  const sink=durableSink();
  const b1=p.createHiveBridge({sink});
  await b1.emit({decisionId:"D-401",kind:"decision",payload:{},at:1});
  sink.setDown(true);
  const b2=p.createHiveBridge({sink});
  const h=await b2.hydrate();
  assert.equal(h.ok,false,"hydrate失败如实报告");
  // 未确认同步状态前，重放必须排队保守处理
  await b2.emit({decisionId:"D-401",kind:"decision",payload:{},at:1});
  assert.equal(sink.size,1,"保守期不直写");
  assert.equal(b2.outbox().length,1,"滞留待flush");
  sink.setDown(false);
  await b2.hydrate();
  await b2.flush();
  assert.equal(sink.size,1,"flush后仍是1——滞留重放被remoteKeys跳过不冗余写");
});

test("outbox中的键重启后重建：恢复流程先hydrate再补写，无dupe无丢失",async()=>{
  const sink=durableSink();
  const b1=p.createHiveBridge({sink});
  await b1.emit({decisionId:"D-402",kind:"decision",payload:{},at:1});
  sink.setDown(true);
  await b1.emit({decisionId:"D-402",kind:"dispatch",payload:{},at:2}); // 滞留
  // 重启：持久化的outbox被恢复流程重建（调用方责任），bridge提供键去重保护
  sink.setDown(false);
  const b2=p.createHiveBridge({sink});
  await b2.hydrate();
  // 恢复outbox重放两条
  await b2.emit({decisionId:"D-402",kind:"decision",payload:{},at:1});
  await b2.emit({decisionId:"D-402",kind:"dispatch",payload:{},at:2});
  await b2.flush();
  const keys=sink.rows.map(r=>r.idemKey);
  assert.equal(sink.size,2,"各一条不双写");
  assert.ok(keys.some(k=>k.includes("decision"))&&keys.some(k=>k.includes("dispatch")),"两类型俱在");
});

test("部分通道故障：listKeys不可达但write可达时，保守期阻止恢复窗口双写",async()=>{
  const sink=durableSink();
  const b1=p.createHiveBridge({sink});
  await b1.emit({decisionId:"D-403",kind:"decision",payload:{},at:1});
  assert.equal(sink.size,1);
  // 重启后listKeys故障（write正常）——若直写重放必成双行
  const b2=p.createHiveBridge({sink});
  sink.setListDown(true);
  const h=await b2.hydrate();
  assert.equal(h.ok,false);
  await b2.emit({decisionId:"D-403",kind:"decision",payload:{},at:1});
  assert.equal(sink.size,1,"保守期未双写");
  sink.setListDown(false);
  await b2.hydrate();
  await b2.flush();
  assert.equal(sink.size,1,"恢复后仍单行");
});
