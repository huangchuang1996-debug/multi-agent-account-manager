import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// H50-L 门店交互恢复 · 商家网页只读定位辅助的离线定向测试。
// 全部虚构快照/虚构门店名,不读真实页面、不碰凭据、不外发。
// 覆盖:外部应用提示仅取消、来客免费介绍关闭、登录/权限/验证码区分、
// 加载超时、门店+分店唯一匹配与回读核对、错店停止、已授权报表直达优先。
const bundle=await build({stdin:{contents:'export * from "./src/prism-storefront";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const target={store:"苏杭汇",platform:"美团经营宝",branch:"昆山首创奥特莱斯店",
  reportUrls:["https://e.example.com/report/daily"]};
const el=(id,text,extra={})=>({id,tag:"button",role:"button",text,...extra});
const snap=(over={})=>({url:"https://e.example.com/home",title:"商家中心",text:"",elements:[],...over});
const rich=(elements,text="",over={})=>snap({elements,text,...over});

// ── 1) 外部应用唤起提示:只允许取消 ──
test("外部应用提示:点击取消系元素,绝不点打开/确定",()=>{
  const nav=p.createStorefrontNavigator(target);
  const s=rich([
    el("e1","打开APP"),el("e2","取消"),el("e3","商户报表"),
    {id:"e4",tag:"div",role:"button",text:"苏杭汇(昆山首创奥特莱斯店)"},
  ],"检测到外部应用唤起提示,是否打开美团App?",{text:"是否打开美团App查看详情?"});
  const d=nav.step(s);
  assert.equal(d.status,"external_prompt_cancel");
  assert.deepEqual(d.action,{type:"click",elementId:"e2"});
  // 取消后提示仍在:再次只发取消,不确认
  const d2=nav.step({...s,elements:[...s.elements,{id:"e9",tag:"button",text:"确定打开"}]});
  assert.equal(d2.status,"external_prompt_cancel");
  assert.equal(d2.action.elementId,"e2");
});

test("外部应用提示无取消钮:modal语境→manual_required,不点确认",()=>{
  const nav=p.createStorefrontNavigator(target);
  const s=rich([el("e1","打开APP"),el("e2","确定")],"提示:是否打开客户端?将唤起应用",{text:"是否打开客户端?将唤起应用"});
  const d=nav.step(s);
  assert.equal(d.status,"manual_required");
  assert.equal(d.action,undefined);
});

test("页面正文仅提及下载App不阻断流程",()=>{
  const nav=p.createStorefrontNavigator(target);
  const s=rich([
    {id:"e1",tag:"div",role:"button",text:"苏杭汇(昆山首创奥特莱斯店)"},
    el("e2","下载App"),el("e3","商户报表"),
  ],"下载App享更多功能",{text:"下载App享更多功能,商户报表"});
  const d=nav.step(s);
  assert.notEqual(d.status,"external_prompt_cancel");
  assert.notEqual(d.status,"manual_required");
});

// ── 2) 来客免费介绍:关闭系才关,条款→停止 ──
test("来客免费介绍:点击关闭/跳过",()=>{
  const nav=p.createStorefrontNavigator({store:"海屿季",platform:"抖音来客"});
  const s=rich([el("e1","立即体验"),el("e2","以后再说")],"新手免费介绍,了解来客功能",{text:"新手免费介绍,了解来客功能"});
  const d=nav.step(s);
  assert.equal(d.status,"intro_dismiss");
  assert.equal(d.action.elementId,"e2");
});

test("介绍弹层含协议/付费条款→stopped",()=>{
  const nav=p.createStorefrontNavigator({store:"海屿季",platform:"抖音来客"});
  const s=rich([el("e1","关闭"),el("e2","开通会员")],"免费试用,开通会员享更多,服务协议",{text:"免费试用,开通会员享更多服务协议"});
  const d=nav.step(s);
  assert.equal(d.status,"stopped");
  assert.equal(d.action,undefined);
});

// ── 3) 登录/权限/验证码区分 ──
test("登录页/密码框→login_required且不产动作",()=>{
  for(const s of [
    snap({url:"https://e.example.com/login?redirect=/home",elements:[el("e1","登录")],text:"扫码登录"}),
    rich([{id:"e1",tag:"input",type:"password",text:"密码"}],"登录"),
    rich([el("e1","商户报表")],"请先登录后查看数据",{text:"请先登录后查看数据"}),
  ]){
    const d=p.createStorefrontNavigator(target).step(s);
    assert.equal(d.status,"login_required");
    assert.equal(d.action,undefined);
  }
});

test("权限未开/验证码→permission_denied / verification_required",()=>{
  const nav1=p.createStorefrontNavigator(target);
  assert.equal(nav1.step(rich([el("e1","报表")],"报表权限未开通,暂无权限查看",{text:"报表权限未开通,暂无权限查看"})).status,"permission_denied");
  const nav2=p.createStorefrontNavigator(target);
  assert.equal(nav2.step(rich([el("e1","报表")],"请完成滑块验证",{text:"请完成滑块验证"})).status,"verification_required");
});

// ── 4) 加载超时 ──
test("连续加载快照→loading_timeout",()=>{
  const nav=p.createStorefrontNavigator(target,{maxLoadingSteps:3});
  const s=rich([],"加载中",{text:"加载中"});
  assert.equal(nav.step(s).status,"loading");
  assert.equal(nav.step(s).status,"loading");
  assert.equal(nav.step(s).status,"loading_timeout");
  // 终态后继续喂快照仍返回停止态
  assert.equal(nav.step(s).status,"loading_timeout");
});

// ── 5) 门店+分店唯一匹配 → 选择 → 回读核对 → 直达报表 ──
test("商户选择器唯一匹配→点击→回读核对→navigate已授权报表",()=>{
  const nav=p.createStorefrontNavigator(target);
  const picker=rich([
    el("e1","切换门店"),
    {id:"e2",tag:"li",role:"option",text:"苏杭汇(昆山首创奥特莱斯店)"},
    {id:"e3",tag:"li",role:"option",text:"江南公社(苏州店)"},
    {id:"e4",tag:"li",role:"option",text:"海屿季(上海店)"},
  ],"选择门店",{text:"选择门店 苏杭汇(昆山首创奥特莱斯店) 江南公社(苏州店) 海屿季(上海店)"});
  const d1=nav.step(picker);
  assert.equal(d1.status,"selecting_merchant");
  assert.deepEqual(d1.action,{type:"click",elementId:"e2"});
  // 落地页:唯一可见商户=目标全名 → 核对通过 → 直达报表
  const landed=rich([
    {id:"e5",tag:"span",role:"",text:"苏杭汇(昆山首创奥特莱斯店)"},
    el("e6","商户报表"),el("e7","数据看板"),
  ],"商户报表",{text:"商户报表 苏杭汇(昆山首创奥特莱斯店)"});
  const d2=nav.step(landed);
  assert.equal(d2.status,"navigating_report");
  assert.deepEqual(d2.action,{type:"navigate",url:"https://e.example.com/report/daily"});
  // 已在报表页→ready
  const report=snap({url:"https://e.example.com/report/daily",elements:[
    {id:"e5",tag:"span",text:"苏杭汇(昆山首创奥特莱斯店)"},el("e6","日报")],text:"经营日报"});
  const d3=nav.step(report);
  assert.equal(d3.status,"ready");
  assert.equal(d3.evidence.merchant,"苏杭汇(昆山首创奥特莱斯店)");
});

test("分店名缺失不算匹配:同名品牌不同分店→不选",()=>{
  const nav=p.createStorefrontNavigator(target);
  const picker=rich([
    {id:"e2",tag:"li",role:"option",text:"苏杭汇(北京店)"},
    {id:"e3",tag:"li",role:"option",text:"江南公社(苏州店)"},
  ],"选择门店",{text:"选择门店 苏杭汇(北京店) 江南公社(苏州店)"});
  const d=nav.step(picker);
  assert.equal(d.status,"merchant_unverified");
  assert.equal(d.action,undefined);
});

test("已在目标店后台(单一商户标识)→核对通过直达报表",()=>{
  const nav=p.createStorefrontNavigator(target);
  const s=rich([
    {id:"e1",tag:"span",text:"苏杭汇(昆山首创奥特莱斯店)"},
    el("e2","商户报表"),el("e3","评价管理"),
  ],"商户报表",{text:"商户报表 苏杭汇(昆山首创奥特莱斯店)"});
  const d1=nav.step(s);
  assert.equal(d1.status,"navigating_report");
  assert.equal(d1.evidence.merchant,"苏杭汇(昆山首创奥特莱斯店)");
});

// ── 6) 错店硬停止 ──
test("落地商户与目标店不符→wrong_store且无动作",()=>{
  const nav=p.createStorefrontNavigator(target);
  nav.step(rich([
    {id:"e2",tag:"li",role:"option",text:"苏杭汇(昆山首创奥特莱斯店)"},
    {id:"e3",tag:"li",role:"option",text:"江南公社(苏州店)"},
  ],"选择门店",{text:"选择门店"}));
  const wrong=rich([
    {id:"e5",tag:"span",text:"江南公社(苏州店)"},
    el("e6","商户报表"),
  ],"商户报表",{text:"商户报表 江南公社(苏州店)"});
  const d=nav.step(wrong);
  assert.equal(d.status,"wrong_store");
  assert.equal(d.action,undefined);
  assert.equal(d.evidence.merchant,"江南公社(苏州店)");
  // 错店后持续喂快照仍是停止态,不产生任何动作
  const d2=nav.step(wrong);
  assert.equal(d2.status,"wrong_store");
  assert.equal(d2.action,undefined);
});

test("核对后商户漂移→wrong_store(报表导航途中)",()=>{
  const nav=p.createStorefrontNavigator({store:"海屿季",platform:"抖音来客",
    reportUrls:["https://d.example.com/report"]});
  const ok=rich([{id:"e1",tag:"span",text:"海屿季(静安店)"},el("e2","报表")],"报表",{text:"报表 海屿季(静安店)"});
  assert.equal(nav.step(ok).status,"navigating_report");
  const drift=rich([{id:"e1",tag:"span",text:"芝小官(浦东店)"},el("e2","报表")],"报表",{text:"报表 芝小官(浦东店)"});
  const d=nav.step(drift);
  assert.equal(d.status,"wrong_store");
  assert.equal(d.action,undefined);
});

// ── 7) 歧义与无候选 ──
test("同名商户候选不唯一→merchant_ambiguous",()=>{
  const nav=p.createStorefrontNavigator({store:"苏杭汇",platform:"美团经营宝"});
  const s=rich([
    {id:"e2",tag:"li",role:"option",text:"苏杭汇(昆山店)"},
    {id:"e3",tag:"li",role:"option",text:"苏杭汇(北京店)"},
  ],"选择门店",{text:"选择门店 苏杭汇(昆山店) 苏杭汇(北京店)"});
  const d=nav.step(s);
  assert.equal(d.status,"merchant_ambiguous");
  assert.equal(d.action,undefined);
});

// ── 8) 契约:任何决策都不产出写入类动作 ──
test("全程动作白名单:仅 navigate/click/wait/observe/press_key",()=>{
  const cases=[
    rich([el("e1","取消"),el("e2","打开APP")],"是否打开App?",{text:"是否打开App?"}),
    rich([el("e1","关闭")],"免费介绍",{text:"免费介绍"}),
    snap({url:"https://e.example.com/login",elements:[el("e1","登录")],text:"登录"}),
    rich([{id:"e2",tag:"li",role:"option",text:"苏杭汇(昆山首创奥特莱斯店)"}],"选择门店",{text:"选择门店"}),
  ];
  for(const s of cases){
    const d=p.createStorefrontNavigator(target).step(s);
    if(d.action)assert.ok(p.isStorefrontActionAllowed(d.action),`非法动作 ${JSON.stringify(d.action)}`);
    assert.notEqual(d.action?.type,"type");
    assert.notEqual(d.action?.type,"select");
  }
});

test("merchantTextMatches:门店+分店全名核对",()=>{
  const t={store:"苏杭汇",branch:"昆山首创奥特莱斯店"};
  assert.equal(p.merchantTextMatches("苏杭汇(昆山首创奥特莱斯店)",t),true);
  assert.equal(p.merchantTextMatches("苏杭汇(北京店)",t),false);
  assert.equal(p.merchantTextMatches("苏杭汇",t),false);
  assert.equal(p.merchantTextMatches("江南公社(昆山首创奥特莱斯店)",t),false);
  assert.equal(p.merchantTextMatches("苏杭汇（昆山首创奥特莱斯店）",{store:"苏杭汇"}),true);
});
