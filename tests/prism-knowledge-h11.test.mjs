import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";

// PRISM1222-H11：知识库/向量检索/飞书闭环补缺离线正反测试。
// 全部虚构数据：内存 store 与 fakeLark 替身，不触达真实飞书、生产库、账号或网络。

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge"; export * from "./src/prism-knowledge-host";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=Date.parse("2026-12-22T12:00:00+08:00");
const PROJECT="h11-proj";
const STORE="store-a";
const CHANNEL="douyin";
const scope={projectIds:[PROJECT],storeIds:[STORE],channels:[CHANNEL]};
const clone=v=>v==null?v:JSON.parse(JSON.stringify(v));
function actor(seat,over={}){
  return {
    seat,
    identity:{verified:true,verifier:"test-fixture",subjectId:`fixture-${seat}`,verifiedAt:NOW-1000,...over.identity},
    grants:{projectIds:[PROJECT],storeIds:[STORE],channels:[CHANNEL],...over.grants},
    ...over,
  };
}
function bizActor(seat,over={}){
  return {
    seat,
    identity:{verified:true,verifier:"lark-user",subjectId:`ou-h11-${seat}`,verifiedAt:NOW-1000,...over.identity},
    grants:{projectIds:[PROJECT],storeIds:[STORE],channels:[CHANNEL],...over.grants},
    ...over,
  };
}
function memStore(){
  const rows=new Map();const key=(kind,id)=>`${kind}|${id}`;
  return {
    rows,
    async read(kind,id){return clone(rows.get(key(kind,id)))??null;},
    async write(kind,id,data,expectedRevision=0){
      const k=key(kind,id);const cur=rows.get(k);
      if((cur?.revision??0)!==expectedRevision)throw new Error("revision_conflict");
      const rec={kind,idemKey:id,revision:(cur?.revision??0)+1,data:clone(data),updatedAt:NOW,feishuRecordId:`mem-${id}`};
      rows.set(k,rec);return{revision:rec.revision};
    },
    async readback(kind,id){return clone(rows.get(key(kind,id)))??null;},
    async list(kind){return [...rows.values()].filter(r=>r.kind===kind).map(clone);},
  };
}
function knowledgeInput(over={}){
  return {
    knowledgeId:"K-H11-EXACT-001",
    layer:"project",
    title:"等位复盘",
    body:"正文只谈等位、封面和赠菜权益，不写知识编号。",
    applicability:{projects:[PROJECT],stores:[STORE],channels:[CHANNEL],validFrom:NOW-10000,validUntil:NOW+100000},
    review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW-100},
    permission:{projects:[PROJECT],stores:[STORE],channels:[CHANNEL],seats:["01","02","03","04","05","06"],shared:true},
    sourceRefs:[{type:"ticket",id:"WO-H11",version:"v1",businessTime:NOW-200}],
    actor:actor("06"),
    ...over,
  };
}
function fact(metrics,capturedAt,over={}){
  return {
    task:{decisionId:"D-H11",taskId:"T-fact",version:1},
    locator:{store:STORE,platform:CHANNEL,accountAlias:"acct-a",businessDay:"2026-12-22",reportType:"日报",metricVersion:"v1"},
    metrics,
    evidence:{evidenceId:over.evidenceId??"EV-H11",capturedAt,storeName:"虚构店A",expectedStoreName:"虚构店A",businessDay:"2026-12-22",sourceVersion:over.sourceVersion??"src-a",zeroEvidence:over.zeroEvidence===true},
    actor:actor("02"),
  };
}
function output(data){return JSON.stringify({ok:true,identity:"user",data});}
function fakeLark(){
  const tables=new Map();let seq=0;
  function table(t){if(!tables.has(t))tables.set(t,new Map());return tables.get(t);}
  async function exec(bin,args){
    const cmd=args.find(a=>a.startsWith("+"));
    const get=(name)=>{const i=args.indexOf(name);return i>=0?args[i+1]:undefined;};
    const tableId=get("--table-id");const rows=table(tableId);
    if(cmd==="+record-list"){
      const filter=JSON.parse(get("--filter-json")??"null");
      const limit=Number(get("--limit")??200),offset=Number(get("--offset")??0);
      let arr=[...rows.entries()].map(([recordId,x])=>({recordId,...x}));
      const cond=filter?.conditions?.[0];
      if(Array.isArray(cond)&&cond[1]==="==")arr=arr.filter(r=>r.fields[cond[0]]===cond[2]);
      const page=arr.slice(offset,offset+limit);
      const fields=page.length?Object.keys(page[0].fields):["话题编号","创建时间","内容JSON","先交后见","议题编号","发起席位","类型","参与席位","改派次数","状态"];
      return {stdout:output({data:page.map(r=>Object.values(r.fields)),fields,record_id_list:page.map(r=>r.recordId),has_more:offset+limit<arr.length})};
    }
    if(cmd==="+record-upsert"){
      const fields=JSON.parse(get("--json"));const rid=get("--record-id")??`rec${++seq}`;rows.set(rid,{fields});
      return {stdout:output({record:{record_id_list:[rid]}})};
    }
    throw new Error("unexpected command "+cmd);
  }
  return {exec,tables};
}
function grant(seat,over={}){
  return {verified:true,verifier:"lark-user",subjectId:`ou-h11-${seat}`,verifiedAt:NOW-1000,expiresAt:NOW+3600000,...over};
}
const GRANTS={projectIds:[PROJECT],storeIds:[STORE],channels:[CHANNEL]};
function storeIdentity(){
  return {profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",identityVerifier:"lark-user",seatMemorySeats:["01","02","03","04","05","06"],readbackRetry:{times:2,delayMs:0},uncertaintyRetry:{times:2,delayMs:0}};
}
function fixtureEmbedder(){
  return {
    provider:"fixture-local",model:"fixture-embedding",dimensions:2,version:"v1",
    async probe(){return {available:true,provider:"fixture-local",model:"fixture-embedding",dimensions:2,version:"v1"};},
    async embed(texts){return texts.map(t=>t.includes("赠菜")?[1,0]:[0,1]);},
  };
}
async function makeHost(over={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"h11-host-"));
  const fx=fakeLark();
  const host=await p.createTrustedKnowledgeHost({key:"h11-fixture-key-0123456789abcdef",filePath:path.join(dir,"pending.json"),exec:fx.exec,store:storeIdentity(),now:()=>NOW,...over});
  return {host,fx};
}

test("H11 精确知识编号优先命中且经原件回查；无向量模型时明确降级但不丢精确命中",async()=>{
  const store=memStore();
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  assert.equal((await svc.registerKnowledge(knowledgeInput())).status,"written");
  const r=await svc.searchKnowledge({principal:actor("02"),query:"请回查编号K-H11-EXACT-001后再做",scope,limit:5});
  assert.equal(r.status,"ok");
  assert.equal(r.mode,"keyword-degraded");
  assert.match(r.semantic.degradedReason??"",/未配置获准语义向量模型/);
  const hit=r.hits.find(h=>h.knowledgeId==="K-H11-EXACT-001");
  assert.ok(hit,"正文不含编号时，精确编号也必须命中");
  assert.equal(hit.matchedBy,"exact-id");
  assert.equal(hit.version,1);
  assert.equal(hit.reviewState,"verified");
  assert.equal(hit.sourceVersion,"v1");
});

test("H11 精确编号不扩大授权：跨店/跨项目主体即使知道编号也读不到",async()=>{
  const store=memStore();
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  assert.equal((await svc.registerKnowledge(knowledgeInput())).status,"written");
  const outsider=actor("02",{grants:{projectIds:[PROJECT],storeIds:["store-b"],channels:[CHANNEL]}});
  const r=await svc.searchKnowledge({principal:outsider,query:"K-H11-EXACT-001",scope:{projectIds:[PROJECT],storeIds:["store-b"],channels:[CHANNEL]},limit:5});
  assert.equal(r.status,"ok");
  assert.ok(!r.hits.some(h=>h.knowledgeId==="K-H11-EXACT-001"),"知道编号不得绕过门店授权");
  const verify=await svc.verifyKnowledgeCitations({principal:outsider,refs:[{knowledgeId:"K-H11-EXACT-001",version:1,sourceVersion:"v1"}],scope:{projectIds:[PROJECT],storeIds:["store-b"],channels:[CHANNEL]}});
  assert.equal(verify.status,"rejected");
  assert.match(verify.mismatches[0]?.reason??"",/授权不覆盖/);
});

test("H11 同业务键同采集时间不同指标值冲突待核：不覆盖原值，无冲突字段仍只补缺",async()=>{
  const store=memStore();
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const first=await svc.ingestBusinessFact(fact({orders:10},NOW-1000,{evidenceId:"EV-a",sourceVersion:"src-a"}));
  assert.equal(first.status,"written");
  const conflict=await svc.ingestBusinessFact(fact({orders:12,complaints:3},NOW-1000,{evidenceId:"EV-b",sourceVersion:"src-b"}));
  assert.equal(conflict.status,"needs-check");
  assert.match(conflict.reason??"",/并发冲突待核/);
  assert.deepEqual(conflict.fieldConflicts?.map(x=>x.field),["orders"]);
  const rb=await store.readback("business",first.idemKey);
  assert.equal(rb.data.metrics.orders,10,"冲突字段必须保留原值");
  assert.equal(rb.data.metrics.complaints,3,"无冲突新字段仍可按字段补缺");
  assert.equal(rb.data.metricEvidence.complaints.evidenceId,"EV-b","补缺字段须保留自己的证据");
  assert.equal(rb.data.metricEvidence.orders.evidenceId,"EV-a","冲突字段证据不得被后来者覆盖");
});

test("H11 知识引用原件核验：同源同版本可通过；更正后旧版本失效，撤回后不得复用",async()=>{
  const store=memStore();
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  assert.equal((await svc.registerKnowledge(knowledgeInput())).status,"written");
  const input=()=>({principal:actor("02"),refs:[{knowledgeId:"K-H11-EXACT-001",version:1,sourceVersion:"v1"}],scope});
  const ok=await svc.verifyKnowledgeCitations(input());
  assert.equal(ok.status,"ok");
  assert.equal(ok.citations.length,1);
  assert.equal(ok.citations[0].matchedBy,"exact-id");
  await store.write("source-status","ticket|WO-H11",{sourceType:"ticket",sourceId:"WO-H11",status:"deleted",reason:"虚构来源撤下",effectiveAt:NOW,actorSeat:"03"},0);
  const deletedSource=await svc.verifyKnowledgeCitations(input());
  assert.equal(deletedSource.status,"rejected","依据来源撤下后引用不得复用");
  assert.match(deletedSource.mismatches[0]?.reason??"",/来源已删除或撤下/);
  const corr=await svc.correctKnowledge({knowledgeId:"K-H11-EXACT-001",correctionId:"C-H11-1",action:"correct",body:"更正后的复盘结论",reason:"虚构更正",actor:actor("03"),effectiveAt:NOW});
  assert.equal(corr.status,"written");
  const stale=await svc.verifyKnowledgeCitations(input());
  assert.equal(stale.status,"rejected","更正产生新版本后旧引用必须失效");
  assert.match(stale.mismatches[0]?.reason??"",/版本已过期|未复核通过/);
  const revoke=await svc.correctKnowledge({knowledgeId:"K-H11-EXACT-001",correctionId:"C-H11-2",action:"revoke",reason:"虚构撤回",actor:actor("03"),effectiveAt:NOW+1});
  assert.equal(revoke.status,"written");
  const revoked=await svc.verifyKnowledgeCitations(input());
  assert.equal(revoked.status,"rejected");
  assert.match(revoked.mismatches[0]?.reason??"",/失效|删除|撤下/);
});

test("H11 宿主授权引用核验接线：有效 grant 可核原件，缺/错授权与收窄范围 fail-closed",async()=>{
  const {host}=await makeHost();
  const seeded=await host.service().registerKnowledge(knowledgeInput({actor:bizActor("06")}));
  assert.equal(seeded.status,"written");
  const citations={seat:"02",grant:grant("02"),grants:GRANTS,refs:[{knowledgeId:"K-H11-EXACT-001",version:1,sourceVersion:"v1"}],scope};
  const ok=await host.verifyAuthorizedKnowledgeCitations(citations);
  assert.equal(ok.status,"ok");
  assert.equal(ok.citations[0]?.knowledgeId,"K-H11-EXACT-001");
  for(const [name,g] of [
    ["无 grant",undefined],
    ["未验证 grant",grant("02",{verified:false})],
    ["过期 grant",grant("02",{expiresAt:NOW-1})],
    ["夹具身份",grant("02",{verifier:"test-fixture"})],
  ]){
    const r=await host.verifyAuthorizedKnowledgeCitations({...citations,grant:g});
    assert.equal(r.status,"rejected",name);
    assert.match(r.reason??"",/缺授权证据|授权身份不齐/);
    assert.equal(r.citations.length,0);
  }
  const narrowed=await host.verifyAuthorizedKnowledgeCitations({...citations,grants:{projectIds:[PROJECT],storeIds:["store-b"],channels:[CHANNEL]}});
  assert.equal(narrowed.status,"rejected");
  assert.match(narrowed.mismatches[0]?.reason??"",/授权不覆盖/);
});

test("H11 宿主向量注入：授权检索可使用获准本地 Embedder；未注入时不冒充语义命中",async()=>{
  const {host}=await makeHost({embedder:fixtureEmbedder()});
  assert.equal((await host.service().registerKnowledge(knowledgeInput({actor:bizActor("06")}))).status,"written");
  const r=await host.searchAuthorizedKnowledge({seat:"02",grant:grant("02"),grants:GRANTS,query:"赠菜权益怎么提示",scope,limit:5});
  assert.equal(r.status,"ok");
  assert.equal(r.mode,"hybrid","注入可用 Embedder 后授权检索应走混合模式");
  assert.equal(r.semantic.available,true);
  assert.ok(r.hits.some(h=>h.knowledgeId==="K-H11-EXACT-001"&&h.semanticScore!==undefined));

  const plain=await makeHost();
  assert.equal((await plain.host.service().registerKnowledge(knowledgeInput({actor:bizActor("06")}))).status,"written");
  const degraded=await plain.host.searchAuthorizedKnowledge({seat:"02",grant:grant("02"),grants:GRANTS,query:"赠菜权益怎么提示",scope,limit:5});
  assert.equal(degraded.mode,"keyword-degraded");
  assert.match(degraded.semantic.degradedReason??"",/未配置获准语义向量模型/);
});

test("H11 只读核验命令接线：citations 参数进入宿主授权原件核验，不变成孤立 helper",async()=>{
  const script=await fs.readFile(fileURLToPath(new URL("../scripts/h49-knowledge-host-verify.mjs",import.meta.url)),"utf8");
  assert.match(script,/--citations/);
  assert.match(script,/verifyAuthorizedKnowledgeCitations\(citations\)/);
  assert.match(script,/citations 缺主线授权 grant/);
  assert.match(script,/绝不写入、绝不 flush、绝不入队/);
});
