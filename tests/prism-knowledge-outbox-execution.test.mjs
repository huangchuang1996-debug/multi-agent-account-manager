import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge"; export * from "./src/prism-knowledge-outbox"; export * from "./src/prism-knowledge-outbox-execution";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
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
  };
}
const actor=(seat,over={})=>({
  seat,
  identity:{verified:true,verifier:"test-fixture",verifiedAt:NOW-1000,...over.identity},
  grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"],...over.grants},
  ...over,
});
const eventInput=(over={})=>({
  eventId:"E-contract-0001",
  task:{decisionId:"D-contract",taskId:"T-contract",version:1},
  kind:"delivery",
  occurredAt:NOW-500,
  actor:actor("02"),
  scope:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]},
  payload:{summary:"契约虚构交付摘要",fictional:true},
  sourceRefs:[{type:"test",id:"contract-fixture",version:"v1"}],
  ...over,
});
async function tempFile(prefix){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),prefix));
  return path.join(dir,"pending.json");
}

test("执行事件正式入队：最小字段校验、受信本机加密落盘、重启回查再补传",async()=>{
  const store=memStore();
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const file=await tempFile("h49-exec-contract-");
  const key="contract-fixture-key";
  const queue1=await p.createTrustedExecutionEventQueue({key,filePath:file,now:()=>NOW,allowTestFixture:true});
  const enq=await queue1.enqueueExecutionEvent(eventInput());
  assert.equal(enq.status,"queued");
  assert.equal(enq.businessKey,"execution-event|E-contract-0001");
  assert.equal(enq.item.operation.kind,"execution-event");
  assert.equal(enq.item.actorSeat,"02");

  const pending1=await queue1.pending();
  assert.equal(pending1.length,1);
  const raw=await fs.readFile(file,"utf8");
  for(const k of ["payloadCipher","iv","tag"])assert.ok(raw.includes(k),`加密信封必须含 ${k}`);
  for(const leak of ["E-contract-0001","契约虚构交付摘要","contract-fixture-key","D-contract","T-contract"]){
    assert.ok(!raw.includes(leak),`待回传落盘不得含明文：${leak}`);
  }

  // 重启：新进程/新实例只凭同一受信文件与注入密钥回查，不导入网页状态。
  const queue2=await p.createTrustedExecutionEventQueue({key,filePath:file,now:()=>NOW+1000,allowTestFixture:true});
  assert.equal((await queue2.pending()).length,1,"重启后必须能回查待回传");
  const flush=await queue2.flush(svc,store,{authorize:()=>true});
  assert.equal(flush.confirmed,1);
  assert.equal(flush.status,"ok");
  const row=await store.readback("event","E-contract-0001");
  assert.ok(row,"补传后必须实际读回正式存储");
  assert.equal(row.data.payload.summary,"契约虚构交付摘要");
  assert.equal(row.revision,1);
  assert.equal((await queue2.pending()).length,0);
});

test("执行事件入队拒绝占位信封、无证据假成功与非法最小字段",async()=>{
  const file=await tempFile("h49-exec-reject-");
  const queue=await p.createTrustedExecutionEventQueue({key:"contract-reject-key",filePath:file,now:()=>NOW,allowTestFixture:true});
  const valid=eventInput({eventId:"E-reject-valid"});
  const cases=[
    [{...valid,payloadCipher:"x",iv:"y",tag:"z"},"信封"],
    [{...valid,eventId:""},"eventId"],
    [{...valid,eventId:"E bad id"},"eventId"],
    [{...valid,sourceRefs:[]},"证据"],
    [{...valid,payload:{}},"无证据"],
    [{...valid,kind:"not-a-kind"},"kind"],
    [{...valid,occurredAt:NOW+999999},"未来"],
    [{...valid,actor:actor("02",{identity:{verified:false,verifier:"test-fixture",verifiedAt:NOW-1000}})},"身份"],
  ];
  for(const [input,needle] of cases){
    const r=await queue.enqueueExecutionEvent(input);
    assert.equal(r.status,"rejected",JSON.stringify(input));
    assert.match(r.reason,new RegExp(needle),r.reason);
  }
  assert.equal((await queue.pending()).length,0,"非法入队不得产生待回传");
  assert.equal((await queue.list()).length,0);
});

test("受信队列默认拒绝测试身份冒充真实业务身份；空证据与虚构 actor 反例必拒",async()=>{
  const file=await tempFile("h49-exec-real-");
  const queue=await p.createTrustedExecutionEventQueue({key:"contract-real-key",filePath:file,now:()=>NOW});
  const fixtureActor=await queue.enqueueExecutionEvent(eventInput({eventId:"E-fixture-as-real"}));
  assert.equal(fixtureActor.status,"rejected");
  assert.match(fixtureActor.reason,/测试身份/);

  const realActor={...eventInput({eventId:"E-real-shape"}),actor:{
    seat:"02",accountAlias:"fixture-alias",
    identity:{verified:true,verifier:"lark-user",subjectId:"ou_fixture_subject",verifiedAt:NOW-1000},
    grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]},
  }};
  const noEvidence=await queue.enqueueExecutionEvent({...realActor,sourceRefs:[]});
  assert.equal(noEvidence.status,"rejected");
  assert.match(noEvidence.reason,/证据/);
  const fakeActor=await queue.enqueueExecutionEvent({...realActor,eventId:"E-fake-actor",actor:{...realActor.actor,identity:{...realActor.actor.identity,verified:false}}});
  assert.equal(fakeActor.status,"rejected");
  assert.match(fakeActor.reason,/身份/);
  assert.equal((await queue.pending()).length,0,"真实业务通道不得留下测试身份或无证据待回传");
});

test("同业务键不同修订核对冲突；写回修订不一致不确认，修复后回查补传",async()=>{
  const store=memStore();
  const file=await tempFile("h49-exec-revision-");
  const queue=await p.createTrustedExecutionEventQueue({key:"contract-revision-key",filePath:file,now:()=>NOW,allowTestFixture:true});
  const first=await queue.enqueueExecutionEvent(eventInput({eventId:"E-revision",kind:"clue",expectedRevision:1}));
  assert.equal(first.status,"queued");
  const conflict=await queue.enqueueExecutionEvent(eventInput({eventId:"E-revision",kind:"clue",expectedRevision:2}));
  assert.equal(conflict.status,"conflict","同一事件号不同 expectedRevision 不得按幂等吞掉");
  assert.equal((await queue.pending()).length,1);

  // 模拟正式存储 write 返回修订与 readback 不一致：不得盲确认。
  const buggyStore={...store,write:async(...args)=>{const r=await store.write(...args);return {revision:r.revision+100};}};
  const buggySvc=p.createKnowledgeService({store:buggyStore,now:()=>NOW});
  const badFlush=await queue.flush(buggySvc,buggyStore,{authorize:()=>true});
  assert.equal(badFlush.confirmed,0,"读回修订不一致不得确认补传");
  assert.equal(badFlush.retried,1);
  const pendingAfterBad=(await queue.pending());
  assert.equal(pendingAfterBad.length,1,"修订不一致必须保留待回传");
  assert.match(pendingAfterBad[0].lastError,/修订/);
  assert.equal(store.writeCalls,1,"异常批次只应真实写入一次，不重复盲写");

  // 回查修复：同业务键已落库，服务层按完整载荷 deduped，修订一致后才确认。
  const goodSvc=p.createKnowledgeService({store,now:()=>NOW});
  const goodFlush=await queue.flush(goodSvc,store,{authorize:()=>true});
  assert.equal(goodFlush.confirmed,1);
  assert.equal(goodFlush.status,"ok");
  assert.equal(store.writeCalls,1,"已落库项重放不得再次写入");
  const row=await store.readback("event","E-revision");
  assert.equal(row.revision,1);
  assert.equal(row.data.expectedRevision,1);
});

test("占位/非法信封不污染真队列：pending 与 flush 均不解密不重放",async()=>{
  const store=memStore();
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const file=await tempFile("h49-exec-foreign-");
  const fileStore=p.createPendingReplayFileStore(file);
  await fileStore.save([{
    id:"foreign-placeholder",keyHash:"not-real",operationKind:"execution-event",createdAt:NOW,attempts:0,status:"pending",
    payloadCipher:"b3BlbnNzaC1rZXktcGxhY2Vob2xkZXI=",iv:"aXY=",tag:"dGFn",
  }]);
  const queue=await p.createTrustedExecutionEventQueue({key:"contract-foreign-key",filePath:file,now:()=>NOW,allowTestFixture:true});
  assert.equal((await queue.pending()).length,0,"无法解密的占位信封不得进入待回传");
  assert.equal((await queue.list()).length,0,"审计列表也不得把占位信封当有效项");
  const enq=await queue.enqueueExecutionEvent(eventInput({eventId:"E-after-foreign",kind:"clue"}));
  assert.equal(enq.status,"queued","占位信封不得占用业务键或队列容量");
  const flush=await queue.flush(svc,store,{authorize:()=>true});
  assert.equal(flush.checked,1,"flush 只领取真实加密信封");
  assert.equal(flush.confirmed,1);
  assert.equal(store.writeCalls,1,"占位信封不得触发任何正式写入");
});

test("两个独立进程共用受信文件：入队退出、重启回查、已写未确认先查、最终仅一条",async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"h49-exec-proc-"));
  const bundlePath=path.join(dir,"h49-exec-bundle.mjs");
  const childPath=path.join(dir,"h49-exec-child.mjs");
  const pendingFile=path.join(dir,"pending.json");
  const storeFile=path.join(dir,"platform-store.json");
  const eventFile=path.join(dir,"event.json");
  const key="contract-process-key";
  await build({stdin:{contents:'export * from "./src/prism-knowledge"; export * from "./src/prism-knowledge-outbox"; export * from "./src/prism-knowledge-outbox-execution";',resolveDir:process.cwd()},bundle:true,write:true,outfile:bundlePath,platform:"node",format:"esm"});
  const bundleUrl=pathToFileURL(bundlePath).href;
  const childSource=`import fs from "node:fs/promises";
const p=await import(${JSON.stringify(bundleUrl)});
const [mode,pendingFile,storeFile,key,...rest]=process.argv.slice(2);
async function readJson(f){try{return JSON.parse(await fs.readFile(f,"utf8"));}catch{return null;}}
async function writeJson(f,v){const tmp=f+".tmp."+process.pid;await fs.writeFile(tmp,JSON.stringify(v));await fs.rename(tmp,f);}
function fileKnowledgeStore(storeFile,opts={}){
  let rows=null;const dropEventReadbacks=opts.dropEventReadbacks??0;let eventReadbacks=0;
  async function load(){if(!rows)rows=(await readJson(storeFile))??[];return rows;}
  async function persist(){await writeJson(storeFile,rows??[]);}
  return {
    async read(kind,id){const rs=await load();return rs.find(r=>r.kind===kind&&r.idemKey===id)??null;},
    async write(kind,id,data,expectedRevision=0){const rs=await load();const cur=rs.find(r=>r.kind===kind&&r.idemKey===id);if((cur?.revision??0)!==expectedRevision)throw Object.assign(new Error("revision_conflict"),{code:"revision_conflict"});const rec={kind,idemKey:id,revision:(cur?.revision??0)+1,data:JSON.parse(JSON.stringify(data)),updatedAt:Date.now()};const idx=rs.findIndex(r=>r.kind===kind&&r.idemKey===id);if(idx>=0)rs[idx]=rec;else rs.push(rec);await persist();return {revision:rec.revision};},
    async readback(kind,id){if(kind==="event"&&eventReadbacks<dropEventReadbacks){eventReadbacks++;return null;}const rs=await load();return rs.find(r=>r.kind===kind&&r.idemKey===id)??null;},
    async list(kind){const rs=await load();return rs.filter(r=>r.kind===kind).map(r=>JSON.parse(JSON.stringify(r)));},
  };
}
async function makeQueue(){return p.createTrustedExecutionEventQueue({key,filePath:pendingFile});}
if(mode==="enqueue"){const event=JSON.parse(await fs.readFile(rest[0],"utf8"));const q=await makeQueue();const r=await q.enqueueExecutionEvent(event);console.log(JSON.stringify(r));}
else if(mode==="pending"){const q=await makeQueue();const items=await q.pending();console.log(JSON.stringify({count:items.length,businessKeys:items.map(x=>x.businessKey)}));}
else if(mode==="flush"){const drop=rest[0]==="drop-confirm"?2:0;const store=fileKnowledgeStore(storeFile,{dropEventReadbacks:drop});const svc=p.createKnowledgeService({store,now:Date.now});const q=await makeQueue();const report=await q.flush(svc,store,{authorize:()=>true});console.log(JSON.stringify(report));}
else throw new Error("bad mode");
`;
  await fs.writeFile(childPath,childSource,"utf8");
  const logs=[];
  function run(mode,...rest){
    const r=spawnSync(process.execPath,[childPath,mode,pendingFile,storeFile,key,...rest],{encoding:"utf8"});
    logs.push({mode,args:rest,status:r.status,stdout:r.stdout,stderr:r.stderr});
    assert.equal(r.status,0,`${mode} failed: ${r.stderr}`);
    return JSON.parse(r.stdout.trim().split("\n").pop());
  }
  const realActor={
    seat:"02",accountAlias:"fixture-alias",
    identity:{verified:true,verifier:"lark-user",subjectId:"ou_fixture_subject",verifiedAt:Date.now()-60_000},
    grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]},
  };
  const event={
    eventId:"E-process-0001",task:{decisionId:"D-process",taskId:"T-process",version:1},kind:"clue",
    occurredAt:Date.now()-1000,actor:realActor,scope:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]},
    payload:{summary:"进程契约虚构线索",fictional:true},sourceRefs:[{type:"test",id:"process-fixture",version:"v1"}],
  };
  await fs.writeFile(eventFile,JSON.stringify(event),"utf8");

  const enq=run("enqueue",eventFile);
  assert.equal(enq.status,"queued");
  assert.equal(enq.businessKey,"execution-event|E-process-0001");
  const rawPending=await fs.readFile(pendingFile,"utf8");
  for(const leak of ["E-process-0001","进程契约虚构线索","contract-process-key","D-process"]){
    assert.ok(!rawPending.includes(leak),`进程间待回传落盘不得含明文：${leak}`);
  }

  const seen=run("pending");
  assert.equal(seen.count,1,"新进程必须能回查同一受信文件中的待回传");
  assert.deepEqual(seen.businessKeys,["execution-event|E-process-0001"]);

  const dropped=run("flush","drop-confirm");
  assert.equal(dropped.checked,1);
  assert.equal(dropped.confirmed,0,"平台已写但读回未确认时不得计 confirmed");
  assert.equal(dropped.retried,1);
  let storeRows=JSON.parse(await fs.readFile(storeFile,"utf8"));
  assert.equal(storeRows.filter(r=>r.kind==="event"&&r.idemKey==="E-process-0001").length,1,"异常批次平台侧只应有一条事件");
  assert.equal(storeRows.find(r=>r.kind==="event"&&r.idemKey==="E-process-0001").revision,1);
  const stillPending=run("pending");
  assert.equal(stillPending.count,1,"已写未确认必须保留待回传");

  const fixed=run("flush","confirm");
  assert.equal(fixed.checked,1);
  assert.equal(fixed.confirmed,1,"新进程先按业务键读回已写记录，再确认修订");
  assert.equal(fixed.status,"ok");
  storeRows=JSON.parse(await fs.readFile(storeFile,"utf8"));
  const events=storeRows.filter(r=>r.kind==="event"&&r.idemKey==="E-process-0001");
  assert.equal(events.length,1,"最终平台侧仅一条事件");
  assert.equal(events[0].revision,1,"同业务键不得产生第二修订");
  assert.equal((await run("pending")).count,0);

  if(process.env.H49_EXEC_EVIDENCE_DIR){
    const outDir=process.env.H49_EXEC_EVIDENCE_DIR;
    await fs.mkdir(outDir,{recursive:true});
    await fs.writeFile(path.join(outDir,"h49-exec-process-log.json"),JSON.stringify({pendingFile,storeFile,eventFile,logs},null,2),"utf8");
  }
});
