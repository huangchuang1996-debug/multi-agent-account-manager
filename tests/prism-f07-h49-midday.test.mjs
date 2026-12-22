import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {readFileSync} from "node:fs";
import {validateWindowsCollectReceipt,createH49CollectHost} from "../scripts/h49-collect-host.mjs";

const NOW=Date.parse("2026-12-20T12:00:00+08:00");
const DAY="2026-12-19";
const job={
  orderId:"wo-f07-midday",store:"苏杭汇",merchant:"苏杭汇",platform:"抖音来客",accountAlias:"alias-shh-dy",
  businessDay:DAY,reportType:"ops-daily",metricVersion:"mv-f07",
};
const receipt=(over={},evidenceOver={})=>({
  schema:"h49-windows-collect-receipt-v1",
  status:"partial",store:job.store,platform:job.platform,accountAlias:job.accountAlias,businessDay:DAY,
  reportType:job.reportType,metricVersion:job.metricVersion,
  metrics:{people:20,newSaves:3,newReviews:1},
  evidence:{
    evidenceId:"ev-f07-midday",capturedAt:Date.parse("2026-12-19T13:30:00+08:00"),
    storeName:job.store,expectedStoreName:job.store,businessDay:DAY,
    sourceVersion:"fixture-midday/1",paginationComplete:true,windowKind:"午班",status:"partial",
    ...evidenceOver,
  },
  evidenceRef:"evref-f07-midday",readonly:true,...over,
});
const validate=(value)=>validateWindowsCollectReceipt(value,job,{now:()=>NOW,metricKeys:["people","newSaves","newReviews"]});

test("F07 正例：午班 partial 是有效班次证据，但 completion 明确不是全天完成",()=>{
  const out=validate(receipt());
  assert.equal(out.ok,true,JSON.stringify(out.problems));
  assert.equal(out.receipt.completion,"midday-partial");
  assert.equal(out.receipt.evidence.windowKind,"午班");
  assert.equal(out.receipt.metrics.people,20);
});

test("F07 午班即便自称 ok 也仍是午班 partial，不得按日报全天完成核销",()=>{
  const out=validate(receipt({status:"ok"}, {status:"ok"}));
  assert.equal(out.ok,true,JSON.stringify(out.problems));
  assert.equal(out.receipt.completion,"midday-partial");
});

test("F07 反例：日报 partial、午班分页未完、直播/实时窗口仍拒绝采信",()=>{
  for(const [name,evidenceOver,needle] of [
    ["日报partial",{windowKind:"daily",status:"partial"},"evidence.paginationIncomplete"],
    ["午班分页未完",{windowKind:"午班",status:"partial",paginationComplete:false},"evidence.paginationIncomplete"],
    ["直播窗",{windowKind:"live",status:"partial"},"evidence.windowKind.live"],
    ["未知窗口",{windowKind:"evening",status:"partial"},"evidence.windowKind.unknown"],
  ]){
    const out=validate(receipt({},evidenceOver));
    assert.equal(out.ok,false,name);
    assert.ok(out.problems.some(problem=>String(problem).includes(needle)),`${name}: ${out.problems}`);
  }
});

test("F07 生产接线：rc0 不等于完成；午班 partial 留在待核/恢复路径且不进入经营事实确认",()=>{
  const source=readFileSync(new URL("../scripts/h49-collect-host.mjs",import.meta.url),"utf8");
  for(const needle of [
    "validation.receipt.completion === \"midday-partial\"",
    "midday_partial_pending_final",
    "collectorRc: rc",
    "verdict: \"verified_incomplete\"",
    "artifact_midday_partial_pending_final",
    "inspected.verdict === \"verified_incomplete\"",
    "reprojected_held_partial_evidence_kept",
  ]) assert.ok(source.includes(needle),needle);
  const runCollector=source.slice(source.indexOf("async function runCollector"),source.indexOf("// 调度器 rc0 后复核"));
  const partialGuard=runCollector.indexOf("midday_partial_pending_final");
  const normalReturn=runCollector.indexOf("return remember(key, {rc: 0, validation");
  assert.ok(partialGuard>0&&normalReturn>partialGuard,"午班 partial 必须先于正常 rc0 完成出口被拦截");
});

const OK_MEM={availableMb:2200,commitHeadroomMb:5000,capturedAtMs:NOW};
const GRANT={verified:true,verifier:"fixture-lark",subjectId:"fixture-user",verifiedAt:NOW-60_000,expiresAt:NOW+60_000};

function knowledgeFixture(){
  const ingested=[];
  return {
    ingested,
    async ingestBusinessFactChecked(input){
      ingested.push(JSON.parse(JSON.stringify(input)));
      return {status:"confirmed",original:{found:true,consistency:"stable"}};
    },
    async readBusinessFactOriginal(locator){
      const base={businessDay:locator.businessDay,store:locator.store,channel:locator.platform,reportType:locator.reportType,metricVersion:locator.metricVersion};
      if(!ingested.length)return {...base,found:false,consistency:"missing",reason:"fixture 原件不存在"};
      return {...base,found:true,consistency:"stable",rowVersion:1,reason:"fixture 原件稳定"};
    },
  };
}

function hostModules(){
  const marked=[];
  const controller={
    markRechecked(key){marked.push(key);},
    async step(stepJob){
      const r=await stepJob.run();
      return {
        businessKey:stepJob.businessKey,
        status:r.rc===0?"collected":"needs_recheck",
        rc:r.rc,output:r.output,notExecuted:r.notExecuted,
      };
    },
  };
  return {marked,controller,modules:{
    advisorRoutes:[],
    frozenAdvisorRoute:()=>false,
    collectRouteKey:(store,platform)=>`${store}|${platform}`,
    wireCollectScheduler:()=>({controller,scheduler:{}}),
    makeH49ReadOnlyInvoke:(fn)=>fn,
    resolveAuthorizedActorIdentity:()=>({ok:true,cliAs:"user",identity:{verifier:"fixture-lark"}}),
    sameMerchant:(a,b)=>String(a).trim()===String(b).trim(),
    BUSINESS_FORMAL_METRICS:["people","newSaves","newReviews"],
    async runH49WorkOrder(order,opts){
      const collectJob={
        businessKey:`collect|${order.orderId}`,
        async run(){
          const preview=await opts.previewRunner("collect");
          return {rc:preview.rc,output:JSON.stringify(preview.evidence),notExecuted:preview.notExecuted};
        },
      };
      const outcome=await opts.collectController.submit(collectJob);
      if(outcome.status!=="collected"){
        return {status:"blocked",stages:{collect:{status:"blocked",reason:outcome.output}},invokeLog:[]};
      }
      const accepted=await opts.knowledge.ingestBusinessFactChecked({
        locator:{
          store:order.storeId,platform:order.platform,accountAlias:order.payload.accountAlias,
          businessDay:order.payload.businessDay,reportType:"ops-daily",metricVersion:order.payload.metricVersion,
        },
        metrics:order.payload.metrics,
        evidence:{sourceKind:"collection"},
      });
      if(accepted.status!=="confirmed"){
        return {status:"blocked",stages:{ingest:{status:"blocked",reason:accepted.reason??"rejected"}},invokeLog:[]};
      }
      return {status:"queued_for_replay",stages:{ingest:{status:"ok"}},invokeLog:[]};
    },
  }};
}

async function hostConfig(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"prism-f07-h49-host-"));
  t.after(async()=>fs.rm(dir,{recursive:true,force:true}));
  const stateDir=path.join(dir,"state");
  await fs.mkdir(stateDir,{recursive:true});
  const keyFile=path.join(dir,"host.key");
  await fs.writeFile(keyFile,"f07-offline-fixture-key-not-a-real-secret\n","utf8");
  return {dir,config:{
    schema:"h49-collect-host-config-v1",
    stateDir,
    keyFile,
    queue:{pendingFile:path.join(stateDir,"execution-queue.json")},
    knowledge:{pendingFile:path.join(stateDir,"knowledge-queue.json")},
    collector:{readonly:true},
    memory:{snapshotFile:path.join(stateDir,"memory.json")},
    identity:{grantFile:path.join(stateDir,"grant.json")},
    controller:{lockFile:path.join(stateDir,"collect.lock"),doneFile:path.join(stateDir,"done.json")},
  }};
}

test("F07 宿主集成：午班 rc0 不入经营事实，证据留账恢复后最终日报才可核销",async(t)=>{
  const {config}=await hostConfig(t);
  const knowledge=knowledgeFixture();
  const moduleFixture=hostModules();
  let mode="midday";
  let collectorCalls=0;
  const collectorExecutor=async()=>{
    collectorCalls++;
    if(mode==="midday")return {rc:0,receipt:receipt()};
    return {rc:0,receipt:receipt({status:"ok",evidenceRef:"evref-f07-final"},{
      evidenceId:"ev-f07-final",windowKind:"daily",status:"ok",capturedAt:Date.parse("2026-12-19T23:50:00+08:00"),
    })};
  };
  const injections=()=>({
    now:()=>NOW,sleep:async()=>{},memoryProbe:()=>OK_MEM,
    invoke:async()=>({}),knowledgeHost:knowledge,identityGrant:GRANT,
    collectorExecutor,replayBuffer:{},sealedReceipts:{},modules:moduleFixture.modules,
  });
  const host=await createH49CollectHost(config,injections());
  const first=await host.collectOne(job);
  assert.equal(first.status,"blocked");
  assert.equal(collectorCalls,1);
  assert.equal(knowledge.ingested.length,0,"午班 partial 不得进入 ingestBusinessFactChecked");

  const key=`collect|${job.orderId}`;
  const recheck=JSON.parse(await fs.readFile(path.join(config.stateDir,"recheck.json"),"utf8"));
  const entry=recheck.items[key];
  assert.ok(entry,"午班 partial 必须留待核账本");
  assert.equal(entry.reason,"midday_partial_pending_final");
  assert.ok(entry.artifactFile,"午班 partial 必须保留采集工件证据");
  const artifact=JSON.parse(await fs.readFile(entry.artifactFile,"utf8"));
  assert.equal(artifact.evidence.windowKind,"午班");

  mode="final";
  const recoveredHost=await createH49CollectHost(config,injections());
  const resolutions=await recoveredHost.prepareRecovery();
  assert.equal(resolutions.length,1);
  assert.equal(resolutions[0].verdict,"verified_incomplete");
  assert.equal(resolutions[0].action,"reprojected_held_partial_evidence_kept");
  const kept=JSON.parse(await fs.readFile(path.join(config.stateDir,"recheck.json"),"utf8"));
  assert.ok(kept.items[key],"午班证据恢复时不得按未产出清账");
  assert.ok(moduleFixture.marked.includes(key),"恢复必须解除控制器回查闸以允许续跑");

  const second=await recoveredHost.collectOne(job);
  assert.equal(second.status,"confirmed",JSON.stringify(second));
  assert.equal(collectorCalls,2,"恢复后只允许补采/续跑最终日报");
  assert.equal(knowledge.ingested.length,1,"最终日报才可进入经营事实");
  assert.equal(knowledge.ingested[0].evidence.windowKind,"daily");
  assert.equal(knowledge.ingested[0].metrics.people,20);
  const doneRecheck=JSON.parse(await fs.readFile(path.join(config.stateDir,"recheck.json"),"utf8"));
  assert.equal(doneRecheck.items[key],undefined,"最终核销后待核账本必须清除");
});
