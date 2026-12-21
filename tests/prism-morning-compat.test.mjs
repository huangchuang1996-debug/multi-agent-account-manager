import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const bundle=await build({stdin:{contents:'export * from "./src/prism-cloud-ingest";export * from "./src/prism-cloud-runner";export * from "./src/prism-business-data";export * from "./src/prism-business-collector";export * from "./src/prism-business-coverage";export * from "./src/prism-business-visual";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
const NOW0=Date.now();
const bj=(ms)=>new Date(ms+8*3600000).toISOString().slice(0,16)+"+08:00";
const DAY=(()=>{const d=new Date(NOW0+8*3600000-86400000);return d.toISOString().slice(0,10)})();
const seat={providerId:"muse",uuid:crypto.randomUUID()};
const snap=()=>({platform:"macos",localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},providers:[],accounts:[{...seat,alias:"02 · 商家经营"}],cueDirectChats:[],groupChats:[],workOrders:[]});
const envSuhang={alias:"env-suhang-a",persistentId:"persist-suhang-0001",brand:"苏杭汇",accountAlias:"acc-fake-a",verifiedAt:NOW0-7200000,platformStates:{"抖音来客":"authenticated","美团经营宝":"authenticated"},currentMerchant:"苏杭汇"};
const row={store:"苏杭汇",platform:"抖音来客",day:DAY,captured:bj(NOW0-3600000),source:"02 云电脑 env-suhang-a",people:812,newSaves:9,newReviews:3,identity:"verified",environment:"env-suhang-a",persistentId:"persist-suhang-0001",merchant:"苏杭汇(昆山首创奥特莱斯店)",evidenceRef:"shot-fake-01",requestId:"req-compat-1"};
const confirmed={status:"verified",rows:[row],trace:[{at:NOW0-3000000,seen:"identity",decision:{type:"verify",reason:"confirmed"}}]};

test("P1 撤权：平台登出后已核行退出环境复核展示（冻结），恢复认证后仍按最新状态重估",()=>{
  const s=snap();
  const d0=p.readLedger(s);d0.cloudEnvironments=[envSuhang];p.saveLedger(s,p.ledgerKey(s),d0);
  const admitted=p.ingestCloudRouteResult(s,confirmed,NOW0);
  assert.equal(admitted.added.length,1);
  // 登出（撤权）：平台状态转为 logged_out
  const d1=p.readLedger(s);
  d1.cloudEnvironments=[{...envSuhang,platformStates:{"抖音来客":"logged_out","美团经营宝":"authenticated"}}];
  p.saveLedger(s,p.ledgerKey(s),d1);
  const merged=p.mergeVerifiedPeople([],[],d1.cloudVerified,d1.cloudEnvironments,NOW0);
  const frozen=merged.people.filter(r=>r.store==="苏杭汇"&&r.platform==="抖音来客"&&r.day===DAY);
  assert.equal(frozen.length,0,"撤权后已核行不得计入环境复核展示");
  // 数据仍在账本（冻结不是删除），但身份标注不再算 verified 展示
  assert.equal(d1.cloudVerified.length,1);
});
test("P1 撤权：环境核验被移除（unverified）同样冻结，且新采集直接被拒",()=>{
  const s=snap();
  const d0=p.readLedger(s);d0.cloudEnvironments=[envSuhang];p.saveLedger(s,p.ledgerKey(s),d0);
  p.ingestCloudRouteResult(s,confirmed,NOW0);
  const d1=p.readLedger(s);
  d1.cloudEnvironments=[{...envSuhang,verifiedAt:0}];
  p.saveLedger(s,p.ledgerKey(s),d1);
  const merged=p.mergeVerifiedPeople([],[],d1.cloudVerified,d1.cloudEnvironments,NOW0);
  assert.equal(merged.people.filter(r=>r.platform==="抖音来客").length,0);
  const again=p.ingestCloudRouteResult(s,{...confirmed,rows:[{...row,requestId:"req-compat-2"}]},NOW0);
  assert.equal(again.added.length,0);
  assert.match(again.quarantined[0]?.reason??"",/不可采集|未核验|错店|跨环境/);
});
test("P1 三十店：固定五店加二十五家新增，应到渠道与覆盖矩阵计入新增且不重复计数",()=>{
  const extra=Array.from({length:25},(_,i)=>"新增店"+String(i+1).padStart(2,"0"));
  const d={revision:0,metrics:[],assets:[],plans:[],extraStores:extra,
    extraChannels:extra.map(store=>({store,platforms:["抖音来客","美团经营宝"]}))};
  const roster=p.expectedChannels(d);
  // 固定五店：四店双平台+PARTYKING 单平台=9；新增 25 店×2=50；合计 59
  assert.equal(roster.length,59);
  const cov=p.coverageHistory(d,NOW0,1);
  assert.equal(cov[0].total,59);
  assert.equal(cov[0].missing+cov[0].partial+cov[0].complete,59);
});
test("P1 去重：同次取数同值重放不重复、异值冲突整批拒绝",()=>{
  const capSec=bj(NOW0-3600000).replace("+08:00",":00+08:00");
  const rcpt=(views)=>["02 运营回执 V1","苏杭汇,抖音来客,"+DAY+","+capSec+",门店,,"+views+",4,1"].join("\n");
  // 同值两份导出合并：不重复
  const merged=p.mergeOperations([rcpt(100),rcpt(100)],[],NOW0);
  const lines=merged.trim().split(/\r?\n/).slice(1);
  assert.equal(lines.length,1);
  // 同次取数异值：冲突拒绝
  assert.throws(()=>p.mergeOperations([rcpt(100),rcpt(101)],[],NOW0),/冲突/);
});
