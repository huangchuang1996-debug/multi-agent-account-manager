import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// 1341C 虚构样例：面板到 F/G/H 核验输出的单一只读绑定层。
// F=飞书同日同店对账、G=评价回执六段、H=主备接管/回切证据；
// 核验只标注不升级本地列；模拟来源整层不采信；覆盖飞书未确认、
// 评价状态未明、模拟接管、缺日期。全部本地虚构 DOM mock，无外发。
const result=await build({stdin:{contents:'export * from "./src/prism-h49-panel";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=Date.parse("2026-12-22T10:00:00+08:00");
const AT=NOW-60000;
const base={capability:"collection",executorSeat:"02",modelCalls:0,at:AT,lastEffectiveBusinessDay:"2026-12-21",source:"ops_report.status_json"};
const rec=(t,s,pf,over={})=>({taskId:t,storeId:s,platform:pf,...base,receiptId:"r-"+t,evidenceRef:"ev-"+t,...over});
const ok=(t,s,pf,over={})=>rec(t,s,pf,{result:"executed",platformConfirmed:true,platformConfirmedAt:AT+1000,...over});
const rows=[ // S1全绿 / S2暂缓未证实 / S3受理未执行+缺业务日 / S4交接中
  ok("T-1341-A","S1","抖音来客"),
  rec("T-1341-B","S2","美团经营宝",{result:"held",deferred:true,deferReason:"BROWSER_MEMORY_HELD 内存不足",platformConfirmed:false,unconfirmedReports:2}),
  rec("T-1341-C","S3","抖音来客",{result:"accepted",platformConfirmed:false,lastEffectiveBusinessDay:""}),
  rec("T-1341-D","S4","抖音来客",{result:"executed",handoverStage:"pending"}),
];
// F：S1原件齐 / S2缺当日原件 / S3日期不符；G：S4状态未明、S1已展示；H：S1通过、S4未证实、S2驳回
const FEED={
  feishu:{day:"2026-12-21",channels:[
    {locator:{store:"S1",platform:"抖音来客",accountAlias:"甲",businessDay:"2026-12-21",reportType:"日报",metricVersion:"v1"},status:"ok"},
    {locator:{store:"S2",platform:"美团经营宝",accountAlias:"甲",businessDay:"2026-12-21",reportType:"日报",metricVersion:"v1"},status:"missing"},
    {locator:{store:"S3",platform:"抖音来客",accountAlias:"甲",businessDay:"2026-12-21",reportType:"日报",metricVersion:"v1"},status:"date-mismatch",recordCount:1},
  ]},
  reviews:{entries:[
    {storeId:"S4",platform:"抖音来客",reviewId:"rv4",replyVersion:"v1",stage:"status_unknown",stageLabel:"状态未明",nextStep:"只复核不重发"},
    {storeId:"S1",platform:"抖音来客",reviewId:"rv1",replyVersion:"v1",stage:"displayed",stageLabel:"平台已展示"},
  ]},
  takeovers:{verdict:"unverified",keys:[
    {key:"S1|抖音来客|collection",verdict:"pass",recoveryPath:"reclaim"},
    {key:"S4|抖音来客|collection",verdict:"unverified",recoveryPath:"handover",reasons:[{code:"standby-stop-missing",message:"备用端停止未证实"}]},
    {key:"S2|美团经营宝|collection",verdict:"rejected",recoveryPath:"none",reasons:[{code:"single-execution-fail"}]},
  ]},
};
const slice=(html,name)=>html.slice(html.indexOf(name),html.indexOf(name)+2000);
const originalDoc=globalThis.document;
function mountCtx(){
  let n=0;const root={isConnected:true,querySelector:()=>null,querySelectorAll:()=>[]};
  globalThis.document={querySelector:s=>s==="[data-h49-team-panel]"?root:null};
  return {ctx:{notice(){},rerender(){n++;}},n:()=>n,root};
}

test("1341C F/G/H 只读绑定：飞书未确认/评价未明/接管核验逐行标注",()=>{
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:rows},{now:()=>NOW});
  p.bindH49PanelVerifyFeed(FEED);
  const html=p.renderH49Panel();
  assert.match(html,/外部核验（F\/G\/H 只读，不升级本地列）/);
  assert.match(html,/F对账 ok:1 missing:1 date-mismatch:1/,"F汇总");
  assert.match(html,/G评价 status_unknown:1 displayed:1/,"G汇总");
  assert.match(html,/H接管 pass:1 unverified:1 rejected:1/,"H汇总");
  assert.match(slice(html,"S1 · 抖音来客"),/F:原件齐[\s\S]*G:平台已展示[\s\S]*H:接管核验通过（主端回切）/,"S1 三路核验标注");
  assert.match(slice(html,"S2 · 美团经营宝"),/F:缺当日原件[\s\S]*H:接管核验驳回/,"S2 飞书缺原件+接管驳回");
  assert.match(slice(html,"S3 · 抖音来客"),/F:日期不符[\s\S]*缺业务日/,"S3 日期不符+缺业务日");
  assert.match(slice(html,"S4 · 抖音来客"),/G:状态未明[\s\S]*H:接管未证实（交接恢复）/,"S4 评价未明+接管未证实");
});

test("1341C 核验不升级本地列；模拟来源整层不采信",()=>{
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:rows},{now:()=>NOW});
  // 核验声称全过，但本地未证实不变绿
  p.bindH49PanelVerifyFeed({takeovers:{verdict:"pass",keys:rows.map(r=>({key:`${r.storeId}|${r.platform}|collection`,verdict:"pass",recoveryPath:"none"}))}});
  let html=p.renderH49Panel();
  assert.match(html,/已核实 1 · 未证实 3/,"核验通过不抹平本地未证实");
  assert.match(slice(html,"S2 · 美团经营宝"),/未证实 2[\s\S]*H:接管核验通过/,"本地未证实列不变");
  // 模拟来源：标注带「模拟·」前缀+横幅，不采信
  p.bindH49PanelVerifyFeed({simulated:true,...FEED});
  html=p.renderH49Panel();
  assert.match(html,/核验来源标记为模拟，仅展示不采信/);
  assert.match(html,/模拟·F:原件齐/,"模拟标注加前缀");
  assert.match(html,/已核实 1 · 未证实 3/,"模拟核验仍不改已核实");
});

test("1341C 绑定触发刷新、切账号清核验源、无核验源不渲染标注",async()=>{
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:rows},{now:()=>NOW});
  let html=p.renderH49Panel();
  assert.match(html,/<td>—<\/td>\s*<\/tr><\/tbody>/,"无核验源时外部核验列为—");
  const {ctx,n}=mountCtx();
  p.bindH49Panel(ctx);
  const base0=n();
  p.bindH49PanelVerifyFeed(FEED);
  await new Promise(r=>setTimeout(r,0));
  assert.ok(n()>base0,"核验绑定触发面板刷新");
  // 切账号清核验源
  const handlers={};const btns=[{dataset:{h49Action:"switchAccount"},addEventListener:(e,f)=>{handlers.switchAccount=f;}}];
  const root2={isConnected:true,querySelector:()=>null,querySelectorAll:q=>q==="[data-h49-action]"?btns:[]};
  globalThis.document={querySelector:s=>s==="[data-h49-team-panel]"?root2:null};
  p.bindH49Panel({notice(){},rerender(){}});
  handlers.switchAccount();
  await new Promise(r=>setTimeout(r,0));
  html=p.renderH49Panel();
  assert.doesNotMatch(html,/外部核验（F\/G\/H/,"切账号后核验源清除");
  assert.match(html,/已核实 1 · 未证实 3/,"本地列不受影响");
});

globalThis.document=originalDoc;
