import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// 1429C 虚构样例：运营面板云电脑环境逐平台原因与下一步。
// 江南公社旧事故只显示历史错店待核，不说当前错店或封号；
// 真实错店/重复环境/未登录/协议·报表权限/需扫码/身份已核清楚分开；
// 只有本环境官方页证实才提示扫码；单平台核实不写死两路未核；
// 冻结与授权判定不变，无点击解冻入口。全部本地虚构，无外发。
const bundle=await build({stdin:{contents:'export * from "./src/prism-cloud-routes";export * from "./src/prism-cloud-guard";export * from "./src/prism-business-data";export * from "./src/prism-business";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
globalThis.window={innerWidth:1280,innerHeight:800,addEventListener(){}};
const NOW=Date.parse("2026-12-22T10:00:00+08:00");
const env=(store,over={})=>({alias:"env-"+store,persistentId:"persist-"+store,brand:store,currentMerchant:store,verifiedAt:NOW-60000,
  platformStates:{"抖音来客":"authenticated","美团经营宝":"authenticated"},...over});
const row=(rows,store,platform)=>rows.find(r=>r.store===store&&r.platform===platform);

test("江南公社无持久环境：旧事故只显示历史错店待核，不判当前错店或封号",()=>{
  const rows=p.advisorCloudRouteRows([],NOW);
  for(const platform of ["抖音来客","美团经营宝"]){
    const r=row(rows,"江南公社",platform);
    assert.equal(r.label,"历史错店待核");
    assert.equal(r.kind,"history-incident");
    assert.match(r.reason,/旧事故记录|无持久环境记录/);
    assert.match(r.reason,/不判当前错店或封号/,"不得宣称当前错店");
    assert.equal(r.decision.status,"identity_conflict","冻结判定不变");
    assert.match(r.nextStep,/登记本环境官方页核验/);
  }
  const notice=p.advisorFrozenNotice([],NOW);
  assert.match(notice,/江南公社历史错店待核/);
  assert.match(notice,/未证实当前错店或封号/);
  assert.doesNotMatch(notice,/当前商户与目标店不符/);
  // 冻结行为不变
  const {frozen}=p.partitionFrozenAdvisorRows([{store:"江南公社",platform:"抖音来客",people:1}],[],NOW);
  assert.equal(frozen.length,1);
});

test("真实错店/重复环境/未登录/权限/需扫码/身份已核逐平台分开",()=>{
  const rows=p.advisorCloudRouteRows([
    env("江南公社",{currentMerchant:"苏杭汇(昆山首创奥特莱斯店)"}),                                  // 真实错店
    env("海屿季",{platformStates:{"抖音来客":"logged_out","美团经营宝":"authenticated"}}),            // 单路未登录
    env("芝小官",{platformStates:{"抖音来客":"scan_required","美团经营宝":"permission_denied"}}),      // 需扫码+权限
    env("苏杭汇"),                                                                                  // 身份已核
    env("PARTYKING星悦里",{platformStates:{"抖音来客":"unknown"}}),                                   // 平台未核验
  ],NOW);
  assert.equal(row(rows,"江南公社","抖音来客").label,"真实错店冻结");
  assert.match(row(rows,"江南公社","抖音来客").reason,/已登记环境当前商户/);
  assert.match(row(rows,"江南公社","抖音来客").nextStep,/无点击解冻入口/);
  assert.equal(row(rows,"海屿季","抖音来客").label,"未登录");
  assert.equal(row(rows,"海屿季","美团经营宝").label,"身份已核","单平台核实不写死两路未核");
  assert.equal(row(rows,"芝小官","抖音来客").label,"需扫码");
  assert.match(row(rows,"芝小官","抖音来客").reason,/官方页已证实该平台需扫码/);
  assert.equal(row(rows,"芝小官","美团经营宝").label,"协议/报表权限");
  assert.match(row(rows,"芝小官","美团经营宝").nextStep,/开通协议\/报表权限/);
  assert.equal(row(rows,"苏杭汇","抖音来客").label,"身份已核");
  assert.equal(row(rows,"PARTYKING星悦里","抖音来客").label,"平台未核验");
  const counts=p.advisorCloudStateCounts(rows);
  assert.equal(counts.wrongStore,2);
  assert.equal(counts.scanRequired,1);
  assert.equal(counts.permission,1);
  assert.equal(counts.loggedOut,1);
  assert.equal(counts.ready,3);
  assert.equal(counts.platformUnverified,1);
});

test("需扫码只在已核验环境的官方页证实时显示；重复环境单列",()=>{
  // 环境未核验但平台状态声称需扫码 → 落「环境未核验」而非「需扫码」
  const unverified=p.advisorCloudRouteRows([
    env("芝小官",{alias:"",platformStates:{"抖音来客":"scan_required","美团经营宝":"unknown"}}),
  ],NOW);
  assert.equal(row(unverified,"芝小官","抖音来客").label,"环境未核验","未核验环境不显示扫码");
  // 同一持久标识多别名 → 重复环境
  const dup=p.advisorCloudRouteRows([
    env("苏杭汇"),env("海屿季",{alias:"env-haiyu-2",persistentId:"persist-苏杭汇"}),
  ],NOW);
  assert.equal(row(dup,"海屿季","抖音来客").label,"重复环境");
  // 同店绑定两个不同环境 → 重复环境
  const amb=p.advisorCloudRouteRows([
    env("江南公社"),env("江南公社",{alias:"env-jiangnan-b",persistentId:"persist-jiangnan-b"}),
  ],NOW);
  assert.equal(row(amb,"江南公社","抖音来客").label,"重复环境");
  assert.match(row(amb,"江南公社","抖音来客").nextStep,/合并或注销重复环境/);
});

test("需扫码/权限平台仍按未登录判定冻结；渲染展示逐平台原因与下一步",()=>{
  const envs=[env("芝小官",{verifiedAt:Date.now()-60000,platformStates:{"抖音来客":"scan_required","美团经营宝":"authenticated"}})];
  const rows=p.advisorCloudRouteRows(envs,NOW);
  assert.equal(row(rows,"芝小官","抖音来客").decision.status,"platform_login_required","扫码平台仍不采");
  assert.equal(row(rows,"芝小官","抖音来客").decision.collectAllowed,false);
  // 渲染：面板给逐平台原因+下一步，不说封号
  memory.clear();
  const s={platform:"macos",localDeviceId:crypto.randomUUID(),settings:{teamModeEnabled:false},providers:[],accounts:[],accountErrors:[],notes:[],cueDirectChats:[],groupChats:[],workOrders:[]};
  const d=p.blankLedger();
  d.cloudEnvironments=[env("芝小官",{verifiedAt:Date.now()-60000,platformStates:{"抖音来客":"scan_required","美团经营宝":"authenticated"}})];
  p.saveLedger(s,p.ledgerKey(s),d);
  const html=p.renderBusiness(s,"overview");
  assert.match(html,/芝小官 · 抖音来客 · 需扫码/);
  assert.match(html,/下一步：本环境官方页已证实需扫码，扫码登录后重核/);
  assert.match(html,/需扫码 1/);
  assert.doesNotMatch(html,/封号冻结|已封号|账号封禁/,"不宣称封号");
  // 表单含官方页证实需扫码选项
  assert.match(html,/官方页证实需扫码/);
  // 江南公社事故行在渲染里显示历史待核
  assert.match(html,/江南公社 · 美团经营宝 · 历史错店待核/);
});
