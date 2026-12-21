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
  const rows=new Map();let writeCalls=0;let failNextWrite=false;
  const key=(kind,id)=>kind+"|"+id;
  return {
    rows,get writeCalls(){return writeCalls},get failNextWrite(){return failNextWrite},set failNextWrite(v){failNextWrite=v},
    async read(kind,id){return clone(rows.get(key(kind,id)))??null;},
    async write(kind,id,data,expectedRevision=0){
      writeCalls++;
      if(failNextWrite){failNextWrite=false;throw new Error("fault-injected lark outage");}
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
  eventId:"E-outage-0001",
  task:{decisionId:"D-outage",taskId:"T-outage",version:1},
  kind:"delivery",
  occurredAt:NOW-500,
  actor:actor("02"),
  scope:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]},
  payload:{summary:"断连待回传虚构交付摘要",fictional:true},
  sourceRefs:[{type:"test",id:"outage-fixture",version:"v1"}],
  ...over,
});
const memoryInput=(over={})=>({
  memoryId:"M-outage-02",
  seat:"02",
  kind:"lesson",
  text:"02断连记忆虚构条目",
  at:NOW-100,
  decisionId:"D-outage",
  taskId:"T-outage",
  actor:actor("02"),
  ...over,
});

test("飞书断连只暂存最小加密待回传；恢复后核权、查重、补写并实际读回",async()=>{
  const store=memStore();
  const pendingStore=p.createMemoryPendingReplayStore();
  const buffer=await p.createPendingReplayBuffer({key:"h49-test-key",store:pendingStore,now:()=>NOW});
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const guarded=p.createReplayAwareKnowledgeService(svc,{buffer});
  const input=eventInput();

  store.failNextWrite=true;
  const first=await guarded.ingestExecutionEvent(input);
  assert.equal(first.status,"needs-check");
  assert.equal(first.localFallback,false);
  assert.equal(store.count?.("event")??[...store.rows.values()].filter(r=>r.kind==="event").length,0,"断连未确认前不得落库");

  const pending=await buffer.pending();
  assert.equal(pending.length,1);
  assert.equal(pending[0].operation.kind,"execution-event");
  assert.equal(pending[0].actorSeat,"02");
  assert.match(pending[0].businessKey,/execution-event\|E-outage-0001/);
  const raw=JSON.stringify(pendingStore.records);
  assert.ok(!raw.includes("断连待回传虚构交付摘要"),"待回传文件不得保存明文业务内容");
  assert.ok(!raw.includes("E-outage-0001"),"待回传文件不得保存明文业务键");
  assert.ok(raw.includes("payloadCipher"),"待回传信封必须含密文");

  const dup=await buffer.enqueue({kind:"execution-event",input});
  assert.equal(dup.status,"duplicate","同一业务键相同载荷不得重复暂存");
  assert.equal((await buffer.pending()).length,1);

  const authCalls=[];
  const flush=await buffer.flush(svc,store,{authorize:async item=>{authCalls.push(item.businessKey);return true;}});
  assert.equal(authCalls.length,1,"重放前必须重新核权");
  assert.equal(flush.confirmed,1);
  assert.equal((await buffer.pending()).length,0,"确认读回后待回传应清空");
  const row=await store.readback("event","E-outage-0001");
  assert.ok(row,"恢复后必须实际读回飞书/存储原文");
  assert.equal(row.data.payload.summary,"断连待回传虚构交付摘要");
});

test("重放前核权拒绝或授权异常：拒绝不写入，异常保留待回传不丢失",async()=>{
  const store=memStore();
  const buffer=await p.createPendingReplayBuffer({key:"h49-auth-key",store:p.createMemoryPendingReplayStore(),now:()=>NOW});
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const guarded=p.createReplayAwareKnowledgeService(svc,{buffer});
  store.failNextWrite=true;
  await guarded.appendSeatMemory(memoryInput());
  assert.equal((await buffer.pending()).length,1);

  const denied=await buffer.flush(svc,store,{authorize:()=>"席位授权已撤销"});
  assert.equal(denied.rejected,1);
  assert.equal([...store.rows.values()].filter(r=>r.kind==="seat-memory").length,0,"核权拒绝不得写入");

  const again=await buffer.enqueue({kind:"seat-memory",input:memoryInput()});
  assert.equal(again.status,"duplicate","已拒绝记录仍按同一业务键去重");

  const flakyStore=p.createMemoryPendingReplayStore();
  const flakyBuffer=await p.createPendingReplayBuffer({key:"h49-auth-key-2",store:flakyStore,now:()=>NOW});
  const flakyGuarded=p.createReplayAwareKnowledgeService(svc,{buffer:flakyBuffer});
  store.failNextWrite=true;
  await flakyGuarded.appendSeatMemory(memoryInput({memoryId:"M-outage-02-auth"}));
  const authFlush=await flakyBuffer.flush(svc,store,{authorize:async()=>{throw new Error("auth backend timeout TOKEN=sk-live-secret");}});
  assert.equal(authFlush.checked,1);
  assert.equal(authFlush.confirmed,0);
  assert.equal(authFlush.retried,1,"授权后端异常时待回传必须保留并计入重试");
  assert.equal((await flakyBuffer.pending()).length,1,"授权后端异常时待回传必须保留");
  const authItem=(await flakyBuffer.pending())[0];
  assert.equal(authItem.lastError,"授权复核异常，待回传保留，不写入","授权异常不得把原始异常写进待回传");
  assert.ok(!JSON.stringify(flakyStore.records).includes("sk-live-secret"),"待回传落盘不得含敏感报错");
});

test("同一业务键不同载荷冲突不覆盖；补传文件可跨进程重建并继续幂等读回",async()=>{
  const store=memStore();
  const pendingStore=p.createMemoryPendingReplayStore();
  const buffer=await p.createPendingReplayBuffer({key:"h49-conflict-key",store:pendingStore,now:()=>NOW});
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const guarded=p.createReplayAwareKnowledgeService(svc,{buffer});
  store.failNextWrite=true;
  await guarded.ingestExecutionEvent(eventInput({payload:{summary:"第一版虚构摘要"}}));
  const conflict=await buffer.enqueue({kind:"execution-event",input:eventInput({payload:{summary:"冲突第二版摘要"}})});
  assert.equal(conflict.status,"conflict","同一事件号不同载荷必须冲突，不能覆盖待回传");
  assert.equal((await buffer.pending()).length,1);

  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"h49-outbox-"));
  const file=path.join(dir,"pending.json");
  const fileStore=p.createPendingReplayFileStore(file);
  const fileBuffer=await p.createPendingReplayBuffer({key:"h49-file-key",store:fileStore,now:()=>NOW});
  const fileGuarded=p.createReplayAwareKnowledgeService(svc,{buffer:fileBuffer});
  store.failNextWrite=true;
  const mem=memoryInput({memoryId:"M-file-restart",text:"文件待回传虚构条目"});
  await fileGuarded.appendSeatMemory(mem);
  assert.equal((await fileBuffer.pending()).length,1);

  const restarted=await p.createPendingReplayBuffer({key:"h49-file-key",store:p.createPendingReplayFileStore(file),now:()=>NOW+1000});
  assert.equal((await restarted.pending()).length,1,"进程重建后仍应读到加密待回传");
  const flush=await restarted.flush(svc,store,{authorize:()=>true});
  assert.equal(flush.confirmed,1);
  const row=await store.readback("seat-memory","M-file-restart");
  assert.equal(row.data.text,"文件待回传虚构条目");
});

test("混合批次：单条授权异常不拖垮健康项；已落库无确认项按业务键读回修订确认，不盲写",async()=>{
  const store=memStore();
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const writeCounts=new Map();
  const origWrite=store.write;
  store.write=async(kind,id,data,expectedRevision)=>{
    const k=`${kind}|${id}`;writeCounts.set(k,(writeCounts.get(k)??0)+1);
    return origWrite(kind,id,data,expectedRevision);
  };

  // M-partial 模拟“已写入正式存储但上次读回未确认”：先直写，再进入待回传。
  await svc.appendSeatMemory(memoryInput({memoryId:"M-partial",text:"部分落库虚构条目"}));
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"h49-mixed-"));
  const file=path.join(dir,"pending.json");
  const buffer=await p.createPendingReplayBuffer({key:"h49-mixed-key",store:p.createPendingReplayFileStore(file),now:()=>NOW});
  await buffer.enqueue({kind:"seat-memory",input:memoryInput({memoryId:"M-partial",text:"部分落库虚构条目"})});
  await buffer.enqueue({kind:"seat-memory",input:memoryInput({memoryId:"M-bad-auth",text:"授权故障虚构条目"})});
  await buffer.enqueue({kind:"seat-memory",input:memoryInput({memoryId:"M-ok",text:"健康虚构条目"})});

  const authCalls=[];
  const flush=await buffer.flush(svc,store,{authorize:async item=>{
    authCalls.push(item.businessKey);
    if(item.businessKey.includes("M-bad-auth"))throw new Error("AUTH_SECRET_TOKEN=sk-live-secret");
    return true;
  }});
  assert.equal(flush.checked,3,"混合批次三项都应被领取处理");
  assert.equal(flush.confirmed,2,"健康项与已落库项应确认，授权故障项不阻塞");
  assert.equal(flush.retried,1);
  assert.equal(flush.rejected,0);
  assert.equal(authCalls.length,3,"每项补传前都必须重新核权");

  const byKey=Object.fromEntries(flush.results.map(r=>[r.businessKey,r]));
  assert.equal(byKey["seat-memory|M-partial"].status,"confirmed");
  assert.equal(byKey["seat-memory|M-partial"].revision,1,"已落库项应按既有修订确认，不产生新写");
  assert.equal(byKey["seat-memory|M-ok"].status,"confirmed");
  assert.equal(byKey["seat-memory|M-ok"].revision,1);
  assert.equal(byKey["seat-memory|M-bad-auth"].status,"needs-check");
  assert.equal(byKey["seat-memory|M-bad-auth"].reason,"授权复核异常，待回传保留，不写入");

  assert.equal(writeCounts.get("seat-memory|M-partial"),1,"已落库项不得盲写第二次");
  assert.equal(writeCounts.get("seat-memory|M-ok"),1,"健康项只正式落库一次");
  assert.equal([...store.rows.values()].filter(r=>r.kind==="seat-memory").length,2,"授权故障项不得写入");

  const pending=await buffer.pending();
  assert.equal(pending.length,1);
  assert.equal(pending[0].businessKey,"seat-memory|M-bad-auth");
  assert.equal(pending[0].lastError,"授权复核异常，待回传保留，不写入");
  const raw=await fs.readFile(file,"utf8");
  for(const leak of ["M-partial","M-bad-auth","M-ok","部分落库虚构条目","授权故障虚构条目","健康虚构条目","AUTH_SECRET","sk-live-secret"]){
    assert.ok(!raw.includes(leak),`待回传落盘不得含明文或敏感报错：${leak}`);
  }
});

test("全局授权源失效：整批安全保留、不写入、不泄漏原始异常",async()=>{
  const store=memStore();
  const svc=p.createKnowledgeService({store,now:()=>NOW});
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"h49-authdown-"));
  const file=path.join(dir,"pending.json");
  const buffer=await p.createPendingReplayBuffer({key:"h49-authdown-key",store:p.createPendingReplayFileStore(file),now:()=>NOW});
  await buffer.enqueue({kind:"seat-memory",input:memoryInput({memoryId:"M-authdown-1",text:"全局故障虚构一"})});
  await buffer.enqueue({kind:"seat-memory",input:memoryInput({memoryId:"M-authdown-2",text:"全局故障虚构二"})});

  const flush=await buffer.flush(svc,store,{authorize:async()=>{throw new Error("auth source down PASSWORD=hunter2");}});
  assert.equal(flush.status,"pending","全局授权源失效时整批保留为待回传");
  assert.equal(flush.checked,2);
  assert.equal(flush.confirmed,0);
  assert.equal(flush.rejected,0);
  assert.equal(flush.retried,2);
  assert.equal([...store.rows.values()].filter(r=>r.kind==="seat-memory").length,0,"授权源失效不得写入任何业务记录");
  const pending=await buffer.pending();
  assert.equal(pending.length,2);
  assert.ok(pending.every(x=>x.lastError==="授权复核异常，待回传保留，不写入"),"授权异常原因必须固定脱敏");
  const raw=await fs.readFile(file,"utf8");
  for(const leak of ["M-authdown","全局故障虚构","PASSWORD","hunter2"]){
    assert.ok(!raw.includes(leak),`全局授权故障落盘不得含明文或敏感报错：${leak}`);
  }
});
