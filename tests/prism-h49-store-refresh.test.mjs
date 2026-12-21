import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// 1046C 虚构样例：经营中心逐渠道暂缓/最近成功/未确认回传/等待恢复真实状态，
// 旧数据不冒充当日、无数据不画零值、缺口按来源展开并定位工单、收件到刷新链路。
// 同一虚构任务 T-1046-STORE 验证刷新与跨日；全部本地虚构，无外发。
async function load(entry){
  const result=await build({stdin:{contents:`export * from "${entry}";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
  return import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
}
const team=await load("./src/prism-h49-team");
const panel=await load("./src/prism-h49-panel");

const DAY1=Date.parse("2026-12-20T10:00:00+08:00");
const DAY2=Date.parse("2026-12-21T10:00:00+08:00");
const TASK="T-1046-STORE";
const base={taskId:TASK,storeId:"S1",platform:"抖音来客",capability:"collection",executorSeat:"02",modelCalls:0,source:"ops_report.status_json"};
const okRecord=(over={})=>({...base,result:"executed",evidenceRef:"ev-1046",receiptId:"r-1046-"+Math.random().toString(36).slice(2),at:DAY1-60000,platformConfirmed:true,platformConfirmedAt:DAY1-55000,lastEffectiveBusinessDay:"2026-12-19",...over});

test("1046C 内存不足逐渠道暂缓：deferred+memory 原因进暂缓阶段、等待恢复与内存不足标记",()=>{
  const status=team.buildH49StoreMachineStatus({records:[
    okRecord({receiptId:"r-1046-a"}),
    {...base,taskId:TASK+"-B",storeId:"S2",platform:"美团经营宝",result:"held",evidenceRef:"ev-1046-b",receiptId:"r-1046-b",at:DAY1-60000,
      deferred:true,deferReason:"BROWSER_MEMORY_HELD 内存不足",platformConfirmed:false,lastEffectiveBusinessDay:"2026-12-19",unconfirmedReports:2},
  ]},{now:()=>DAY1});
  const rows=Object.fromEntries(status.rows.map(r=>[r.storeId+"|"+r.platform,r]));
  const held=rows["S2|美团经营宝"];
  assert.equal(held.phase,"deferred","内存不足必须逐渠道暂缓而非待查/健康");
  assert.equal(held.phaseLabel,"暂缓");
  assert.ok(held.issues.includes("memory-insufficient"),"内存不足要有专属标记");
  assert.ok(held.issues.includes("waiting-recovery"),"暂缓默认等待恢复");
  assert.equal(held.waitingRecovery,true);
  assert.equal(held.deferred.memoryHeld,true);
  assert.equal(held.healthy,false,"暂缓不得显示健康");
  assert.equal(rows["S1|抖音来客"].phase,"02","正常渠道不受影响");
  assert.equal(status.summary.deferred,1);
  assert.equal(status.summary.waitingRecovery,1);
  const html=team.renderH49StoreMachineStatus(status);
  assert.match(html,/暂缓 · 不健康（内存不足）/);
  assert.match(html,/memory-insufficient/);
  assert.match(html,/等待恢复 1/);
});

test("1046C 最近成功时间按组推导：暂缓行仍显示上一成功时刻，缺数据不补零",()=>{
  const successAt=DAY1-7200000;
  const status=team.buildH49StoreMachineStatus({records:[
    okRecord({receiptId:"r-1046-old",at:successAt,platformConfirmedAt:successAt+1000}),
    {...base,taskId:TASK+"-C",result:"held",evidenceRef:"ev-1046-c",receiptId:"r-1046-c",at:DAY1-60000,
      deferred:true,deferReason:"memory-held",platformConfirmed:false},
  ]},{now:()=>DAY1});
  const row=status.rows.find(r=>r.storeId==="S1"&&r.platform=="抖音来客");
  assert.equal(row.lastSuccessAt,successAt,"组内最近成功取最新已确认执行时刻");
  const html=team.renderH49StoreMachineStatus(status);
  assert.match(html,/12-20 0[0-9]:/,"最近成功列显示北京时间时刻");
  const noData=team.buildH49StoreMachineStatus({records:[
    {...base,taskId:TASK+"-D",storeId:"S3",platform:"抖音来客",result:"accepted",evidenceRef:"ev-1046-d",receiptId:"r-1046-d",at:DAY1-1000,platformConfirmed:false},
  ]},{now:()=>DAY1});
  const empty=noData.rows.find(r=>r.storeId==="S3");
  assert.equal(empty.lastSuccessAt,undefined,"无成功记录保持未知");
  assert.equal(empty.unconfirmedReports,undefined,"未确认回传缺字段不补零");
  const html2=team.renderH49StoreMachineStatus(noData);
  assert.ok((html2.match(/<td>—<\/td>/g)||[]).length>=3,"最近成功/未确认回传/恢复无数据列显示—而非0");
  assert.doesNotMatch(html2,/<td>0<\/td><td>—<\/td><td>—<\/td>/,"未确认回传不得把缺字段画成0");
});

test("1046C 旧数据不冒充当日：早于应到业务日的最后有效业务日标注非当期",()=>{
  const status=team.buildH49StoreMachineStatus({records:[
    okRecord({receiptId:"r-1046-e",lastEffectiveBusinessDay:"2026-12-17"}),
    okRecord({receiptId:"r-1046-f",taskId:TASK+"-F",storeId:"S2",platform:"美团经营宝",lastEffectiveBusinessDay:"2026-12-19"}),
  ]},{now:()=>DAY1});
  const rows=Object.fromEntries(status.rows.map(r=>[r.storeId+"|"+r.platform,r]));
  assert.equal(rows["S1|抖音来客"].lastEffectiveDayState,"stale","12-17早于应到12-19属旧数据");
  assert.ok(rows["S1|抖音来客"].issues.includes("business-day-stale"));
  assert.equal(rows["S2|美团经营宝"].lastEffectiveDayState,"current","应到业务日不算旧");
  const html=team.renderH49StoreMachineStatus(status);
  assert.match(html,/2026-12-17（旧数据·非当期）/,"旧业务日必须标注非当期");
  assert.doesNotMatch(html,/2026-12-19（旧数据/,"当期业务日不得误标");
});

test("1046C 缺口按来源展开并定位工单：非法记录带来源与任务号进按来源分组",()=>{
  const status=team.buildH49StoreMachineStatus({records:[
    okRecord({receiptId:"r-1046-g"}),
    {taskId:TASK+"-BAD",storeId:"S9",platform:"抖音来客",capability:"collection",source:"ops_report.takeovers",evidenceRef:""},
    {storeId:"S8",platform:"抖音来客",capability:"collection",sourceKind:"probe_report"},
  ]},{now:()=>DAY1});
  const sources=status.gaps.map(g=>g.source);
  assert.ok(sources.includes("ops_report.takeovers"),"缺原件缺口要带来源");
  assert.ok(sources.includes("probe_report"),"sourceKind也可作来源");
  const bad=status.gaps.find(g=>g.taskId===TASK+"-BAD");
  assert.equal(bad.code,"missing-evidence");
  const html=team.renderH49StoreMachineStatus(status);
  assert.match(html,/转换缺口 \d+ 项 · 按来源/);
  assert.match(html,/ops_report\.takeovers/);
  assert.match(html,new RegExp(TASK.replaceAll("-","\\-")+"-BAD"),"缺口要能定位到工单");
});

test("1046C 收件到刷新链路：同一虚构任务二次收件刷新状态，跨日重建不串单",async()=>{
  panel.resetH49Panel();
  const v1={schema:"h49-store-machine-v1",generatedAt:DAY1,records:[
    okRecord({receiptId:"r-1046-h",at:DAY1-60000,lastEffectiveBusinessDay:"2026-12-19"}),
  ]};
  const first=panel.ingestH49StoreMachineReport(v1,{now:()=>DAY1});
  assert.equal(first.status,"accepted");
  assert.equal(first.generatedAt,DAY1);
  let state=panel.h49PanelState();
  assert.equal(state.storeMachine.rows[0].phase,"02");
  assert.equal(state.storeMachine.rows[0].taskId,TASK);
  // 刷新：同一任务第二批收件把渠道打入内存暂缓
  const v2={schema:"h49-store-machine-v1",generatedAt:DAY1+60000,records:[
    okRecord({receiptId:"r-1046-h",at:DAY1-60000,lastEffectiveBusinessDay:"2026-12-19"}),
    {...base,taskId:TASK+"-I",platform:"美团经营宝",result:"held",evidenceRef:"ev-1046-i",receiptId:"r-1046-i",at:DAY1+30000,
      deferred:true,deferReason:"BROWSER_MEMORY_HELD",platformConfirmed:false,lastEffectiveBusinessDay:"2026-12-19",unconfirmedReports:1},
  ]};
  panel.ingestH49StoreMachineReport(v2,{now:()=>DAY1});
  state=panel.h49PanelState();
  const held=state.storeMachine.rows.find(r=>r.taskId===TASK+"-I");
  assert.equal(held.phase,"deferred","收件刷新后新记录进入暂缓");
  assert.equal(held.unconfirmedReports,1);
  const html1=panel.renderH49Panel();
  assert.match(html1,/暂缓/);
  assert.match(html1,/T-1046-STORE-I/,"工单列可定位任务号");
  // 跨日：第二天同一任务重建，昨日证据转陈旧/旧数据，不冒充当日
  const day2=team.buildH49StoreMachineStatus(v2.records,{now:()=>DAY2,staleAfterMs:3600000});
  const day2row=day2.rows.find(r=>r.taskId===TASK);
  assert.equal(day2row.phase,"stale","跨日后昨日证据转失联陈旧");
  assert.equal(day2row.lastEffectiveDayState,"stale","跨日后业务日标旧数据");
  const html2=team.renderH49StoreMachineStatus(day2);
  assert.match(html2,/2026-12-19（旧数据·非当期）/);
});
