import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge-apple-embed";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const cos=(a,b)=>{let d=0,na=0,nb=0;for(let i=0;i<Math.min(a.length,b.length);i++){d+=a[i]*b[i];na+=a[i]*a[i];nb+=b[i]*b[i];}return d/(Math.sqrt(na)*Math.sqrt(nb)||1);};

test("Apple NaturalLanguage 本地句向量：真实模型元数据、300维、同义措辞优于无关文本",async()=>{
  const emb=p.createAppleNLEmbedder();
  const meta=await emb.probe();
  if(!meta.available){
    assert.equal(process.platform==="darwin"?meta.available:true,true,"非 macOS 或无模型资产时允许明确不可用");
    return;
  }
  assert.equal(emb.provider,"apple-natural-language");
  assert.match(emb.model,/NLEmbedding/);
  assert.equal(emb.dimensions,300);
  assert.equal(meta.dimensions,300,"probe 必须回传 EmbeddingProbe.dimensions");
  assert.equal(meta.version,String(meta.revision),"probe 必须回传 EmbeddingProbe.version");
  assert.ok(Number(emb.version)>=1);
  const q="等位抱怨多，下一轮封面和开头怎么改";
  const similar="排队久被反复提及时，先在开头告知等待时间与权益，再测试封面。";
  const unrelated="厨房今天更换了灯泡，下午三点例行巡检。";
  const [qv,av,bv]=await emb.embed([q,similar,unrelated]);
  assert.equal(qv.length,300);
  assert.ok(cos(qv,av)>cos(qv,bv),`相似 ${cos(qv,av)} 应大于无关 ${cos(qv,bv)}`);
});
