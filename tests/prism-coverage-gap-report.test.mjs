import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

// 1742C 虚构样例：C02 回收的渠道缺报来源展示转换层。
// 核心不变式：缺失绝不显示为 0；未知状态单独标注；主线覆盖口径直通
// （参考 59941a8 去重）；F 对账转换逐列正确；HTML 全转义。全部本地虚构。
const result=await build({stdin:{contents:'export * from "./src/prism-coverage-gap-report";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const g=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

// 主线 coverageHistory 同构日行（status/reason/gapSource 为去重后口径）
const HISTORY=[{
  day:"2026-12-21",
  rows:[
    {store:"苏杭汇",platform:"抖音来客",status:"完整",reason:"",gapSource:null,value:1280},
    {store:"江南公社",platform:"抖音来客",status:"缺报",reason:"未收到门店日汇总",gapSource:"巡检缺口记录",value:0},
    {store:"海屿季",platform:"美团经营宝",status:"部分",reason:"缺评论",gapSource:"迟到归并",value:320},
  ],
},{
  day:"2026-12-20",
  rows:[
    {store:"苏杭汇",platform:"抖音来客",status:"缺报",reason:"未提供指标",gapSource:null,value:null},
  ],
}];

test("1742C 缺失绝不显示为 0；真实零值单列标注",()=>{
  const html=g.renderCoverageReport(g.coverageInputFromHistory(HISTORY));
  // 缺报行 value=0 也须「—」+缺失标签，绝不显示 0
  assert.match(html,/data-value-kind="missing"><span aria-hidden="true">—<\/span><span class="cov-tag">缺失/);
  // ok 行真实零
  const zeroHtml=g.renderCoverageReport([{day:"2026-12-21",rows:[{store:"A",platform:"P",status:"完整",value:0}]}]);
  assert.match(zeroHtml,/data-value-kind="zero">0<span class="cov-tag">真实零/,"真实零单列");
  // 字符串数字不做隐式转换
  const strHtml=g.renderCoverageReport([{day:"2026-12-21",rows:[{store:"A",platform:"P",status:"ok",value:"1280"}]}]);
  assert.match(strHtml,/data-value-kind="missing"/,"字符串数值按缺失处理");
  assert.doesNotMatch(strHtml,/data-value-kind="number"/);
});

test("1742C 主线覆盖口径直通：完整/缺报/部分入列，来源原因透传",()=>{
  const input=g.coverageInputFromHistory(HISTORY);
  const {rows}=g.flattenCoverage(input);
  assert.equal(rows.length,4);
  assert.deepEqual(rows.map(r=>r.status),["ok","missing","partial","missing"]);
  const html=g.renderCoverageReport(input);
  assert.match(html,/data-col="missing">缺报/,"缺列入缺报列");
  assert.match(html,/data-col="partial">部分/,"部分入部分列");
  assert.match(html,/巡检缺口记录/,"gapSource 透传");
  assert.match(html,/缺评论/,"reason 透传");
  assert.match(html,/缺报 <strong>2<\/strong>/,"汇总计数");
  assert.match(html,/完整 <strong>1<\/strong>/);
});

test("1742C F 对账转换：missing/permission/date-mismatch/late 逐列正确",()=>{
  const input=g.coverageInputFromReconcile({
    businessDay:"2026-12-21",
    channels:[
      {locator:{store:"S1",platform:"抖音来客"},status:"ok"},
      {locator:{store:"S2",platform:"美团经营宝"},status:"missing"},
      {locator:{store:"S3",platform:"抖音来客"},status:"permission",detail:"hive_lark_list 403"},
      {locator:{store:"S4",platform:"抖音来客"},status:"date-mismatch"},
      {locator:{store:"S5",platform:"美团经营宝"},status:"late"},
      {locator:{store:"S6",platform:"美团经营宝"},status:"partial",missingFields:2},
    ],
  });
  const {rows}=g.flattenCoverage(input);
  assert.deepEqual(rows.map(r=>r.status),["ok","missing","no_permission","missing","partial","partial"]);
  const html=g.renderCoverageReport(input);
  assert.match(html,/data-col="no_permission">权限不足/,"权限入权限列");
  assert.match(html,/hive_lark_list 403/,"detail 并入原因");
  assert.match(html,/缺2字段/,"缺字段数入原因");
  assert.match(html,/迟到不抵当日/,"late 原因");
  assert.match(html,/F对账/,"来源标注");
});

test("1742C 未知状态单列标注原值，不误归入任何已知列",()=>{
  const html=g.renderCoverageReport([{day:"2026-12-21",rows:[{store:"A",platform:"P",status:"weird-state"}]}]);
  assert.match(html,/未知状态：weird-state/,"原状态值标注");
  const {rows}=g.flattenCoverage([{day:"2026-12-21",rows:[{store:"A",platform:"P",status:"weird-state"}]}]);
  assert.equal(rows[0].status,"unknown");
  assert.equal(rows[0].value.kind,"missing","未知状态 absent 无值");
});

test("1742C 筛选：日期/店铺过滤生效，活动筛选如实显示",()=>{
  const input=g.coverageInputFromHistory(HISTORY);
  const filtered=g.filterRows(g.flattenCoverage(input).rows,{day:"2026-12-20"});
  assert.equal(filtered.length,1,"日期过滤");
  const html=g.renderCoverageReport(input,{filters:{store:"江南公社"}});
  assert.match(html,/所选日期\/店铺\/平台下没有记录|江南公社/);
  assert.match(html,/当前筛选：日期 全部 · 店铺 江南公社/,"活动筛选回显");
  const tbody=html.slice(html.indexOf("<tbody>"));
  assert.doesNotMatch(tbody,/苏杭汇/,"非选中店铺不出表（行级）");
  assert.match(tbody,/江南公社/);
  const noMatch=g.renderCoverageReport(input,{filters:{store:"不存在店"}});
  assert.match(noMatch,/所选日期\/店铺\/平台下没有记录/);
});

test("1742C 空态/跳过/转义/键盘索引",()=>{
  const empty=g.renderCoverageReport(null);
  assert.match(empty,/暂无覆盖数据/);
  const bad=g.renderCoverageReport([{day:"2026-12-21"},{rows:null},{day:"d",rows:[null,{store:"<script>alert(1)</script>`x`",platform:"P",status:"missing"}]}]);
  assert.match(bad,/已跳过 3 条格式无效的记录/,"无 rows 的日+null行+坏行计数");
  assert.doesNotMatch(bad,/<script>alert/,"HTML 全转义无注入");
  assert.match(bad,/&#96;/,"反引号转义");
  assert.equal(g.nextRowIndex("ArrowDown",0,3),1);
  assert.equal(g.nextRowIndex("ArrowDown",2,3),2,"末行不超界");
  assert.equal(g.nextRowIndex("ArrowUp",0,3),0);
  assert.equal(g.nextRowIndex("Home",2,3),0);
  assert.equal(g.nextRowIndex("End",0,3),2);
  assert.equal(g.nextRowIndex("x",0,3),null);
  assert.equal(g.nextRowIndex("ArrowDown",0,0),-1,"空表");
});

test("1742C wireFilterForm：筛选变更重渲染、焦点回控件、destroy 复位",()=>{
  const input=g.coverageInputFromHistory(HISTORY);
  // 虚构 DOM：捕获监听、innerHTML 可写、querySelector 返回桩
  const listeners={};let html="";
  const focusLog=[];
  const selectStub={focus:()=>focusLog.push("day"),getAttribute:()=> "day"};
  const container={
    innerHTML:"",addEventListener:(t,f)=>{listeners[t]=f;},removeEventListener:(t)=>{delete listeners[t];},
    querySelector:(q)=>q.includes("day")?selectStub:null,querySelectorAll:()=>[],
    ownerDocument:{activeElement:null},contains:()=>false,
    set innerHTML(v){html=v;},get innerHTML(){return html;},
  };
  const changes=[];
  const wired=g.wireFilterForm(container,input,{onFilterChange:f=>changes.push(f)});
  assert.match(html,/data-unwired="false"/,"接线后表单已联动");
  // 模拟变更：店铺筛选
  listeners.change({target:{getAttribute:()=>"store",value:"江南公社"}});
  assert.equal(changes.length,1);
  assert.equal(changes[0].store,"江南公社");
  assert.match(html,/江南公社/);
  const tbody=html.slice(html.indexOf("<tbody>"));
  assert.doesNotMatch(tbody,/苏杭汇/,"筛选后重渲染只留选中店铺");
  // update 外部刷新
  wired.update({day:"2026-12-20"});
  assert.match(html,/<tbody>[\s\S]*2026-12-20/);
  // destroy：复位 unwired 标记且不再响应
  wired.destroy();
  assert.equal(wired.update({}),false,"销毁后 update 失效");
  assert.equal(listeners.change,undefined,"监听已移除");
});
