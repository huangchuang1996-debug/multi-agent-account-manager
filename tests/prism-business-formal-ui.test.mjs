import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// 1321C 虚构样例：真实前端入口 renderBusiness+bindBusiness 离线回归——
// 暂停/恢复/补采状态栏、收件刷新通知与监听释放、同键重复消费、
// 2完整8缺报、部分恢复、切换身份、不同业务日不互串。全部本地虚构 DOM mock。
const bundle=await build({stdin:{contents:'export * from "./src/prism-business-data";export * from "./src/prism-business-feed";export * from "./src/prism-business-formal";export * from "./src/prism-business";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
globalThis.window={innerWidth:1280,innerHeight:800,addEventListener(){}};
const originalDoc=globalThis.document;
const DAY="2026-12-19",OLD="2026-12-18",NOW=Date.parse("2026-12-20T10:00:00+08:00"),CAP="2026-12-20T09:30+08:00",AT=Date.parse(CAP);
const okRec=(store,platform,over={})=>({series:"ops-daily",store,platform,day:DAY,captured:CAP,at:AT,sourceKind:"collection",evidenceRef:"ev-"+store+platform,people:10,newSaves:1,newReviews:0,...over});
const env=(over={})=>({schema:"business-formal-batch-v1",batchId:"b1",revision:1,day:DAY,source:"ops_report",authorized:true,records:[],missing:[],...over});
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
function fixture(){
  memory.clear();
  const seat={providerId:"muse",uuid:crypto.randomUUID()};
  const room={providerId:"muse",accountUuid:seat.uuid,activeTopicId:"topic-fb",archivedTopics:[],messages:[]};
  const s={platform:"macos",localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},providers:[],
    accounts:[{...seat,alias:"02 · 商家经营"}],accountErrors:[],notes:[],cueDirectChats:[room],groupChats:[],workOrders:[]};
  const add=(text,ms=NOW)=>{
    const q={id:crypto.randomUUID(),content:p.FORMAL_BATCH_REQUEST+"\n接收正式批次",role:"user",targets:[seat],status:"done",createdAtMs:ms-1};
    const a={id:crypto.randomUUID(),content:text,sender:seat,role:"assistant",replyToId:q.id,status:"done",createdAtMs:ms};
    room.messages.push(q,a);return a;
  };
  const notices=[];let rerenders=0;
  const ctx={getState:()=>s,setState(){},notice:m=>notices.push(m),rerender(){rerenders++;},invoke:async()=>{throw Error("no-backend")}};
  const note={textContent:""};
  const mount=(withRoot=true)=>{
    const root=withRoot?{dataset:{bizRev:String(p.readLedger(s).revision)},isConnected:true,
      querySelector:q=>q==="[data-biz-feed-state]"?note:null,
      querySelectorAll:()=>[]}:null;
    globalThis.document={querySelector:sel=>withRoot&&sel==="[data-biz-rev]"?root:null,documentElement:{dataset:{}}};
    return root;
  };
  return {s,room,add,ctx,note,mount,notices,rerenders:()=>rerenders};
}
const flush=()=>new Promise(r=>setTimeout(r,0));

test("1321C 真实入口：暂停横幅→收件刷新→补采可用→同键不重复消费→监听释放",async()=>{
  const {s,add,ctx,note,mount,rerenders}=fixture();
  // ① 暂停：未发请求时状态栏标暂停，看板缺项照常
  mount();p.bindBusiness(ctx);
  assert.match(note.textContent,/正式批次暂停：/,"绑定状态栏传递暂停原因");
  // ② 2完整8缺报入账 → 程序化收件通知刷新绑定界面
  p.receiveBusinessFormalBatch(s,env({records:[okRec("苏杭汇","抖音来客"),okRec("海屿季","美团经营宝")],missing:MISSING8}),Date.now());
  await flush();
  assert.equal(rerenders(),1,"入账通知一次刷新");
  let live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.summary.countedComplete,2,"2完整保留");
  assert.equal(live.rows.filter(r=>r.series==="ops-daily"&&r.status==="缺报").length,8,"8缺报分列");
  // ③ 部分恢复：补采3项+请求回执配对 → 再绑定走真实收件链路
  p.receiveBusinessFormalBatch(s,env({batchId:"b2",records:[okRec("江南公社","抖音来客"),okRec("芝小官","美团经营宝"),okRec("PARTYKING星悦里","抖音来客")]}),Date.now());
  await flush();
  add(p.FORMAL_BATCH_REPLY+"\n"+JSON.stringify(env({batchId:"b3",records:[okRec("芝小官","抖音来客")]})));
  mount();p.bindBusiness(ctx);await flush();
  assert.ok(rerenders()>=2,"旁聊入账经真实入口刷新");
  live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.summary.countedComplete,6,"部分恢复到6项");
  // ④ 再绑定无新数据：状态栏给补采可用；同键重复消息只消费一次
  mount();p.bindBusiness(ctx);
  assert.match(note.textContent,/正式批次可发起补采|正式批次已请求/,"状态栏给补采可用性");
  const before=p.readLedger(s).formalBatches.length;
  add(p.FORMAL_BATCH_REPLY+"\n"+JSON.stringify(env({batchId:"b3",records:[okRec("芝小官","抖音来客")]})),NOW+1000);
  mount();p.bindBusiness(ctx);await flush();
  assert.equal(p.readLedger(s).formalBatches.length,before,"同键重复回件不重复入账");
  assert.equal(live.summary.countedComplete,6,"重复消费不改写结果");
  // ⑤ 监听释放：无 root 绑定后注销，后续入账不再触发刷新
  mount(false);p.bindBusiness(ctx);
  const n=rerenders();
  p.receiveBusinessFormalBatch(s,env({batchId:"b4",records:[okRec("苏杭汇","美团经营宝")]}),Date.now());
  await flush();
  assert.equal(rerenders(),n,"解绑后入账不再通知本界面");
  // ⑥ 真实渲染回读：正式数据状态区可读
  mount();const html=p.renderBusiness(s,"overview");
  assert.ok(html.includes("正式数据状态"),"看板正式状态区在");
  assert.ok(html.includes("02日报实绩"),"02日报实绩行在");
  assert.ok(html.includes("抖音窗口"),"抖音窗口分列在");
  assert.ok(html.includes("直播专项"),"直播专项分列在");
});

test("1321C 切换身份与不同业务日不互串",async()=>{
  const {s}=fixture();
  p.receiveBusinessFormalBatch(s,env({records:[okRec("苏杭汇","抖音来客"),okRec("海屿季","美团经营宝")],missing:MISSING8}),Date.now());
  // 不同业务日批次不清当日缺项
  p.receiveBusinessFormalBatch(s,env({batchId:"b-old",day:OLD,records:[okRec("江南公社","抖音来客",{day:OLD,captured:"2026-12-19T09:30+08:00",at:Date.parse("2026-12-19T09:30+08:00")})],missing:[{store:"江南公社",platform:"美团经营宝",reason:"前日冻结"}]}),Date.now());
  const live=p.businessFormalLiveStatus(s,{now:NOW,day:DAY});
  assert.equal(live.summary.countedComplete,2,"跨日记录不冒充当日实绩");
  assert.ok(!live.rows.some(r=>r.reason==="前日冻结"),"前日缺项不串当日");
  assert.equal(live.stats.otherDayRecords,1);
  // 切换身份：不同 localDeviceId → 账本隔离
  const s2={...structuredClone(s),localDeviceId:crypto.randomUUID()};
  assert.equal(p.businessFormalLiveStatus(s2,{now:NOW,day:DAY}).summary.countedComplete,0,"切身份不串已核数据");
  assert.equal(p.readLedger(s).formalBatches.length>=2,true,"原身份账本不受影响");
});
globalThis.document=originalDoc;
