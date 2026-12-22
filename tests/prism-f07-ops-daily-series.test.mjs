import test from "node:test";
import assert from "node:assert/strict";
import {registerTsRuntime} from "./prism-f07-ts-runtime.mjs";

registerTsRuntime();
const daily=await import("../src/prism-ops-daily-series.ts");
const visual=await import("../src/prism-business-visual.ts");
const p={...daily,...visual};

const TODAY="2025-01-07";
const ad=(over={})=>({
  store:"苏杭汇",platform:"抖音来客",day:"2025-01-06",captured:"2025-01-07T12:00:00+08:00",
  proof:"proof-plan",id:"plan-1",kind:"投放",account:"acc-main",verified:true,lastActive:"2025-01-06",
  state:"在投",numbers:[100,10,8,2,1],...over,
});
const live=(over={})=>({
  store:"苏杭汇",platform:"抖音来客",day:"2025-01-06",captured:"2025-01-07T12:00:00+08:00",
  proof:"proof-live",id:"live-1",kind:"直播",state:"开播",numbers:[500,120,45,30,3,2],...over,
});
const pointOf=(series,day)=>series.points.find(point=>point.day===day);

test("F07 正例：PARTYKING 同账号跨店只按账号合计，同计划重复证据不分摊不双计，不同计划同日求和",()=>{
  const base={
    store:"PARTYKING星悦里",platform:"抖音来客",account:"party-shared",id:"plan-shared",
    day:"2025-01-06",captured:"2025-01-07T12:00:00+08:00",numbers:[100,10,8,2,1],
  };
  const rows=[
    ad(base),
    ad({...base,store:"PARTYKING钜潮荟"}),
    ad({...base,id:"plan-other",numbers:[50,5,4,1,0]}),
  ];
  const [series]=p.buildAdDailySeries(rows,TODAY);
  assert.equal(series.account,"party-shared");
  assert.equal(series.sharedAccount,true);
  assert.equal(series.partyShared,true);
  assert.equal(series.storeLabel,"PARTYKING账号合计（不分摊）");
  assert.deepEqual(series.stores,["PARTYKING星悦里","PARTYKING钜潮荟"].sort((a,b)=>a.localeCompare(b,"zh-Hans-CN")));
  const point=pointOf(series,"2025-01-06");
  assert.equal(point.planCount,2);
  assert.deepEqual(point.values,[150,15,12,3,1],"plan-shared 只计一次，plan-other 作为另一计划求和");
  assert.ok(series.boundaries.some(text=>text.includes("不分摊")));
});

test("F07 缺失不填 0：无回执日保持空值；有回执全空形成待办；部分指标缺失标下界",()=>{
  const rows=[
    ad({day:"2025-01-05",captured:"2025-01-06T12:00:00+08:00",numbers:[null,null,null,null,null]}),
    ad({id:"plan-partial",day:"2025-01-06",captured:"2025-01-07T12:00:00+08:00",numbers:[100,null,8,null,1]}),
  ];
  const [series]=p.buildAdDailySeries(rows,TODAY);
  const noReceipt=pointOf(series,"2025-01-04");
  assert.equal(noReceipt.present,false);
  assert.equal(noReceipt.missing,true);
  assert.deepEqual(noReceipt.values,[null,null,null,null,null]);
  assert.ok(!noReceipt.values.includes(0),"无回执日不得补 0");
  const empty=pointOf(series,"2025-01-05");
  assert.equal(empty.present,true);
  assert.equal(empty.missing,true);
  assert.deepEqual(empty.values,[null,null,null,null,null]);
  const partial=pointOf(series,"2025-01-06");
  assert.equal(partial.partial,true);
  assert.deepEqual(partial.missingMetricIndexes,[1,3]);
  assert.equal(partial.values[0],100);
  assert.ok(series.todos.some(text=>text.includes("不填 0")));
  assert.ok(series.todos.some(text=>text.includes("已回传下界")));
});

test("F07 反例：同刻异值冲突、未知状态、归属待核与未来日均形成待办，不自动调整",()=>{
  const rows=[
    ad({id:"plan-conflict",account:"acc-risk",verified:false,state:"未知",lastActive:"2026-01-01",numbers:[10,1,1,0,0]}),
    ad({id:"plan-conflict",account:"acc-risk",store:"苏杭汇",verified:false,state:"在投",lastActive:"2026-01-01",numbers:[99,9,9,9,9]}),
    ad({id:"plan-unknown",account:"acc-risk",day:"2025-01-05",captured:"2025-01-06T12:00:00+08:00",verified:false,state:"未知",lastActive:"2025-01-05",numbers:[null,null,null,null,null]}),
    ad({id:"plan-future",account:"acc-risk",day:"2025-01-08",captured:"2025-01-08T12:00:00+08:00",verified:false,state:"未知",lastActive:"2026-01-01"}),
  ];
  const [series]=p.buildAdDailySeries(rows,TODAY);
  assert.equal(series.conflictDays,1);
  const conflictPoint=pointOf(series,"2025-01-06");
  assert.equal(conflictPoint.state,"冲突");
  assert.deepEqual(conflictPoint.values,[null,null,null,null,null],"同刻异值不得按先入队一行冒充事实");
  assert.equal(series.windowState,"future");
  assert.equal(series.futureRows,1);
  for(const needle of ["归属待核","回执冲突","状态未知","晚于截止日","未来业务日"])
    assert.ok(series.todos.some(text=>text.includes(needle)),needle);
  const html=p.renderAdActivity(rows,()=>true,TODAY,[series]);
  assert.match(html,/异常待办/);
  assert.doesNotMatch(html,/建议加投|建议停投|自动消费|自动发布/);
});

test("F07 投放日度网格保留近四月每一天：本地推/推广通分列，历史日不被最新回执吞掉",()=>{
  const rows=[
    ad({account:"本地推A",day:"2025-01-02",captured:"2025-01-03T12:00:00+08:00",state:"暂停",numbers:[20,2,1,0,0]}),
    ad({account:"本地推A",day:"2025-01-06",captured:"2025-01-07T12:00:00+08:00",state:"在投",numbers:[100,10,8,2,1]}),
    ad({account:"推广通A",platform:"美团经营宝",day:"2025-01-06",captured:"2025-01-07T12:00:00+08:00",numbers:[60,6,5,1,0]}),
  ];
  const series=p.buildAdDailySeries(rows,TODAY);
  const dy=series.find(item=>item.account==="本地推A");
  const mt=series.find(item=>item.account==="推广通A");
  assert.equal(dy.product,"本地推");
  assert.equal(mt.product,"推广通");
  assert.equal(pointOf(dy,"2025-01-02").state,"暂停");
  assert.equal(pointOf(dy,"2025-01-06").state,"在投");
  assert.equal(dy.points.length,p.inclusiveDays(dy.since,TODAY).length);
  const html=p.renderAdActivity(rows,()=>true,TODAY,series);
  assert.match(html,/2025-01-02/);
  assert.match(html,/2025-01-06/);
  assert.match(html,/本地推/);
  assert.match(html,/推广通/);
  assert.match(html,/缺失保持空值|不填 0/);
});

test("F07 直播日度保留逐场事实：不合计平均停留，缺指标与未知状态形成待办",()=>{
  const rows=[
    live({id:"live-a",state:"开播",numbers:[500,120,null,30,3,2]}),
    live({id:"live-a",state:"开播",numbers:[999,120,null,30,3,2]}),
    live({id:"live-b",state:"未知",numbers:[300,null,40,null,1,0]}),
    live({id:"live-old",day:"2025-01-02",captured:"2025-01-03T12:00:00+08:00",state:"未开播",numbers:[100,0,0,0,0,0]}),
    live({id:"live-future",day:"2025-01-08",captured:"2025-01-08T12:00:00+08:00",state:"未知",numbers:[null,null,null,null,null,null]}),
  ];
  const [series]=p.buildLiveDailySeries(rows,TODAY);
  const day=pointOf(series,"2025-01-06");
  assert.equal(day.sessions.length,2,"同日两场逐场保留");
  const conflictSession=day.sessions.find(session=>session.id==="live-a");
  assert.equal(conflictSession.conflict,true);
  assert.equal(conflictSession.numbers[0],null,"同场同刻异值不得按先入队一行冒充事实");
  assert.equal(conflictSession.numbers[2],null,"平均停留缺失保持空值，不得以合计或 0 冒充");
  assert.ok(series.todos.some(text=>text.includes("状态未知")));
  assert.ok(series.todos.some(text=>text.includes("指标缺失")));
  assert.equal(series.futureRows,1,"未来业务日不得混入近四月日度网格");
  assert.ok(series.todos.some(text=>text.includes("未来业务日")),"未来直播回执必须形成待办");
  assert.equal(pointOf(series,"2025-01-08"),undefined);
  const html=p.renderLiveDaily(rows,()=>true,TODAY,[series]);
  assert.match(html,/直播日度/);
  assert.match(html,/2025-01-02/);
  assert.match(html,/不填 0/);
  assert.doesNotMatch(html,/data-consume|data-publish|立即消费|立即发布|自动调整预算/);
});

test("F07/G04 面板边界：日度网格只列事实，不混入异常诊断、ROI 或预算动作",()=>{
  const rows=[ad({id:"plan-boundary"})];
  const html=p.renderAdActivity(rows,()=>true,TODAY)+p.renderLiveDaily([live()],()=>true,TODAY);
  assert.match(html,/日度网格/);
  assert.match(html,/不做投放建议|不自动调整/);
  assert.doesNotMatch(html,/data-g04-diagnosis|成交额ROI|核销额ROI|消耗突变|调预算按钮|调整预算/);
});
