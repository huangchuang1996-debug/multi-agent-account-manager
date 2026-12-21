import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-watch-watermark";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

test("watermark续传：重放帧丢弃、连续帧推进、重启后从持久水位续传不从零重拉",()=>{
  const w=p.createWatermarkTracker({agent:"grok",session:"s1",persisted:"40"});
  assert.equal(w.watermark(),"40","从持久水位恢复");
  assert.equal(w.ingest({seq:"39"}).action,"duplicate","水位前重放丢弃");
  assert.equal(w.ingest({seq:"40"}).action,"duplicate","水位本身重放丢弃");
  assert.equal(w.ingest({seq:"41"}).action,"accept");
  assert.equal(w.watermark(),"41");
});

test("序号跳跃标缺口不静默：缺帧须补拉，补拉到位的帧按序接受",()=>{
  const w=p.createWatermarkTracker({agent:"grok",session:"s1",persisted:"41"});
  const r=w.ingest({seq:"45"});
  assert.equal(r.action,"gap","41→45 跳号标缺口");
  assert.deepEqual(r.missing,["42","43","44"]);
  assert.equal(w.watermark(),"41","缺口期水位不提前");
  assert.equal(w.ingest({seq:"42"}).action,"accept","补拉帧按序接受");
  assert.equal(w.ingest({seq:"43"}).action,"accept");
  assert.equal(w.ingest({seq:"44"}).action,"accept");
  assert.equal(w.ingest({seq:"45"}).action,"accept","补齐后原帧可重投接受");
  assert.equal(w.watermark(),"45");
});

test("序号字符串按数值比较非字典序（9<10），换会话独立水位互不污染",()=>{
  const w=p.createWatermarkTracker({agent:"grok",session:"s1",persisted:"9"});
  assert.equal(w.ingest({seq:"10"}).action,"accept","9→10连续非跳号");
  const w2=p.createWatermarkTracker({agent:"dot",session:"s1",persisted:"100"});
  assert.equal(w2.ingest({seq:"99"}).action,"duplicate","dot独立水位不受grok影响");
  assert.equal(w.ingest({seq:"50"}).action,"gap","grok水位仍按自己轨迹");
});
