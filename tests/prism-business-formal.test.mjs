import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// 1013C 虚构样例：正式脱敏数据 → 经营看板。六实体十渠道、七类状态来源、
// 演练不计实绩、缺项分项、过期信号与时区跨日不串单。全部本地虚构，无外发。
const bundle=await build({stdin:{contents:'export * from "./src/prism-business-formal";export * from "./src/prism-business";export * from "./src/prism-business-data";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};

const DAY="2026-12-19";
const NOW=Date.parse("2026-12-20T10:00:00+08:00");
const CAP="2026-12-20T09:30+08:00";
const now=()=>NOW;
const rec=(store,platform,over={})=>({store,platform,day:DAY,captured:CAP,at:Date.parse(CAP),sourceKind:"collection",evidenceRef:"ev-"+store+platform,...over});
const auditRecords=()=>[
  rec("苏杭汇","美团经营宝",{people:812,newSaves:9,newReviews:3,receiptId:"r1"}),
  rec("海屿季","美团经营宝",{people:655,newSaves:4,newReviews:1,receiptId:"r2"}),
];

test("1013C 审计样例：6实体10渠道应到10，实收2行完整、8项缺报分项带缺因，不误报2/9",()=>{
  const status=p.buildBusinessFormalStatus({day:DAY,records:auditRecords(),missing:[
    {store:"江南公社",platform:"抖音来客",reason:"身份冻结"},{store:"江南公社",platform:"美团经营宝",reason:"身份冻结"},
    {store:"海屿季",platform:"抖音来客",reason:"报表不可达"},{store:"芝小官",platform:"美团经营宝",reason:"报表不可达"},
    {store:"苏杭汇",platform:"抖音来客",reason:"日期待核"},{store:"芝小官",platform:"抖音来客",reason:"日期待核"},
    {store:"PARTYKING星悦里",platform:"抖音来客",reason:"日期待核"},{store:"PARTYKING钜潮荟",platform:"抖音来客",reason:"需要授权"},
  ]},{now});
  assert.equal(status.expected,10,"分母必须是10不是9");
  assert.equal(status.summary.countedComplete,2);
  assert.equal(status.summary.countedMissing,8);
  assert.equal(status.rows.filter(r=>r.series==="ops-daily"&&r.status==="缺报").length,8,"缺报分项只计02日报序列");
  const frozen=status.rows.find(r=>r.store==="江南公社"&&r.platform==="抖音来客");
  assert.equal(frozen.reason,"身份冻结");
  const su=status.rows.find(r=>r.store==="苏杭汇"&&r.platform==="美团经营宝");
  assert.equal(su.countsAsActual,true);
  assert.equal(su.people,812);
});

test("1013C 演练、自检、台账、客户展示、未知均不计实绩；飞书原件计实绩",()=>{
  const kinds=["simulated","selfcheck","ledger","customer-display","unknown","feishu-original"];
  const stores=["苏杭汇","江南公社","海屿季","芝小官","PARTYKING星悦里","PARTYKING钜潮荟"];
  const platforms=["抖音来客","美团经营宝","抖音来客","美团经营宝","抖音来客","抖音来客"];
  const records=kinds.map((k,i)=>rec(stores[i],platforms[i],{sourceKind:k,people:1,newSaves:0,newReviews:0,rehearsal:k==="simulated"}));
  const status=p.buildBusinessFormalStatus({day:DAY,records},{now});
  const byStore=Object.fromEntries(status.rows.filter(r=>r.series==="ops-daily").map(r=>[r.store+"|"+r.platform,r]));
  assert.equal(byStore["苏杭汇|抖音来客"].status,"演练");
  assert.equal(byStore["江南公社|美团经营宝"].status,"自检");
  assert.equal(byStore["海屿季|抖音来客"].status,"台账");
  assert.equal(byStore["芝小官|美团经营宝"].status,"客户展示");
  assert.equal(byStore["PARTYKING星悦里|抖音来客"].status,"未知");
  const feishu=byStore["PARTYKING钜潮荟|抖音来客"];
  assert.equal(feishu.countsAsActual,true,"飞书原件计实绩");
  assert.equal(feishu.people,1);
  assert.equal(status.summary.countedComplete,1,"只有飞书原件一条计实绩");
  assert.equal(status.summary.simulated,1);
  assert.equal(status.summary.selfcheck,1);
  assert.equal(status.summary.ledger,1);
  assert.equal(status.summary.customerDisplay,1);
});

test("1013C 缺证据原件、过期恢复信号、未生效信号不计实绩",()=>{
  const status=p.buildBusinessFormalStatus({day:DAY,records:[
    rec("苏杭汇","美团经营宝",{evidenceRef:"",people:7,newSaves:1,newReviews:0}),
    rec("海屿季","美团经营宝",{expiresAt:NOW-1000}),
    rec("江南公社","抖音来客",{notBefore:NOW+3600000}),
    rec("江南公社","美团经营宝",{expiresAt:"soon"}),
  ]},{now});
  const find=(s,pl)=>status.rows.find(r=>r.store===s&&r.platform===pl);
  assert.equal(find("苏杭汇","美团经营宝").countsAsActual,false,"缺原件不计实绩");
  assert.ok(find("苏杭汇","美团经营宝").issues.includes("missing-evidence"));
  assert.equal(find("海屿季","美团经营宝").status,"已过期");
  assert.equal(find("海屿季","美团经营宝").countsAsActual,false,"恢复信号过期不恢复实绩");
  assert.equal(find("江南公社","抖音来客").status,"未生效");
  assert.ok(find("江南公社","美团经营宝").issues.includes("invalid-validity"));
  assert.equal(status.summary.countedComplete,0);
});

test("1013C 时区跨日不串单：UTC毫秒按北京时间归日，未来业务日拒绝，同日不同店不混",()=>{
  // at=2026-12-19T16:30:00Z → 北京时间 2026-12-20 00:30，captureDay=12-20
  const at=Date.parse("2026-12-19T16:30:00Z");
  const good=p.buildBusinessFormalStatus({day:DAY,records:[
    rec("苏杭汇","美团经营宝",{day:DAY,at,captured:undefined,people:11,newSaves:1,newReviews:0}),
    rec("海屿季","美团经营宝",{day:"2026-12-20",at,captured:undefined,people:22,newSaves:2,newReviews:1}),
  ]},{now});
  const su=good.rows.find(r=>r.store==="苏杭汇"&&r.platform==="美团经营宝");
  assert.equal(su.captureDay,"2026-12-20","北京时区归日");
  assert.equal(su.countsAsActual,true,"12-19业务日隔夜回执有效");
  const future=p.buildBusinessFormalStatus({day:"2026-12-21",records:[
    rec("苏杭汇","美团经营宝",{day:"2026-12-21",at,captured:undefined}),
  ]},{now});
  assert.ok(future.gaps.some(g=>g.code==="business-day-future"),"业务日晚于北京时间取数日必须拒绝");
  // 同一记录号跨日：12-19 与 12-20 各一条互不覆盖
  const two=p.buildBusinessFormalStatus({day:DAY,records:[
    rec("苏杭汇","美团经营宝",{day:DAY,people:1,newSaves:1,newReviews:1,receiptId:"same"}),
    rec("苏杭汇","美团经营宝",{day:"2026-12-20",people:9,newSaves:9,newReviews:9,receiptId:"same",captured:"2026-12-20T10:00+08:00",at:Date.parse("2026-12-20T10:00+08:00")}),
  ]},{now});
  assert.equal(two.rows.find(r=>r.store==="苏杭汇"&&r.platform==="美团经营宝").people,1,"目标日只取当日记录，不串到12-20");
});

test("1013C 同回执号不同内容冲突挂起、乱序取最新、缺分项原因透传",()=>{
  const status=p.buildBusinessFormalStatus({day:DAY,records:[
    rec("苏杭汇","美团经营宝",{people:1,newSaves:1,newReviews:1,receiptId:"dup",at:Date.parse("2026-12-20T08:00+08:00"),captured:"2026-12-20T08:00+08:00"}),
    rec("苏杭汇","美团经营宝",{people:1,newSaves:1,newReviews:1,receiptId:"dup",at:Date.parse("2026-12-20T08:00+08:00"),captured:"2026-12-20T08:00+08:00"}),
    rec("苏杭汇","美团经营宝",{people:2,newSaves:2,newReviews:2,receiptId:"dup-v2",at:Date.parse("2026-12-20T09:00+08:00"),captured:"2026-12-20T09:00+08:00"}),
    rec("海屿季","美团经营宝",{people:5,newSaves:null,newReviews:null,receiptId:"r9"}),
  ],missing:[{store:"江南公社",platform:"抖音来客",reason:"需要授权"}]},{now});
  assert.equal(status.stats.deduped,1,"同内容同回执号去重");
  const su=status.rows.find(r=>r.store==="苏杭汇"&&r.platform==="美团经营宝");
  assert.equal(su.people,2,"乱序取最新有效值");
  const hy=status.rows.find(r=>r.store==="海屿季"&&r.platform==="美团经营宝");
  assert.equal(hy.status,"部分","缺两项指标为部分实绩");
  assert.equal(hy.countsAsActual,true);
  const jn=status.rows.find(r=>r.store==="江南公社"&&r.platform==="抖音来客");
  assert.equal(jn.reason,"需要授权","缺项分项透传缺因");
});

test("1013C 渲染含十渠道分母、演练不计实绩与缺项缺因；入账后看板可回读",()=>{
  const status=p.buildBusinessFormalStatus({day:DAY,records:[
    ...auditRecords(),
    rec("苏杭汇","抖音来客",{sourceKind:"simulated",rehearsal:true,people:999,newSaves:9,newReviews:9,receiptId:"drill"}),
  ],missing:[
    {store:"江南公社",platform:"抖音来客",reason:"身份冻结"},{store:"江南公社",platform:"美团经营宝",reason:"身份冻结"},
    {store:"海屿季",platform:"抖音来客",reason:"报表不可达"},{store:"芝小官",platform:"美团经营宝",reason:"报表不可达"},
    {store:"芝小官",platform:"抖音来客",reason:"日期待核"},{store:"PARTYKING星悦里",platform:"抖音来客",reason:"日期待核"},
    {store:"PARTYKING钜潮荟",platform:"抖音来客",reason:"需要授权"},
  ]},{now});
  const html=p.renderBusinessFormalStatus(status);
  assert.match(html,/实绩 2 完整 \/ 0 部分 \/ 8 未计实绩（应到 10 渠道）/);
  assert.match(html,/演练不计实绩/);
  assert.match(html,/身份冻结|报表不可达|日期待核|需要授权/);
  memory.clear();
  const seat={providerId:"muse",uuid:crypto.randomUUID()};
  const s={platform:"macos",localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},providers:[],
    accounts:[{...seat,alias:"02 · 商家经营"}],cueDirectChats:[],groupChats:[],workOrders:[]};
  const saved=p.ingestBusinessFormalReport(s,{day:DAY,records:auditRecords(),missing:[{store:"江南公社",platform:"抖音来客",reason:"身份冻结"}]},NOW);
  assert.equal(saved.summary.countedComplete,2);
  const back=p.businessFormalReport(s,DAY);
  assert.equal(back.summary.expected,10,"入账回读仍是10渠道分母");
  const biz=p.renderBusiness(s,"overview");
  assert.match(biz,/正式数据状态 · 20\d\d-\d\d-\d\d · 02日报实绩/,"看板显示四序列只读正式状态");
  assert.match(biz,/抖音专项核验窗口|核验窗口/);
  assert.match(biz,/缺报|待回传/);
});

test("1027C 审计复跑：未来取数、失败标记、来源矛盾不计实绩且不显示完整；无凭证或时间不显示完整",()=>{
  const checks=[
    ["未来取数",{captured:"2026-12-20T11:00+08:00",at:NOW+3600000}],
    ["业务失败",{status:"failed",ok:false}],
    ["来源矛盾",{source:"simulated",sourceKind:"collection"}],
    ["无凭证",{receiptId:null,evidenceRef:null}],
    ["无取数时间",{captured:null,at:null}],
    ["演练标记",{simulated:true}],
  ];
  for(const [name,extra] of checks){
    const r=p.buildBusinessFormalStatus({day:DAY,records:[{...auditRecords()[0],...extra}]},{now});
    const a=r.rows.find(x=>x.store==="苏杭汇"&&x.platform==="美团经营宝");
    assert.equal(r.summary.countedComplete,0,name+" 不得计实绩");
    assert.equal(a.countsAsActual,false,name);
    assert.notEqual(a.status,"完整",name+" 行状态不得显示完整");
    assert.notEqual(a.status,"部分",name+" 行状态不得显示部分");
  }
  const drill=p.buildBusinessFormalStatus({day:DAY,records:[{...auditRecords()[0],simulated:true}]},{now});
  assert.equal(drill.rows.find(x=>x.store==="苏杭汇"&&x.platform==="美团经营宝").status,"演练","模拟标记仍归演练而非冲突");
  const conflict=p.buildBusinessFormalStatus({day:DAY,records:[{...auditRecords()[0],source:"simulated",sourceKind:"collection"}]},{now});
  const conflictRow=conflict.rows.find(x=>x.store==="苏杭汇"&&x.platform==="美团经营宝");
  assert.equal(conflictRow.status,"未知","来源字段矛盾按主线54cceb4口径为未知不计实绩");
  assert.ok(conflictRow.issues.includes("source-kind-conflict"),"来源矛盾必须带矛盾标记");
});

test("1027C ingestBusinessFormalReport 接入经营界面：正式接收表单可见，换身份/换设备不串，团队模式拒绝",()=>{
  memory.clear();
  const mk=(device)=>({platform:"macos",localDeviceId:device,settings:{teamModeEnabled:false},providers:[],
    accounts:[{providerId:"muse",uuid:crypto.randomUUID(),alias:"02 · 商家经营"}],cueDirectChats:[],groupChats:[],workOrders:[]});
  const a=mk(crypto.randomUUID()),b=mk(crypto.randomUUID());
  const bizA0=p.renderBusiness(a,"overview");
  assert.doesNotMatch(bizA0,/data-biz-form="formal"/,"正式状态只读接入，不再要求用户粘贴 JSON");
  assert.match(bizA0,/正式数据状态为只读视图/);
  const saved=p.ingestBusinessFormalReport(a,{day:DAY,records:auditRecords()});
  assert.equal(saved.summary.countedComplete,2);
  assert.equal(p.businessFormalReport(b,DAY),null,"另一身份不得读到正式回执");
  // 1116C: 只读 inbox 按 ledgerKey 隔离；以证据引用断言，避免与真实业务日耦合。
  assert.doesNotMatch(p.renderBusiness(b,"overview"),/ev-苏杭汇美团经营宝/,"换身份看板不得显示他人正式回执");
  assert.match(p.renderBusiness(a,"overview"),/ev-苏杭汇美团经营宝/,"本机看板经只读接入回读入账证据");
  assert.match(p.renderBusiness(a,"overview"),/正式数据状态 · 20\d\d-\d\d-\d\d · 02日报实绩/);
  assert.throws(()=>p.ingestBusinessFormalReport({...a,settings:{teamModeEnabled:true}},{day:DAY,records:[]}),/个人模式/,"团队模式不得入账正式回执");
});
