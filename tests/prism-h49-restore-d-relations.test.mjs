import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";

// D 知识树是外部工作树：优先环境变量，其次相对本测试的兄弟目录；都不存在则跳过，
// 不把任何机器绝对路径写进仓库。
const HERE=fileURLToPath(new URL(".",import.meta.url));
const KNOWLEDGE_DIR=process.env.H49_D_KNOWLEDGE_DIR
  ??[new URL("../../knowledge/",import.meta.url).pathname,`${HERE}../../knowledge/`]
    .map(p=>p.replace(/\/$/,""))
    .find(p=>existsSync(p+"/src/prism-knowledge.ts"));
const cBundle=await build({stdin:{contents:'export * from "./src/prism-h49-team"; export * from "./src/prism-h49-restore";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const c=await import("data:text/javascript;base64,"+Buffer.from(cBundle.outputFiles[0].contents).toString("base64"));
const d=KNOWLEDGE_DIR?await (async()=>{
  const dBundle=await build({stdin:{contents:'export * from "./src/prism-knowledge";',resolveDir:KNOWLEDGE_DIR},bundle:true,write:false,platform:"node",format:"esm"});
  return import("data:text/javascript;base64,"+Buffer.from(dBundle.outputFiles[0].contents).toString("base64"));
})():null;

const NOW=Date.parse("2026-12-20T12:00:00+08:00");
const BUSINESS_TIME=Date.parse("2026-12-20T09:30:00+08:00");
const SCOPE={projectIds:["h49-d-fiction"],storeIds:["store-d-a"],channels:["feishu-d"]};
const K="K-D-REL-1";
const clone=v=>v==null?v:JSON.parse(JSON.stringify(v));
function memStore(){const rows=new Map();const key=(kind,id)=>kind+"|"+id;return{rows,async read(kind,id){return clone(rows.get(key(kind,id)))??null},async write(kind,id,data,expectedRevision=0){const k=key(kind,id);const cur=rows.get(k);if((cur?.revision??0)!==expectedRevision)throw Object.assign(new Error("revision_conflict"),{code:"revision_conflict"});const rec={kind,idemKey:id,revision:(cur?.revision??0)+1,data:clone(data),updatedAt:NOW};rows.set(k,rec);return{revision:rec.revision}},async readback(kind,id){return clone(rows.get(key(kind,id)))??null},async list(kind){return[...rows.values()].filter(r=>r.kind===kind).map(clone)}}}
const actor07={seat:"07",identity:{verified:true,verifier:"lark-bot",subjectId:"subject-07",verifiedAt:NOW-60000,expiresAt:NOW+86400000},grants:{projectIds:["h49-d-fiction"],storeIds:["store-d-a"],channels:["feishu-d"]}};
const actor03={...actor07,seat:"03",identity:{...actor07.identity,subjectId:"subject-03"}};
const refs=[{type:"ticket",id:"WO-D-001",label:"虚构工单",businessTime:BUSINESS_TIME}];
const task=(taskId,version=1)=>({decisionId:"D-D",taskId,version});
function scope(){return{projectIds:["h49-d-fiction"],storeIds:["store-d-a"],channels:["feishu-d"],seats:["07"]};}
function identity(subjectId,alias){return{subjectId,accountAlias:alias,verifier:"lark-bot",verifiedAt:NOW-60000,expiresAt:NOW+86400000};}
function auth(seat,subjectId){return{authorizationId:`auth-${seat}`,authorizationVersion:"v1",seat,capabilities:["text-inference","tool","feishu-readwrite"],scope:{projectIds:["h49-d-fiction"],storeIds:["store-d-a"],channels:["feishu-d"]},validUntilMs:NOW+86400000,status:"active"};}
function seatState(seat,subjectId,alias){return{recordType:"seat-state",recordId:`seat-${seat}`,revision:1,updatedAt:NOW-30000,seat,status:"active",role:seat==="03"?"独立复核":"投放直播增长",capabilities:["text-inference","tool","feishu-readwrite"],identity:identity(subjectId,alias),authorizations:[auth(seat,subjectId)]};}
function workOrder(taskId,over={}){return{recordType:"work-order",recordId:`wo-${taskId}`,revision:1,updatedAt:NOW-20000,taskId,capability:"text-inference",seat:over.seat??"07",requiredSeat:over.requiredSeat??over.seat??"07",scope:scope(),generation:1,checkpointKey:`cp-${taskId}`,authorizationId:over.authorizationId===undefined?`auth-${over.seat??"07"}`:over.authorizationId,authorizationVersion:"v1",identitySubjectId:over.identitySubjectId===undefined?`subject-${over.seat??"07"}`:over.identitySubjectId,allowFallback:false,fallbackSeats:[],status:"routed",knowledgeRefs:over.knowledgeRefs,...over};}
function formalRecords(store){const records=[];for(const row of store.rows.values()){if(row.kind==="event")records.push({recordType:"execution-event",recordId:`d-event-${row.idemKey}`,revision:row.revision,updatedAt:row.data.occurredAt,event:row.data});if(row.kind==="knowledge"){const v=row.data.versions[row.data.currentVersion-1]??row.data.versions.at(-1);records.push({recordType:"knowledge",recordId:`d-knowledge-${row.idemKey}`,revision:row.revision,updatedAt:NOW,knowledgeId:row.data.knowledgeId,status:row.data.status,currentVersion:row.data.currentVersion,review:v?.review,permission:row.data.permission,applicability:v?.applicability,sourceRefs:v?.sourceRefs});}}return records;}
function buildC(store){return c.buildH49TeamSnapshotFromFormalRecords({pages:[{pageToken:"d",records:[seatState("03","subject-03","review-d"),seatState("07","subject-07","alias-07"),seatState("08","subject-08","alias-08"),workOrder("T-D-SRC"),workOrder("T-D-SRC2"),workOrder("T-D-NEXT",{knowledgeRefs:[K]}),workOrder("T-D-NEXT-2"),workOrder("T-D-WRONG",{knowledgeRefs:[K]}),workOrder("T-D-NOAUTH",{knowledgeRefs:[K],authorizationId:undefined,identitySubjectId:undefined}),workOrder("T-D-BAD",{seat:"08",requiredSeat:"08",identitySubjectId:"subject-08",authorizationId:"auth-08",knowledgeRefs:[K]}),...formalRecords(store)]}],now:()=>NOW,simulatedOnly:true});}

test("0819C 真实D存取函数产出relations事件后C恢复：正向关联可定位，缺授权/删撤/错单/版本冲突不冒认",{skip:KNOWLEDGE_DIR?false:"未找到D知识树（设 H49_D_KNOWLEDGE_DIR 或放到 work/h48-parallel/knowledge）"},async()=>{
  const store=memStore();const svc=d.createKnowledgeService({store,now:()=>NOW});
  const reg=await svc.registerKnowledge({knowledgeId:K,task:task("T-D-SRC"),layer:"project",title:"虚构复盘：排队先告知",body:"虚构正文",applicability:{projects:["h49-d-fiction"],stores:["store-d-a"],channels:["feishu-d"],seats:["07"],validFrom:NOW-86400000},review:{state:"verified",reviewerSeat:"03",reviewedAt:NOW-5000,note:"虚构03复核"},permission:{projects:["h49-d-fiction"],stores:["store-d-a"],channels:["feishu-d"],seats:["07"]},sourceRefs:clone(refs),actor:actor07});
  assert.equal(reg.status,"written");
  const retro=await svc.ingestExecutionEvent({eventId:"E-D-RETRO",task:task("T-D-SRC"),kind:"retrospective",occurredAt:NOW-6000,actor:actor07,scope:SCOPE,payload:{summary:"虚构复盘完成",outcome:"done"},sourceRefs:clone(refs),expectedRevision:1,relations:{knowledgeIds:[K],resultRef:`knowledge|${K}|v1`}});
  assert.equal(retro.status,"written");
  const next=await svc.ingestExecutionEvent({eventId:"E-D-NEXT",task:task("T-D-NEXT"),kind:"next-action",occurredAt:NOW-5000,actor:actor07,scope:SCOPE,payload:{summary:"虚构下一单授权检索并引用",outcome:"done"},sourceRefs:clone(refs),expectedRevision:1,relations:{knowledgeIds:[K],nextTaskId:"T-D-NEXT-2",resultRef:"usage|D-D/T-D-NEXT"}});
  assert.equal(next.status,"written");
  await svc.ingestExecutionEvent({eventId:"E-D-RETRO-V2",task:task("T-D-SRC2"),kind:"retrospective",occurredAt:NOW-5500,actor:actor07,scope:SCOPE,payload:{summary:"虚构版本冲突复盘",outcome:"done"},sourceRefs:clone(refs),expectedRevision:1,relations:{knowledgeIds:[K],resultRef:`knowledge|${K}|v2`}});
  await svc.ingestExecutionEvent({eventId:"E-D-NEXT-BAD",task:task("T-D-BAD"),kind:"next-action",occurredAt:NOW-4500,actor:{...actor07,seat:"08",identity:{...actor07.identity,subjectId:"subject-08"}},scope:SCOPE,payload:{summary:"虚构错单引用",outcome:"done"},sourceRefs:clone(refs),expectedRevision:1,relations:{knowledgeIds:[K],nextTaskId:"T-D-NEXT-2",resultRef:"usage|D-D/T-D-BAD"}});

  const first=buildC(store);const codes=first.gaps.map(g=>g.code);
  assert.deepEqual(first.snapshot.tasks.find(t=>t.taskId==="T-D-NEXT")?.knowledgeRefs,[K],"D relations正向关联必须恢复知识引用");
  assert.ok((first.snapshot.tasks.find(t=>t.taskId==="T-D-NEXT")?.evidenceChain??[]).some(e=>e.kind==="knowledge-reuse"&&e.ref===K),"看板证据链必须定位同一知识");
  assert.ok((first.snapshot.tasks.find(t=>t.taskId==="T-D-NEXT-2")?.evidenceChain??[]).some(e=>e.kind==="next-task"&&e.ref===K),"下一单必须能定位同一证据");
  for(const code of ["retrospective-result-ref-invalid","knowledge-ref-unverified","knowledge-ref-missing-authorization","knowledge-permission-seat"]) assert.ok(codes.includes(code),`${code} gaps=${codes.join(",")}`);
  assert.equal(first.snapshot.tasks.find(t=>t.taskId==="T-D-WRONG")?.knowledgeRefs,undefined,"错单不得冒认");
  assert.equal(first.snapshot.tasks.find(t=>t.taskId==="T-D-NOAUTH")?.knowledgeRefs,undefined,"缺授权不得冒认");
  assert.equal(first.snapshot.tasks.find(t=>t.taskId==="T-D-BAD")?.knowledgeRefs,undefined,"权限外席位不得冒认");

  const del=await svc.correctKnowledge({knowledgeId:K,correctionId:"C-D-DEL",action:"delete",reason:"虚构删除演练",actor:actor03,effectiveAt:NOW});
  assert.equal(del.status,"written");
  const second=buildC(store);
  assert.equal(second.snapshot.tasks.find(t=>t.taskId==="T-D-NEXT")?.knowledgeRefs,undefined,"删除后不得复用");
  assert.ok(second.gaps.some(g=>g.code==="knowledge-not-active"||g.code==="knowledge-deleted"),"删除必须落入缺口");
});
