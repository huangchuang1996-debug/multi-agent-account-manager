import {test} from "node:test";
import assert from "node:assert/strict";
import {registerTsRuntime} from "./prism-f07-ts-runtime.mjs";
registerTsRuntime();

const formal=await import("../src/prism-business-formal.ts");
const business=await import("../src/prism-business.ts");
const recovery=await import("../src/prism-recovery.ts");
const diag=await import("../src/prism-live-ads-diagnosis.ts");
const recordsMod=await import("../src/prism-business-records.ts");

const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,String(v)),removeItem:k=>memory.delete(k)};
globalThis.window={innerWidth:1280,innerHeight:800,addEventListener(){}};
globalThis.document={documentElement:{dataset:{}},querySelector:()=>null};

const DAY="2026-12-19";
const CAP="2026-12-20T09:30:00+08:00";
const AT=Date.parse(CAP);
function snap(device=crypto.randomUUID()){
  return {platform:"macos",localDeviceId:device,settings:{teamModeEnabled:false},providers:[],
    accounts:[{providerId:"muse",uuid:crypto.randomUUID(),alias:"02 · 商家经营"}],accountErrors:[],notes:[],cueDirectChats:[],groupChats:[],workOrders:[]};
}
const rec=(store,platform,over={})=>({series:"ops-daily",store,platform,day:DAY,captured:CAP,at:AT,sourceKind:"collection",evidenceRef:"ev-h07-"+store+platform,people:10,newSaves:1,newReviews:0,...over});

test("H07 ingested formal evidence and batch envelope are readable in default overview",()=>{
  memory.clear();
  const s=snap();
  const saved=formal.ingestBusinessFormalReport(s,{day:DAY,records:[rec("苏杭汇","美团经营宝"),rec("海屿季","抖音来客")],missing:[]},AT);
  assert.equal(saved.summary.countedComplete,2);
  formal.receiveBusinessFormalBatch(s,{schema:"business-formal-batch-v1",batchId:"h07-batch-old",revision:2,day:DAY,source:"ops_report",authorized:true,records:[rec("江南公社","美团经营宝",{evidenceRef:"ev-h07-batch-evidence",secretNote:"不得整段原文外显"})],missing:[]},AT+1000);
  const html=business.renderBusiness(s,"overview");
  assert.match(html,/data-formal-intake-history/,"默认界面必须有正式入账历史区");
  assert.match(html,/ev-h07-苏杭汇美团经营宝/," ingest 历史证据默认可回读");
  assert.match(html,/h07-batch-old/,"批次业务键默认可回读");
  assert.match(html,/ev-h07-batch-evidence/,"批次原件证据默认可回读");
  assert.doesNotMatch(html,/不得整段原文外显/,"未白名单字段不得整段原文外显");
  assert.match(html,/旧业务日|不冒充当前实绩/);
  const other=snap();
  assert.doesNotMatch(business.renderBusiness(other,"overview"),/ev-h07-batch-evidence/,"切身份不得串读入账历史");
});

const now=Date.parse("2026-12-22T18:00:00+08:00");
const adText=rows=>"02 投放回执 V1\n"+rows.map(r=>r.join(",")).join("\n");
const adRow=({account,plan="planSame",day="2026-12-21",captured="2026-12-21T12:00:00+08:00",proof="凭证同号",verified="归属已核"})=>[
  "苏杭汇","抖音来客",day,captured,proof,plan,account,verified,day,"在投","1000","80","60","20","8"
];
const moneyRow=({account="本地推乙",id="planSame",day="2026-12-21",captured="2026-12-21T12:00:00+08:00",proof="金额凭证",spend="180",balance="10",gmv="360",redeem="90",verified=true})=>({
  store:"苏杭汇",platform:"抖音来客",account,id,day,captured,proof,spend:spend===""?null:Number(spend),balance:balance===""?null:Number(balance),gmv:gmv===""?null:Number(gmv),redeemAmount:redeem===""?null:Number(redeem),verified
});

test("H07 same plan id on different accounts binds the requested account, not the first row",()=>{
  const rows=recordsMod.parseRecords(adText([adRow({account:"本地推甲"}),adRow({account:"本地推乙",proof:"凭证同号乙"})]),[],now);
  const bound=diag.bindVerifiedMoney(rows,[moneyRow({account:"本地推乙"})]);
  assert.equal(bound.rejected.length,0,"同编号异账号不得误拒正确账号");
  assert.equal(bound.accepted.length,1);
  assert.equal(bound.accepted[0].account,"本地推乙");
  const wrong=diag.bindVerifiedMoney(rows,[moneyRow({account:"本地推丙"})]);
  assert.equal(wrong.accepted.length,0);
  assert.equal(wrong.rejected[0].reason,"账号不符");
});

test("H07 pending money can become verified without changing amounts; conflicts stay closed",()=>{
  const rows=recordsMod.parseRecords(adText([adRow({account:"本地推乙"})]),[],now);
  const pending=moneyRow({verified:false});
  const verified=moneyRow({verified:true});
  assert.equal(diag.moneyDelta([], [pending]).length,1);
  const upgrade=diag.moneyDelta([pending],[verified]);
  assert.equal(upgrade.length,1,"同次取数仅核验状态升级应可作为更正入账");
  assert.equal(upgrade[0].verified,true);
  const samePaste=diag.moneyDelta([],[pending,verified]);
  assert.equal(samePaste.length,1,"同批先待核后已核只保留最终已核更正");
  assert.equal(samePaste[0].verified,true);
  const bound=diag.bindVerifiedMoney(rows,[pending,...upgrade]);
  assert.equal(bound.accepted.length,1,"升级后已核金额参与诊断");
  assert.equal(bound.rejected.length,0,"旧待核行被新已核行取代，不永久误报未接入");
  assert.throws(()=>diag.moneyDelta([pending],[moneyRow({verified:true,spend:"181"})]),/冲突/,"同次取数金额变化仍冲突");
  assert.throws(()=>diag.moneyDelta([verified],[pending]),/冲突|不得/,"已核不得回退成待核");
  const reordered={spend:180,store:"苏杭汇",verified:true,balance:10,platform:"抖音来客",gmv:360,account:"本地推乙",redeemAmount:90,id:"planSame",proof:"金额凭证",day:"2026-12-21",captured:"2026-12-21T12:00:00+08:00"};
  assert.equal(diag.moneyDelta([verified],[reordered]).length,0,"字段键顺序不同但内容相同仍只算重复，不误报冲突");
});

test("H07 ledger recovery accepts G04/F04/G02 optional field interfaces and rejects malformed money",()=>{
  const money=moneyRow({});
  const rank={city:"上海",district:"金鹰广场",platform:"抖音",category:"火锅",board:"地区榜",nativeId:"shop-1",shop:"分店甲",brand:"品牌甲",cardKind:"主卡",scene:"午餐",benchKind:"同商圈",day:DAY,captured:CAP,reviewed:true,detailChecked:true,definition:"v1",rank:1,heat:null,stars:4.5,reviews:null,saves:null,checkins:null,packageName:"",price:null,ad:"无广告",proof:"rank-proof"};
  const scope={businessDistrict:"金鹰广场",category:"火锅",benchmark:"标杆甲",branchId:"branch-1"};
  const sample={platform:"抖音",operatorSeat:"05",accessPath:"direct-usb",...scope,surface:"first-card",collapsedBranch:false,
    listDetail:{consistent:true,listEvidenceRef:"ev-list",detailEvidenceRef:"ev-detail"},ranking:null,
    metrics:{heat:null,starRating:null,collections:null,checkIns:null,reviews:null,packagePrice:null,interactions:{likes:null,collections:null,comments:null,shares:null}},
    adMarked:false,work:null,candidate:true,capturedAt:AT,sourceLabel:"05真机",observedAt:AT,evidenceRef:"ev-sample",timeEvidenceRef:"ev-time"};
  const review={id:"review-1",reviewerSeat:"03",verdict:"pass",reviewedAt:AT+1,scope,evidenceRefs:["ev-sample"],sameStoreEvidenceRef:"ev-same"};
  const ledger={revision:0,metrics:[],assets:[],plans:[],liveAdsMoney:[money],rankSamples:[rank],competitorSamples:[sample],competitorReviews:[review]};
  const key="prism:business:v1:"+JSON.stringify(["device-h07","single"]);
  assert.equal(recovery.validRecord(key,JSON.stringify(ledger)),true,"三类跨单字段都应能在恢复 schema 中回读");
  assert.equal(recovery.validRecord(key,JSON.stringify({...ledger,liveAdsMoney:[{...money,spend:-1}]})),false,"负金额不得通过恢复 schema");
  assert.equal(recovery.validRecord(key,JSON.stringify({...ledger,liveAdsMoney:[{...money,unexpected:true}]})),false,"未知金额字段不得通过恢复 schema");
});

test("H07 operating invariants: six entities ten routes, missing is not zero, cross-day and review receipt stay split",async()=>{
  const routes=await import("../src/prism-cloud-routes.ts");
  assert.equal(routes.advisorRoutes.length,10,"六实体十路分母");
  assert.equal(new Set(routes.advisorRoutes.map(([store])=>store)).size,6,"六个经营实体");
  const partial=formal.buildBusinessFormalStatus({day:DAY,records:[rec("苏杭汇","美团经营宝",{people:null,newSaves:null,newReviews:null})],missing:[]},{now:()=>AT});
  const row=partial.rows.find(r=>r.store==="苏杭汇"&&r.platform==="美团经营宝");
  assert.equal(row.people,null,"人数缺失保持 null");
  assert.notEqual(row.people,0,"缺失不得填 0");
  assert.equal(partial.summary.countedComplete,0,"三项全缺不得计完整");
  const currentDay="2026-12-21";
  const cross=formal.buildBusinessFormalStatus({day:currentDay,records:[rec("苏杭汇","美团经营宝")],missing:[]},{now:()=>Date.parse("2026-12-22T10:00:00+08:00")});
  assert.equal(cross.summary.countedComplete,0,"旧业务日不得冒充目标日实绩");
  assert.equal(cross.stats.otherDayRecords,1);
  const reviewText="02 评价回执 V1\n苏杭汇,美团经营宝,2026-12-21,2026-12-21T21:30:00+08:00,评价凭证,rev-1,5,体验好,未回复,无模板,";
  const review=recordsMod.parseRecords(reviewText,[],Date.parse("2026-12-22T10:00:00+08:00"))[0];
  assert.equal(review.kind,"评价");
  const action=recordsMod.reviewAction(review);
  assert.match(action.action,/拟稿|模板/,"评价回执只进拟稿/模板链，不自动重发");
  assert.equal(action.warning,"");
});
