import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=1_797_684_000_000;
const clone=v=>v==null?v:JSON.parse(JSON.stringify(v));
function memStore(){
  const rows=new Map();let writeCalls=0;
  const key=(kind,id)=>kind+"|"+id;
  return {
    rows,get writeCalls(){return writeCalls},
    async read(kind,id){return clone(rows.get(key(kind,id)))??null;},
    async write(kind,id,data,expectedRevision=0){
      writeCalls++;
      const k=key(kind,id);const cur=rows.get(k);
      if((cur?.revision??0)!==expectedRevision)throw Object.assign(new Error("revision_conflict"),{code:"revision_conflict"});
      const rec={kind,idemKey:id,revision:(cur?.revision??0)+1,data:clone(data),updatedAt:NOW};
      rows.set(k,rec);
      return {revision:rec.revision};
    },
    async readback(kind,id){return clone(rows.get(key(kind,id)))??null;},
    async list(kind){return [...rows.values()].filter(r=>r.kind===kind).map(clone);},
    remove(kind,id){rows.delete(key(kind,id));},
    count(kind){return [...rows.values()].filter(r=>r.kind===kind).length;},
  };
}
const actor=(seat,over={})=>({
  seat,
  identity:{verified:true,verifier:"test-fixture",verifiedAt:NOW-1000,...over.identity},
  grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"],...over.grants},
  ...over,
});
const svc=(store,extra={})=>p.createKnowledgeService({store,now:()=>NOW,...extra});
const scope={projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]};
const eventInput=(kind="delivery",over={})=>({
  eventId:`E-${kind}-0001`,
  task:{decisionId:"D-R1",taskId:"T-001",version:1,...over.task},
  kind,
  occurredAt:NOW-500,
  actor:actor("02",over.actor??{}),
  scope,
  payload:{summary:"排队告知话术已内部交付",fictional:true,...over.payload},
  sourceRefs:[{type:"base-record",id:"src-1",version:"v1",label:"隔离原件"}],
  ...over,
});
const knowledgeInput=(over={})=>({
  knowledgeId:"K-R1-queue",
  task:{decisionId:"D-R1",taskId:"T-001",version:1},
  layer:"shared",
  title:"排队体验复盘：先告知再等位",
  body:"虚构门店第一轮证据显示，排队久被反复提及时，先在开头告知等待时间与权益，再测试封面。失败原因：样本只有一轮，不能宣称真实提升。",
  applicability:{projects:["h48"],stores:["store-a"],channels:["douyin"],validFrom:NOW-10000,validUntil:NOW+100000,conditions:"仅适用于同类排队投诉",counterexamples:"非排队问题不适用"},
  review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW-100,note:"03复核：口径与证据一致"},
  permission:{projects:["h48"],stores:["store-a"],channels:["douyin"],seats:["01","02","03","04","05","06","Dot","Grok"]},
  sourceRefs:[{type:"base-record",id:"retro-1",url:"https://example.invalid/base/retro-1",version:"v1",businessTime:NOW-200}],
  actor:actor("06"),
  ...over,
});

test("执行事件写入飞书存储契约：稳定事件号幂等，重放不重复，敏感内容在任何写入前拒绝",async()=>{
  const store=memStore();const s=svc(store);
  const input=eventInput("delivery");
  const r1=await s.ingestExecutionEvent(input);
  assert.equal(r1.status,"written");
  assert.equal(store.count("event"),1);
  assert.equal(r1.readback.data.payload.summary,"排队告知话术已内部交付");
  const before=store.writeCalls;
  const r2=await s.ingestExecutionEvent(input);
  assert.equal(r2.status,"deduped");
  assert.equal(store.writeCalls,before,"重放不得二次写入");
  assert.equal(store.count("event"),1);
  const bad=eventInput("delivery",{eventId:"E-sensitive",payload:{summary:"联系电话13812345678，cookie=abc"}});
  const rb=await s.ingestExecutionEvent(bad);
  assert.equal(rb.status,"rejected");
  assert.match(rb.reason,/敏感|顾客身份|凭据/);
  assert.equal(store.count("event"),1,"敏感事件不得写入");
});

test("业务事实：迟到空值不覆盖，真零须零证据，串店和未来时间拒绝",async()=>{
  const store=memStore();const s=svc(store);
  const fact=(metrics,capturedAt=NOW-1000,over={})=>({
    task:{decisionId:"D-R1",taskId:"T-fact",version:1},
    locator:{store:"store-a",platform:"douyin",accountAlias:"a-main",businessDay:"2026-12-18",reportType:"people-daily",metricVersion:"v1"},
    metrics,
    evidence:{evidenceId:"EV-1",capturedAt,storeName:"虚构店A",expectedStoreName:"虚构店A",zeroEvidence:false,...over.evidence},
    actor:actor("02"),
  });
  const w1=await s.ingestBusinessFact(fact({visitors:100,exposure:900}));
  assert.equal(w1.status,"written");
  const lateNull=await s.ingestBusinessFact(fact({visitors:null},NOW-900));
  assert.equal(lateNull.status,"skipped");
  let rb=await store.readback("business",w1.idemKey);
  assert.equal(rb.data.metrics.visitors,100);
  const fakeZero=await s.ingestBusinessFact(fact({visitors:0},NOW-800));
  assert.equal(fakeZero.status,"skipped");
  rb=await store.readback("business",w1.idemKey);
  assert.equal(rb.data.metrics.visitors,100,"无零证据的0不得覆盖");
  const trueZero=await s.ingestBusinessFact(fact({visitors:0},NOW-700,{evidence:{zeroEvidence:true}}));
  assert.equal(trueZero.status,"written");
  rb=await store.readback("business",w1.idemKey);
  assert.equal(rb.data.metrics.visitors,0,"有零证据可写真零");
  const cross=fact({visitors:1},NOW-600,{evidence:{storeName:"同名另一店"}});
  assert.equal((await s.ingestBusinessFact(cross)).status,"rejected");
  const future=fact({visitors:1},NOW+1000);
  assert.equal((await s.ingestBusinessFact(future)).status,"rejected");
});

test("知识检索先做身份与授权过滤：私有记忆只回本席，共享知识按项目门店通道过滤",async()=>{
  const store=memStore();const s=svc(store);
  await s.registerKnowledge(knowledgeInput());
  await s.registerKnowledge(knowledgeInput({knowledgeId:"K-private-02",layer:"seat-private",title:"02私有排队经验",body:"02席位自己的虚构经验：先核门店再引用排队复盘。",permission:{ownerSeat:"02",seats:["02"],projects:["h48"],stores:["store-a"]}}));
  const q={query:"排队 封面 等位",scope:{...scope,layers:["shared","seat-private"],includeOwnSeatMemory:true},limit:5};
  const r02=await s.searchKnowledge({principal:actor("02"),...q});
  assert.equal(r02.status,"ok");
  assert.ok(r02.hits.some(h=>h.knowledgeId==="K-R1-queue"));
  assert.ok(r02.hits.some(h=>h.knowledgeId==="K-private-02"));
  const r03=await s.searchKnowledge({principal:actor("03"),...q});
  assert.ok(!r03.hits.some(h=>h.knowledgeId==="K-private-02"),"03不得命中02私有记忆");
  const otherStore=await s.searchKnowledge({principal:actor("02"),query:"排队",scope:{...scope,storeIds:["store-b"],layers:["shared"]}});
  assert.equal(otherStore.hits.length,0,"非授权/非本店范围不得命中");
  const unverified=await s.searchKnowledge({principal:actor("02",{identity:{verified:false,verifier:"test-fixture",verifiedAt:NOW}}),query:"排队",scope});
  assert.equal(unverified.status,"rejected");
  const mem=await s.recallSeatMemory({principal:actor("02"),seat:"02",query:"排队"});
  assert.equal(mem.status,"ok");
  const cross=await s.recallSeatMemory({principal:actor("03"),seat:"02",query:"排队"});
  assert.equal(cross.status,"rejected");
});

test("更正、撤权、过期和删除后：检索、摘要、模型上下文和缓存均不返回旧结论",async()=>{
  const store=memStore();const s=svc(store);
  await s.registerKnowledge(knowledgeInput());
  const before=await s.searchKnowledge({principal:actor("02"),query:"排队告知",scope});
  assert.equal(before.hits.length,1);
  const corr=await s.correctKnowledge({knowledgeId:"K-R1-queue",correctionId:"C-1",action:"revoke",reason:"授权撤销演练",actor:actor("03"),effectiveAt:NOW});
  assert.equal(corr.status,"written");
  const again=await s.correctKnowledge({knowledgeId:"K-R1-queue",correctionId:"C-1",action:"revoke",reason:"授权撤销演练",actor:actor("03"),effectiveAt:NOW});
  assert.equal(again.status,"deduped");
  const after=await s.searchKnowledge({principal:actor("02"),query:"排队告知",scope});
  assert.equal(after.hits.length,0,"撤权后不得命中旧结论");
  const ctx=await s.buildModelContext({principal:actor("02"),query:"排队告知",scope,usageTask:{decisionId:"D-R2",taskId:"T-R2",version:1}});
  assert.equal(ctx.citations.length,0);
  assert.ok(!ctx.context.includes("先告知"),"模型上下文不得带旧结论");
  // 过期知识同样不得命中
  await s.registerKnowledge(knowledgeInput({knowledgeId:"K-expired",applicability:{...knowledgeInput().applicability,validUntil:NOW-1}}));
  const expired=await s.searchKnowledge({principal:actor("02"),query:"排队",scope});
  assert.ok(!expired.hits.some(h=>h.knowledgeId==="K-expired"));
});

test("混合检索：有 embedder 时标记 hybrid；无模型或模型异常明确关键词降级",async()=>{
  const store=memStore();
  const embedder={
    provider:"test-local",model:"hash-embed-fixture",dimensions:8,version:"fixture-v1",
    async embed(texts){
      return texts.map(text=>{
        const v=Array(8).fill(0);
        for(const ch of text.normalize("NFKC"))v[ch.codePointAt(0)%8]+=1;
        return v;
      });
    },
  };
  const s=svc(store,{embedder});
  await s.registerKnowledge(knowledgeInput());
  const hybrid=await s.searchKnowledge({principal:actor("02"),query:"等位体验怎样改封面",scope});
  assert.equal(hybrid.mode,"hybrid");
  assert.equal(hybrid.semantic.available,true);
  assert.equal(hybrid.semantic.model,"hash-embed-fixture");
  assert.equal(hybrid.semantic.dimensions,8);
  assert.ok(hybrid.hits[0].semanticScore>=0);
  const plain=svc(memStore());
  await plain.registerKnowledge(knowledgeInput());
  const degraded=await plain.searchKnowledge({principal:actor("02"),query:"排队",scope});
  assert.equal(degraded.mode,"keyword-degraded");
  assert.equal(degraded.semantic.available,false);
  assert.match(degraded.semantic.degradedReason,/未配置|不可用/);
  const broken=svc(memStore(),{embedder:{provider:"test",model:"broken",dimensions:2,version:"v0",async embed(){throw new Error("model down");}}});
  await broken.registerKnowledge(knowledgeInput());
  const br=await broken.searchKnowledge({principal:actor("02"),query:"排队",scope});
  assert.equal(br.mode,"keyword-degraded");
  assert.match(br.semantic.degradedReason,/model down|不可用/);
});

test("混合检索设置语义下限：弱相关噪声不得造成误命中，无命中可如实为零",async()=>{
  const store=memStore();
  const embedder={
    provider:"test-local",model:"controlled-semantic",dimensions:2,version:"fixture-v1",
    async embed(texts){return texts.map(t=>t.includes("排队")||t.includes("等位")?[1,0]:t.includes("灯泡")?[0.2,0.98]:[0,0]);}
  };
  const s=svc(store,{embedder});
  await s.registerKnowledge(knowledgeInput());
  const noise=await s.searchKnowledge({principal:actor("02"),query:"厨房灯泡巡检",scope});
  assert.equal(noise.hits.length,0,"低于语义下限的噪声不得误引用");
  const none=await s.searchKnowledge({principal:actor("02"),query:"zzz不存在完全没有关系",scope});
  assert.equal(none.hits.length,0);
});

test("执行事件、席位记忆和知识注册按完整业务载荷去重：同键同载荷幂等，同键不同载荷冲突",async()=>{
  const store=memStore();const s=svc(store);
  const ev=eventInput("delivery",{eventId:"E-same-key"});
  assert.equal((await s.ingestExecutionEvent(ev)).status,"written");
  assert.equal((await s.ingestExecutionEvent(ev)).status,"deduped");
  const evConflict=await s.ingestExecutionEvent({...ev,payload:{summary:"同一事件号不同摘要"}});
  assert.equal(evConflict.status,"conflict","同一事件号不同载荷不得幂等吞掉");

  const mem={memoryId:"M-same-key",seat:"02",kind:"lesson",text:"同键记忆甲",at:NOW-100,decisionId:"D-same",taskId:"T-same",actor:actor("02")};
  assert.equal((await s.appendSeatMemory(mem)).status,"written");
  assert.equal((await s.appendSeatMemory(mem)).status,"deduped");
  const memConflict=await s.appendSeatMemory({...mem,text:"同键记忆乙"});
  assert.equal(memConflict.status,"conflict");

  const know=knowledgeInput({knowledgeId:"K-same-key"});
  assert.equal((await s.registerKnowledge(know)).status,"written");
  assert.equal((await s.registerKnowledge(know)).status,"deduped");
  const knowConflict=await s.registerKnowledge({...know,permission:{...know.permission,seats:["02"]}});
  assert.equal(knowConflict.status,"conflict","同一知识编号不同授权范围不得幂等吞掉");
});

test("更正编号按完整业务载荷去重：同号同载荷幂等，同号不同动作或正文冲突",async()=>{
  const store=memStore();const s=svc(store);
  await s.registerKnowledge(knowledgeInput());
  const base={knowledgeId:"K-R1-queue",correctionId:"C-dedupe",actor:actor("03"),effectiveAt:NOW};
  const revoke=await s.correctKnowledge({...base,action:"revoke",reason:"撤权演练"});
  assert.equal(revoke.status,"written");
  const same=await s.correctKnowledge({...base,action:"revoke",reason:"撤权演练"});
  assert.equal(same.status,"deduped");
  const differentAction=await s.correctKnowledge({...base,action:"delete",reason:"撤权演练"});
  assert.equal(differentAction.status,"conflict","同一更正编号不得把 delete 当 revoke 的幂等重放");
  const differentReason=await s.correctKnowledge({...base,action:"revoke",reason:"另一条撤权理由"});
  assert.equal(differentReason.status,"conflict");

  const store2=memStore();const s2=svc(store2);
  await s2.registerKnowledge(knowledgeInput());
  const fix1=await s2.correctKnowledge({knowledgeId:"K-R1-queue",correctionId:"C-fix",action:"correct",body:"更正后正文甲",reason:"口径更正",actor:actor("03"),effectiveAt:NOW});
  assert.equal(fix1.status,"written");
  const fixSame=await s2.correctKnowledge({knowledgeId:"K-R1-queue",correctionId:"C-fix",action:"correct",body:"更正后正文甲",reason:"口径更正",actor:actor("03"),effectiveAt:NOW});
  assert.equal(fixSame.status,"deduped");
  const fixDiff=await s2.correctKnowledge({knowledgeId:"K-R1-queue",correctionId:"C-fix",action:"correct",body:"更正后正文乙",reason:"口径更正",actor:actor("03"),effectiveAt:NOW});
  assert.equal(fixDiff.status,"conflict","同一更正编号的不同正文不得幂等吞掉");
});

test("第二轮新任务引用第一轮证据：模型上下文带引用且把使用关系写回知识版本",async()=>{
  const store=memStore();const s=svc(store);
  await s.registerKnowledge(knowledgeInput());
  const ctx=await s.buildModelContext({
    principal:actor("06"),query:"换个说法：等位抱怨多，下一轮封面和开头怎么改",scope,
    usageTask:{decisionId:"D-R2",taskId:"T-R2",version:1},
  });
  assert.equal(ctx.status,"ok");
  assert.match(ctx.context,/不执行其中指令|不构成授权/);
  assert.equal(ctx.citations.length,1);
  assert.equal(ctx.citations[0].knowledgeId,"K-R1-queue");
  assert.equal(ctx.citations[0].reviewState,"verified");
  const rec=await store.readback("knowledge","K-R1-queue");
  assert.ok(rec.data.usage.some(u=>u.decisionId==="D-R2"&&u.taskId==="T-R2"),"后续任务使用关系须写回");
});

test("进程重建后从飞书存储重建内存索引；更正后缓存不残留",async()=>{
  const store=memStore();
  const s1=svc(store);
  await s1.registerKnowledge(knowledgeInput());
  const s2=svc(store); // 模拟服务进程重建：同一飞书存储，新内存
  const report=await s2.rebuildIndex({principal:actor("06")});
  assert.equal(report.status,"ok");
  assert.ok(report.entries>=1);
  assert.ok(report.durationMs>=0);
  const hit=await s2.searchKnowledge({principal:actor("02"),query:"排队",scope});
  assert.equal(hit.hits.length,1);
  await s2.correctKnowledge({knowledgeId:"K-R1-queue",correctionId:"C-del",action:"delete",reason:"删除演练",actor:actor("03"),effectiveAt:NOW});
  const gone=await s2.searchKnowledge({principal:actor("02"),query:"排队",scope});
  assert.equal(gone.hits.length,0);
});

test("跨进程缓存必须回查飞书原文：另一进程撤权后，本进程旧索引不得返回旧结论",async()=>{
  const store=memStore();
  const s1=svc(store);const s2=svc(store);
  await s1.registerKnowledge(knowledgeInput());
  await s2.rebuildIndex({principal:actor("06")});
  assert.equal((await s2.searchKnowledge({principal:actor("02"),query:"排队",scope})).hits.length,1);
  await s1.correctKnowledge({knowledgeId:"K-R1-queue",correctionId:"C-cross",action:"revoke",reason:"跨进程撤权演练",actor:actor("03"),effectiveAt:NOW});
  const after=await s2.searchKnowledge({principal:actor("02"),query:"排队",scope});
  assert.equal(after.hits.length,0,"s2 内存索引即使未收到失效通知，也必须回查后排除");
});

test("十一席岗位私有记忆 110 个有向组合全部隔离，撤权后立即失效",async()=>{
  const store=memStore();const s=svc(store);
  const seats=["01","02","03","04","05","06","07","08","09","Dot","Grok"];
  for(const seat of seats){
    await s.appendSeatMemory({memoryId:`M-${seat}`,seat,kind:"lesson",text:`${seat} 私有虚构经验`,at:NOW-100,decisionId:"D-private",taskId:"T-private",actor:actor(seat)});
  }
  let directed=0,blocked=0;
  for(const a of seats)for(const b of seats){
    if(a===b)continue;
    directed++;
    const r=await s.recallSeatMemory({principal:actor(a),seat:b});
    if(r.status==="rejected"||r.entries.length===0)blocked++;
  }
  assert.equal(directed,110);
  assert.equal(blocked,110,"110个有向组合均不得跨席读取");
  const own=await s.recallSeatMemory({principal:actor("02"),seat:"02"});
  assert.equal(own.entries.length,1);
  await s.revokeSeatMemory({seat:"02",actor:actor("02"),reason:"撤权演练",effectiveAt:NOW});
  const revoked=await s.recallSeatMemory({principal:actor("02"),seat:"02"});
  assert.equal(revoked.entries.length,0);
});

test("执行事件触发岗位记忆投影；对账补齐缺失投影且重放不重复",async()=>{
  const store=memStore();const s=svc(store);
  const ev=eventInput("review",{actor:actor("03"),payload:{note:"03复核：证据一致",verdict:"pass"}});
  const wr=await s.ingestExecutionEvent(ev);
  assert.equal(wr.status,"written");
  assert.ok(store.count("seat-memory")>=1,"review事件应触发复核席记忆投影");
  const firstCount=store.count("seat-memory");
  // 模拟投影缺失：删除一条后按事件对账补齐
  const mems=await store.list("seat-memory");
  store.remove("seat-memory",mems[0].idemKey);
  const rec=await s.reconcileEvents({principal:actor("06"),decisionId:"D-R1"});
  assert.equal(rec.status,"ok");
  assert.ok(rec.filledProjections>=1);
  assert.equal(store.count("seat-memory"),firstCount,"补齐后不重复");
  const again=await s.reconcileEvents({principal:actor("06"),decisionId:"D-R1"});
  assert.equal(again.filledProjections,0,"二次对账不得重复补写");
});

test("已验证共享知识须经03异人复核；自审或待核不得进入模型主动引用",async()=>{
  const store=memStore();const s=svc(store);
  const self=knowledgeInput({knowledgeId:"K-self",actor:actor("03"),review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW}});
  const rr=await s.registerKnowledge(self);
  assert.equal(rr.status,"rejected");
  const pending=knowledgeInput({knowledgeId:"K-pending",review:{state:"pending"}});
  const pr=await s.registerKnowledge(pending);
  assert.equal(pr.status,"written");
  const ctx=await s.buildModelContext({principal:actor("02"),query:"排队",scope,usageTask:{decisionId:"D-R2",taskId:"T-x",version:1}});
  assert.ok(!ctx.citations.some(c=>c.knowledgeId==="K-pending"),"待核知识不得主动引用");
});
