import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// P0-2 入口到入账：运行器结果须带环境归属并在入账时按当前清单复核；旧旁聊回执只能标「未核身份」。全部虚构数据。
const modules=["data","feed","advisor","advisor-history",""];
const bundle=await build({stdin:{contents:modules.map(v=>'export * from "./src/prism-business'+(v?'-'+v:"")+'";').join("")+'export * from "./src/prism-cloud-routes";export * from "./src/prism-cloud-ingest";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
globalThis.window={innerWidth:1200,innerHeight:800,addEventListener(){},dispatchEvent(){}};
const NOW0=Date.now();
const bj=(ms)=>new Date(ms+8*3600000).toISOString().slice(0,16)+"+08:00";
const DAY=(()=>{const d=new Date(NOW0+8*3600000-86400000);return d.toISOString().slice(0,10)})();
const cap=bj(NOW0-3600000);
const now=NOW0;
const TARGET="苏杭汇（昆山首创奥特莱斯店）";
const envSuhang={alias:"env-suhang-a",persistentId:"persist-suhang-0001",brand:"苏杭汇",accountAlias:"acc-fake-a",verifiedAt:now-7200000,platformStates:{"抖音来客":"authenticated","美团经营宝":"authenticated"},currentMerchant:"苏杭汇"};
const envHaiyu={alias:"env-haiyu-b",persistentId:"persist-haiyu-0002",brand:"海屿季",accountAlias:"acc-fake-b",verifiedAt:now-3600000,platformStates:{"抖音来客":"authenticated","美团经营宝":"authenticated"},currentMerchant:"海屿季"};
function fixture(){
  memory.clear();
  const seat={providerId:"muse",uuid:crypto.randomUUID()};
  const room={providerId:"muse",accountUuid:seat.uuid,activeTopicId:"topic-fresh",archivedTopics:[],messages:[]};
  const s={platform:"macos",localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},providers:[],
    accounts:[{...seat,alias:"02 · 商家经营"}],cueDirectChats:[room],groupChats:[],workOrders:[]};
  const legacy=(...rows)=>{
    const q={id:crypto.randomUUID(),content:p.advisorDailyRequest+"\n只核对前一日经营数据",role:"user",targets:[seat],status:"done",createdAtMs:now-2};
    const a={id:crypto.randomUUID(),content:[p.advisorHeader,...rows].join("\n"),sender:seat,role:"assistant",replyToId:q.id,status:"done",createdAtMs:now-1};
    room.messages.push(q,a);
  };
  const d=p.readLedger(s);d.cloudEnvironments=[envSuhang,envHaiyu];p.saveLedger(s,p.ledgerKey(s),d);
  return {s,legacy};
}
let clockT=now-600000;
const clock=()=>(clockT+=500);
function driver(landing="苏杭汇(昆山首创奥特莱斯店)",alias=envSuhang.alias,persistentId=envSuhang.persistentId){
  let selected,report;
  return {acted:[],observe(){
    const at=clockT,windows=[{order:1,environmentAlias:alias,persistentId}];
    if(report)return {at,windows,focusedAlias:alias,report,navigated:true};
    return {at,windows,focusedAlias:alias,picker:{listVisible:true,candidates:[{text:"苏杭汇(昆山首创奥特莱斯店)"},{text:"苏杭汇(上海店)"}],selectedIndex:selected,
      container:{scrollTop:0,clientHeight:600,scrollHeight:600},confirm:{top:500,bottom:540,inSameCard:true,visible:true}}};
  },act(a){this.acted.push(a.type+":"+(a.target??""));if(a.target==="merchant")selected=a.index;if(a.target==="confirm")report={merchant:landing,rangeStart:DAY,rangeEnd:DAY,metrics:{people:812,newSaves:9,newReviews:3},evidenceRef:"shot-fake-01"};}};
}
const task={requestId:"req-1231",organization:"org-fake",project:"prj-fake",store:"苏杭汇",merchant:TARGET,platform:"抖音来客",businessDay:DAY,accountAlias:"acc-fake-a",authorityStoreId:"store-fiction-a",executor:"cloud-03",generation:3,loginGroup:"lg-fiction-a",capability:"collection"};
const authority={executorIdentity:"03",checkAuthority:async()=>({granted:true})};
const chipOf=(html,store,platform)=>(html.match(new RegExp('<li class="is-[a-z]+"><b>'+store+'</b><span>'+platform+'</span>(?:(?!</li>).)*</li>'))||[""])[0];
test("P0-2 入口到入账：运行器复核行入「环境复核」，旧旁聊同店另一平台与他店仍为「未核身份」，页面分列",async()=>{
  const {s,legacy}=fixture();
  legacy(`苏杭汇,美团经营宝,${DAY},${cap},500,6,2`,`海屿季,抖音来客,${DAY},${cap},300,4,1`);
  const out=await p.collectCloudRoute(s,driver(),task,clock,authority);
  assert.equal(out.result.status,"verified",out.result.reason);
  assert.equal(out.admitted.added.length,1);
  const d=p.readLedger(s);
  assert.equal(d.cloudVerified.length,1);
  assert.equal(d.cloudVerified[0].environment,"env-suhang-a");
  assert.equal(d.cloudLeases.at(-1).active,false);
  const html=p.renderBusiness(s,"overview");
  assert.match(html,/人数日报数据身份：环境复核 1 个渠道 · 未核身份 2 个渠道/);
  assert.match(chipOf(html,"苏杭汇","抖音来客"),/环境复核/);
  assert.match(chipOf(html,"苏杭汇","美团经营宝"),/未核身份/);
  assert.match(chipOf(html,"海屿季","抖音来客"),/未核身份/);
  assert.doesNotMatch(chipOf(html,"海屿季","抖音来客"),/环境复核/);
});
test("P0-2 跨环境、错店、路由已不可采集或未经运行器复核的结果一律隔离，不进已核账",()=>{
  const {s}=fixture();
  const row={store:"苏杭汇",platform:"抖音来客",day:DAY,captured:cap,source:"02 云电脑 env-haiyu-b",people:900,newSaves:1,newReviews:1,
    identity:"verified",environment:"env-haiyu-b",persistentId:"persist-haiyu-0002",merchant:"苏杭汇(昆山首创奥特莱斯店)",evidenceRef:"shot-x",requestId:"req-x"};
  const confirmed={status:"verified",reason:"",rows:[row],trace:[{at:1,seen:"identity",decision:{type:"verify",reason:"confirmed"}}]};
  const cross=p.ingestCloudRouteResult(s,confirmed,now);
  assert.equal(cross.added.length,0);assert.match(cross.quarantined[0].reason,/跨环境/);
  const crossEnv={...confirmed,rows:[{...row,store:"海屿季",environment:"env-suhang-a",persistentId:"persist-suhang-0001"}]};
  assert.match(p.ingestCloudRouteResult(s,crossEnv,now).quarantined[0].reason,/跨环境/);
  const conflictInventory=p.readLedger(s);conflictInventory.cloudEnvironments=[{...envSuhang,currentMerchant:"江南公社(昆山店)"},envHaiyu];p.saveLedger(s,p.ledgerKey(s),conflictInventory);
  const wrongShop={...confirmed,rows:[{...row,environment:"env-suhang-a",persistentId:"persist-suhang-0001"}]};
  assert.match(p.ingestCloudRouteResult(s,wrongShop,now).quarantined[0].reason,/错店/);
  const cleanInventory=p.readLedger(s);cleanInventory.cloudEnvironments=[envSuhang,envHaiyu];p.saveLedger(s,p.ledgerKey(s),cleanInventory);
  const unverifiedRun={...confirmed,trace:[],rows:[{...row,environment:"env-suhang-a",persistentId:"persist-suhang-0001"}]};
  assert.match(p.ingestCloudRouteResult(s,unverifiedRun,now).quarantined[0].reason,/身份复核/);
  const d=p.readLedger(s);d.cloudEnvironments=[{...envSuhang,platformStates:{"抖音来客":"logged_out","美团经营宝":"authenticated"}},envHaiyu];p.saveLedger(s,p.ledgerKey(s),d);
  const loggedOut={...confirmed,rows:[{...row,environment:"env-suhang-a",persistentId:"persist-suhang-0001"}]};
  assert.match(p.ingestCloudRouteResult(s,loggedOut,now).quarantined[0].reason,/不可采集/);
  assert.equal((p.readLedger(s).cloudVerified??[]).length,0);
});
test("P0-2 运行器判错店时入口不入账；同一请求重放不重复，数值冲突隔离",async()=>{
  const {s}=fixture();
  const wrong=await p.collectCloudRoute(s,driver("苏杭汇(上海店)"),task,clock,authority);
  assert.equal(wrong.result.status,"rejected");assert.equal(wrong.admitted.added.length,0);
  assert.equal((p.readLedger(s).cloudVerified??[]).length,0);
  const first=await p.collectCloudRoute(s,driver(),task,clock,authority);
  assert.equal(first.admitted.added.length,1);
  const replay=p.ingestCloudRouteResult(s,first.result,now);
  assert.equal(replay.added.length,0);assert.equal(replay.replayed,1);
  const conflict={...first.result,rows:[{...first.result.rows[0],people:999}]};
  assert.match(p.ingestCloudRouteResult(s,conflict,now).quarantined[0].reason,/冲突/);
  assert.equal(p.readLedger(s).cloudVerified.length,1);
});
test("P0-2 已核行在环境后续登记为身份冲突时退出展示（冻结），不继续计入环境复核",async()=>{
  const {s}=fixture();
  await p.collectCloudRoute(s,driver(),task,clock,authority);
  const d=p.readLedger(s);d.cloudEnvironments=[{...envSuhang,currentMerchant:"江南公社(昆山店)"},envHaiyu];p.saveLedger(s,p.ledgerKey(s),d);
  const html=p.renderBusiness(s,"overview");
  assert.doesNotMatch(html,/环境复核 1 个渠道/);
  assert.doesNotMatch(chipOf(html,"苏杭汇","抖音来客"),/环境复核/);
});
