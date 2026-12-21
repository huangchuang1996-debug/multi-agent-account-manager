import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge-work-order-queue";export * from "./src/prism-knowledge";export * from "./src/prism-knowledge-outbox-execution";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const NOW=Date.now();
function event(eventId,verifier="lark-user"){return {eventId,task:{decisionId:"D-wo",taskId:"T-wo",version:1},kind:"delivery",occurredAt:NOW-1000,actor:{seat:"02",accountAlias:"fixture",identity:{verified:true,verifier,subjectId:"ou_wo",verifiedAt:NOW-60_000}},scope:{storeIds:["store-a"]},payload:{summary:"工单虚构交付",fictional:true},sourceRefs:[{type:"ticket",id:`WO-${eventId}`,label:"虚构工单",version:"v1"}]};}
function memStore(){const rows=new Map();const key=(k,id)=>`${k}|${id}`;return {rows,async read(k,id){return rows.get(key(k,id))??null},async write(k,id,data,expectedRevision){const r={kind:k,idemKey:id,revision:expectedRevision+1,data,updatedAt:NOW,feishuRecordId:`mem-${id}`};rows.set(key(k,id),r);return{revision:r.revision}},async readback(k,id){return this.read(k,id)},async list(k){return [...rows.values()].filter(r=>r.kind===k)}};}

test("1215D 文件队列：重启回查、执行后确认前断点、同键重复、身份拒绝不重跑、经营事实不残留",async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"h49-woq-"));const filePath=path.join(dir,"pending.json");
  const q1=await p.createTrustedWorkOrderKnowledgeQueue({key:"woq-fixture-key-0123456789abcdef",filePath,allowTestFixture:true,now:()=>NOW});
  assert.equal((await q1.enqueueExecutionEvent(event("E-wo-0001"))).status,"queued");
  const q2=await p.createTrustedWorkOrderKnowledgeQueue({key:"woq-fixture-key-0123456789abcdef",filePath,allowTestFixture:true,now:()=>NOW});
  assert.equal((await q2.pending()).length,1,"重启必须回查同一文件队列");
  assert.equal((await q2.enqueueExecutionEvent(event("E-wo-0001"))).status,"duplicate","同键重复不得二次入队");
  const bad=await q2.enqueueExecutionEvent(event("E-wo-bad","test-fixture"));
  assert.equal(bad.status,"queued","allowTestFixture 下仅验证身份门禁由宿主另控");
  const strict=await p.createTrustedWorkOrderKnowledgeQueue({key:"woq-fixture-key-0123456789abcdef",filePath:path.join(dir,"strict.json"),allowTestFixture:false,now:()=>NOW});
  const denied=await strict.enqueueExecutionEvent(event("E-wo-denied","test-fixture"));
  assert.equal(denied.status,"rejected");assert.equal((await strict.pending()).length,0,"身份拒绝不残留待回传");
  const store=memStore();const service=p.createKnowledgeService({store,now:()=>NOW});
  const flush1=await q2.flush(service,store,{authorize:()=>true});
  assert.equal(flush1.confirmed,2,"两条合法执行事件补传确认");assert.equal((await q2.pending()).length,0);
  const flush2=await q2.flush(service,store,{authorize:()=>true});
  assert.equal(flush2.confirmed,0);assert.equal([...store.rows.values()].filter(r=>r.kind==="event").length,2,"同键重复 flush 不重复落库");
  const kinds=(await q2.list()).map(x=>x.operation.kind);
  assert.ok(kinds.every(k=>k==="execution-event"),"文件队列只含执行事件，不把经营事实/拒绝记录变成可补传经营事实");
});

test("1242D f7698f9 回归：全新目录锁不 ENOENT、重启先核业务键、pid 易变算重复、真冲突不误吞",async()=>{
  // 复刻主线 f7698f9 调用面：createPendingReplayFileStore(<iso>/replay/queue.json)，
  // 两个独立 buffer 实例=两个独立进程；跑工单前先用 lookupWorkOrderReplay 核待回传。
  const iso=await fs.mkdtemp(path.join(os.tmpdir(),"h49-f7698f9-"));
  const replayFile=path.join(iso,"replay","queue.json"); // replay/ 目录刻意不预建
  const key="h49-entry-wo-fiction-001";
  const mk=()=>p.createTrustedPendingReplayBuffer({key,filePath:replayFile,now:()=>Date.now()});
  const eventInput=(pid,occ)=>({eventId:"h49-wo-fiction-001",task:{decisionId:"wo-fiction-001-preflight",taskId:"wo-fiction-001",version:1},kind:"observation",occurredAt:occ,actor:{seat:"h49-orchestrator",identity:{verified:true,verifier:"desktop-local",verifiedAt:occ}},scope:{storeIds:["store-fiction-a"]},payload:{orderId:"wo-fiction-001",takeoverGeneration:3,grantId:"g-fiction-1",preview:{status:"verified",rc:0,evidence:{status:"ok",pid,argv:["--check"]}}},sourceRefs:[]});

  // 首跑：全新目录缺 replay/ 时申请 queue.json.lock 不得 ENOENT
  const b1=await mk();
  const r1=await b1.enqueue({kind:"execution-event",input:eventInput(1111,Date.now())});
  assert.equal(r1.status,"queued");
  assert.equal((await b1.pending()).length,1);

  // 二次运行（新进程）：重启先核待回传业务键——命中即 short-circuit，不二次执行预览
  const b2=await mk();
  const lookup=await p.lookupWorkOrderReplay(b2,"wo-fiction-001");
  assert.equal(lookup.status,"pending");assert.equal(lookup.businessKey,"execution-event|h49-wo-fiction-001");
  assert.equal(lookup.item.businessKey,"execution-event|h49-wo-fiction-001");

  // 即便入口未接 short-circuit 而再次 enqueue：pid/occurredAt/verifiedAt 易变字段视为同一回放意图
  const r2=await b2.enqueue({kind:"execution-event",input:eventInput(2222,Date.now()+1)});
  assert.equal(r2.status,"duplicate","pid/时间戳等易变字段不得误判为冲突");
  assert.equal((await b2.pending()).length,1);

  // 真实冲突仍识别：同 eventId 但代次/授权不同 → conflict，不覆盖不把待核变成功
  const conflictInput={...eventInput(3333,Date.now()+2),payload:{orderId:"wo-fiction-001",takeoverGeneration:4,grantId:"g-fiction-9",preview:{status:"verified",rc:0,evidence:{status:"ok",pid:3333,argv:["--check"]}}}};
  const r3=await b2.enqueue({kind:"execution-event",input:conflictInput});
  assert.equal(r3.status,"conflict","业务字段不同必须报真实冲突");
  assert.equal((await b2.pending()).length,1,"冲突不得覆盖已有待回传");
  const kept=(await b2.pending())[0];
  assert.equal(kept.operation.input.payload.grantId,"g-fiction-1","原待回传原件不得被冲突载荷覆盖");
});

test("1245D 跨进程占位：并发抢占唯一、崩溃接管续传、占位不进重放、异人权限隔离",async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"h49-claim-"));
  const replayFile=path.join(dir,"replay","queue.json");
  const key="h49-claim-key-0123456789abcdef";
  const mk=()=>p.createTrustedPendingReplayBuffer({key,filePath:replayFile,now:()=>Date.now()});
  const realEvent=(seat,orderId="wo-claim-001")=>({kind:"execution-event",input:{eventId:`h49-${orderId}`,task:{decisionId:`${orderId}-preflight`,taskId:orderId,version:1},kind:"observation",occurredAt:NOW-1000,actor:{seat,identity:{verified:true,verifier:"lark-user",subjectId:`ou_${seat}`,verifiedAt:NOW-60_000}},scope:{storeIds:["store-a"]},payload:{orderId,preview:{status:"verified",rc:0}},sourceRefs:[]}});

  // 两独立“进程”（不同 ownerId 实例）同业务键并发抢占：唯一 claimed，另一 claimed-by-other 不得执行
  const procA=await mk();const procB=await mk();
  const [cA,cB]=await Promise.all([p.claimWorkOrderReplay(procA,"wo-claim-001"),p.claimWorkOrderReplay(procB,"wo-claim-001")]);
  const statuses=[cA.status,cB.status].sort();
  assert.deepEqual(statuses,["claimed","claimed-by-other"],"同业务键并发只允许一个进程执行");
  assert.equal((await procA.pending()).length,0,"占位声明不得出现在可重放 pending");

  // 占位期间 flush 不得补传（claimed 项永不重放）
  const storeEarly=memStore();const serviceEarly=p.createKnowledgeService({store:storeEarly,now:()=>NOW});
  const flEmpty=await procB.flush(serviceEarly,storeEarly,{authorize:()=>true});
  assert.equal(flEmpty.checked,0,"未核实占位不得补传");

  // 持有者转正：finalize 后进入 pending；另一进程再 claim→already-pending 不得二次执行
  const fin=await p.finalizeWorkOrderReplay(cA.status==="claimed"?procA:procB,realEvent("02"));
  assert.equal(fin.status,"finalized");
  assert.equal((await procA.pending()).length,1);
  const cAgain=await p.claimWorkOrderReplay(procB,"wo-claim-001");
  assert.equal(cAgain.status,"already-pending","已排队不得二次执行预览");

  // 崩溃接管：holder 占位后“崩溃”（不 finalize），租约过期新进程 stolen 接管且仍只执行一次
  const procC=await mk();
  const c1=await p.claimWorkOrderReplay(procC,"wo-crash-001",{leaseMs:40});
  assert.equal(c1.status,"claimed");
  await new Promise(r=>setTimeout(r,70)); // 模拟 holder 崩溃，租约过期
  const procD=await mk();
  const c2=await p.claimWorkOrderReplay(procD,"wo-crash-001",{leaseMs:60_000});
  assert.equal(c2.status,"claimed");assert.equal(c2.stolen,true,"崩溃占位应被接管续传");
  const c3=await p.claimWorkOrderReplay(procC,"wo-crash-001",{leaseMs:40});
  assert.equal(c3.status,"claimed-by-other","原崩溃持有者不得再次执行");

  // 失败释放：claimed 后预览失败 releaseClaim 释放，允许后续重试
  const procE=await mk();
  assert.equal((await p.claimWorkOrderReplay(procE,"wo-release-001")).status,"claimed");
  assert.equal((await p.releaseWorkOrderReplay(procE,"wo-release-001")).status,"released");
  assert.equal((await p.claimWorkOrderReplay(procB,"wo-release-001")).status,"claimed","释放后允许重试");
  await p.releaseWorkOrderReplay(procB,"wo-release-001");

  // claim→enqueue 同进程转正：编排器 preview 后正常 enqueue 即完成 finalize，不需双接口
  const procF=await mk();
  assert.equal((await p.claimWorkOrderReplay(procF,"wo-e2e-001")).status,"claimed");
  const enqFinal=await procF.enqueue(realEvent("02","wo-e2e-001"));
  assert.equal(enqFinal.status,"queued","本实例占位后 enqueue 应转正为可重放 pending");
  assert.ok((await procF.pending()).some(x=>x.businessKey==="execution-event|h49-wo-e2e-001"));

  // 异人权限隔离：flush 仍逐条 authorize，他席位持有者不得借补传越权核销
  const store=memStore();const service=p.createKnowledgeService({store,now:()=>NOW});
  const fl=await procA.flush(service,store,{authorize:item=>item.actorSeat==="02"?true:"越权席位拒绝"});
  assert.equal(fl.confirmed,2,"wo-claim-001 与 wo-e2e-001 两条已转正 pending 均确认");
  const unauth=(await p.claimWorkOrderReplay(procA,"wo-seat-09",{actorSeat:"09"}));
  assert.equal(unauth.status,"claimed");
  await p.finalizeWorkOrderReplay(procA,realEvent("09","wo-seat-09"));
  const fl2=await procA.flush(service,store,{authorize:item=>item.actorSeat==="02"?true:"越权席位拒绝"});
  assert.equal(fl2.rejected,1,"异席位补传必须被 authorize 拒绝不核销");
});

test("1321D 同业务键身份与不可变内容校验：同ID异字段冲突、pid易变恢复、撤权不重试、原件不一致不核销",async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"h49-bizfp-"));
  const replayFile=path.join(dir,"replay","queue.json");
  const key="h49-bizfp-key-0123456789abcdef";
  const mk=(file=replayFile)=>p.createTrustedPendingReplayBuffer({key,filePath:file,now:()=>Date.now()});
  const order=(reviews)=>({orderId:"wo-biz-001",storeId:"store-a",platform:"douyin",capability:"review",kind:"review_preview",payload:{metrics:{reviews},accountAlias:"acct-a",businessDay:"2026-12-24",metricVersion:"mv-1"}});
  const fp1=p.workOrderBusinessFingerprint(order(1));
  const fp2=p.workOrderBusinessFingerprint(order(2));
  assert.notEqual(fp1,fp2,"reviews 变化必须产生不同业务指纹");
  assert.notEqual(p.workOrderBusinessFingerprint({...order(1),storeId:"store-b"}),fp1,"同ID异门店=真实冲突");
  assert.notEqual(p.workOrderBusinessFingerprint({...order(1),payload:{...order(1).payload,businessDay:"2026-12-25"}}),fp1,"同ID异业务日=真实冲突");
  assert.notEqual(p.workOrderBusinessFingerprint({...order(1),payload:{...order(1).payload,accountAlias:"acct-b"}}),fp1,"同ID异执行人=真实冲突");
  const evOp=(hash,extra={})=>({kind:"execution-event",input:{eventId:"h49-wo-biz-001",task:{decisionId:"wo-biz-001-preflight",taskId:"wo-biz-001",version:1},kind:"observation",occurredAt:NOW-1000,actor:{seat:"02",identity:{verified:true,verifier:"lark-user",subjectId:"ou_02",verifiedAt:NOW-60_000}},scope:{storeIds:["store-a"]},payload:{orderId:"wo-biz-001",businessHash:hash,preview:{status:"verified",rc:0},...extra},sourceRefs:[]}});

  const a=await mk();
  const c1=await p.claimWorkOrderReplay(a,"wo-biz-001",{businessHash:fp1});
  assert.equal(c1.status,"claimed");assert.equal(c1.businessVerdict,"match");
  assert.equal((await a.enqueue(evOp(fp1,{pid:111}))).status,"queued");

  // 同内容只变 pid/进程时间：already-pending + match，可安全恢复不重跑
  const b=await mk();
  const c2=await p.claimWorkOrderReplay(b,"wo-biz-001",{businessHash:fp1,now:()=>Date.now()+999});
  assert.equal(c2.status,"already-pending");assert.equal(c2.businessVerdict,"match","pid/进程时间易变仍同一业务内容");

  // 同 ID 变 reviews：already-pending + mismatch=真实变更冲突，不得 resumed_replay
  const c3=await p.claimWorkOrderReplay(b,"wo-biz-001",{businessHash:fp2});
  assert.equal(c3.status,"already-pending");assert.equal(c3.businessVerdict,"mismatch","同ID异指标必须报真实冲突");

  // 旧记录未声明 businessHash：undeclared 待核，不得当 match
  const legacyFile=path.join(dir,"replay-legacy","queue.json");
  const legacy=await mk(legacyFile);
  await legacy.enqueue({kind:"execution-event",input:{eventId:"h49-wo-legacy-001",task:{decisionId:"wo-legacy-001-preflight",taskId:"wo-legacy-001",version:1},kind:"observation",occurredAt:NOW-1000,actor:{seat:"02",identity:{verified:true,verifier:"lark-user",subjectId:"ou_02",verifiedAt:NOW-60_000}},scope:{storeIds:["store-a"]},payload:{orderId:"wo-legacy-001"},sourceRefs:[]}});
  const c4=await p.claimWorkOrderReplay(legacy,"wo-legacy-001",{businessHash:p.workOrderBusinessFingerprint({orderId:"wo-legacy-001",storeId:"store-a"})});
  assert.equal(c4.status,"already-pending");assert.equal(c4.businessVerdict,"undeclared","未声明指纹按待核不得当 match");

  // 授权接口契约：authorize 可读到 item.operation.input.actor.identity.verifier——
  // verifier 未实接/非受信即拒绝，不默认通过；撤权记 rejected 不重跑不核销
  const store=memStore();const service=p.createKnowledgeService({store,now:()=>NOW});
  let seenVerifier;
  const denied=await a.flush(service,store,{authorize:item=>{seenVerifier=item.operation.input.actor?.identity?.verifier;return item.businessKey.includes("wo-biz-001")?"撤权":true;}});
  assert.equal(seenVerifier,"lark-user","authorize 必须能读到执行人 verifier 供主线实接核验");
  assert.equal(denied.rejected,1);
  const c5=await p.claimWorkOrderReplay(b,"wo-biz-001",{businessHash:fp1});
  assert.equal(c5.status,"rejected","撤权终态不得被重试复活");
  assert.equal(await store.read("event","h49-wo-biz-001"),null,"撤权不得落正式层");

  // 原件不一致不得核销：正式存储同键已有不同内容 → needs-check 保留不确认
  const file2=path.join(dir,"replay2","queue.json");
  const b2=await mk(file2);
  await b2.enqueue(evOp(fp1,{pid:222}));
  const badStore=memStore();
  badStore.rows.set("event|h49-wo-biz-001",{kind:"event",idemKey:"h49-wo-biz-001",revision:1,data:{eventId:"h49-wo-biz-001",payload:{tampered:true}},updatedAt:NOW});
  const badService=p.createKnowledgeService({store:badStore,now:()=>NOW});
  const flBad=await b2.flush(badService,badStore,{authorize:()=>true});
  assert.equal(flBad.confirmed,0);assert.equal(flBad.retried,1,"原件不一致只待核不核销");
  assert.equal((await b2.pending()).length,1,"原件不一致待回传保留不得丢弃");
});

test("1341D resumed_replay 只续核验：缺授权阻断保留、授权恢复确认、撤权终态、不重做业务",async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"h49-verify-"));
  const replayFile=path.join(dir,"replay","queue.json");
  const key="h49-verify-key-0123456789abcdef";
  const mk=()=>p.createTrustedPendingReplayBuffer({key,filePath:replayFile,now:()=>Date.now()});
  const orderId="wo-verify-001",otherId="wo-verify-002";
  const fp=p.workOrderBusinessFingerprint({orderId,storeId:"store-a"});
  const fpOther=p.workOrderBusinessFingerprint({orderId:otherId,storeId:"store-a"});
  const evOp=(id)=>({kind:"execution-event",input:{eventId:`h49-${id}`,task:{decisionId:`${id}-preflight`,taskId:id,version:1},kind:"observation",occurredAt:NOW-1000,actor:{seat:"02",identity:{verified:true,verifier:"lark-user",subjectId:"ou_02",verifiedAt:NOW-60_000}},scope:{storeIds:["store-a"]},payload:{orderId:id,businessHash:id===orderId?fp:fpOther,preview:{status:"verified",rc:0}},sourceRefs:[]}});

  // 首跑：claim→业务执行（runner 只计一次）→outbox queued
  let runnerCalls=0;const fakeRunner=async()=>{runnerCalls++;return {status:"ok"};};
  const b1=await mk();
  assert.equal((await p.claimWorkOrderReplay(b1,orderId,{businessHash:fp})).status,"claimed");
  await fakeRunner();
  assert.equal((await b1.enqueue(evOp(orderId))).status,"queued");
  const bOther=await mk();
  assert.equal((await p.claimWorkOrderReplay(bOther,otherId,{businessHash:fpOther})).status,"claimed");
  await fakeRunner();
  assert.equal((await bOther.enqueue(evOp(otherId))).status,"queued");
  assert.equal(runnerCalls,2);

  // knowledge blocked：已授权飞书身份缺失（授权源失效）→ 核验异常记 needs-check，待回传保留不落正式层
  const store=memStore();const service=p.createKnowledgeService({store,now:()=>NOW});
  const blocked=await b1.flush(service,store,{authorize:async()=>{throw new Error("飞书CLI未配置：缺已授权身份")},businessKey:`execution-event|h49-${orderId}`});
  assert.equal(blocked.retried,1,"核验异常安全保留不写");assert.equal(blocked.confirmed,0);
  assert.equal((await b1.pending()).length,2,"blocked 不得丢待回传");
  assert.equal(await store.read("event",`h49-${orderId}`),null,"未核实不得落正式层");

  // resumed_replay：只续核验该业务键——不重跑 runner、不碰其他工单待回传
  const resume=await p.resumeWorkOrderVerifyOnly(orderId,{
    pending:()=>b1.pending(),
    verifyOnly:(bk)=>b1.flush(service,store,{authorize:()=>true,businessKey:bk}),
  });
  assert.equal(resume.status,"verify-only");assert.equal(resume.result.status,"confirmed");
  assert.equal(runnerCalls,2,"resumed_replay 只续核验不得重做业务执行");
  assert.equal((await b1.pending()).length,1,"其他工单待回传不受影响");
  const row=await store.read("event",`h49-${orderId}`);
  assert.ok(row&&row.revision===1,"核验确认后正式层恰一条");

  // 已核销后再次 resumed_replay：absent，不得据此重执行业务
  const again=await p.resumeWorkOrderVerifyOnly(orderId,{pending:()=>b1.pending(),verifyOnly:async()=>{throw new Error("不得调用");}});
  assert.equal(again.status,"absent");assert.equal(runnerCalls,2);

  // 授权撤销：verify-only authorize 拒绝 → rejected 终态，不落正式层；
  // 之后 resume absent（rejected 不进可重放）、claim rejected 不复活
  const rev=await p.resumeWorkOrderVerifyOnly(otherId,{
    pending:()=>b1.pending(),
    verifyOnly:(bk)=>b1.flush(service,store,{authorize:()=>"授权已撤销",businessKey:bk}),
  });
  assert.equal(rev.status,"verify-only");assert.equal(rev.result.status,"rejected");
  assert.equal(await store.read("event",`h49-${otherId}`),null,"撤权不得落正式层");
  const afterRev=await p.resumeWorkOrderVerifyOnly(otherId,{pending:()=>b1.pending(),verifyOnly:async()=>{throw new Error("不得调用");}});
  assert.equal(afterRev.status,"absent","撤权终态不得被核验重试复活");
  assert.equal((await p.claimWorkOrderReplay(b1,otherId,{businessHash:fpOther})).status,"rejected");
});
