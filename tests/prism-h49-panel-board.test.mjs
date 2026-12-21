import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// 1332C 虚构样例：prism-h49-panel 正式展示板——设备/采集/飞书核验/接管/恢复/
// 模拟/未证实七维独立，模拟回执不把未验标完成；刷新、撤权、切账号、错误恢复。
// 全部本地虚构 DOM mock，不动采集/正式批次/飞书模块，无外发。
const result=await build({stdin:{contents:'export * from "./src/prism-h49-panel";export * from "./src/prism-h49-team";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

const NOW=Date.parse("2026-12-22T10:00:00+08:00");
const AT=NOW-60000;
const base={capability:"collection",executorSeat:"02",modelCalls:0,at:AT,lastEffectiveBusinessDay:"2026-12-21",source:"ops_report.status_json"};
const rec=(taskId,storeId,platform,over={})=>({taskId,storeId,platform,...base,receiptId:"r-"+taskId,evidenceRef:"ev-"+taskId,...over});
const ok=(t,s,pf,over={})=>rec(t,s,pf,{result:"executed",platformConfirmed:true,platformConfirmedAt:AT+1000,...over});
const four=[ // 4 渠道：1已核实 / 暂缓未证实2 / 已受理未执行未确认 / 交接中
  ok("T-1332-A","S1","抖音来客"),
  rec("T-1332-B","S2","美团经营宝",{result:"held",deferred:true,deferReason:"BROWSER_MEMORY_HELD 内存不足",platformConfirmed:false,unconfirmedReports:2}),
  rec("T-1332-C","S3","抖音来客",{result:"accepted",platformConfirmed:false}),
  rec("T-1332-D","S4","抖音来客",{result:"executed",handoverStage:"pending"}),
];
const originalDoc=globalThis.document;
function mount(){
  const handlers={},notices={list:[]};let rerenders=0;
  const btns=["bindSeats","routeOld","routeNew","quotaCritical","failoverM06","failoverRules","resume","boardRefresh","boardSim","revokeAuth","switchAccount","recoverError"]
    .map(name=>({dataset:{h49Action:name},addEventListener:(ev,fn)=>{handlers[name]=fn;}}));
  const root={isConnected:true,querySelector:()=>null,querySelectorAll:q=>q==="[data-h49-action]"?btns:[]};
  globalThis.document={querySelector:sel=>sel==="[data-h49-team-panel]"?root:null};
  const ctx={notice:m=>notices.list.push(m),rerender(){rerenders++;}};
  const click=async name=>{assert.ok(handlers[name],`未绑 ${name}`);handlers[name]();await new Promise(r=>setTimeout(r,0));};
  return {root,ctx,click,notices,rerenders:()=>rerenders};
}

test("1332C 七维独立分列：健康/采集/飞书核验/接管/恢复/模拟/未证实",()=>{
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:four},{now:()=>NOW});
  const html=p.renderH49Panel();
  assert.match(html,/正式展示状态 · 七维独立/);
  assert.match(html,/渠道 4 · 已核实 1 · 未证实 3 · 交接中 1 · 等待恢复 1 · 仅模拟 0/,"七维汇总");
  const cells=(name)=>{const i=html.indexOf(name);assert.ok(i>0,`缺行 ${name}`);return html.slice(i,i+1600);};
  assert.match(cells("S1 · 抖音来客"),/已采集<\/td><td>已核验[\s\S]*已证实/,"S1 全绿");
  assert.match(cells("S2 · 美团经营宝"),/内存不足暂缓[\s\S]*未证实 2[\s\S]*等资源恢复后补采/,"S2 暂缓+未证实2+等待恢复");
  assert.match(cells("S3 · 抖音来客"),/待查<\/td><td>已受理未执行<\/td><td>未确认[\s\S]*催执行或改派/,"S3 受理未执行");
  assert.match(cells("S4 · 抖音来客"),/交接中[\s\S]*等回切证据/,"S4 交接中");
  assert.match(html,/未确认回传|等待恢复/, "缺项可定位");
});

test("1332C 模拟回执不把未验标完成：仅模拟列独立，刷新与过期清除",async()=>{
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:four},{now:()=>NOW});
  const {click,rerenders,ctx}=mount();
  p.bindH49Panel(ctx);
  await click("boardSim");
  let html=p.renderH49Panel();
  assert.match(html,/已核实 0 · 未证实 3 · 交接中 1 · 等待恢复 1 · 仅模拟 1/,"模拟回执后已核实降为0、模拟列独立");
  assert.match(html.slice(html.indexOf("S1 · 抖音来客"),html.indexOf("S1 · 抖音来客")+1600),/仅模拟[\s\S]*已证实/,"S1 模拟只标列，不改未证实维");
  assert.match(html,/接真实取数验证/,"下一步指真实取数");
  const n=rerenders();
  p.ingestH49StoreMachineReport({records:four.slice(1)},{now:()=>NOW});
  await new Promise(r=>setTimeout(r,0));
  assert.ok(rerenders()>n,"收件自动刷新已绑定面板");
  html=p.renderH49Panel();
  assert.match(html,/渠道 3 .*仅模拟 0/,"更新后 S1 过期模拟标记清除");
});

test("1332C 撤权：绑定→派单→撤权，接管列标授权已撤",async()=>{
  p.resetH49Panel();
  const {click}=mount();
  p.bindH49Panel({notice(){},rerender(){}});
  await click("bindSeats");
  await click("routeNew");
  const task=p.h49PanelState().snapshot.tasks.find(t=>t.taskId==="T-H49-PANEL-NEW");
  assert.equal(task.authorizationId,"auth-07-fiction");
  p.ingestH49StoreMachineReport({records:[ok("T-H49-PANEL-NEW","S9","抖音来客")]},{now:()=>NOW});
  assert.match(p.renderH49Panel(),/已接管|S9 · 抖音来客/);
  await click("revokeAuth");
  const html=p.renderH49Panel();
  assert.match(html,/授权已撤/,"撤权后接管列标授权已撤");
  assert.match(html,/换授权或改派/,"下一步给撤权处置");
  assert.equal(p.h49PanelState().snapshot.seats.find(s=>s.seat==="07").authorizations[0].status,"revoked");
});

test("1332C 切账号清除账号范围标记；错误恢复清收件异常",async()=>{
  p.resetH49Panel();
  p.ingestH49StoreMachineReport({records:four},{now:()=>NOW});
  const {click,notices}=mount();
  p.bindH49Panel({notice:m=>notices.list.push(m),rerender(){}});
  await click("boardSim");
  assert.match(p.renderH49Panel(),/仅模拟 1/);
  await click("switchAccount");
  let html=p.renderH49Panel();
  assert.match(html,/仅模拟 0/,"切账号清模拟标记");
  assert.ok(notices.list.some(m=>m.includes("切账号到 fiction-acct-2")));
  // 错误恢复：全拒收产生收件异常，恢复后清除
  p.ingestH49StoreMachineReport({records:[{bad:true}]},{now:()=>NOW});
  html=p.renderH49Panel();
  assert.match(html,/收件异常：本次报告全部记录被转换拒绝/,"拒收报异常");
  await click("recoverError");
  html=p.renderH49Panel();
  assert.doesNotMatch(html,/收件异常/,"恢复后清除错误标记");
  // 新有效数据也会自动清错
  p.ingestH49StoreMachineReport({records:[{bad:true}]},{now:()=>NOW});
  assert.match(p.renderH49Panel(),/收件异常/);
  p.ingestH49StoreMachineReport({records:[ok("T-1332-E","S5","抖音来客")]},{now:()=>NOW});
  assert.doesNotMatch(p.renderH49Panel(),/收件异常/,"新有效数据自动清错");
});

globalThis.document=originalDoc;
