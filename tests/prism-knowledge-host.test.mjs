import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {build} from "esbuild";

const result=await build({stdin:{contents:'export * from "./src/prism-knowledge-host"; export * from "./src/prism-knowledge-lark"; export * from "./src/prism-knowledge"; export * from "./src/prism-knowledge-outbox-execution"; export * from "./src/prism-knowledge-outbox";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=Date.now();
function output(data){return JSON.stringify({ok:true,identity:"user",data});}
function matrix(rows,fields,ids,extra={}){return {data:rows,fields,record_id_list:ids,has_more:false,...extra};}
function fakeLark(){
  const tables=new Map();let seq=0;const calls=[];let failBeforeUpsert=false,failListTimes=0,failListOnceAfterUpsert=false,upsertCount=0;
  function table(t){if(!tables.has(t))tables.set(t,new Map());return tables.get(t);}
  async function exec(bin,args){
    calls.push([bin,...args]);
    const cmd=args.find(a=>a.startsWith("+"));
    const get=(name)=>{const i=args.indexOf(name);return i>=0?args[i+1]:undefined;};
    const tableId=get("--table-id");const rows=table(tableId);
    if(cmd==="+record-list"){
      if(failListTimes>0){failListTimes--;throw new Error("record-list timeout");}
      const filter=JSON.parse(get("--filter-json")??"null");
      const limit=Number(get("--limit")??200),offset=Number(get("--offset")??0);
      let arr=[...rows.entries()].map(([recordId,x])=>({recordId,...x}));
      const cond=filter?.conditions?.[0];
      if(Array.isArray(cond)&&cond[1]==="==")arr=arr.filter(r=>r.fields[cond[0]]===cond[2]);
      const page=arr.slice(offset,offset+limit);
      const fields=page.length?Object.keys(page[0].fields):["话题编号","创建时间","内容JSON","先交后见","议题编号","发起席位","类型","参与席位","改派次数","状态"];
      return {stdout:output(matrix(page.map(r=>Object.values(r.fields)),fields,page.map(r=>r.recordId),{has_more:offset+limit<arr.length}))};
    }
    if(cmd==="+record-upsert"){
      if(failBeforeUpsert){failBeforeUpsert=false;throw new Error("fault-injected pre-write outage");}
      const fields=JSON.parse(get("--json"));const rid=get("--record-id")??`rec${++seq}`;rows.set(rid,{fields});upsertCount++;
      if(failListOnceAfterUpsert){failListOnceAfterUpsert=false;failListTimes=3;}
      return {stdout:output({record:{record_id_list:[rid]}})};
    }
    throw new Error("unexpected command "+cmd);
  }
  return {exec,calls,tables,get upserts(){return upsertCount;},set failBeforeUpsert(v){failBeforeUpsert=v},set failListOnceAfterUpsert(v){failListOnceAfterUpsert=v}};
}
function event(eventId,summary="宿主衔接虚构事件"){
  return {
    eventId,task:{decisionId:"D-host",taskId:"T-host",version:1},kind:"clue",occurredAt:NOW-1000,
    actor:{seat:"02",accountAlias:"fixture-alias",identity:{verified:true,verifier:"lark-user",subjectId:"ou_fixture_subject",verifiedAt:NOW-60_000},grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]}},
    scope:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]},
    payload:{summary,fictional:true},sourceRefs:[{type:"ticket",id:`WO-${eventId}`,label:"虚构工单",version:"v1"}],
  };
}
function storeIdentity(){return {profile:"p",cliAs:"user",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",identityVerifier:"lark-user",readbackRetry:{times:2,delayMs:0},uncertaintyRetry:{times:2,delayMs:0}};}
async function tempDir(){return fs.mkdtemp(path.join(os.tmpdir(),"h49-host-"));}

test("正式宿主入口：断线保留、重启补传一次、原件读回、撤权不写不回落",async()=>{
  const dir=await tempDir();const filePath=path.join(dir,"pending.json");
  const fx=fakeLark();
  const host1=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath,exec:fx.exec,store:storeIdentity(),now:()=>NOW});
  assert.equal(p.cliAsForVerifier("lark-user"),"user");
  assert.equal(p.cliAsForVerifier("lark-bot"),"bot");
  assert.equal(p.cliAsForVerifier("desktop-local"),null);
  assert.equal(p.cliAsForVerifier("test-fixture"),null);

  fx.failBeforeUpsert=true;
  const enq=await host1.enqueueExecutionEvent(event("E-host-0001","断线后恢复虚构事件"));
  assert.equal(enq.status,"queued");
  const bad=await host1.flush({authorize:()=>true});
  assert.equal(bad.confirmed,0);assert.equal(bad.retried,1);
  assert.equal((await host1.pending()).length,1,"断线后待回传必须保留");
  assert.equal([...fx.tables.get("hive").values()].filter(r=>JSON.parse(r.fields["内容JSON"]).idemKey==="E-host-0001").length,0,"断线不得落库");

  // 重启：新宿主同 pendingFile/同密钥/同授权身份，只补传一次。
  const host2=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath,exec:fx.exec,store:storeIdentity(),now:()=>NOW});
  assert.equal((await host2.pending()).length,1,"重启后必须回查同一待回传");
  const ok=await host2.flush({authorize:()=>true});
  assert.equal(ok.confirmed,1);assert.equal(ok.rejected,0);
  assert.equal((await host2.pending()).length,0);
  const landed=[...fx.tables.get("hive").values()].filter(r=>JSON.parse(r.fields["内容JSON"]).idemKey==="E-host-0001");
  assert.equal(landed.length,1,"恢复后同一业务键只补传落库一次");
  const rb=await host2.store().readback("event","E-host-0001");
  assert.equal(rb.data.eventId,"E-host-0001");
  assert.equal(rb.data.payload.summary,"断线后恢复虚构事件");
  assert.equal(rb.revision,1);

  // 撤权：同队列新事件核权拒绝，正式存储不写，待回传按 rejected 终态保留审计不回落。
  await host2.enqueueExecutionEvent(event("E-host-0002","撤权虚构事件"));
  const denied=await host2.flush({authorize:item=>item.businessKey.includes("E-host-0002")?"授权已撤销":true});
  assert.equal(denied.rejected,1);assert.equal(denied.confirmed,0);
  assert.equal(await host2.store().read("event","E-host-0002"),null,"撤权事件不得写入正式存储");
  assert.equal((await host2.pending()).length,0,"rejected 不进入待回传队列");
  assert.ok((await host2.list()).some(x=>x.businessKey==="execution-event|E-host-0002"&&x.status==="rejected"));
});

test("正式宿主授权不齐：可入队待回查，flush 阻断且不回落其他账号或演练文件",async()=>{
  const dir=await tempDir();const filePath=path.join(dir,"pending.json");const fx=fakeLark();
  const noStore=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath,exec:fx.exec,now:()=>NOW});
  const enq=await noStore.enqueueExecutionEvent(event("E-host-blocked","授权不齐虚构事件"));
  assert.equal(enq.status,"queued");
  await assert.rejects(()=>noStore.flush({authorize:()=>true}),/授权不齐|store/);
  assert.equal((await noStore.pending()).length,1,"授权不齐不得领取或丢弃待回传");
  assert.equal(fx.calls.length,0,"授权不齐不得调用 lark-cli 或回落演练文件");

  const badIdentity=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath:path.join(dir,"pending2.json"),exec:fx.exec,store:{...storeIdentity(),identityVerifier:"lark-bot",cliAs:"user"},now:()=>NOW});
  await badIdentity.enqueueExecutionEvent(event("E-host-badid","身份不匹配虚构事件"));
  await assert.rejects(()=>badIdentity.flush({authorize:()=>true}),/identityVerifier|授权不齐/);
  assert.equal((await badIdentity.pending()).length,1);
  assert.equal(fx.calls.length,0);
});

test("业务事实原件核对：有效与缺报并存、写回超时、晚到不覆盖、撤权/财务拒绝",async()=>{
  const dir=await tempDir();const fx=fakeLark();
  const host=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath:path.join(dir,"pending.json"),exec:fx.exec,store:storeIdentity(),now:()=>NOW});
  const actor={seat:"02",accountAlias:"fixture-alias",identity:{verified:true,verifier:"lark-user",subjectId:"ou_fixture_subject",verifiedAt:NOW-60_000},grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]}};
  const locator={store:"store-a",platform:"douyin",accountAlias:"acct-a",businessDay:"2026-12-17",reportType:"日报",metricVersion:"v1"};
  const fact=(over)=>({task:{decisionId:"D-biz",taskId:"T-biz",version:1},locator,metrics:{orders:12,complaints:null},evidence:{evidenceId:"EV-1",sourceUrl:"https://example.invalid/evidence/1",capturedAt:NOW-2000,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,sourceVersion:"src-v1"},actor,...over});
  const first=await host.service().ingestBusinessFact(fact());
  assert.equal(first.status,"written");assert.equal(first.revision,1);
  const second=await host.service().ingestBusinessFact(fact({metrics:{orders:null,complaints:2},evidence:{evidenceId:"EV-2",capturedAt:NOW-1000,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,sourceVersion:"src-v2"}}));
  assert.equal(second.status,"written");assert.equal(second.revision,2);
  const snap=await host.readBusinessFactOriginal(locator);
  assert.equal(snap.found,true);assert.equal(snap.businessDay,"2026-12-17");assert.equal(snap.store,"store-a");assert.equal(snap.channel,"douyin");
  assert.equal(snap.rowVersion,2);assert.equal(snap.consistency,"stable");assert.ok(snap.feishuRecordId);assert.equal(snap.sourceVersion,"src-v2");
  assert.equal(JSON.stringify(snap).includes("orders"),false,"原件核对不得回传财务/指标明细");
  const missing=await host.readBusinessFactOriginal({...locator,reportType:"缺报"});
  assert.equal(missing.found,false);assert.equal(missing.consistency,"missing");

  fx.failListOnceAfterUpsert=true;
  const partial=await host.service().ingestBusinessFact(fact({metrics:{orders:15},evidence:{evidenceId:"EV-3",capturedAt:NOW-500,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,sourceVersion:"src-v3"}}));
  assert.equal(partial.status,"needs-check","部分写回超时不得当成功");
  const pend=await host.pending();
  assert.equal(pend.length,1,"部分写回超时须进入同一受信待回传");
  assert.equal(pend[0].operation.kind,"business-fact");
  const afterTimeout=await host.readBusinessFactOriginal(locator);
  assert.equal(afterTimeout.consistency,"stable");assert.equal(afterTimeout.rowVersion,3,"超时后仍可按业务键核对已落原件");

  const late=await host.service().ingestBusinessFact(fact({metrics:{orders:99,complaints:99},evidence:{evidenceId:"EV-old",capturedAt:NOW-9000,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,sourceVersion:"src-old"}}));
  assert.equal(late.status,"skipped","旧批次晚到不得覆盖较新原件");
  const deniedActor={...actor,identity:{...actor.identity,verified:false}};
  const revoked=await host.service().ingestBusinessFact(fact({actor:deniedActor,metrics:{orders:20}}));
  assert.equal(revoked.status,"rejected");
  const finance=await host.service().ingestBusinessFact(fact({metrics:{收入:1}}));
  assert.equal(finance.status,"rejected");
  const finalSnap=await host.readBusinessFactOriginal(locator);
  assert.equal(finalSnap.rowVersion,3);assert.equal(finalSnap.consistency,"stable");
  const replay=await host.flush({authorize:()=>true});
  assert.equal(replay.confirmed,1,"已落库的业务事实重放按原件读回确认，不重复写");
  assert.equal(replay.rejected,0);assert.equal((await host.pending()).length,0);
  const afterReplay=await host.readBusinessFactOriginal(locator);
  assert.equal(afterReplay.rowVersion,3);assert.equal(afterReplay.consistency,"stable");
});

test("经营回执完整入口：先核飞书原件再更新知识，错键错版本/缺失/撤权不确认",async()=>{
  const dir=await tempDir();const fx=fakeLark();
  const host=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath:path.join(dir,"pending.json"),exec:fx.exec,store:storeIdentity(),now:()=>NOW});
  const actor={seat:"02",accountAlias:"fixture-alias",identity:{verified:true,verifier:"lark-user",subjectId:"ou_fixture_subject",verifiedAt:NOW-60_000},grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]}};
  const locator={store:"store-a",platform:"douyin",accountAlias:"acct-a",businessDay:"2026-12-18",reportType:"日报",metricVersion:"v1"};
  const fact=(over)=>({task:{decisionId:"D-receipt",taskId:"T-receipt",version:1},locator,metrics:{orders:7},evidence:{evidenceId:"RC-1",capturedAt:NOW-3000,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,sourceVersion:"src-1"},actor,...over});
  const create=await host.ingestBusinessFactChecked(fact(),{expect:{requireExisting:false}});
  assert.equal(create.status,"confirmed");assert.equal(create.evidence.rowVersion,1);assert.equal(create.evidence.consistency,"stable");
  const update=await host.ingestBusinessFactChecked(fact({metrics:{orders:8},evidence:{evidenceId:"RC-2",capturedAt:NOW-2000,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,sourceVersion:"src-2"}}),{expect:{rowVersion:1,sourceVersion:"src-1",requireExisting:true}});
  assert.equal(update.status,"confirmed");assert.equal(update.evidence.rowVersion,2);
  const beforeBad=fx.upserts;
  const wrong=await host.ingestBusinessFactChecked(fact({metrics:{orders:9},evidence:{evidenceId:"RC-3",capturedAt:NOW-1000,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,sourceVersion:"src-3"}}),{expect:{rowVersion:99,sourceVersion:"src-2",requireExisting:true}});
  assert.equal(wrong.status,"rejected");assert.equal(fx.upserts,beforeBad,"错版本不得写入");
  const missing=await host.ingestBusinessFactChecked(fact({locator:{...locator,reportType:"缺报"},evidence:{evidenceId:"RC-miss",capturedAt:NOW-1000,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,sourceVersion:"src-miss"}}),{expect:{requireExisting:true}});
  assert.equal(missing.status,"missing-original");assert.equal(missing.evidence.consistency,"missing");
  fx.failListOnceAfterUpsert=true;
  const outerFail=await host.ingestBusinessFactChecked(fact({metrics:{orders:10},evidence:{evidenceId:"RC-4",capturedAt:NOW-500,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,sourceVersion:"src-4"}}),{expect:{rowVersion:2,sourceVersion:"src-2",requireExisting:true}});
  assert.equal(outerFail.status,"needs-check");assert.equal(outerFail.pending,true,"外层失败内层成功只保留待核证据，不确认");
  assert.equal(outerFail.evidence.rowVersion,3);assert.equal(outerFail.evidence.consistency,"stable");
  const revoked=await host.ingestBusinessFactChecked(fact({actor:{...actor,identity:{...actor.identity,verified:false}},metrics:{orders:11}}),{expect:{rowVersion:3,sourceVersion:"src-4",requireExisting:true}});
  assert.equal(revoked.status,"rejected");
  const replay=await host.flush({authorize:()=>true});
  assert.equal(replay.confirmed,1);assert.equal((await host.pending()).length,0);
  const final=await host.readBusinessFactOriginal(locator);
  assert.equal(final.rowVersion,3);assert.equal(final.consistency,"stable");
});

test("低内存分段回放：按渠道/业务键排序、cursor续传、飞书不通保留缺项、旧回执不覆盖",async()=>{
  const dir=await tempDir();const fx=fakeLark();const filePath=path.join(dir,"pending.json");
  const mk=(seat,channel,day,cap,orders,src)=>({input:{task:{decisionId:"D-seg",taskId:`T-${seat}-${channel}`,version:1},locator:{store:"store-a",platform:channel,accountAlias:"acct-a",businessDay:day,reportType:"日报",metricVersion:"v1"},metrics:{orders},evidence:{evidenceId:`SEG-${src}`,capturedAt:cap,storeName:"门店A",expectedStoreName:"门店A",businessDay:day,sourceVersion:src},actor:{seat,accountAlias:"fixture-alias",identity:{verified:true,verifier:"lark-user",subjectId:`ou_${seat}`,verifiedAt:NOW-60_000},grants:{projectIds:["h48"],storeIds:["store-a"],channels:[channel]}}},expect:{requireExisting:false}});
  const items=[mk("09","xiaohongshu","2026-12-18",NOW-1000,3,"xhs"),mk("02","douyin","2026-12-18",NOW-9000,99,"old"),mk("02","douyin","2026-12-18",NOW-100,10,"new")];
  const host=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath,exec:fx.exec,store:storeIdentity(),now:()=>NOW});
  const seg1=await host.ingestBusinessFactCheckedBatch(items,{limit:1});
  assert.equal(seg1.processed,1);assert.equal(seg1.done,false);assert.ok(seg1.nextCursor);
  const seg2=await host.ingestBusinessFactCheckedBatch(items,{cursor:seg1.nextCursor,limit:1});
  assert.equal(seg2.processed,1);assert.equal(seg2.results[0].status,"confirmed","旧回执迟到按已核原件确认不覆盖");
  fx.failBeforeUpsert=true;
  const seg3=await host.ingestBusinessFactCheckedBatch(items,{cursor:seg2.nextCursor,limit:1});
  assert.equal(seg3.done,true);assert.equal(seg3.results[0].status,"needs-check","飞书不通保留缺项待回传");
  assert.equal((await host.pending()).length,1);
  const host2=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath,exec:fx.exec,store:storeIdentity(),now:()=>NOW});
  assert.equal((await host2.pending()).length,1,"重启后仍回查同一缺项");
  const replay=await host2.flush({authorize:()=>true});assert.equal(replay.confirmed,1);assert.equal((await host2.pending()).length,0);
  const rb=await host2.store().readback("business","store-a|douyin|acct-a|2026-12-18|日报|v1");
  assert.equal(rb.data.metrics.orders,10,"旧回执不得覆盖最新版本");
});

test("intake分流：经营回执补locator走原件核对，执行事件走事件通道，畸形/缺字段拒绝不写",async()=>{
  const dir=await tempDir();const fx=fakeLark();
  const host=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath:path.join(dir,"pending.json"),exec:fx.exec,store:storeIdentity(),now:()=>NOW});
  const actor={seat:"02",accountAlias:"fixture-alias",identity:{verified:true,verifier:"lark-user",subjectId:"ou_fixture_subject",verifiedAt:NOW-60_000},grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]}};
  const receipt={task:{decisionId:"D-intake",taskId:"T-intake",version:1},businessDay:"2026-12-19",store:"store-a",channel:"douyin",accountAlias:"acct-a",reportType:"日报",metricVersion:"v1",metrics:{orders:4},evidence:{evidenceId:"IN-1",capturedAt:NOW-1000,storeName:"门店A",expectedStoreName:"门店A",businessDay:"2026-12-19",sourceVersion:"src-i"},actor,expect:{requireExisting:false}};
  const biz=await host.ingestIntake(receipt);
  assert.equal(biz.routed,"business-fact");assert.equal(biz.result.status,"confirmed");assert.equal(biz.result.evidence.rowVersion,1);assert.ok(fx.calls.length>0,"经营回执必须真实调用飞书后端");
  const ev=await host.ingestIntake(event("E-intake-0001","分流虚构事件"));
  assert.equal(ev.routed,"execution-event");assert.equal(ev.result.status,"written");
  const bad=await host.ingestIntake({foo:1});
  assert.equal(bad.routed,"rejected");
  const miss=await host.ingestIntake({businessDay:"2026-12-19"});
  assert.equal(miss.routed,"business-fact");assert.equal(miss.result.status,"rejected");assert.match(miss.result.reason,/缺字段/);
  const sim=await host.ingestIntake({...receipt,simulated:true});
  assert.equal(sim.result.status,"rejected");
  const fixture=await host.ingestIntake({...receipt,actor:{...actor,identity:{...actor.identity,verifier:"test-fixture"}}});
  assert.equal(fixture.result.status,"rejected");
  const wrongDay=await host.ingestIntake({...receipt,evidence:{...receipt.evidence,businessDay:"2026-12-20"}});
  assert.equal(wrongDay.result.status,"rejected");
  const unknown=await host.ingestIntake({...event("E-bad-status"),status:"timeout"});
  assert.equal(unknown.routed,"rejected");assert.match(unknown.reason,/状态未知/);
});

test("可信事实与原件独立回读：拒绝不残留经营事实，重启/重复批次正负对照",async()=>{
  const dir=await tempDir();const fx=fakeLark();const filePath=path.join(dir,"pending.json");
  const host=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath,exec:fx.exec,store:storeIdentity(),now:()=>NOW});
  const actor={seat:"02",accountAlias:"fixture-alias",identity:{verified:true,verifier:"lark-user",subjectId:"ou_fixture_subject",verifiedAt:NOW-60_000},grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]}};
  const locator={store:"store-a",platform:"douyin",accountAlias:"acct-a",businessDay:"2026-12-21",reportType:"日报",metricVersion:"v1"};
  const fact=(over)=>({task:{decisionId:"D-verify",taskId:"T-verify",version:1},locator,metrics:{orders:5},evidence:{evidenceId:"VF-1",capturedAt:NOW-1000,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,sourceVersion:"vf-1"},actor,...over});
  const before=fx.upserts;
  const bad=await host.ingestBusinessFactChecked(fact({actor:{...actor,identity:{...actor.identity,verifier:"desktop-local"}}}),{expect:{requireExisting:false}});
  assert.equal(bad.status,"rejected");assert.equal(fx.upserts,before,"拒绝不得写正式层");
  assert.equal((await host.pending()).length,0,"拒绝不得残留可重放经营事实");
  const host2=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath,exec:fx.exec,store:storeIdentity(),now:()=>NOW});
  assert.equal((await host2.pending()).length,0,"拒绝后重启仍无经营事实待回传");
  const create=await host2.ingestBusinessFactChecked(fact(),{expect:{requireExisting:false}});
  assert.equal(create.status,"confirmed");assert.equal(create.evidence.rowVersion,1);
  const match=await host2.verifyBusinessFactOriginal(locator,{rowVersion:1,sourceVersion:"vf-1",requireExisting:true});
  assert.equal(match.status,"match");assert.equal(match.evidence.rowVersion,1);
  const mismatch=await host2.verifyBusinessFactOriginal(locator,{rowVersion:2});
  assert.equal(mismatch.status,"mismatch");
  const missing=await host2.verifyBusinessFactOriginal({...locator,reportType:"缺报"});
  assert.equal(missing.status,"missing");
  const upsertsBeforeNull=fx.upserts;
  const allNull=await host2.ingestBusinessFactChecked(fact({metrics:{orders:null,complaints:null},evidence:{evidenceId:"VF-null",capturedAt:NOW-400,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,sourceVersion:"vf-null"}}),{expect:{requireExisting:true,rowVersion:1,sourceVersion:"vf-1"}});
  assert.equal(allNull.status,"rejected");assert.equal(fx.upserts,upsertsBeforeNull,"全 null 缺报不得写正式层");assert.equal((await host2.pending()).length,0);
  const upd=fact({metrics:{orders:6},evidence:{evidenceId:"VF-2",capturedAt:NOW-500,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,sourceVersion:"vf-2"}});
  const u1=await host2.ingestBusinessFactChecked(upd,{expect:{requireExisting:true,rowVersion:1,sourceVersion:"vf-1"}});
  assert.equal(u1.status,"confirmed");assert.equal(u1.evidence.rowVersion,2);
  const upsertsBeforeDup=fx.upserts;
  const u2=await host2.ingestBusinessFactChecked(upd,{expect:{requireExisting:true,rowVersion:2,sourceVersion:"vf-2"}});
  assert.equal(u2.status,"confirmed");assert.equal(fx.upserts,upsertsBeforeDup,"重复批次同键同载荷不得重复写");
});

test("经营事实证据待核：缺源日期/分页未完/零值无依据不确认，真实零值与非零通过",async()=>{
  const dir=await tempDir();const fx=fakeLark();
  const host=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath:path.join(dir,"pending.json"),exec:fx.exec,store:storeIdentity(),now:()=>NOW});
  const actor={seat:"02",accountAlias:"fixture-alias",identity:{verified:true,verifier:"lark-user",subjectId:"ou_fixture_subject",verifiedAt:NOW-60_000},grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]}};
  const locator={store:"store-a",platform:"douyin",accountAlias:"acct-a",businessDay:"2026-12-22",reportType:"日报",metricVersion:"v1"};
  const fact=(over)=>({task:{decisionId:"D-evidence",taskId:"T-evidence",version:1},locator,metrics:{reviews:0},evidence:{evidenceId:"EV-z",capturedAt:NOW-1000,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,status:"complete",paginationComplete:true,zeroEvidence:true,sourceVersion:"src-z"},actor,...over});
  const bizPending=async()=>(await host.pending()).filter(x=>x.businessKey.startsWith("business-fact")).length;

  const ok=await host.ingestBusinessFactChecked(fact(),{expect:{requireExisting:false}});
  assert.equal(ok.status,"confirmed");assert.equal(ok.evidence.rowVersion,1);assert.equal(fx.upserts,1,"完整证据+真实零值依据应通过");
  const nonZero=await host.ingestBusinessFactChecked(fact({locator:{...locator,reportType:"日报-非零"},metrics:{orders:3},evidence:{evidenceId:"EV-nz",capturedAt:NOW-900,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,status:"complete",paginationComplete:true,sourceVersion:"src-nz"}}),{expect:{requireExisting:false}});
  assert.equal(nonZero.status,"confirmed","非零指标不强加零值依据字段");assert.equal(fx.upserts,2);

  const dayMiss=await host.ingestBusinessFactChecked(fact({locator:{...locator,reportType:"日报-缺日"},evidence:{evidenceId:"EV-day",capturedAt:NOW-800,storeName:"门店A",expectedStoreName:"门店A",status:"complete",paginationComplete:true,zeroEvidence:true,sourceVersion:"src-day"}}),{expect:{requireExisting:false}});
  assert.equal(dayMiss.status,"needs-check");assert.match(dayMiss.reason,/businessDay/);assert.equal(fx.upserts,2,"缺源日期不得写正式层");assert.equal(await bizPending(),0,"缺证据不得变成可重放经营事实");

  const partial=await host.ingestBusinessFactChecked(fact({locator:{...locator,reportType:"日报-缺页"},evidence:{evidenceId:"EV-part",capturedAt:NOW-700,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,status:"partial",paginationComplete:false,zeroEvidence:true,sourceVersion:"src-part"}}),{expect:{requireExisting:false}});
  assert.equal(partial.status,"needs-check");assert.match(partial.reason,/pagination|待核/);assert.equal(fx.upserts,2);assert.equal(await bizPending(),0);

  const zeroNoBasis=await host.ingestBusinessFactChecked(fact({evidence:{evidenceId:"EV-z0",capturedAt:NOW-600,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,status:"complete",paginationComplete:true,sourceVersion:"src-z0"}}),{expect:{requireExisting:true,rowVersion:1}});
  assert.equal(zeroNoBasis.status,"needs-check");assert.match(zeroNoBasis.reason,/zeroEvidence/);assert.equal(fx.upserts,2,"零值无依据不得升格");assert.equal(await bizPending(),0);

  const gated=await host.service().ingestBusinessFact(fact({locator:{...locator,reportType:"日报-gated"},evidence:{evidenceId:"EV-g",capturedAt:NOW-500,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,status:"complete",paginationComplete:true,sourceVersion:"src-g"}}));
  assert.equal(gated.status,"needs-check");assert.equal(gated.localFallback,false,"gatedService 同口径待核不落本地");assert.equal(fx.upserts,2);

  const wrongDay=await host.ingestBusinessFactChecked(fact({locator:{...locator,reportType:"日报-错日"},evidence:{...fact().evidence,evidenceId:"EV-wd",businessDay:"2026-12-21"}}),{expect:{requireExisting:false}});
  assert.equal(wrongDay.status,"rejected","错日仍硬拒绝");assert.equal(fx.upserts,2);assert.equal(await bizPending(),0);
});

test("补传前查原件、写后双读、撤权冲突不核销、同日部分回执保留已核指标",async()=>{
  const dir=await tempDir();const fx=fakeLark();
  const host=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath:path.join(dir,"pending.json"),exec:fx.exec,store:storeIdentity(),now:()=>NOW});
  const actor={seat:"02",accountAlias:"fixture-alias",identity:{verified:true,verifier:"lark-user",subjectId:"ou_fixture_subject",verifiedAt:NOW-60_000},grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]}};
  const locator={store:"store-a",platform:"douyin",accountAlias:"acct-a",businessDay:"2026-12-23",reportType:"日报",metricVersion:"v1"};
  const fact=(over)=>({task:{decisionId:"D-verify2",taskId:"T-verify2",version:1},locator,metrics:{orders:10,complaints:2},evidence:{evidenceId:"PV-1",capturedAt:NOW-1000,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,status:"complete",paginationComplete:true,sourceVersion:"src-p1"},actor,...over});

  // 同日部分回执：第二张回执只带 orders，不得抹掉已核 complaints。
  const f1=await host.ingestBusinessFactChecked(fact(),{expect:{requireExisting:false}});
  assert.equal(f1.status,"confirmed");
  const f2=await host.ingestBusinessFactChecked(fact({metrics:{orders:15},evidence:{evidenceId:"PV-2",capturedAt:NOW-500,storeName:"门店A",expectedStoreName:"门店A",businessDay:locator.businessDay,status:"complete",paginationComplete:true,sourceVersion:"src-p2"}}),{expect:{requireExisting:true,rowVersion:1,sourceVersion:"src-p1"}});
  assert.equal(f2.status,"confirmed");assert.equal(f2.evidence.rowVersion,2);
  const landed=await host.store().readback("business","store-a|douyin|acct-a|2026-12-23|日报|v1");
  assert.equal(landed.data.metrics.orders,15);assert.equal(landed.data.metrics.complaints,2,"同日部分回执不得抹掉已核指标");

  // 补传前查原件 + 写后双读：flush 第一个飞书调用必须是读，upsert 后至少两次读。
  fx.calls.length=0;
  await host.enqueueExecutionEvent(event("E-verify-0001","核销虚构事件"));
  const fl=await host.flush({authorize:()=>true});
  assert.equal(fl.confirmed,1);
  const cmds=fx.calls.map(c=>c.find(a=>typeof a==="string"&&a.startsWith("+")));
  assert.equal(cmds[0],"+record-list","补传前必须先查原件");
  const upsertIdx=cmds.findIndex(c=>c==="+record-upsert");
  assert.ok(upsertIdx>0);
  assert.ok(cmds.slice(upsertIdx).filter(c=>c==="+record-list").length>=2,"写后必须补查+读回双读");

  // 撤权不核销：authorize 拒绝记 rejected，待回传不补写、不确认。
  await host.enqueueExecutionEvent(event("E-verify-0002","撤权虚构事件"));
  const denied=await host.flush({authorize:item=>item.businessKey.includes("E-verify-0002")?"授权已撤销":true});
  assert.equal(denied.rejected,1);assert.equal(denied.confirmed,0);
  assert.ok((await host.list()).some(x=>x.businessKey==="execution-event|E-verify-0002"&&x.status==="rejected"),"撤权必须留 rejected 审计");
  assert.equal(await host.store().read("event","E-verify-0002"),null,"撤权事件不得写正式层");

  // 冲突不核销：同 eventId 不同载荷第二条 conflict，不入队不补写。
  const c1=await host.enqueueExecutionEvent(event("E-verify-0003","冲突载荷A"));
  const c2=await host.enqueueExecutionEvent(event("E-verify-0003","冲突载荷B不同"));
  assert.equal(c1.status,"queued");assert.equal(c2.status,"conflict");
  const fl2=await host.flush({authorize:()=>true});
  assert.equal(fl2.confirmed,1);
  const evRows=[...fx.tables.get("hive").values()].filter(r=>{try{return JSON.parse(r.fields["内容JSON"]).idemKey==="E-verify-0003";}catch{return false;}});
  assert.equal(evRows.length,1,"冲突载荷不得产生第二条正式记录");
});

test("已授权身份接线：lark-user/bot 映射、撤权/过期/自证精确拒绝、身份变更绑定、同键续传",async()=>{
  const dir=await tempDir();const fx=fakeLark();const filePath=path.join(dir,"pending.json");
  const base={profile:"p",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",readbackRetry:{times:2,delayMs:0},uncertaintyRetry:{times:2,delayMs:0}};

  // 缺/撤/自证/过期精确拒绝——不得默认通过或用工单自证
  for(const [grant,want] of [
    [undefined,"authorizedIdentity"],
    [null,"authorizedIdentity"],
    [{verified:false,verifier:"lark-user",subjectId:"ou_x",verifiedAt:NOW-1000},"verified"],
    [{verified:true,verifier:"desktop-local",subjectId:"ou_x",verifiedAt:NOW-1000},"verifier:desktop-local"],
    [{verified:true,verifier:"test-fixture",subjectId:"ou_x",verifiedAt:NOW-1000},"verifier:test-fixture"],
    [{verified:true,verifier:"lark-user",verifiedAt:NOW-1000},"subjectId"],
    [{verified:true,verifier:"lark-user",subjectId:"ou_x"},"verifiedAt"],
    [{verified:true,verifier:"lark-user",subjectId:"ou_x",verifiedAt:NOW-9000,expiresAt:NOW-1},"expiresAt.expired"],
  ]){
    const r=p.resolveAuthorizedActorIdentity(grant,NOW);
    assert.equal(r.ok,false);assert.ok(r.missing.some(m=>String(m).includes(want)),`缺 ${want} 应精确提示: ${JSON.stringify(r.missing)}`);
    assert.match(r.reason,/不得默认通过|自证|授权身份不齐/);
  }

  // 用户与机器人：已授权结果→cliAs 与 actor 正确映射
  const grantUser={verified:true,verifier:"lark-user",subjectId:"ou_user_1",verifiedAt:NOW-1000,expiresAt:NOW+3600000};
  const grantBot={verified:true,verifier:"lark-bot",subjectId:"ou_bot_1",verifiedAt:NOW-1000,expiresAt:NOW+3600000};
  const ru=p.resolveAuthorizedActorIdentity(grantUser,NOW);
  assert.equal(ru.ok,true);assert.equal(ru.cliAs,"user");assert.equal(ru.identity.verifier,"lark-user");
  const rb=p.resolveAuthorizedActorIdentity(grantBot,NOW);
  assert.equal(rb.ok,true);assert.equal(rb.cliAs,"bot");
  const actorRes=p.authorizedActor("02",grantUser,{accountAlias:"acct-a",grants:{projectIds:["h48"],storeIds:["store-a"],channels:["douyin"]},now:()=>NOW});
  assert.equal(actorRes.ok,true);assert.equal(actorRes.actor.identity.subjectId,"ou_user_1");

  // 宿主绑定：配置只由授权身份推出；身份变更后必须换绑不沿用旧 cliAs
  const cfgUser=p.authorizedHostStore(base,grantUser,NOW);
  assert.equal(cfgUser.ok,true);assert.equal(cfgUser.store.cliAs,"user");assert.equal(cfgUser.store.identityVerifier,"lark-user");
  const cfgBot=p.authorizedHostStore(base,grantBot,NOW);
  assert.equal(cfgBot.ok,true);assert.equal(cfgBot.store.cliAs,"bot");assert.equal(cfgBot.store.identityVerifier,"lark-bot");
  assert.notEqual(cfgUser.store.cliAs,cfgBot.store.cliAs,"身份变更必须换绑 cliAs/identityVerifier");
  const revoked=p.authorizedHostStore(base,{verified:false,verifier:"lark-user",subjectId:"ou_x",verifiedAt:NOW-1000},NOW);
  assert.equal(revoked.ok,false,"撤权后不得产出宿主配置");

  // 同业务键续传：授权身份事件入队→新宿主实例重启 flush 只确认一次
  const host1=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath,exec:fx.exec,store:cfgUser.store,now:()=>NOW});
  const ev={...event("E-auth-0001","授权身份虚构事件"),actor:actorRes.actor};
  assert.equal((await host1.enqueueExecutionEvent(ev)).status,"queued");
  const host2=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath,exec:fx.exec,store:cfgUser.store,now:()=>NOW});
  assert.equal((await host2.pending()).length,1,"重启回查同一待回传");
  const fl=await host2.flush({authorize:()=>true});
  assert.equal(fl.confirmed,1);assert.equal((await host2.pending()).length,0);
  const upsertsBefore=fx.upserts;
  assert.equal((await host2.enqueueExecutionEvent(ev)).status,"queued","同键重入允许排队但幂等去重");
  const fl2=await host2.flush({authorize:()=>true});
  assert.equal(fl2.confirmed,1,"同键重放按幂等键 deduped 仍确认");
  assert.equal(fx.upserts,upsertsBefore,"同业务键不得产生第二条正式写入");
  const rows=[...fx.tables.get("hive").values()].filter(r=>{try{return JSON.parse(r.fields["内容JSON"]).idemKey==="E-auth-0001";}catch{return false;}});
  assert.equal(rows.length,1);
});

test("1341D verifyOnlyReplay：外部工单队列只续核验，缺授权精确阻断、撤权不落正式层",async()=>{
  const dir=await tempDir();const fx=fakeLark();
  const grant={verified:true,verifier:"lark-user",subjectId:"ou_user_1",verifiedAt:NOW-1000,expiresAt:NOW+3600000};
  const cfg=p.authorizedHostStore({profile:"p",baseToken:"base",hiveTableId:"hive",seatMemoryTableId:"seat",readbackRetry:{times:2,delayMs:0},uncertaintyRetry:{times:2,delayMs:0}},grant,NOW);
  assert.equal(cfg.ok,true);
  const host=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath:path.join(dir,"host.json"),exec:fx.exec,store:cfg.store,now:()=>NOW});
  // 工单入口侧独立 outbox（不同文件）：已执行工单 queued、knowledge blocked
  const wb=await p.createPendingReplayBuffer({key:"wo-verify-key-0123456789abcdef",store:p.createPendingReplayFileStore(path.join(dir,"replay","queue.json")),now:()=>NOW});
  const ev=(id)=>({kind:"execution-event",input:{eventId:`h49-${id}`,task:{decisionId:`${id}-pre`,taskId:id,version:1},kind:"observation",occurredAt:NOW-1000,actor:{seat:"02",identity:{verified:true,verifier:"lark-user",subjectId:"ou_02",verifiedAt:NOW-60_000}},scope:{storeIds:["store-a"]},payload:{orderId:id,preview:{status:"verified",rc:0}},sourceRefs:[]}});
  assert.equal((await wb.enqueue(ev("wo-v-001"))).status,"queued");
  assert.equal((await wb.enqueue(ev("wo-v-002"))).status,"queued");

  // 缺已授权飞书身份：无 exec/store 的宿主 verifyOnlyReplay 精确阻断，待回传保留不丢
  const hostNoAuth=await p.createTrustedKnowledgeHost({key:"h49-host-fixture-key-0123456789abcdef",filePath:path.join(dir,"host-noauth.json")});
  await assert.rejects(()=>hostNoAuth.verifyOnlyReplay(wb,{authorize:()=>true,businessKey:"execution-event|h49-wo-v-001"}),/授权不齐/);
  assert.equal((await wb.pending()).length,2,"缺授权不得丢待回传");
  assert.equal(fx.upserts,0,"缺授权不得写正式层");

  // 授权恢复：verifyOnlyReplay 只核验指定业务键，不重做业务、不碰其他待回传
  const rep=await host.verifyOnlyReplay(wb,{authorize:()=>true,businessKey:"execution-event|h49-wo-v-001"});
  assert.equal(rep.checked,1);assert.equal(rep.confirmed,1);
  assert.equal((await wb.pending()).length,1,"只核验指定业务键");
  const rows1=[...fx.tables.get("hive").values()].filter(r=>{try{return JSON.parse(r.fields["内容JSON"]).idemKey==="h49-wo-v-001";}catch{return false;}});
  assert.equal(rows1.length,1,"核验确认后正式层恰一条");

  // 授权撤销：verify-only authorize 拒绝 → rejected 终态不落正式层、不复活
  const rep2=await host.verifyOnlyReplay(wb,{authorize:()=>"授权已撤销",businessKey:"execution-event|h49-wo-v-002"});
  assert.equal(rep2.rejected,1);
  const rows2=[...fx.tables.get("hive").values()].filter(r=>{try{return JSON.parse(r.fields["内容JSON"]).idemKey==="h49-wo-v-002";}catch{return false;}});
  assert.equal(rows2.length,0,"撤权不得落正式层");
  assert.equal((await wb.pending()).length,0);
});
