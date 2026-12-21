import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// 1240C 虚构样例：六实体十渠道隔离模拟——已核2项保留、8缺项按原因分列、
// 补齐按业务日/门店/平台只替换相同业务键缺项、旧批与重复回件不覆盖、
// 飞书已核实 vs 待回传、直播专项与日报分列、暂停与缺项清楚区分、
// 空白/切换账号/离线重连回归。全部本地虚构，无外发不派02任务。
const bundle=await build({stdin:{contents:'export * from "./src/prism-business-data";export * from "./src/prism-business-feed";export * from "./src/prism-business-formal";export * from "./src/prism-cloud-routes";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};

const DAY="2026-12-19",OLD="2026-12-18";
const NOW=Date.parse("2026-12-20T10:00:00+08:00");
const CAP="2026-12-20T09:30+08:00";
const AT=Date.parse(CAP);
const okRec=(store,platform,over={})=>({series:"ops-daily",store,platform,day:DAY,captured:CAP,at:AT,sourceKind:"collection",evidenceRef:"ev-"+store+platform,people:100,newSaves:5,newReviews:2,...over});
const env=(over={})=>({schema:"business-formal-batch-v1",batchId:"b1",revision:1,day:DAY,source:"ops_report",authorized:true,records:[],missing:[],...over});
function fixture(){
  memory.clear();
  const seat={providerId:"muse",uuid:crypto.randomUUID()};
  const room={providerId:"muse",accountUuid:seat.uuid,activeTopicId:"topic-fb",archivedTopics:[],messages:[]};
  const s={platform:"macos",localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},
    accounts:[{...seat,alias:"02 · 商家经营"}],cueDirectChats:[room],groupChats:[],workOrders:[]};
  const add=(text,ms=NOW,first=p.FORMAL_BATCH_REQUEST)=>{
    const q={id:crypto.randomUUID(),content:first+"\n接收正式批次",role:"user",targets:[seat],status:"done",createdAtMs:ms-1};
    const a={id:crypto.randomUUID(),content:text,sender:seat,role:"assistant",replyToId:q.id,status:"done",createdAtMs:ms};
    room.messages.push(q,a);return a;
  };
  return {s,room,add,seat};
}
const MISSING8=[
  {store:"苏杭汇",platform:"美团经营宝",reason:"报表不可达"},
  {store:"江南公社",platform:"抖音来客",reason:"日期待核"},
  {store:"江南公社",platform:"美团经营宝",reason:"需授权"},
  {store:"海屿季",platform:"抖音来客",reason:"日期待核"},
  {store:"芝小官",platform:"抖音来客",reason:"冻结"},
  {store:"芝小官",platform:"美团经营宝",reason:"冻结"},
  {store:"PARTYKING星悦里",platform:"抖音来客",reason:"日期待核"},
  {store:"PARTYKING钜潮荟",platform:"抖音来客",reason:"报表不可达"},
];
function seeded(s){
  p.receiveBusinessFormalBatch(s,env({records:[okRec("苏杭汇","抖音来客"),okRec("海屿季","美团经营宝")],missing:MISSING8}),NOW);
}

test("1240C 审计样例：已核2项保留、8缺项按原因分列，补齐只替换相同业务键",()=>{
  const {s}=fixture();
  seeded(s);
  let live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.summary.countedComplete,2,"保留已核2项");
  const missingRows=live.rows.filter(r=>r.series==="ops-daily"&&r.status==="缺报");
  assert.equal(missingRows.length,8,"8项缺项分列");
  assert.deepEqual(missingRows.map(r=>r.reason),["报表不可达","日期待核","需授权","日期待核","冻结","冻结","日期待核","报表不可达"],"缺因逐一透传");
  // 补齐批次：同业务日补齐 3 个缺项，其余 5 项缺因不变
  p.receiveBusinessFormalBatch(s,env({batchId:"b2",records:[okRec("江南公社","抖音来客"),okRec("芝小官","美团经营宝"),okRec("PARTYKING星悦里","抖音来客")]}),NOW+1000);
  live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.summary.countedComplete,5,"补齐后5项完整");
  const left=live.rows.filter(r=>r.series==="ops-daily"&&r.status==="缺报").map(r=>r.store+"|"+r.platform+"|"+r.reason);
  assert.deepEqual(left,["苏杭汇|美团经营宝|报表不可达","江南公社|美团经营宝|需授权","海屿季|抖音来客|日期待核","芝小官|抖音来客|冻结","PARTYKING钜潮荟|抖音来客|报表不可达"],"只替换相同业务键缺项");
  // 不同业务日的记录不清当日缺项；同店异平台不误清
  p.receiveBusinessFormalBatch(s,env({batchId:"b3",records:[okRec("海屿季","抖音来客",{day:OLD,captured:"2026-12-19T09:30+08:00",at:Date.parse("2026-12-19T09:30+08:00")})]}),NOW+2000);
  live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.rows.filter(r=>r.series==="ops-daily"&&r.status==="缺报").length,5,"跨日记录不冒充当日补齐");
  assert.equal(live.stats.otherDayRecords,1);
  // 旧版本与重复回件不覆盖
  const rev1=p.readLedger(s).formalBatches.length;
  assert.equal(p.receiveBusinessFormalBatch(s,env({batchId:"b2",revision:0,records:[okRec("江南公社","美团经营宝")]}),NOW+3000).action,"deduped","旧版本不覆盖");
  assert.equal(p.receiveBusinessFormalBatch(s,env({batchId:"b2",records:[]}),NOW+4000).action,"conflict","同版本不同内容记冲突");
  assert.equal(p.readLedger(s).formalBatches.length,rev1,"冲突不入账");
});

test("1240C 直播专项与日报分列；飞书已核实与待回传区分",()=>{
  const {s}=fixture();
  seeded(s);
  p.receiveBusinessFormalBatch(s,env({batchId:"b-live",records:[
    {series:"live-special",store:"苏杭汇",platform:"抖音来客",day:DAY,captured:CAP,at:AT,verifyState:"verified",evidenceRef:"ev-live-1",sourceKind:"collection"},
    {series:"live-special",store:"海屿季",platform:"抖音来客",day:DAY,captured:CAP,at:AT,verifyState:"pending",source:"ops-record"},
    {series:"feishu-readback",store:"苏杭汇",platform:"美团经营宝",day:DAY,captured:CAP,at:AT,verifyState:"verified",evidenceRef:"ev-fs-1",sourceKind:"feishu-original"},
    {series:"feishu-readback",store:"江南公社",platform:"美团经营宝",day:DAY,captured:CAP,at:AT,verifyState:"pending",sourceKind:"feishu-original"},
  ]}),NOW);
  const live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  const lv=live.series["live-special"];
  assert.equal(lv.expected,6,"直播专项六实体抖音来客分母");
  assert.equal(lv.verified,1);assert.equal(lv.pending,1);assert.equal(lv.missing,4);
  const fs=live.series["feishu-readback"];
  assert.equal(fs.verified,1,"飞书已核实单列");assert.equal(fs.pending,1,"飞书待回传单列");
  assert.equal(live.summary.countedComplete,2,"专项序列不产生日报实绩");
  const html=p.renderBusinessFormalStatus(live);
  assert.ok(html.includes("直播专项"),"直播专项与日报分列展示");
  assert.ok(html.includes("21:30评价"),"评价专项列在");
  // 非抖音来客的直播记录拒入
  const bad=p.receiveBusinessFormalBatch(s,env({batchId:"b-live-bad",records:[{series:"live-special",store:"苏杭汇",platform:"美团经营宝",day:DAY}]}),NOW+1000);
  assert.ok(bad.status.gaps.some(g=>g.code==="invalid-channel"),"直播仅抖音来客");
});

test("1240C 暂停与缺项清楚区分：结构暂停不吞缺项行，已核2项保留",()=>{
  const {s,add}=fixture();
  seeded(s);
  // 未发起任何正式批次请求 → 通道暂停，但缺项与已核行照常展示
  let live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.ok(live.paused,"未检测到正式批次请求时标暂停");
  assert.equal(live.summary.countedComplete,2,"暂停不吞已核实绩");
  assert.equal(live.rows.filter(r=>r.series==="ops-daily"&&r.status==="缺报").length,8,"暂停不吞日报缺项行");
  let html=p.renderBusinessFormalStatus(live);
  assert.ok(html.includes("暂停 · 请核对 02 日报旁聊的首条指令、消息与送达状态"),"暂停横幅单列");
  assert.ok(html.includes("报表不可达"),"缺项原因与暂停并存");
  // 请求/回执送达后暂停解除
  add(p.FORMAL_BATCH_REPLY+"\n"+JSON.stringify(env({batchId:"b-ok"})));
  p.syncOperations(s,NOW+1000);
  live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.paused,undefined,"配对送达后暂停解除");
  // 结构暂停：02旁聊不存在 → 通道标暂停，已入账数据仍照实显示
  const broken={...s,cueDirectChats:[]};
  live=p.businessFormalLiveStatus(broken,{now:NOW,day:DAY});
  assert.ok(live.paused.includes("旁聊"),"旁聊缺失标暂停");
  assert.equal(live.summary.countedComplete,2,"暂停不吞已入账实绩");
});

test("1240C 空白、切换账号、离线重连回归",()=>{
  const {s,add}=fixture();
  // 空白：无任何数据
  let live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.summary.countedComplete,0);
  assert.equal(live.rows.filter(r=>r.series==="ops-daily").length,10,"空白仍给十渠道缺项骨架");
  // 离线重连幂等：同一批次回执同步两次
  add(p.FORMAL_BATCH_REPLY+"\n"+JSON.stringify(env({batchId:"b-re",records:[okRec("苏杭汇","抖音来客")]})));
  p.syncOperations(s,NOW);
  const rev1=p.readLedger(s).revision;
  p.syncOperations(s,NOW+5000);
  assert.equal(p.readLedger(s).formalBatches.length,1,"重连重放不重复入账");
  live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.summary.countedComplete,1);
  // 切换账号/身份：localDeviceId 不同 → 账本键不同 → 独立空白视图
  const s2={...structuredClone(s),localDeviceId:crypto.randomUUID()};
  const live2=p.businessFormalLiveStatus(s2,{now:NOW,day:DAY});
  assert.equal(live2.summary.countedComplete,0,"切身份不串已核数据");
  assert.equal(p.readLedger(s2).formalBatches?.length??0,0,"切身份账本隔离");
});
