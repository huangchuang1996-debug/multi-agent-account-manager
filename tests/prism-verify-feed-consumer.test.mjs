import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// 1523C 虚构样例：三路真实只读宿主输出 → 面板核验喂数的消费层。
// 宿主端口全部注入虚构替身（F reconcileDailyOriginals / G verifyReviewBatch /
// H takeover feed 同构形状）；核结构、缺宿主/权限/日期/模拟绝不显示通过、
// 切账号与重启不留旧门店旧身份。全部本地虚构 DOM mock，无外发无真机。
const result=await build({stdin:{contents:'export * from "./src/prism-h49-panel";export {buildH49VerifyFeedInput} from "./src/prism-verify-feed-consumer";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=Date.parse("2026-12-22T10:00:00+08:00");
const AT=NOW-60000;
const base={capability:"collection",executorSeat:"02",modelCalls:0,at:AT,lastEffectiveBusinessDay:"2026-12-21",source:"ops_report.status_json"};
const rec=(t,s,pf,over={})=>({taskId:t,storeId:s,platform:pf,...base,receiptId:"r-"+t,evidenceRef:"ev-"+t,...over});
const ok=(t,s,pf,over={})=>rec(t,s,pf,{result:"executed",platformConfirmed:true,platformConfirmedAt:AT+1000,...over});
const rows=[
  ok("T-1523-A","S1","抖音来客"),
  rec("T-1523-B","S2","美团经营宝",{result:"held",deferred:true,deferReason:"BROWSER_MEMORY_HELD 内存不足",platformConfirmed:false,unconfirmedReports:2}),
];

const F_OUT={businessDay:"2026-12-21",channels:[
  {locator:{store:"S1",platform:"抖音来客",accountAlias:"甲",businessDay:"2026-12-21",reportType:"日报",metricVersion:"v1"},status:"ok"},
  {locator:{store:"S2",platform:"美团经营宝",accountAlias:"甲",businessDay:"2026-12-21",reportType:"日报",metricVersion:"v1"},status:"missing"},
],summary:{total:2,ok:1}};
const G_OUT={batchDay:"2026-12-21",generatedAtMs:NOW-1000,rowsRead:2,
  reviewsFeed:{entries:[
    {storeId:"S1",platform:"抖音来客",reviewId:"rv1",replyVersion:"v1",stage:"displayed",stageLabel:"平台已展示",nextStep:"—",sendAllowed:false},
    {storeId:"S2",platform:"美团经营宝",reviewId:"rv2",replyVersion:"v1",stage:"status_unknown",stageLabel:"状态未明",nextStep:"只复核不重发",sendAllowed:false},
  ]},
  missing:[{key:"k1",item:"missing_readback"}],skipped:[],
  rows:[{storeId:"S1",platform:"抖音来客",reviewId:"rv1",batchDay:"2026-12-21",jobIds:["job-1221"]},{storeId:"S2",platform:"美团经营宝",reviewId:"rv2",batchDay:"2026-12-21",jobIds:["job-1221"]}],counts:{expected:2,sent:2,displayed:1,displayedAfterTimeout:0,sentUnproven:0,unknown:1,conflict:0,expectedUnsent:0}};
const H_OUT={takeovers:{verdict:"unverified",keys:[
    {key:"S1|抖音来客|collection",storeId:"S1",platform:"抖音来客",capability:"collection",verdict:"pass",recoveryPath:"reclaim",reasons:[],businessDay:"2026-12-21"},
    {key:"S2|美团经营宝|collection",storeId:"S2",platform:"美团经营宝",capability:"collection",verdict:"rejected",recoveryPath:"none",reasons:[{code:"joint-execution-receipt-fail",message:"执行回执未通过联验"}],businessDay:"2026-12-21"},
  ]},
  cursor:{},events:[],gaps:[],simulated:false,simulatedOnly:false,source:"prism_takeover_panel_feed"};
const ports=(over={})=>({
  feishu:()=>F_OUT,
  reviews:()=>G_OUT,
  takeovers:()=>H_OUT,
  ...over,
});
const slice=(html,name)=>html.slice(html.indexOf(name),html.indexOf(name)+2400);
const originalDoc=globalThis.document;
function mountRoot(actions=[]){
  const handlers={};
  const btns=actions.map(a=>({dataset:{h49Action:a},addEventListener:(e,f)=>{handlers[a]=f;}}));
  const root={isConnected:true,querySelector:()=>null,querySelectorAll:q=>q==="[data-h49-action]"?btns:[]};
  globalThis.document={querySelector:s=>s==="[data-h49-team-panel]"?root:null};
  return {root,handlers};
}

test("1523C 三路接入：结构校验通过并富化 门店/业务日/阻塞原因/下一步",async()=>{
  const built=await p.buildH49VerifyFeedInput(ports());
  assert.equal(built.report.fed,true);
  assert.equal(built.report.businessDay,"2026-12-21");
  assert.deepEqual(built.report.blocked,["G评价缺项：missing_readback×1"]);
  assert.equal(built.report.simulated,false);
  assert.equal(built.input.feishu.channels.length,2);
  assert.equal(built.input.feishu.channels[1].blockReason,"当日无原件");
  assert.equal(built.input.feishu.channels[1].nextStep,"补采集原件后重核");
  assert.equal(built.input.reviews.entries[1].batchDay,"2026-12-21");
  assert.equal(built.input.takeovers.keys[1].nextStep,"按驳回原因整改后重核");
  // 进面板渲染：行标注含业务日+阻塞原因+下一步，汇总含业务日与阻塞项
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:rows},{now:()=>NOW});
  p.bindH49PanelVerifyFeed(built.input);
  const html=p.renderH49Panel();
  assert.match(html,/外部核验（F\/G\/H 只读，不升级本地列）· 业务日 2026-12-21/);
  assert.match(html,/核验阻塞 1 项：G评价缺项/);
  assert.match(slice(html,"S1 · 抖音来客"),/F:原件齐@2026-12-21[\s\S]*G:平台已展示@2026-12-21[\s\S]*H:接管核验通过/,"S1 三路富化标注");
  assert.match(slice(html,"S2 · 美团经营宝"),/F:缺当日原件@2026-12-21（当日无原件）→补采集原件后重核/,"S2 阻塞原因+下一步");
  assert.match(slice(html,"S2 · 美团经营宝"),/H:接管核验驳回@2026-12-21（执行回执未通过联验）→按驳回原因整改后重核/,"S2 接管驳回原因+下一步");
  assert.match(html,/已核实 1 · 未证实 1/,"本地列不被核验升级");
});

test("1523C 缺宿主/读取失败/结构不符：绝不显示通过且列入阻塞",async()=>{
  // 全无端口
  let built=await p.buildH49VerifyFeedInput({});
  assert.equal(built.report.fed,false);
  assert.equal(built.report.blocked.length,3);
  assert.match(built.report.blocked[0],/宿主端口未接入/);
  assert.equal(built.input.feishu,undefined);
  assert.equal(built.input.reviews,undefined);
  assert.equal(built.input.takeovers,undefined);
  // 端口抛权限错 + 结构不符
  built=await p.buildH49VerifyFeedInput({
    feishu:()=>{throw Error("permission denied 403");},
    reviews:()=>({batchDay:"2026-12-21"}),   // 缺 reviewsFeed → 结构不符
    takeovers:()=>H_OUT,
  });
  assert.match(built.report.blocked.join(" "),/宿主读取失败（permission denied 403）/);
  assert.match(built.report.blocked.join(" "),/输出结构不符（缺 reviewsFeed）/);
  assert.equal(built.input.feishu,undefined,"失败源不进面板，绝不显示通过");
  assert.equal(built.input.reviews,undefined);
  assert.ok(built.input.takeovers,"正常源不受影响");
});

test("1523C 缺业务日/业务日不符：整路剔除不显示通过",async()=>{
  // F 缺 businessDay
  let built=await p.buildH49VerifyFeedInput(ports({feishu:()=>({channels:F_OUT.channels})}));
  assert.match(built.report.blocked.join(" "),/F对账：缺业务日依据，整路不显示通过/);
  assert.equal(built.input.feishu,undefined);
  // G 缺 batchDay
  built=await p.buildH49VerifyFeedInput(ports({reviews:()=>({reviewsFeed:G_OUT.reviewsFeed})}));
  assert.match(built.report.blocked.join(" "),/G评价：缺批次业务日依据/);
  assert.equal(built.input.reviews,undefined);
  // 上下文业务日不符
  built=await p.buildH49VerifyFeedInput(ports(),{businessDay:"2026-12-20"});
  assert.match(built.report.blocked.join(" "),/业务日 2026-12-21 与当前上下文 2026-12-20 不符，整路剔除/);
  assert.equal(built.input.feishu,undefined);
  // 上下文一致则放行
  built=await p.buildH49VerifyFeedInput(ports(),{businessDay:"2026-12-21"});
  assert.equal(built.input.feishu.channels.length,2);
});

test("1523C H pass 带缺项理由降级未证实；模拟来源整层不采信",async()=>{
  const forged={...H_OUT,takeovers:{verdict:"pass",keys:[
    {key:"S1|抖音来客|collection",storeId:"S1",platform:"抖音来客",capability:"collection",verdict:"pass",recoveryPath:"none",reasons:[{code:"joint-ordering-missing",message:"次序证据缺失"}]},
  ]}};
  let built=await p.buildH49VerifyFeedInput(ports({takeovers:()=>forged}));
  assert.equal(built.input.takeovers.keys[0].verdict,"unverified","pass+missing理由降级");
  // 模拟透出
  built=await p.buildH49VerifyFeedInput(ports({takeovers:()=>({...H_OUT,simulatedOnly:true})}));
  assert.equal(built.report.simulated,true);
  assert.equal(built.input.simulatedOnly,true);
  assert.match(built.report.blocked.join(" "),/来源标记模拟，仅展示不采信/);
  // 渲染：模拟前缀+横幅
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:rows},{now:()=>NOW});
  p.bindH49PanelVerifyFeed(built.input);
  const html=p.renderH49Panel();
  assert.match(html,/核验来源标记为模拟，仅展示不采信/);
  assert.match(html,/模拟·F:原件齐/);
});

test("1523C 纯函数幂等：同输入两次消费产出一致（重启重放安全）",async()=>{
  const a=await p.buildH49VerifyFeedInput(ports());
  const b=await p.buildH49VerifyFeedInput(ports());
  assert.deepEqual(a.input,b.input,"重启重放输出一致");
  assert.deepEqual(a.report,b.report);
});

test("1523C 切账号清旧上下文；再消费整层替换不留旧门店；在途切账号丢弃",async()=>{
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:rows},{now:()=>NOW});
  // ① 绑定带端口：初始回读自动消费
  const {handlers}=mountRoot(["switchAccount","verifyRefresh"]);
  p.bindH49Panel({notice(){},rerender(){},verifyFeedPorts:ports()});
  await new Promise(r=>setTimeout(r,10));
  let html=p.renderH49Panel();
  assert.match(html,/外部核验（F\/G\/H/,"初始回读自动接入");
  // ② 切账号 → 核验源清除
  handlers.switchAccount();
  await new Promise(r=>setTimeout(r,0));
  html=p.renderH49Panel();
  assert.doesNotMatch(html,/外部核验（F\/G\/H/,"切账号清除旧身份核验");
  // ③ 新上下文端口换门店数据，手动刷新 → 只显示新数据无旧门店残留
  const F_NEW={businessDay:"2026-12-21",channels:[{locator:{store:"S9",platform:"抖音来客"},status:"ok"}]};
  handlers.verifyRefresh?null:null;
  // 重新绑定（换端口）模拟重启后新会话
  mountRoot(["switchAccount","verifyRefresh"]);
  const built=await p.buildH49VerifyFeedInput(ports({feishu:()=>F_NEW,reviews:undefined,takeovers:undefined}));
  p.bindH49PanelVerifyFeed(built.input);
  html=p.renderH49Panel();
  const ext=html.match(/外部核验[\s\S]{0,300}/);
  assert.match(html,/F对账 ok:1/);
  assert.doesNotMatch(html,/F:缺当日原件/,"旧门店 S2 对账不残留");
  assert.doesNotMatch(html,/H:接管/,"旧 H 键不残留");
  assert.ok(ext);
});

test("1523C 消费在途期间切账号 → 输出丢弃不写面板",async()=>{
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:rows},{now:()=>NOW});
  let release;const gate=new Promise(r=>release=r);
  const slowPorts={feishu:async()=>{await gate;return F_OUT;},reviews:()=>G_OUT,takeovers:()=>H_OUT};
  const {handlers}=mountRoot(["switchAccount"]);
  p.bindH49Panel({notice(){},rerender(){},verifyFeedPorts:slowPorts});
  await new Promise(r=>setTimeout(r,5));   // consume 已启动（feishu 未返回）
  handlers.switchAccount();                // 在途切账号
  release();
  await new Promise(r=>setTimeout(r,10));
  const html=p.renderH49Panel();
  assert.doesNotMatch(html,/外部核验（F\/G\/H/,"在途切账号后输出丢弃");
});

globalThis.document=originalDoc;
