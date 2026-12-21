import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge"; export * from "./src/prism-knowledge-outbox";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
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
const eventInput=(eventId,summary)=>({
  eventId,
  task:{decisionId:"D-conc",taskId:"T-conc",version:1},
  kind:"clue",
  occurredAt:NOW-500,
  actor:actor("02"),
  scope:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]},
  payload:{summary,fictional:true},
  sourceRefs:[{type:"test",id:"conc-fixture",version:"v1"}],
});
const memoryInput=(memoryId,text)=>({memoryId,seat:"02",kind:"lesson",text,at:NOW-100,decisionId:"D-conc",taskId:"T-conc",actor:actor("02")});
async function tempFile(){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"h49-outbox-conc-"));
  return path.join(dir,"pending.json");
}
async function readEnvelopes(file){return JSON.parse(await fs.readFile(file,"utf8"));}
async function writeEnvelopes(file,records){await fs.writeFile(file,JSON.stringify(records),"utf8");}

test("同键并发 enqueue 只产生一条待回传；双实例并发落盘不互相覆盖",async()=>{
  const file=await tempFile();
  const store=p.createPendingReplayFileStore(file);
  const b1=await p.createPendingReplayBuffer({key:"conc-key",store,now:()=>NOW,leaseMs:5000});
  const b2=await p.createPendingReplayBuffer({key:"conc-key",store:p.createPendingReplayFileStore(file),now:()=>NOW,leaseMs:5000});
  const op={kind:"execution-event",input:eventInput("E-conc-same","同键并发虚构摘要")};
  const same=await Promise.all([b1.enqueue(op),b2.enqueue(op),b1.enqueue(op)]);
  assert.deepEqual(same.map(x=>x.status).sort(),["duplicate","duplicate","queued"]);
  assert.equal((await b1.pending()).length,1,"同键并发不得产生第二条待回传");

  const other1={kind:"execution-event",input:eventInput("E-conc-a","实例一虚构摘要")};
  const other2={kind:"execution-event",input:eventInput("E-conc-b","实例二虚构摘要")};
  await Promise.all([b1.enqueue(other1),b2.enqueue(other2)]);
  const restarted=await p.createPendingReplayBuffer({key:"conc-key",store:p.createPendingReplayFileStore(file),now:()=>NOW,leaseMs:5000});
  const keys=(await restarted.pending()).map(x=>x.businessKey).sort();
  assert.deepEqual(keys,["execution-event|E-conc-a","execution-event|E-conc-b","execution-event|E-conc-same"],"双实例并发落盘不得丢未回传项");
});

test("flush 与 enqueue 交叠：补传中的同键不重复入队，其他键保留且不重复提交",async()=>{
  const store=memStore();
  const file=await tempFile();
  const buffer=await p.createPendingReplayBuffer({key:"overlap-key",store:p.createPendingReplayFileStore(file),now:()=>NOW,leaseMs:5000});
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const guarded=p.createReplayAwareKnowledgeService(svc,{buffer});
  const first=memoryInput("M-overlap-first","第一条虚构记忆");
  const second=memoryInput("M-overlap-second","第二条虚构记忆");
  storeFailOnce(store);
  await guarded.appendSeatMemory(first);
  assert.equal((await buffer.pending()).length,1);

  let release;const gate=new Promise(r=>release=r);let claimedResolve;const claimed=new Promise(r=>claimedResolve=r);
  const slowSvc={...svc,appendSeatMemory:async input=>{claimedResolve();await gate;return svc.appendSeatMemory(input);}};
  const flushPromise=buffer.flush(slowSvc,store,{authorize:()=>true});
  await claimed;
  const dup=await buffer.enqueue({kind:"seat-memory",input:first});
  assert.equal(dup.status,"duplicate","flush 已占用同键时不得再入队");
  const other=await buffer.enqueue({kind:"seat-memory",input:second});
  assert.equal(other.status,"queued","交叠期间其他业务键仍可暂存");
  release();
  const flush=await flushPromise;
  assert.equal(flush.confirmed,1);
  const pending=await buffer.pending();
  assert.equal(pending.length,1);
  assert.equal(pending[0].businessKey,"seat-memory|M-overlap-second");
  assert.equal([...store.rows.values()].filter(r=>r.kind==="seat-memory").length,1,"交叠不得重复提交同一业务键");
});

test("异常退出恢复：有效租约不被抢占，过期 flushing 租约可重建补传且只提交一次",async()=>{
  const store=memStore();
  const file=await tempFile();
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const buffer=await p.createPendingReplayBuffer({key:"lease-key",store:p.createPendingReplayFileStore(file),now:()=>NOW,leaseMs:5000});
  const op={kind:"seat-memory",input:memoryInput("M-lease","租约恢复虚构记忆")};
  await buffer.enqueue(op);

  let records=await readEnvelopes(file);
  records[0].status="flushing";records[0].ownerId="dead-instance";records[0].leaseUntil=NOW+60000;
  await writeEnvelopes(file,records);
  const liveOther=await p.createPendingReplayBuffer({key:"lease-key",store:p.createPendingReplayFileStore(file),now:()=>NOW,leaseMs:5000});
  assert.equal((await liveOther.pending()).length,0,"有效 flushing 租约不得被其他实例抢占");
  const skip=await liveOther.flush(svc,store,{authorize:()=>true});
  assert.equal(skip.checked,0,"有效租约占用期间不得重复提交");
  assert.equal([...store.rows.values()].filter(r=>r.kind==="seat-memory").length,0);

  records=await readEnvelopes(file);
  records[0].leaseUntil=NOW-1;
  await writeEnvelopes(file,records);
  const recovered=await p.createPendingReplayBuffer({key:"lease-key",store:p.createPendingReplayFileStore(file),now:()=>NOW,leaseMs:5000});
  const flush=await recovered.flush(svc,store,{authorize:()=>true});
  assert.equal(flush.confirmed,1,"过期租约必须可恢复补传");
  assert.equal((await store.readback("seat-memory","M-lease")).data.text,"租约恢复虚构记忆");
  const again=await recovered.flush(svc,store,{authorize:()=>true});
  assert.equal(again.status,"empty");
  assert.equal([...store.rows.values()].filter(r=>r.kind==="seat-memory").length,1,"恢复补传不得产生第二行");
});
function storeFailOnce(store){
  const orig=store.write;let failed=false;
  store.write=async(...args)=>{if(!failed){failed=true;throw new Error("fault-injected outage");}return orig(...args);};
}
function gate(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function waitMs(ms){await new Promise(r=>setTimeout(r,ms));}

test("慢回执超过 flushing 租约：过期方仍持有 flush 锁，另一实例不得接管写入",async()=>{
  const store=memStore();
  const file=await tempFile();
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const bufferA=await p.createPendingReplayBuffer({key:"expiry-key",store:p.createPendingReplayFileStore(file),now:()=>NOW,leaseMs:40});
  const bufferB=await p.createPendingReplayBuffer({key:"expiry-key",store:p.createPendingReplayFileStore(file),now:()=>NOW,leaseMs:40});
  const op={kind:"seat-memory",input:memoryInput("M-expiry","租约过期接管虚构记忆")};
  await bufferA.enqueue(op);

  const g=gate();let invokedResolve;const invoked=new Promise(r=>invokedResolve=r);
  const slowSvc={...svc,appendSeatMemory:async input=>{invokedResolve();await g.promise;return svc.appendSeatMemory(input);}};
  const flushA=bufferA.flush(slowSvc,store,{authorize:()=>true});
  await invoked;
  await waitMs(80);
  let flushBDone=false;
  const flushB=bufferB.flush(svc,store,{authorize:()=>true}).then(r=>{flushBDone=true;return r;});
  await waitMs(80);
  assert.equal(flushBDone,false,"flushing 租约过期但 flush 锁仍有效时，另一实例不得接管");
  assert.equal([...store.rows.values()].filter(r=>r.kind==="seat-memory").length,0,"接管方不得在旧持有人完成前写入");

  g.resolve();
  const a=await flushA;
  assert.equal(a.confirmed,1);
  const b=await flushB;
  assert.equal(b.status,"empty","旧持有人完成后接管方只读回空队列");
  assert.equal([...store.rows.values()].filter(r=>r.kind==="seat-memory").length,1,"同一业务键只能唯一落地");
});

test("文件锁陈旧接管后，旧持有人释放不得误删新锁",async()=>{
  const store=memStore();
  const file=await tempFile();
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const mk=async(owner,heartbeat=true)=>p.createPendingReplayBuffer({key:"lock-key",store:p.createPendingReplayFileStore(file,{lockTimeoutMs:2000,staleLockMs:30,flushHeartbeat:heartbeat}),now:()=>NOW,leaseMs:60000,ownerId:owner});
  const bufferA=await mk("instance-a",false);
  const bufferB=await mk("instance-b");
  const bufferC=await mk("instance-c");
  await bufferA.enqueue({kind:"seat-memory",input:memoryInput("M-lock-a","锁接管虚构记忆A")});
  await bufferA.enqueue({kind:"seat-memory",input:memoryInput("M-lock-b","锁接管虚构记忆B")});

  const ga=gate();let aInvokedResolve;const aInvoked=new Promise(r=>aInvokedResolve=r);
  const slowA={...svc,appendSeatMemory:async input=>{if(input.memoryId==="M-lock-a"){aInvokedResolve();await ga.promise;}return svc.appendSeatMemory(input);}};
  const flushA=bufferA.flush(slowA,store,{authorize:()=>true,limit:1});
  await aInvoked;
  await waitMs(70);

  const gb=gate();let bInvokedResolve;const bInvoked=new Promise(r=>bInvokedResolve=r);
  const slowB={...svc,appendSeatMemory:async input=>{if(input.memoryId==="M-lock-b"){bInvokedResolve();await gb.promise;}return svc.appendSeatMemory(input);}};
  const flushB=bufferB.flush(slowB,store,{authorize:()=>true,limit:1});
  await bInvoked;

  ga.resolve();
  const a=await flushA;
  assert.equal(a.confirmed,1);
  const flushLockPath=`${file}.flush.lock`;
  await assert.doesNotReject(fs.stat(flushLockPath),"旧持有人释放后不得删除接管方的新锁");

  let cDone=false;
  const flushC=bufferC.flush(svc,store,{authorize:()=>true}).then(r=>{cDone=true;return r;});
  await waitMs(80);
  assert.equal(cDone,false,"新锁仍被有效持有时第三实例不得进入补传");
  assert.equal([...store.rows.values()].filter(r=>r.kind==="seat-memory").length,1,"第三实例不得抢先写入 B 的业务键");

  gb.resolve();
  const b=await flushB;
  assert.equal(b.confirmed,1);
  const c=await flushC;
  assert.equal(c.status,"empty");
  assert.equal([...store.rows.values()].filter(r=>r.kind==="seat-memory").length,2,"两把锁接力后同键仍唯一落地");
});
