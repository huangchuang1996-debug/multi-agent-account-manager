import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge"; export * from "./src/prism-knowledge-embeddings";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=1_797_684_000_000;
const clone=v=>v==null?v:JSON.parse(JSON.stringify(v));
function memStore(){
  const rows=new Map();
  const key=(kind,id)=>kind+"|"+id;
  return {
    rows,
    async read(kind,id){return clone(rows.get(key(kind,id)))??null;},
    async write(kind,id,data,expectedRevision=0){
      const k=key(kind,id);const cur=rows.get(k);
      if((cur?.revision??0)!==expectedRevision)throw new Error("revision_conflict");
      const rec={kind,idemKey:id,revision:(cur?.revision??0)+1,data:clone(data),updatedAt:NOW};
      rows.set(k,rec);
      return {revision:rec.revision};
    },
    async readback(kind,id){return clone(rows.get(key(kind,id)))??null;},
    async list(kind){return [...rows.values()].filter(r=>r.kind===kind).map(clone);},
  };
}
const actor=(seat,over={})=>({
  seat,
  identity:{verified:true,verifier:"test-fixture",verifiedAt:NOW-1000,...over.identity},
  grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"],...over.grants},
  ...over,
});
const scope={projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]};
const knowledgeInput=(over={})=>({
  knowledgeId:"K-embed-recovery",
  layer:"shared",
  title:"排队体验复盘：先告知再等位",
  body:"虚构门店证据显示，排队久被反复提及时，先在开头告知等待时间与权益，再测试封面。",
  applicability:{projects:["h48"],stores:["store-a"],channels:["douyin"],validFrom:NOW-10000,validUntil:NOW+100000},
  review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW-100},
  permission:{projects:["h48"],stores:["store-a"],channels:["douyin"],seats:["01","02","03","04","05","06"]},
  sourceRefs:[{type:"test",id:"fixture",version:"v1",businessTime:NOW-200}],
  actor:actor("06"),
  ...over,
});
function controlledCandidate(name,platforms,state){
  const api={
    name,platforms,
    provider:`${name}-provider`,model:`${name}-model`,dimensions:2,version:`${name}-v1`,
    async probe(){
      if(!state.available)return {available:false,reason:state.reason};
      return {available:true,provider:api.provider,model:api.model,dimensions:api.dimensions,version:api.version};
    },
    async embed(texts){
      if(!state.available)throw new Error(state.reason);
      return texts.map(t=>/排队|等位|封面/.test(t)?[1,0]:[0,1]);
    },
  };
  return api;
}

test("跨平台语义提供方按平台选择已注入候选；无候选时明确缺失原因且不假装可用",async()=>{
  const macState={available:true,reason:""};
  const winState={available:true,reason:""};
  const mac=controlledCandidate("apple",["darwin"],macState);
  const win=controlledCandidate("windows-local",["win32"],winState);
  const selected=p.createCrossPlatformEmbedder({platform:"win32",candidates:[mac,win],probeCacheMs:0});
  const probe=await selected.probe();
  assert.equal(probe.available,true);
  assert.equal(selected.provider,"windows-local-provider");
  assert.equal(selected.model,"windows-local-model");
  assert.equal(selected.dimensions,2);
  const vectors=await selected.embed(["排队等位","无关文本"]);
  assert.equal(vectors.length,2);
  assert.equal(vectors[0].length,2);

  const missing=p.createCrossPlatformEmbedder({platform:"win32",candidates:[mac],probeCacheMs:0,missingReason:"win32 未注入已验证的本地语义提供方"});
  const absent=await missing.probe();
  assert.equal(absent.available,false);
  assert.match(absent.reason,/win32|未注入/);
  await assert.rejects(()=>missing.embed(["排队"]),/win32|未注入|不可用/);
});

test("loopback OpenAI 兼容 embedding 适配器只接受本机地址，并按 OpenAI embeddings 格式批量取向量",async()=>{
  const calls=[];
  const fetchImpl=async(url,init)=>{
    const body=JSON.parse(init.body);
    calls.push({url:String(url),body});
    return new Response(JSON.stringify({data:body.input.map((_,index)=>({embedding:[1,0],index}))}),{status:200,headers:{"content-type":"application/json"}});
  };
  const emb=p.createLoopbackOpenAIEmbedder({endpoint:"http://127.0.0.1:5273/v1/embeddings",model:"fixture-embedding",fetchImpl});
  const probe=await emb.probe();
  assert.equal(probe.available,true);
  assert.equal(emb.provider,"loopback-openai-compatible");
  assert.equal(emb.model,"fixture-embedding");
  assert.equal(emb.dimensions,2);
  const vectors=await emb.embed(["排队","灯泡"]);
  assert.deepEqual(vectors,[[1,0],[1,0]]);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0].body.input,["语义探针"]);
  assert.deepEqual(calls[1].body.input,["排队","灯泡"]);
  assert.throws(()=>p.createLoopbackOpenAIEmbedder({endpoint:"https://example.invalid/v1/embeddings",model:"remote",fetchImpl}),/loopback|本机/);
});

test("Windows 缺少本地语义能力时准确降级；注入恢复后重建索引并回 hybrid，失效再降级",async()=>{
  const store=memStore();
  const state={available:false,reason:"win32 未注入已验证的本地语义提供方"};
  const candidate=controlledCandidate("foundry-like",["win32"],state);
  const provider=p.createCrossPlatformEmbedder({platform:"win32",candidates:[candidate],probeCacheMs:0});
  const s=p.createKnowledgeService({store,now:()=>NOW,embedder:provider});
  await s.registerKnowledge(knowledgeInput());

  const degraded=await s.searchKnowledge({principal:actor("02"),query:"等位抱怨多，封面怎么改",scope});
  assert.equal(degraded.mode,"keyword-degraded");
  assert.equal(degraded.semantic.available,false);
  assert.match(degraded.semantic.degradedReason,/win32|未注入/);
  assert.equal(s.serviceStatus().semantic.available,false);

  state.available=true;state.reason="";
  const rebuild=await s.rebuildIndex({principal:actor("06")});
  assert.equal(rebuild.status,"ok");
  assert.equal(s.serviceStatus().semantic.available,true,"恢复后重建必须刷新语义状态");
  const hybrid=await s.searchKnowledge({principal:actor("02"),query:"等位抱怨多，封面怎么改",scope});
  assert.equal(hybrid.mode,"hybrid");
  assert.equal(hybrid.semantic.available,true);
  assert.equal(hybrid.semantic.provider,"foundry-like-provider");

  state.available=false;state.reason="local embedding model unloaded";
  const againDegraded=await s.searchKnowledge({principal:actor("02"),query:"等位抱怨多，封面怎么改",scope});
  assert.equal(againDegraded.mode,"keyword-degraded");
  assert.match(againDegraded.semantic.degradedReason,/model unloaded|不可用/);
  assert.equal(s.serviceStatus().semantic.available,false);

  state.available=true;state.reason="";
  await s.rebuildIndex({principal:actor("06")});
  const recovered=await s.searchKnowledge({principal:actor("02"),query:"等位抱怨多，封面怎么改",scope});
  assert.equal(s.serviceStatus().semantic.available,true);
  assert.equal(recovered.mode,"hybrid");
});
