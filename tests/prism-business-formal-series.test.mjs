import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// 1116C 虚构样例：正式只读状态严格区分四类来源——
// 02十渠道经营日报（唯一计实绩）、抖音专项20核验窗口（11历史+9单日不全）、
// 飞书已回读、21:30专项评价。按门店/日期/缺因下钻，旧数据不冒充今日，
// 区分待回传与已核实。全部本地虚构，无外发。
const bundle=await build({stdin:{contents:'export * from "./src/prism-business-formal";export * from "./src/prism-business";export * from "./src/prism-business-data";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};

const DAY="2026-12-19";
const PREV="2026-12-18";
const NOW=Date.parse("2026-12-20T10:00:00+08:00");
const CAP="2026-12-20T09:30+08:00";
const now=()=>NOW;
const CHANNELS=[["苏杭汇","美团经营宝"],["苏杭汇","抖音来客"],["江南公社","美团经营宝"],["江南公社","抖音来客"],
  ["海屿季","美团经营宝"],["海屿季","抖音来客"],["芝小官","美团经营宝"],["芝小官","抖音来客"],
  ["PARTYKING星悦里","抖音来客"],["PARTYKING钜潮荟","抖音来客"]];
const rec=(store,platform,over={})=>({store,platform,day:DAY,captured:CAP,at:Date.parse(CAP),sourceKind:"collection",evidenceRef:"ev-"+store+platform,...over});
const opsRecords=()=>CHANNELS.slice(0,2).map(([s,pl],i)=>rec(s,pl,{people:100+i,newSaves:1,newReviews:0,receiptId:"ops"+i}));
const windowRec=(id,kind,over={})=>({series:"douyin-windows",windowId:id,windowKind:kind,day:DAY,captured:CAP,at:Date.parse(CAP),sourceKind:"collection",verifyState:"verified",evidenceRef:"ev-"+id,...over});
const feishuRec=(store,platform,over={})=>({series:"feishu-readback",store,platform,day:DAY,captured:CAP,at:Date.parse(CAP),sourceKind:"feishu-original",verifyState:"verified",evidenceRef:"ev-fs-"+store+platform,...over});
const evalRec=(store,over={})=>({series:"eval-2130",store,platform:"—",day:DAY,verifyState:"verified",source:"ops-record",evidenceRef:"ops-record:ev1-"+store,...over});
const EVAL_STORES=["苏杭汇","江南公社","海屿季","芝小官","PARTYKING星悦里","PARTYKING钜潮荟"];

test("1116C 四类来源严格分列：02日报计实绩，窗口/飞书回读/21:30评价只分状态不冒认实绩",()=>{
  const records=[
    ...opsRecords(),
    // 抖音专项：10周窗口全部已核实 + 5个单日已核实（单日不全）+ 其余缺报
    ...Array.from({length:10},(_,i)=>windowRec("weekly-"+String(i+1).padStart(2,"0"),"weekly")),
    ...Array.from({length:5},(_,i)=>windowRec("single-"+String(i+1).padStart(2,"0"),"single-day")),
    // 飞书已回读：3已核实 2待回传 5缺报
    feishuRec("苏杭汇","美团经营宝"),feishuRec("苏杭汇","抖音来客"),feishuRec("江南公社","美团经营宝"),
    feishuRec("江南公社","抖音来客",{verifyState:"pending"}),feishuRec("海屿季","美团经营宝",{verifyState:"pending"}),
    // 21:30评价：2已核实 1待回传 3缺报
    evalRec("苏杭汇"),evalRec("江南公社"),evalRec("海屿季",{verifyState:"pending"}),
  ];
  const status=p.buildBusinessFormalStatus({day:DAY,records},{now});
  // 02日报：10渠道分母，2完整8缺报，只有它计实绩
  assert.equal(status.summary.expected,10);
  assert.equal(status.summary.countedComplete,2);
  assert.equal(status.summary.countedMissing,8);
  // 四序列互不串：窗口/飞书/评价行 countsAsActual 全为 false
  const nonOps=status.rows.filter(r=>r.series!=="ops-daily");
  assert.ok(nonOps.length>0);
  assert.ok(nonOps.every(r=>!r.countsAsActual&&r.people===null),"状态序列不得产生经营实绩数值");
  // 抖音窗口 20 个：11历史+9单日
  const w=status.series["douyin-windows"];
  assert.equal(w.expected,20,"抖音专项必须20个核验窗口（10周+10单日）");
  assert.equal(w.weekly.expected,10);assert.equal(w.weekly.verified,10);
  assert.equal(w.singleDay.expected,10);assert.equal(w.singleDay.verified,5);
  assert.equal(w.singleDay.missing,5);
  assert.equal(w.verified,15);assert.equal(w.missing,5);
  const single=status.rows.find(r=>r.windowId==="single-01");
  assert.equal(single.status,"已核实");
  assert.equal(single.statusLabel,"已核实·单日不全","单日窗口天生不全须标注");
  assert.ok(single.issues.includes("single-day-incomplete"));
  const missW=status.rows.find(r=>r.windowId==="single-09");
  assert.equal(missW.status,"缺报");
  // 飞书已回读 10渠道
  const f=status.series["feishu-readback"];
  assert.equal(f.expected,10);assert.equal(f.verified,3);assert.equal(f.pending,2);assert.equal(f.missing,5);
  // 21:30评价 6店
  const e=status.series["eval-2130"];
  assert.equal(e.expected,6);assert.equal(e.verified,2);assert.equal(e.pending,1);assert.equal(e.missing,3);
});

test("1116C 待回传与已核实严格区分：无回执=缺报，未确认回执=待回传，已确认=已核实",()=>{
  const status=p.buildBusinessFormalStatus({day:DAY,records:[
    feishuRec("苏杭汇","美团经营宝",{verifyState:"verified"}),
    feishuRec("苏杭汇","抖音来客",{verifyState:"pending"}),
    feishuRec("江南公社","美团经营宝",{verifyState:undefined}), // 有回执但无核验状态 → 待回传
    feishuRec("江南公社","抖音来客",{verifyState:"received"}), // 已收到未核实 → 待回传
    windowRec("weekly-01","weekly",{verifyState:"pending"}),
    evalRec("苏杭汇",{verifyState:"verified"}),
    evalRec("江南公社",{verifyState:"pending"}),
  ]},{now});
  const find=(series,subject,platform)=>status.rows.find(r=>r.series===series&&(r.windowId===subject||(r.store===subject&&(!platform||r.platform===platform))));
  assert.equal(find("feishu-readback","苏杭汇","美团经营宝").status,"已核实");
  assert.equal(find("feishu-readback","苏杭汇","抖音来客").status,"待回传");
  assert.equal(find("feishu-readback","江南公社","美团经营宝").status,"待回传","有回执未确认=待回传，不是缺报");
  assert.equal(find("feishu-readback","江南公社","抖音来客").status,"待回传","已收到未核实=待回传");
  const noRec=find("feishu-readback","海屿季","美团经营宝");
  assert.equal(noRec.status,"缺报","无回执=缺报");
  assert.equal(find("douyin-windows","weekly-01").status,"待回传");
  assert.equal(find("eval-2130","苏杭汇").status,"已核实");
  assert.equal(find("eval-2130","江南公社").status,"待回传");
  // 1123C 回归：verified 但无可验证展示凭据 → 待回传，不算已核实
  const noCred=evalRec("海屿季",{verifyState:"verified",evidenceRef:""});
  const status2=p.buildBusinessFormalStatus({day:DAY,records:[noCred]},{now});
  const hall=status2.rows.find(r=>r.series==="eval-2130"&&r.store==="海屿季");
  assert.equal(hall.status,"待回传","缺凭据的已核实声明降级待回传");
  assert.ok(hall.issues.includes("missing-evidence"));
});

test("1116C 同批跨日数据：旧业务日不冒充今日，按门店/日期/缺因下钻",()=>{
  const records=[
    rec("苏杭汇","美团经营宝",{day:PREV,people:777,newSaves:7,newReviews:7,captured:"2026-12-19T09:30+08:00",at:Date.parse("2026-12-19T09:30+08:00"),receiptId:"old1"}),
    rec("苏杭汇","美团经营宝",{day:DAY,people:100,newSaves:1,newReviews:0,receiptId:"new1"}),
    windowRec("weekly-03","weekly",{day:PREV,captured:"2026-12-19T09:30+08:00",at:Date.parse("2026-12-19T09:30+08:00")}),
    evalRec("江南公社",{day:PREV}),
  ];
  const status=p.buildBusinessFormalStatus({day:DAY,records,missing:[{store:"江南公社",platform:"抖音来客",reason:"身份冻结"}]},{now});
  assert.equal(status.stats.otherDayRecords,2,"跨日旧记录只计统计不进当日行（窗口序列按自身业务日归集）");
  const su=status.rows.find(r=>r.series==="ops-daily"&&r.store==="苏杭汇"&&r.platform==="美团经营宝");
  assert.equal(su.people,100,"当日实绩只取当日记录，旧数据不覆盖");
  const w=status.rows.find(r=>r.windowId==="weekly-03");
  assert.equal(w.day,PREV,"核验窗口保留自身历史业务日");
  assert.equal(w.dayState,"prior");
  assert.equal(w.status,"已核实","历史窗口按自身业务日核实，不冒充今日");
  const ev=status.rows.find(r=>r.series==="eval-2130"&&r.store==="江南公社");
  assert.equal(ev.status,"缺报","跨日评价记录不计入当日，显示缺报");
  // 下钻明细含门店/对象、业务日、状态、缺因
  assert.ok(status.detail.length>=46,"四序列全部行进入下钻明细");
  const drillItem=status.detail.find(d=>d.series==="ops-daily"&&d.subject==="江南公社 · 抖音来客");
  assert.equal(drillItem.reason,"身份冻结","缺因下钻透传");
  const html=p.renderBusinessFormalStatus(status);
  assert.match(html,/历史业务日/,"旧业务日窗口渲染标注");
  assert.match(html,/02十渠道经营日报|抖音专项核验窗口|飞书已回读|21:30专项评价/);
});

test("1116C 正式只读接入：receiveBusinessFormalBatch 程序化入账，live状态回读四序列，团队模式拒绝",()=>{
  memory.clear();
  const mk=(device,team=false)=>({platform:"macos",localDeviceId:device,settings:{teamModeEnabled:team},providers:[],
    accounts:[{providerId:"muse",uuid:crypto.randomUUID(),alias:"02 · 商家经营"}],cueDirectChats:[],groupChats:[],workOrders:[]});
  const s=mk(crypto.randomUUID());
  const batch={day:DAY,records:[
    ...opsRecords(),
    windowRec("weekly-01","weekly"),windowRec("single-01","single-day"),
    feishuRec("苏杭汇","美团经营宝"),evalRec("苏杭汇"),
  ]};
  const r=p.receiveBusinessFormalBatch(s,batch,NOW);
  assert.equal(r.stored,6,"原始记录入账 inbox");
  const live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.series["douyin-windows"].verified,2);
  assert.equal(live.series["feishu-readback"].verified,1);
  assert.equal(live.series["eval-2130"].verified,1);
  assert.equal(live.summary.countedComplete,2,"02日报实绩只来自 ops-daily 序列");
  // OpsRecord 评价 → eval-2130；缺口 → missing 原因
  const key=p.ledgerKey(s);
  const d=p.readLedger(s);
  d.records=[{kind:"评价",store:"江南公社",platform:"美团经营宝",day:DAY,captured:"2026-12-20 09:00",proof:"p1",id:"rv1",stars:5,issue:"i",reply:"已回复",template:"有模板",templateId:"t1"},
    {kind:"缺口",store:"海屿季",platform:"美团经营宝",day:DAY,captured:"2026-12-20 09:00",proof:"p2",id:"store",cause:"登录失效"},
    {kind:"缺口",store:"芝小官",platform:"美团经营宝",day:PREV,captured:"2026-12-19 06:42",proof:"p3",id:"store",cause:"取数失败"}];
  p.saveLedger(s,key,d);
  const live2=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  const jn=live2.rows.find(r=>r.series==="eval-2130"&&r.store==="江南公社");
  assert.equal(jn.status,"待回传","运营记录评价回执不证明21:30已核实，已回复≠已核实");
  const hy=live2.rows.find(r=>r.series==="ops-daily"&&r.store==="海屿季"&&r.platform==="美团经营宝");
  assert.equal(hy.reason,"登录失效","缺口记录缺因下钻到02日报缺报行");
  // 1123C 回归：前一日缺口不串到当天
  const zx2=live2.rows.find(r=>r.series==="ops-daily"&&r.store==="芝小官"&&r.platform==="美团经营宝");
  assert.equal(zx2.reason,"未收到","前一日缺口不得串到当日缺因");
  // 注入参谋人数行 → ops-daily 只读接入
  const people=[{store:"芝小官",platform:"抖音来客",day:DAY,captured:"2026-12-20T09:30+08:00",source:"02 旁聊 abc",people:50,newSaves:2,newReviews:1,identity:"verified"}];
  const live3=p.businessFormalLiveStatus(s,{now:NOW,day:DAY,people});
  const zx=live3.rows.find(r=>r.series==="ops-daily"&&r.store==="芝小官"&&r.platform==="抖音来客");
  assert.equal(zx.countsAsActual,true,"参谋人数回执经只读接入计实绩");
  assert.equal(zx.people,50);
  const zxFs=live3.rows.find(r=>r.series==="feishu-readback"&&r.store==="芝小官"&&r.platform==="抖音来客");
  assert.notEqual(zxFs.status,"已核实","人数回执不得冒充飞书已回读");
  assert.throws(()=>p.receiveBusinessFormalBatch({...s,settings:{teamModeEnabled:true}},batch,NOW),/个人模式/);
});
