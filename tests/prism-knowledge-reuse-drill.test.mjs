import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge"; export * from "./src/prism-knowledge-outbox"; export * from "./src/prism-knowledge-outbox-execution";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=1_797_690_000_000;
const WO="WO-H48-REUSE-001";
const K_RETRO="K-WO-H48-RETRO-v1";
const BUSINESS_TIME=Date.parse("2026-12-20T09:30:00+08:00");
const clone=v=>v==null?v:JSON.parse(JSON.stringify(v));

function memStore(){
  const rows=new Map();
  const key=(kind,id)=>kind+"|"+id;
  return {
    rows,
    async read(kind,id){return clone(rows.get(key(kind,id)))??null;},
    async write(kind,id,data,expectedRevision=0){
      const k=key(kind,id);const cur=rows.get(k);
      if((cur?.revision??0)!==expectedRevision)throw Object.assign(new Error("revision_conflict"),{code:"revision_conflict"});
      const rec={kind,idemKey:id,revision:(cur?.revision??0)+1,data:clone(data),updatedAt:NOW};
      rows.set(k,rec);return {revision:rec.revision};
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
const sourceRefs=[
  {type:"ticket",id:WO,label:"虚构工单",version:"v2",businessTime:BUSINESS_TIME},
  {type:"approval",id:"APR-WO-H48-001",label:"虚构审批",version:"v1",businessTime:BUSINESS_TIME-3_600_000},
];
function eventRaw(over={}){
  return {
    eventId:"E-WO-H48-APPROVAL",
    task:{decisionId:"D-WO-H48",taskId:"T-WO-H48-APPROVAL",version:2},
    kind:"approval",
    occurredAt:NOW-10_000,
    actor:actor("02"),
    scope,
    payload:{summary:"虚构工单审批通过：下一单沿用排队告知与先核门店口径",decision:"approve",fictional:true},
    sourceRefs:clone(sourceRefs),
    expectedRevision:2,
    ...over,
  };
}

test("同一虚构工单演练：审批沉淀→复盘知识→下一单授权检索→撤权删除失效与重建",async()=>{
  const store=memStore();
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"h48-reuse-drill-"));
  const pendingFile=path.join(dir,"pending.json");
  const queue=await p.createTrustedExecutionEventQueue({key:"h48-reuse-drill-key",filePath:pendingFile,now:()=>NOW,allowTestFixture:true});
  const flush=async()=>queue.flush(svc,store,{authorize:()=>true});
  const evidence={workOrder:WO,knowledgeId:K_RETRO,keyword:{},vector:{status:"unverified",reason:"本轮未接真实向量后端；不用 fixture/Apple 结果冒充五店机实证"},steps:{}};

  // 1) 审批沉淀：expectedRevision、来源业务时间与脱敏引用进入正式事件存储。
  const approval=await queue.enqueueExecutionEvent(eventRaw());
  assert.equal(approval.status,"queued");
  let report=await flush();
  assert.equal(report.confirmed,1);
  let eventRow=await store.read("event","E-WO-H48-APPROVAL");
  assert.equal(eventRow.data.expectedRevision,2,"expectedRevision 必须随事件存储");
  assert.equal(eventRow.data.sourceRefs[0].businessTime,BUSINESS_TIME,"来源业务时间必须保留");
  assert.equal(eventRow.data.sourceRefs[1].id,"APR-WO-H48-001");
  assert.ok(!JSON.stringify(eventRow.data).includes("token="),"来源引用不得夹带敏感查询串");

  // 来源引用敏感特征在写入前拒绝；payload 敏感沿用既有扫描。
  const dirtyRef=await svc.ingestExecutionEvent(eventRaw({
    eventId:"E-WO-H48-DIRTY-REF",
    sourceRefs:[{type:"ticket",id:WO,url:"https://example.invalid/path?token=abc123",businessTime:BUSINESS_TIME}],
  }));
  assert.equal(dirtyRef.status,"rejected");
  assert.match(dirtyRef.reason,/敏感/);

  // 2) 复盘知识登记：knowledgeId 正式入库，sourceRefs 业务时间进入命中证据。
  const knowledge=await svc.registerKnowledge({
    knowledgeId:K_RETRO,
    task:{decisionId:"D-WO-H48",taskId:"T-WO-H48-RETRO",version:1},
    layer:"project",
    title:"虚构工单审批沉淀：排队先告知再等位",
    body:"虚构复盘：审批通过后，下一单沿用“先告知排队口径、先核门店再引用”的沉淀结论；仅作资料，不构成授权。",
    applicability:{projects:["h48"],stores:["store-a"],channels:["douyin"],validFrom:NOW-86_400_000},
    review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW-5_000,note:"虚构03复核"},
    permission:{projects:["h48"],stores:["store-a"],channels:["douyin"],seats:["02","04"]},
    sourceRefs:clone(sourceRefs),
    actor:actor("02"),
  });
  assert.equal(knowledge.status,"written");
  evidence.steps.registerKnowledge=knowledge;

  // 3) 复盘/下一单关联字段：relations 走同一事件契约与去重冲突。
  const retro=await queue.enqueueExecutionEvent(eventRaw({
    eventId:"E-WO-H48-RETRO",
    task:{decisionId:"D-WO-H48",taskId:"T-WO-H48-RETRO",version:1},
    kind:"retrospective",
    payload:{summary:"虚构工单复盘完成，沉淀排队告知口径",fictional:true},
    relations:{knowledgeIds:[K_RETRO],resultRef:`knowledge|${K_RETRO}|v1`},
  }));
  assert.equal(retro.status,"queued");
  const next=await queue.enqueueExecutionEvent(eventRaw({
    eventId:"E-WO-H48-NEXT-ACTION",
    task:{decisionId:"D-WO-H48-NEXT",taskId:"T-WO-H48-NEXT",version:1},
    kind:"next-action",
    occurredAt:NOW-8_000,
    payload:{summary:"虚构下一单授权检索并引用复盘知识",fictional:true},
    relations:{knowledgeIds:[K_RETRO],nextTaskId:"T-WO-H48-NEXT-2",resultRef:"usage|D-WO-H48-NEXT/T-WO-H48-NEXT"},
  }));
  assert.equal(next.status,"queued");
  report=await flush();
  assert.equal(report.confirmed,2);
  const retroRow=await store.read("event","E-WO-H48-RETRO");
  const nextRow=await store.read("event","E-WO-H48-NEXT-ACTION");
  assert.deepEqual(retroRow.data.relations.knowledgeIds,[K_RETRO]);
  assert.equal(retroRow.data.relations.resultRef,`knowledge|${K_RETRO}|v1`);
  assert.equal(nextRow.data.relations.nextTaskId,"T-WO-H48-NEXT-2");
  assert.equal(nextRow.data.relations.resultRef,"usage|D-WO-H48-NEXT/T-WO-H48-NEXT");

  // 同 eventId 仅改 relations：正式存储按完整载荷冲突，不按幂等吞掉。
  const conflict=await svc.ingestExecutionEvent(eventRaw({
    eventId:"E-WO-H48-RETRO",
    task:{decisionId:"D-WO-H48",taskId:"T-WO-H48-RETRO",version:1},
    kind:"retrospective",
    payload:{summary:"虚构工单复盘完成，沉淀排队告知口径",fictional:true},
    relations:{knowledgeIds:[K_RETRO],resultRef:`knowledge|${K_RETRO}|v2-changed`},
  }));
  assert.equal(conflict.status,"conflict");

  // 4) 下一单授权检索：关键词证据分列；无真实向量后端时 semantic 明确降级未验。
  const ctx=await svc.buildModelContext({
    principal:actor("04"),
    query:"排队告知 审批 复盘",
    scope:{...scope,layers:["project"]},
    limit:5,
    usageTask:{decisionId:"D-WO-H48-NEXT",taskId:"T-WO-H48-NEXT",version:1},
  });
  assert.equal(ctx.status,"ok");
  assert.equal(ctx.mode,"keyword-degraded","无真实向量后端必须标记关键词降级");
  assert.match(ctx.semantic.degradedReason??"",/未配置|不可用/);
  const hit=ctx.citations.find(h=>h.knowledgeId===K_RETRO);
  assert.ok(hit,"下一单授权范围内必须命中复盘知识");
  assert.ok(hit.keywordScore>0,"关键词证据必须分列");
  assert.equal(hit.semanticScore,undefined,"无向量后端不得伪造 semanticScore");
  assert.equal(hit.businessTime,BUSINESS_TIME,"命中须带来源业务时间");
  const kRow=await store.read("knowledge",K_RETRO);
  assert.equal(kRow.data.usage.length,1,"usage 结果回写只应一条");
  assert.equal(kRow.data.usage[0].decisionId,"D-WO-H48-NEXT");
  assert.equal(kRow.data.usage[0].taskId,"T-WO-H48-NEXT");
  const afterUsage=await svc.searchKnowledge({principal:actor("04"),query:"排队告知 审批 复盘",scope:{...scope,layers:["project"]},limit:5});
  const usedHit=afterUsage.hits.find(h=>h.knowledgeId===K_RETRO);
  assert.ok(usedHit?.usedByTaskIds.includes("D-WO-H48-NEXT/T-WO-H48-NEXT"),"结果回写 usage 必须可追溯");
  evidence.keyword={mode:ctx.mode,semantic:ctx.semantic,hit:{knowledgeId:hit.knowledgeId,version:hit.version,keywordScore:hit.keywordScore,semanticScore:hit.semanticScore,businessTime:hit.businessTime,usedByTaskIds:usedHit.usedByTaskIds}};
  evidence.steps.modelContext=ctx;

  // 5) 撤权删除：旧索引立即失效；新实例重建仍不复活。
  const del=await svc.correctKnowledge({knowledgeId:K_RETRO,correctionId:"C-WO-H48-DEL",action:"delete",reason:"虚构工单授权删除演练",actor:actor("03"),effectiveAt:NOW});
  assert.equal(del.status,"written");
  const afterDelete=await svc.searchKnowledge({principal:actor("04"),query:"排队告知 审批 复盘",scope:{...scope,layers:["project"]},limit:5});
  assert.equal(afterDelete.hits.length,0,"删除后旧索引不得返回");
  const svc2=p.createKnowledgeService({store,now:()=>NOW});
  const rebuild=await svc2.rebuildIndex({principal:actor("03")});
  assert.equal(rebuild.status,"ok");
  assert.equal(rebuild.activeEntries,0,"重建后已删除知识不得计为 active");
  const afterRebuild=await svc2.searchKnowledge({principal:actor("04"),query:"排队告知 审批 复盘",scope:{...scope,layers:["project"]},limit:5});
  assert.equal(afterRebuild.hits.length,0,"重建索引不得复活已删除知识");
  evidence.steps.delete={correction:del,rebuild,afterDeleteHits:afterDelete.hits.length,afterRebuildHits:afterRebuild.hits.length};
  evidence.pass=true;

  if(process.env.H48_REUSE_EVIDENCE_DIR){
    const outDir=process.env.H48_REUSE_EVIDENCE_DIR;
    await fs.mkdir(outDir,{recursive:true});
    await fs.writeFile(path.join(outDir,"h48-knowledge-reuse-drill.json"),JSON.stringify(evidence,null,2),"utf8");
  }
});
