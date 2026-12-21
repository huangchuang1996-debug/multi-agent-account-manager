import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H53D-R：lookupRetrospective 契约测试。覆盖本卡要求：按 decisionId/taskId 核对
// 已复核复盘、有效来源、项目门店渠道与岗位授权、撤权及跨渠道不可见、角色与
// 试验环境隔离、同单 JSON 重放去重。全部离线虚构，内存替身只是 KnowledgeStore
// 接口的测试替身；事件形状镜像 C08→C10 绑定片段产出的复盘事件。

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=1_797_760_000_000;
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
const svc=(store)=>p.createKnowledgeService({store,now:()=>NOW});
function bizActor(seat,over={}){
  const {identity:io={},grants:go={},...rest}=over;
  return {
    seat,
    identity:{verified:true,verifier:"lark-user",subjectId:`ou-h53d-${seat}`,verifiedAt:NOW-1000,...io},
    grants:{projectIds:["h53d"],storeIds:["store-a"],channels:["hive-lab"],...go},
    ...rest,
  };
}
function fixtureActor(seat,over={}){
  const a=bizActor(seat,over);
  a.identity={...a.identity,verifier:"test-fixture"};
  return a;
}
// 镜像绑定片段 adaptC08Retrospective 的产出形状：kind retrospective + scope + relations。
function retroEvent(over={}){
  return {
    eventId:"R-D1-WO1",
    task:{decisionId:"D-1",taskId:"WO-1",version:1},
    kind:"retrospective",
    occurredAt:NOW-300,
    actor:bizActor("03"),
    scope:{projectIds:["h53d"],storeIds:["store-a"],channels:["hive-lab"]},
    payload:{summary:"排队差评下降",reviewVerdict:"pass"},
    sourceRefs:[{type:"artifact",id:"att-1",version:"g1",businessTime:NOW-400,label:"msg::att-1"}],
    ...over,
  };
}
function retroKnowledge(over={}){
  return {
    knowledgeId:"K-RETRO-1",
    layer:"project",
    title:"排队演练决策 复盘",
    body:"复盘结论：排队超过二十分钟先告知等待时间与赠菜权益，差评下降。",
    applicability:{projects:["h53d"],stores:["store-a"],channels:["hive-lab"],validFrom:NOW-10000},
    review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW-500,note:"03虚构复核"},
    permission:{projects:["h53d"],stores:["store-a"],channels:["hive-lab"],seats:["01","02","03","04","05","06"],shared:true},
    sourceRefs:[{type:"decision",id:"D-1",label:"拍板决策",version:"v1"},{type:"artifact",id:"att-1",version:"g1",businessTime:NOW-400}],
    actor:bizActor("06"),
    ...over,
  };
}
async function seedLinked(s,{knowledgeOver={},link=true}={}){
  const wr=await s.registerKnowledge(clone(retroKnowledge(knowledgeOver)));
  assert.equal(wr.status,"written");
  const ev=retroEvent(link?{relations:{knowledgeIds:["K-RETRO-1"]}}:{});
  const er=await s.ingestExecutionEvent(clone(ev));
  assert.equal(er.status,"written");
}

test("H53D 按 decisionId/taskId 核对：只回本决策事件、按时间排序、taskId 可收窄",async()=>{
  const s=svc(memStore());
  for(const [eventId,taskId,at] of [["R-D1-WO1","WO-1",NOW-300],["R-D1-WO2","WO-2",NOW-200],["R-D2-WO1","WO-1",NOW-100]]){
    const decisionId=eventId.startsWith("R-D2")?"D-2":"D-1";
    const r=await s.ingestExecutionEvent(clone(retroEvent({eventId,task:{decisionId,taskId,version:1},occurredAt:at})));
    assert.equal(r.status,"written");
  }
  const all=await s.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",now:NOW});
  assert.equal(all.status,"ok");
  assert.deepEqual(all.events.map(e=>e.eventId),["R-D1-WO1","R-D1-WO2"],"只回 D-1 且按发生时间排序");
  const narrow=await s.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",taskId:"WO-2",now:NOW});
  assert.deepEqual(narrow.events.map(e=>e.eventId),["R-D1-WO2"],"taskId 收窄到对应工单");
  for(const bad of [
    ["缺 decisionId",{principal:bizActor("02"),decisionId:"",now:NOW},/决策编号/],
    ["身份未验证",{principal:bizActor("02",{identity:{verified:false}}),decisionId:"D-1",now:NOW},/身份/],
    ["身份过期",{principal:bizActor("02",{identity:{expiresAt:NOW-1}}),decisionId:"D-1",now:NOW},/过期/],
  ]){
    const r=await s.lookupRetrospective(bad[1]);
    assert.equal(r.status,"rejected",bad[0]);
    assert.match(r.reason??"",bad[2]);
    assert.deepEqual(r.events,[]);
    assert.deepEqual(r.citations,[]);
  }
});

test("H53D 已复核复盘引用：relations 链接的已核知识入引用，未复核不入",async()=>{
  const s=svc(memStore());
  await seedLinked(s);
  const look=await s.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",taskId:"WO-1",now:NOW});
  assert.equal(look.status,"ok");
  assert.equal(look.events[0]?.sourceRefs[0]?.id,"att-1","事件保留可回查来源");
  const cit=look.citations.find(c=>c.knowledgeId==="K-RETRO-1");
  assert.ok(cit,"已核复盘知识应入引用");
  assert.equal(cit.reviewState,"verified");
  assert.ok((cit.sourceRefs??[]).some(r=>r.id==="D-1"),"引用保留来源链");

  const s2=svc(memStore());
  await seedLinked(s2,{knowledgeOver:{review:{state:"pending",note:"待核"}}});
  const look2=await s2.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",taskId:"WO-1",now:NOW});
  assert.ok(!look2.citations.some(c=>c.knowledgeId==="K-RETRO-1"),"未复核知识不得入引用");
  assert.equal(look2.events.length,1,"事件证据链仍可见");
});

test("H53D 有效来源：来源删除后引用过滤，全删则引用消失，部分删除保留余链",async()=>{
  const store=memStore();
  const s=svc(store);
  await seedLinked(s);
  const before=await s.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",now:NOW});
  assert.equal(before.citations.length,1);
  assert.ok(before.citations[0].sourceRefs.some(r=>r.id==="att-1"));
  // 部分删除：artifact 来源被删，知识仍剩 decision 来源，引用保留但 att-1 链清除。
  await store.write("source-status","artifact|att-1",{sourceType:"artifact",sourceId:"att-1",status:"deleted",reason:"虚构来源删除",effectiveAt:NOW-10,actorSeat:"03"},0);
  const partial=await s.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",now:NOW});
  const cit=partial.citations.find(c=>c.knowledgeId==="K-RETRO-1");
  assert.ok(cit,"剩余来源仍有效时引用保留");
  assert.ok(!cit.sourceRefs.some(r=>r.id==="att-1"),"已删来源不得出现在引用链");
  assert.ok(cit.sourceRefs.some(r=>r.id==="D-1"),"未删来源保留");
  const ev=partial.events.find(e=>e.eventId==="R-D1-WO1");
  assert.ok(!ev.sourceRefs.some(r=>r.id==="att-1"),"事件的已删来源同样过滤");
  // 全部删除：decision 来源也被删后，引用整条消失。
  await store.write("source-status","decision|D-1",{sourceType:"decision",sourceId:"D-1",status:"deleted",reason:"虚构来源删除",effectiveAt:NOW-5,actorSeat:"03"},0);
  const gone=await s.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",now:NOW});
  assert.ok(!gone.citations.some(c=>c.knowledgeId==="K-RETRO-1"),"有效来源为零的已核知识不得入引用");
  assert.equal(gone.events.length,1,"事件证据链本身仍按授权可见");
});

test("H53D 项目门店渠道与岗位授权：跨渠道/越权项目/非授权席位均不可见",async()=>{
  const s=svc(memStore());
  await seedLinked(s);
  await s.ingestExecutionEvent(clone(retroEvent({eventId:"R-D1-WO-OTHER",task:{decisionId:"D-1",taskId:"WO-O",version:1},scope:{projectIds:["h53d"],storeIds:["store-a"],channels:["other-lab"]},actor:bizActor("03",{grants:{channels:["other-lab"]}})})));
  const lab=await s.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",now:NOW});
  assert.ok(!lab.events.some(e=>e.eventId==="R-D1-WO-OTHER"),"跨渠道事件对本渠道主体不可见");
  assert.ok(lab.events.some(e=>e.eventId==="R-D1-WO1"),"本渠道事件可见");
  const other=await s.lookupRetrospective({principal:bizActor("05",{grants:{channels:["other-lab"]}}),decisionId:"D-1",now:NOW});
  assert.deepEqual(other.events.map(e=>e.eventId),["R-D1-WO-OTHER"],"他渠道主体只见他渠道事件");
  const noProject=await s.lookupRetrospective({principal:bizActor("02",{grants:{projectIds:["other-proj"]}}),decisionId:"D-1",now:NOW});
  assert.equal(noProject.events.length,0,"无本项目授权看不到项目范围内事件");
  // 岗位授权：links 的知识 permission.seats 不含 09 时，09 拿不到引用。
  const s2=svc(memStore());
  await seedLinked(s2,{knowledgeOver:{permission:{projects:["h53d"],stores:["store-a"],channels:["hive-lab"],seats:["01","02","03"],shared:true}}});
  const denied=await s2.lookupRetrospective({principal:bizActor("04"),decisionId:"D-1",now:NOW});
  assert.ok(!denied.citations.some(c=>c.knowledgeId==="K-RETRO-1"),"不在授权席位名单拿不到引用");
  const allowed=await s2.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",now:NOW});
  assert.ok(allowed.citations.some(c=>c.knowledgeId==="K-RETRO-1"),"授权席位可引用");
});

test("H53D 撤权不可见：知识撤回后引用清空，事件证据链保留",async()=>{
  const s=svc(memStore());
  await seedLinked(s);
  const corr=await s.correctKnowledge({knowledgeId:"K-RETRO-1",correctionId:"C-REVOKE-1",action:"revoke",reason:"虚构撤回",actor:bizActor("03"),effectiveAt:NOW});
  assert.equal(corr.status,"written");
  const look=await s.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",now:NOW});
  assert.equal(look.status,"ok");
  assert.ok(!look.citations.some(c=>c.knowledgeId==="K-RETRO-1"),"撤回后引用清空");
  assert.equal(look.events.length,1,"事件证据链不因知识撤回而消失");
});

test("H53D 角色与试验环境隔离：test-fixture 事件与测试知识对业务主体不可见",async()=>{
  const s=svc(memStore());
  // 试验环境事件：test-fixture 身份写入。
  const r1=await s.ingestExecutionEvent(clone(retroEvent({actor:fixtureActor("03")})));
  assert.equal(r1.status,"written");
  // 正式环境事件：lark-user 身份写入。
  const r2=await s.ingestExecutionEvent(clone(retroEvent({eventId:"R-D1-WO-BIZ",task:{decisionId:"D-1",taskId:"WO-B",version:1}})));
  assert.equal(r2.status,"written");
  const biz=await s.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",now:NOW});
  assert.deepEqual(biz.events.map(e=>e.eventId),["R-D1-WO-BIZ"],"业务主体不见试验环境事件");
  const rehearsal=await s.lookupRetrospective({principal:fixtureActor("02"),decisionId:"D-1",now:NOW});
  assert.ok(rehearsal.events.some(e=>e.eventId==="R-D1-WO1"),"演练主体可读演练事件做验收");
  // 测试知识对业务主体不可见：test-fixture 登记自动 dataClass=test。
  const s2=svc(memStore());
  await s2.registerKnowledge(clone(retroKnowledge({actor:fixtureActor("06")})));
  await s2.ingestExecutionEvent(clone(retroEvent({relations:{knowledgeIds:["K-RETRO-1"]}})));
  const bizLook=await s2.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",now:NOW});
  assert.ok(!bizLook.citations.some(c=>c.knowledgeId==="K-RETRO-1"),"业务主体不得引用测试知识");
  const fixLook=await s2.lookupRetrospective({principal:fixtureActor("02"),decisionId:"D-1",now:NOW});
  assert.ok(fixLook.citations.some(c=>c.knowledgeId==="K-RETRO-1"),"演练主体可引用测试知识验收");
});

test("H53D 同单 JSON 重放去重：同事件重放幂等 deduped，回查只出现一次",async()=>{
  const s=svc(memStore());
  const ev=retroEvent();
  const a=await s.ingestExecutionEvent(clone(ev));
  assert.equal(a.status,"written");
  const b=await s.ingestExecutionEvent(clone(ev));
  assert.equal(b.status,"deduped","同一事件 JSON 重放应幂等去重");
  const c=await s.ingestExecutionEvent(clone(ev));
  assert.equal(c.status,"deduped");
  const look=await s.lookupRetrospective({principal:bizActor("02"),decisionId:"D-1",now:NOW});
  assert.equal(look.events.filter(e=>e.eventId==="R-D1-WO1").length,1,"重放后回查只出现一次");
});

test("H53D 缺 decisionId 查询与空决策结果",async()=>{
  const s=svc(memStore());
  const look=await s.lookupRetrospective({principal:bizActor("02"),decisionId:"D-NONE",now:NOW});
  assert.equal(look.status,"ok");
  assert.deepEqual(look.events,[]);
  assert.deepEqual(look.citations,[]);
});
