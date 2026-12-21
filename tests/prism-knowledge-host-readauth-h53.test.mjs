import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {build} from "esbuild";

// H53-DR：真实知识宿主的授权读回最小接线。
// 验证 host 新增的授权绑定：按项目/岗位权限读回、撤权清理、缺证据拒绝。
// 全部离线虚构：fakeLark 替身模拟 lark-cli，grant 为虚构授权证据，不触达真实飞书。

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge-host"; export * from "./src/prism-knowledge"; export * as rt from "./src/prism-h48-runtime";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=Date.parse("2026-12-20T12:00:00+08:00");
const PROJECT="h53-proj";
const STORE="store-h53";
const CHANNEL="douyin";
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
const clone=v=>v==null?v:JSON.parse(JSON.stringify(v));
function bizActor(seat){
  return {
    seat,
    identity:{verified:true,verifier:"lark-user",subjectId:`ou-h53-${seat}`,verifiedAt:NOW-1000},
    grants:{projectIds:[PROJECT],storeIds:[STORE],channels:[CHANNEL]},
  };
}
function grant(seat,over={}){
  return {verified:true,verifier:"lark-user",subjectId:`ou-h53-${seat}`,verifiedAt:NOW-1000,expiresAt:NOW+3_600_000,...over};
}
const GRANTS={projectIds:[PROJECT],storeIds:[STORE],channels:[CHANNEL]};
const scope={projectIds:[PROJECT],storeIds:[STORE],channels:[CHANNEL]};
function storeIdentity(){return {profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",identityVerifier:"lark-user",seatMemorySeats:["01","02","03","04","05","06","Dot","Grok"],readbackRetry:{times:2,delayMs:0},uncertaintyRetry:{times:2,delayMs:0}};}
async function makeHost(){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"h53-host-"));
  const fx=fakeLark();
  const host=await p.createTrustedKnowledgeHost({key:"h53-dr-fixture-key-0123456789abcdef",filePath:path.join(dir,"pending.json"),exec:fx.exec,store:storeIdentity(),now:()=>NOW});
  return {host,fx};
}
function retroKnowledge(over={}){
  return {
    knowledgeId:"K-H53-RETRO",
    layer:"project",
    title:"等位演练决策 复盘",
    body:"复盘结论：等位超过二十分钟先告知等待时间与赠菜权益，客诉下降。",
    applicability:{projects:[PROJECT],stores:[STORE],channels:[CHANNEL],seats:["01","02","03","04","05","06","Dot","Grok"],validFrom:NOW-10000},
    review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW-500,note:"03虚构复核"},
    permission:{projects:[PROJECT],stores:[STORE],channels:[CHANNEL],seats:["01","02","03","04","05","06","Dot","Grok"],shared:true},
    sourceRefs:[{type:"decision",id:"D-H53",label:"拍板决策",version:"v1"}],
    actor:bizActor("06"),
    ...over,
  };
}
async function seed(host){
  const wr=await host.service().registerKnowledge(clone(retroKnowledge()));
  assert.equal(wr.status,"written");
  const mem=await host.service().appendSeatMemory({memoryId:"M-H53-02",seat:"02",kind:"lesson",text:"02席虚构岗位经验",at:NOW-100,decisionId:"D-H53",taskId:"T-H53",actor:bizActor("02")});
  assert.equal(mem.status,"written");
  const mem3=await host.service().appendSeatMemory({memoryId:"M-H53-03",seat:"03",kind:"review",text:"03席虚构复核经验",at:NOW-100,decisionId:"D-H53",taskId:"T-H53",actor:bizActor("03")});
  assert.equal(mem3.status,"written");
}
const QUERY="赠菜权益 等位 复盘结论";

test("H53-DR 缺证据拒绝：无授权/未验证/过期/夹具身份的读回、记忆与撤权一律拒绝且列字段",async()=>{
  const {host}=await makeHost();
  await seed(host);
  const cases=[
    ["无 grant",undefined,/authorizedIdentity/],
    ["verified=false",grant("02",{verified:false}),/verified/],
    ["已过期",grant("02",{expiresAt:NOW-1}),/expired/],
    ["test-fixture",grant("02",{verifier:"test-fixture"}),/verifier/],
    ["desktop-local",grant("02",{verifier:"desktop-local"}),/verifier/],
    ["缺 subjectId",grant("02",{subjectId:""}),/subjectId/],
  ];
  for(const [name,g,re] of cases){
    const r=await host.searchAuthorizedKnowledge({seat:"02",grant:g,grants:GRANTS,query:QUERY,scope,limit:5});
    assert.equal(r.status,"rejected",`${name} 检索应拒绝`);
    assert.equal(r.hits.length,0);
    assert.match(r.reason??"",re,`${name} 拒绝须列出缺失字段`);
    const ctx=await host.readAuthorizedKnowledgeContext({seat:"02",grant:g,grants:GRANTS,query:QUERY,scope,limit:5});
    assert.equal(ctx.status,"rejected",`${name} 引用应拒绝`);
    assert.equal(ctx.citations.length,0);
    const mem=await host.recallAuthorizedSeatMemory({seat:"02",grant:g});
    assert.equal(mem.status,"rejected",`${name} 岗位记忆读回应拒绝`);
    const rv=await host.revokeAuthorizedSeatMemory({seat:"02",grant:g,reason:"虚构撤权",effectiveAt:NOW});
    assert.equal(rv.status,"rejected",`${name} 席位记忆撤权应拒绝`);
    const corr=await host.correctAuthorizedKnowledge({seat:"03",grant:g,correction:{knowledgeId:"K-H53-RETRO",correctionId:"C-X",action:"revoke",reason:"x",effectiveAt:NOW}});
    assert.equal(corr.status,"rejected",`${name} 知识撤权应拒绝`);
  }
  const stillThere=await host.searchAuthorizedKnowledge({seat:"02",grant:grant("02"),grants:GRANTS,query:QUERY,scope,limit:5});
  assert.ok(stillThere.hits.some(h=>h.knowledgeId==="K-H53-RETRO"),"被拒绝的撤权尝试不得生效，知识仍可读");
});

test("H53-DR 按项目/岗位权限读回：授权范围内可检索引用，越权项目/门店/他席记忆不可见",async()=>{
  const {host}=await makeHost();
  await seed(host);
  const r=await host.searchAuthorizedKnowledge({seat:"02",grant:grant("02"),grants:GRANTS,query:QUERY,scope,limit:5});
  assert.equal(r.status,"ok");
  assert.ok(r.hits.some(h=>h.knowledgeId==="K-H53-RETRO"),"授权范围内应可命中复盘");
  const ctx=await host.readAuthorizedKnowledgeContext({seat:"02",grant:grant("02"),grants:GRANTS,query:QUERY,scope,limit:5});
  assert.ok(ctx.citations.some(h=>h.knowledgeId==="K-H53-RETRO"),"授权范围内应可引用复盘");

  const noProject=await host.searchAuthorizedKnowledge({seat:"02",grant:grant("02"),grants:{projectIds:["other-proj"]},query:QUERY,scope,limit:5});
  assert.ok(!noProject.hits.some(h=>h.knowledgeId==="K-H53-RETRO"),"授权范围缺该项目不得命中");
  const otherScope=await host.searchAuthorizedKnowledge({seat:"02",grant:grant("02"),grants:GRANTS,query:QUERY,scope:{...scope,projectIds:["other-proj"]},limit:5});
  assert.ok(!otherScope.hits.some(h=>h.knowledgeId==="K-H53-RETRO"),"检索范围指向他项目不得命中");

  const own=await host.recallAuthorizedSeatMemory({seat:"02",grant:grant("02"),decisionId:"D-H53"});
  assert.equal(own.status,"ok");
  assert.ok(own.entries.some(e=>e.memoryId==="M-H53-02"),"本席授权可读回本席岗位记忆");
  assert.ok(!own.entries.some(e=>e.memoryId==="M-H53-03"),"本席读回不得混入他席记忆");
  const other=await host.recallAuthorizedSeatMemory({seat:"03",grant:grant("03"),decisionId:"D-H53"});
  assert.ok(other.entries.some(e=>e.memoryId==="M-H53-03"));
  assert.ok(!other.entries.some(e=>e.memoryId==="M-H53-02"),"03 读回只见 03 记忆");
});

test("H53-DR 撤权清理：授权更正撤回后读回清空；席位记忆撤权后本席清空且他席不受影响",async()=>{
  const {host}=await makeHost();
  await seed(host);
  const denied=await host.correctAuthorizedKnowledge({seat:"03",grant:grant("03",{verified:false}),correction:{knowledgeId:"K-H53-RETRO",correctionId:"C-H53-DENY",action:"revoke",reason:"不应生效",effectiveAt:NOW}});
  assert.equal(denied.status,"rejected");
  const before=await host.searchAuthorizedKnowledge({seat:"02",grant:grant("02"),grants:GRANTS,query:QUERY,scope,limit:5});
  assert.ok(before.hits.length>0,"撤权被拒后知识应仍在");

  const corr=await host.correctAuthorizedKnowledge({seat:"03",grant:grant("03"),correction:{knowledgeId:"K-H53-RETRO",correctionId:"C-H53-REVOKE",action:"revoke",reason:"虚构撤回清理",effectiveAt:NOW}});
  assert.equal(corr.status,"written","授权复核席位应可执行撤回清理");
  for(const seat of ["02","04","05"]){
    const after=await host.readAuthorizedKnowledgeContext({seat,grant:grant(seat),grants:GRANTS,query:QUERY,scope:{...scope,includePending:true},limit:5});
    assert.equal(after.citations.length,0,`${seat} 席撤回后引用清空`);
    const search=await host.searchAuthorizedKnowledge({seat,grant:grant(seat),grants:GRANTS,query:QUERY,scope:{...scope,includePending:true},limit:5});
    assert.ok(!search.hits.some(h=>h.knowledgeId==="K-H53-RETRO"),`${seat} 席撤回后检索为空`);
  }

  const rv=await host.revokeAuthorizedSeatMemory({seat:"02",grant:grant("02"),reason:"虚构离席清理",effectiveAt:NOW});
  assert.equal(rv.status,"ok");
  assert.ok(rv.changed>0);
  assert.equal((await host.recallAuthorizedSeatMemory({seat:"02",grant:grant("02")})).entries.length,0,"撤权清理后本席记忆为空");
  const other=await host.recallAuthorizedSeatMemory({seat:"03",grant:grant("03")});
  assert.ok(other.entries.some(e=>e.memoryId==="M-H53-03"),"他席记忆不受清理影响");
});

test("H53-DR 读回携带任务时按授权席位记录使用关系，身份不可伪造",async()=>{
  const {host}=await makeHost();
  await seed(host);
  const ctx=await host.readAuthorizedKnowledgeContext({seat:"04",grant:grant("04"),grants:GRANTS,query:QUERY,scope,limit:5,usageTask:{decisionId:"D-H53-T2",taskId:"T-next",version:1}});
  assert.equal(ctx.citations.length,1);
  const raw=await host.store().readback("knowledge","K-H53-RETRO");
  const usage=raw.data.usage;
  assert.equal(usage.length,1);
  assert.equal(usage[0].seat,"04","使用关系按授权席位记录");
  assert.equal(`${usage[0].decisionId}/${usage[0].taskId}`,"D-H53-T2/T-next");
});

test("H53-DR 运行时注入正式服务：写读同一链路，重置后回到隔离态",async()=>{
  const data=new Map();
  globalThis.localStorage={
    getItem:k=>data.has(k)?data.get(k):null,
    setItem:(k,v)=>{data.set(k,String(v));},
    removeItem:k=>{data.delete(k);},
    clear:()=>data.clear(),
  };
  try{
    const {host}=await makeHost();
    await seed(host);
    p.rt.resetH48KnowledgeSink();
    p.rt.wireH48KnowledgeService(host.service());

    const fixture={seat:"02",identity:{verified:true,verifier:"lark-user",subjectId:"ou-h53-02",verifiedAt:NOW-1000},grants:GRANTS};
    const ctx=await p.rt.h48KnowledgeContext({principal:fixture,query:QUERY,scope,limit:5});
    assert.ok(ctx.citations.some(h=>h.knowledgeId==="K-H53-RETRO"),"注入正式服务后运行时出口读到正式复盘");
    assert.equal(data.has("h48-knowledge-isolation-v1"),false,"正式链路不得写隔离演练存储");

    const sink=p.rt.h48KnowledgeSink();
    const wr=await sink.registerKnowledge(clone(retroKnowledge({knowledgeId:"K-H53-VIA-SINK",actor:bizActor("06")})));
    assert.equal(wr.status,"written");
    const raw=await host.store().readback("knowledge","K-H53-VIA-SINK");
    assert.ok(raw,"sink 写入应落进注入的正式服务");

    p.rt.resetH48KnowledgeSink();
    const back=await p.rt.h48KnowledgeContext({principal:fixture,query:QUERY,scope,limit:5});
    assert.equal(back.citations.length,0,"重置后回到隔离态，正式数据不再经运行时出口暴露");
  }finally{
    p.rt.resetH48KnowledgeSink();
    delete globalThis.localStorage;
  }
});
