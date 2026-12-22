import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {registerTsRuntime} from "./prism-f07-ts-runtime.mjs";

registerTsRuntime();
const writeoffModule=await import("../src/prism-review-writeoff.ts");
const recordsModule=await import("../src/prism-business-records.ts");
const terminalModule=await import("../src/prism-review-terminal-adapter.ts");
const cloudRoutesModule=await import("../src/prism-cloud-routes.ts");
const {selectDraftTemplate,draftReviewReply,writeoffBusinessObject}=writeoffModule;
const {reviewAction}=recordsModule;
const {adaptTerminalStates}=terminalModule;
const {advisorRoutes}=cloudRoutesModule;

test("F07 时间线回归：F03 调度器既有 21:20/21:30/21:50/22:50/23:00/次日09:30 不被改动",()=>{
  const rust=readFileSync(new URL("../src-tauri/src/session_manager/ops_schedule.rs",import.meta.url),"utf8");
  for(const needle of [
    "570 => BatchKind::DailyReconcile",
    "1280 => BatchKind::EvaluationPrep",
    "1290 => BatchKind::EvaluationDraft",
    "1310 => BatchKind::EvaluationReconcile",
    "1370 => BatchKind::EveningPrep",
    "1380 => BatchKind::EveningReport",
    "21:30 前已获取且仍待回复",
    "只拟内部回复草稿，绝不发送给顾客",
    "模板未加载或结果不明先核实",
  ]) assert.ok(rust.includes(needle),needle);
  assert.equal((rust.match(/SPECIAL_SLOT_MINUTES: \[u32; 6\] = \[570, 1280, 1290, 1310, 1370, 1380\]/)??[]).length,1);
});

test("F07 平台模板优先且严格按平台隔离：抖音来客与美团/点评侧模板互不套用",()=>{
  const dy={id:"dy-template",source:"platform",body:"抖音平台模板",platform:"抖音来客"};
  const mt={id:"mt-template",source:"platform",body:"美团点评模板",platform:"美团经营宝"};
  const fallback={id:"fallback",source:"fallback",body:"兜底",platform:"美团经营宝"};
  assert.equal(selectDraftTemplate([mt,dy],"抖音来客")?.id,"dy-template");
  assert.equal(selectDraftTemplate([dy,mt],"美团经营宝")?.id,"mt-template");
  assert.equal(selectDraftTemplate([dy],"美团经营宝"),null,"抖音模板不得套到美团/点评侧");
  assert.equal(selectDraftTemplate([fallback],"美团经营宝")?.source,"fallback","同平台无平台模板才用兜底");
  const drafted=draftReviewReply({reviewId:"rv-mt",platform:"美团经营宝",templates:[dy,mt]});
  assert.equal(drafted.branch,"draft");
  assert.equal(drafted.templateId,"mt-template");
  assert.equal(drafted.submit,false);
});

test("F07 好评负面识别：五星/高分含等问题仍提示复核，普通好评不误报",()=>{
  const base={kind:"评价",store:"苏杭汇",platform:"美团经营宝",day:"2026-12-20",captured:"2026-12-20T20:00:00+08:00",proof:"p",id:"rv",reply:"未回复",template:"有模板",templateId:"T1"};
  const negative={...base,stars:5,issue:"环境好但等位太久"};
  const positive={...base,stars:5,issue:"菜品新鲜"};
  const low={...base,stars:2,issue:"服务差"};
  assert.match(reviewAction(negative).warning,/好评含疑似问题/);
  assert.equal(reviewAction(positive).warning,"");
  assert.match(reviewAction(low).warning,/低分或投诉/);
});


test("F07 十路与报表分列回归：PARTYKING 两分店只查抖音来客，不合计、不分摊、不复制",()=>{
  assert.deepEqual(advisorRoutes,[
    ["苏杭汇","抖音来客"],["苏杭汇","美团经营宝"],
    ["江南公社","抖音来客"],["江南公社","美团经营宝"],
    ["海屿季","抖音来客"],["海屿季","美团经营宝"],
    ["芝小官","抖音来客"],["芝小官","美团经营宝"],
    ["PARTYKING星悦里","抖音来客"],["PARTYKING钜潮荟","抖音来客"],
  ]);
  assert.equal(advisorRoutes.length,10);
  assert.equal(advisorRoutes.filter(([store,platform])=>platform==="美团经营宝"&&store.startsWith("PARTYKING")).length,0);
  const report=readFileSync(new URL("../src-tauri/src/session_manager/business_report.rs",import.meta.url),"utf8");
  for(const needle of [
    "其后十个入口各一行",
    "PARTYKING星悦里、S6 PARTYKING钜潮荟分别只查抖音来客",
    "不合计、不分摊、不复制",
    "(\"PARTYKING星悦里\", \"抖音来客\"), (\"PARTYKING钜潮荟\", \"抖音来客\")",
  ]) assert.ok(report.includes(needle),needle);
});

test("F07 三条未决不重发：未知/超时只回查，核销对象与拟稿均拒绝未知提交",()=>{
  const row=(n)=>({
    key:`苏杭汇|美团经营宝|rv-${n}|v1`,storeId:"苏杭汇",platform:"美团经营宝",reviewId:`rv-${n}`,
    replyVersion:"v1",batchDay:"2026-12-20",category:"unknown",stage:"status_unknown",stageLabel:"状态未明",
    nextStep:"只回查，禁止重发",sendAllowed:false,submitCheck:"missing",crossDay:false,batchBinding:"bound",
    batchPass:false,overdue:true,pendingReview:true,pendingReasons:[],sentAtMs:undefined,displayedAtMs:undefined,
  });
  const out=adaptTerminalStates({verify:{rows:[row(1),row(2),row(3)]},now:Date.parse("2026-12-20T22:00:00+08:00")});
  assert.equal(out.entries.length,3);
  assert.equal(out.resendAllowed,false);
  for(const entry of out.entries){
    assert.equal(entry.resendAllowed,false);
    assert.notEqual(entry.action,"skip_terminal");
  }
  for(const n of [1,2,3]){
    assert.equal(writeoffBusinessObject({kind:"unresolved_review",objectId:`rv-${n}`,submitState:"unknown"}).branch,"unknown_submit");
    assert.equal(draftReviewReply({reviewId:`rv-${n}`,platform:"美团经营宝",templates:[],submitState:"unknown"}).branch,"unknown_submit");
  }
});
