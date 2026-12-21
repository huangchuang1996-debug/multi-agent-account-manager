import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge"; export * from "./src/prism-knowledge-apple-embed"; export * from "./src/prism-knowledge-embeddings";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=1_797_700_000_000;
const clone=v=>v==null?v:JSON.parse(JSON.stringify(v));
const K_TARGET="K-VEC-TARGET";
const K_DISTRACTOR="K-VEC-DISTRACTOR";
const PARAPHRASE="客人久等，开场先讲清楚还要多久并给安抚";
function memStore(){
  const rows=new Map();const key=(kind,id)=>kind+"|"+id;
  return {
    rows,
    async read(kind,id){return clone(rows.get(key(kind,id)))??null;},
    async write(kind,id,data,expectedRevision=0){
      const k=key(kind,id);const cur=rows.get(k);
      if((cur?.revision??0)!==expectedRevision)throw Object.assign(new Error("revision_conflict"),{code:"revision_conflict"});
      const rec={kind,idemKey:id,revision:(cur?.revision??0)+1,data:clone(data),updatedAt:NOW};rows.set(k,rec);return {revision:rec.revision};
    },
    async readback(kind,id){return clone(rows.get(key(kind,id)))??null;},
    async list(kind){return [...rows.values()].filter(r=>r.kind===kind).map(clone);},
  };
}
const actor=(seat,over={})=>({
  seat,
  identity:{verified:true,verifier:"test-fixture",subjectId:`fixture-${seat}`,verifiedAt:NOW-60_000,...over.identity},
  grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"],...over.grants},
  ...over,
});
const scope={projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]};
const sourceRefs=[{type:"ticket",id:"WO-VEC-001",label:"虚构向量工单",version:"v1",businessTime:NOW-3_600_000}];
function knowledge(over={}){
  return {
    knowledgeId:K_TARGET,layer:"project",title:"排队告知复盘：先说明等待时间",
    body:"虚构证据：顾客等待时，先说明预计等待时间、排队原因与安抚权益，再测试封面与开头。",
    applicability:{projects:["h48"],stores:["store-a"],channels:["douyin"],validFrom:NOW-86_400_000},
    review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW-5_000,note:"虚构03复核"},
    permission:{projects:["h48"],stores:["store-a"],channels:["douyin"],seats:["02","04"]},
    sourceRefs:clone(sourceRefs),actor:actor("02"),...over,
  };
}
async function writeEvidence(name,obj){
  const dir=process.env.H49_VECTOR_EVIDENCE_DIR;
  if(!dir)return;
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,name),JSON.stringify(obj,null,2),"utf8");
}

test("向量实测：本机离线中文后端可用时分列关键词/向量；撤权删除重建与降级",async()=>{
  const store=memStore();
  const embedder=p.createAppleNLEmbedder();
  const probe=await embedder.probe();
  const evidence={workOrder:"WO-VEC-001",backend:{provider:embedder.provider,model:embedder.model,dimensions:embedder.dimensions,version:embedder.version,probe},query:PARAPHRASE,windows:{status:"unverified",reason:"五店机 Windows 未注入已验证本地向量后端；不用 macOS 结果冒充"},steps:{}};
  if(!probe.available){
    const svc=p.createKnowledgeService({store,now:()=>NOW,embedder});
    await svc.registerKnowledge(knowledge());
    const degraded=await svc.searchKnowledge({principal:actor("02"),query:PARAPHRASE,scope:{...scope,layers:["project"]},limit:5});
    assert.equal(degraded.mode,"keyword-degraded");
    assert.equal(degraded.semantic.available,false);
    evidence.vector={status:"unverified",reason:String(probe.reason??"本地向量后端不可用")};
    evidence.steps.degraded=degraded;
    await writeEvidence("h49-vector-drill.json",evidence);
    return;
  }
  const svc=p.createKnowledgeService({store,now:()=>NOW,embedder});
  assert.equal((await svc.registerKnowledge(knowledge())).status,"written");
  assert.equal((await svc.registerKnowledge(knowledge({
    knowledgeId:K_DISTRACTOR,layer:"project",title:"排队取号机故障报修",
    body:"虚构证据：排队取号机无法出票时，先重启终端、登记故障单，再通知顾客改用人工登记。",
    permission:{projects:["h48"],stores:["store-a"],channels:["douyin"],seats:["02","04","05"]},
  }))).status,"written");

  const r1=await svc.searchKnowledge({principal:actor("02"),query:PARAPHRASE,scope:{...scope,layers:["project"]},limit:5});
  evidence.steps.firstSearch={status:r1.status,mode:r1.mode,semantic:r1.semantic,index:r1.index,hits:r1.hits.map(h=>({knowledgeId:h.knowledgeId,version:h.version,score:h.score,keywordScore:h.keywordScore,semanticScore:h.semanticScore,businessTime:h.businessTime,reviewState:h.reviewState}))};
  assert.equal(r1.status,"ok");
  assert.equal(r1.mode,"hybrid","本机离线后端可用时必须进入 hybrid");
  assert.equal(r1.semantic.provider,"apple-natural-language");
  assert.equal(r1.semantic.dimensions,300);
  assert.notEqual(r1.semantic.version,"unknown","向量模型版本必须来自真实 probe，不得停在 unknown");
  assert.ok(Number(r1.semantic.version)>=1);
  const target=r1.hits.find(h=>h.knowledgeId===K_TARGET);
  const distractor=r1.hits.find(h=>h.knowledgeId===K_DISTRACTOR);
  assert.ok(target,"语义改写必须命中目标知识");
  assert.ok(target.semanticScore!==undefined,"向量证据必须分列 semanticScore");
  assert.ok((target.semanticScore??0)>(distractor?.semanticScore??-1),"目标语义分必须高于相近干扰项");
  assert.ok(target.businessTime===sourceRefs[0].businessTime,"命中须带来源业务时间");

  // 权限前置：target 只授权 02/04；05/07 即使语义相近也不得命中。
  const denied05=await svc.searchKnowledge({principal:actor("05"),query:PARAPHRASE,scope:{...scope,layers:["project"]},limit:5});
  assert.ok(!denied05.hits.some(h=>h.knowledgeId===K_TARGET),"未授权席位不得命中 target");
  const denied07=await svc.searchKnowledge({principal:actor("07"),query:PARAPHRASE,scope:{...scope,layers:["project"]},limit:5});
  assert.equal(denied07.hits.length,0,"完全无授权席位不得命中 project 知识");
  evidence.steps.permission={denied05Hits:denied05.hits.map(h=>h.knowledgeId),denied07Hits:denied07.hits.map(h=>h.knowledgeId)};

  // 撤权→删除：旧索引失效；新实例重建仍不复活；index.revision 变化可审计。
  const firstRevision=r1.index.revision;
  const revoke=await svc.correctKnowledge({knowledgeId:K_TARGET,correctionId:"C-VEC-REVOKE",action:"revoke",reason:"虚构撤权演练",actor:actor("03"),effectiveAt:NOW});
  assert.equal(revoke.status,"written");
  const afterRevoke=await svc.searchKnowledge({principal:actor("02"),query:PARAPHRASE,scope:{...scope,layers:["project"]},limit:5});
  assert.ok(!afterRevoke.hits.some(h=>h.knowledgeId===K_TARGET),"撤权后旧索引不得返回");
  const svc2=p.createKnowledgeService({store,now:()=>NOW,embedder});
  const rebuild1=await svc2.rebuildIndex({principal:actor("03")});
  assert.equal(rebuild1.status,"ok");
  assert.notEqual(rebuild1.revision,firstRevision,"重建必须产生新的索引版本");
  const afterRebuild=await svc2.searchKnowledge({principal:actor("02"),query:PARAPHRASE,scope:{...scope,layers:["project"]},limit:5});
  assert.ok(!afterRebuild.hits.some(h=>h.knowledgeId===K_TARGET),"重建索引不得复活已撤权知识");
  const del=await svc2.correctKnowledge({knowledgeId:K_TARGET,correctionId:"C-VEC-DELETE",action:"delete",reason:"虚构删除演练",actor:actor("03"),effectiveAt:NOW});
  assert.equal(del.status,"written");
  const svc3=p.createKnowledgeService({store,now:()=>NOW,embedder});
  const rebuild2=await svc3.rebuildIndex({principal:actor("03")});
  const afterDelete=await svc3.searchKnowledge({principal:actor("02"),query:PARAPHRASE,scope:{...scope,layers:["project"]},limit:5});
  assert.ok(!afterDelete.hits.some(h=>h.knowledgeId===K_TARGET),"删除并重建后不得返回");
  assert.equal(afterDelete.index.revision,rebuild2.revision,"删除后检索须使用新索引版本");
  evidence.steps.invalidation={firstRevision,rebuild1,afterRevokeHits:afterRevoke.hits.map(h=>h.knowledgeId),rebuild2,afterDeleteHits:afterDelete.hits.map(h=>h.knowledgeId),serviceStatus:svc3.serviceStatus()};

  // 降级：win32 未注入候选时必须关键词降级且原因明确；不下载不开通。
  const winEmbedder=p.createCrossPlatformEmbedder({platform:"win32",candidates:[],missingReason:"win32 未注入已验证本地语义提供方"});
  const winSvc=p.createKnowledgeService({store,now:()=>NOW,embedder:winEmbedder});
  const degraded=await winSvc.searchKnowledge({principal:actor("02"),query:PARAPHRASE,scope:{...scope,layers:["project"]},limit:5});
  assert.equal(degraded.mode,"keyword-degraded");
  assert.equal(degraded.semantic.available,false);
  assert.match(degraded.semantic.degradedReason??"",/win32|未注入/);
  evidence.steps.degradation={mode:degraded.mode,semantic:degraded.semantic};
  evidence.pass=true;
  await writeEvidence("h49-vector-drill.json",evidence);
});

test("向量权限前置：110向隔离不把无权岗位正文送入 embedder",async()=>{
  const store=memStore();
  const embedCalls=[];
  const spy={
    provider:"spy-fixture",model:"spy-fixture-model",dimensions:2,version:"spy-v1",
    async probe(){return {available:true,provider:spy.provider,model:spy.model,dimensions:2,version:spy.version};},
    async embed(texts){embedCalls.push([...texts]);return texts.map(()=>[1,0]);},
  };
  const svc=p.createKnowledgeService({store,now:()=>NOW,embedder:spy});
  const seats=["01","02","03","04","05","06","07","08","09","Dot","Grok"];
  for(const seat of seats){
    const wr=await svc.registerKnowledge({
      knowledgeId:`K-PRIV-${seat}`,layer:"seat-private",title:`${seat}私有排队话术`,
      body:`${seat}私有话术正文：只许本席引用`,applicability:{projects:["h48"],stores:["store-a"],validFrom:NOW-86_400_000},
      review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW-5_000,note:"虚构03复核"},
      permission:{ownerSeat:seat,seats:[seat],projects:["h48"],stores:["store-a"]},
      sourceRefs:clone(sourceRefs),actor:actor("02"),
    });
    assert.equal(wr.status,"written",seat);
  }
  const own=await svc.searchKnowledge({principal:actor("02"),query:"排队话术",scope:{...scope,layers:["seat-private"],includeOwnSeatMemory:true},limit:5});
  assert.ok(own.hits.some(h=>h.knowledgeId==="K-PRIV-02"),"本席私有记忆应可命中");
  assert.ok(embedCalls.at(-1)?.length>1,"授权候选才应进入 embedder");

  let directed=0,foreignHits=0,foreignEmbeds=0;
  for(const a of seats)for(const b of seats){
    if(a===b)continue;
    directed++;
    embedCalls.length=0;
    const r=await svc.searchKnowledge({principal:actor(a),query:"排队话术",scope:{...scope,layers:["seat-private"],includeOwnSeatMemory:true},limit:5});
    if(r.hits.some(h=>h.knowledgeId===`K-PRIV-${b}`))foreignHits++;
    if((embedCalls.at(-1)??[]).some(t=>t.includes(`${b}私有话术正文`)))foreignEmbeds++;
  }
  assert.equal(directed,110);
  assert.equal(foreignHits,0,"110向不得命中他席私有记忆");
  assert.equal(foreignEmbeds,0,"110向不得把他席正文送入 embedder");
  await writeEvidence("h49-vector-isolation.json",{embedder:{provider:spy.provider,model:spy.model,dimensions:spy.dimensions,version:spy.version,note:"fixture embedder 只证明权限前置，不作真实向量证据"},directed,foreignHits,foreignEmbeds,ownHit:own.hits.map(h=>h.knowledgeId)});
});
