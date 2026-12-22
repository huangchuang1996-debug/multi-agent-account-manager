import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import performance from "node:perf_hooks";
const bundle=await build({stdin:{contents:'export * from "./src/prism-business-visual";export * from "./src/prism-business-data";export * from "./src/prism-business-coverage";export * from "./src/prism-business-advisor-history";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const now=Date.parse("2025-01-08T10:00:00+08:00");
const day="2025-01-07";
const captured="2025-01-08T09:30:00+08:00";
const metric=(store,platform,views,saves,comments,overrides={})=>({store,platform,alias:"门店日汇总",day,post:"store",source:"合成来源",captured,definition:"门店日汇总 V1",coverage:"完整",views,saves,comments,daily:{kind:"manual",scope:"门店"},...overrides});
const postMetric=(store,platform,post,views,saves,overrides={})=>({store,platform,alias:"作品日报",day,post,source:"合成作品",captured,definition:"作品日报 V1",coverage:"完整",views,saves,comments:0,daily:{kind:"manual",scope:"作品"},...overrides});
const person=(store,platform,people=100,saves=4,reviews=1,overrides={})=>({store,platform,day,captured:"2025-01-08T09:30+08:00",source:"02 旁聊 abcdef12",people,newSaves:saves,newReviews:reviews,...overrides});
const gap=(store,platform,cause,overrides={})=>({kind:"缺口",store,platform,day,captured:"2025-01-08T09:40:00+08:00",proof:"合成凭证"+cause,id:"store",cause,...overrides});
const ledger=(metrics=[],extra={})=>({revision:0,metrics,assets:[],plans:[],...extra});
const render=model=>p.renderOperationsVisual(model);
test("V01 历史九渠道四条完整五条缺报，新回传零行只作采集状态不作零业绩",()=>{
  const rows=[metric("苏杭汇","抖音来客",100,4,1),metric("苏杭汇","美团经营宝",90,3,1),metric("江南公社","抖音来客",80,2,1),metric("江南公社","美团经营宝",70,2,1)];
  const model=p.operationsVisualModel(ledger(rows),[],now,"新一次回传 0 行");
  assert.equal(model.summary.total,9);
  assert.equal(model.summary.complete,4);
  assert.equal(model.summary.missing,5);
  const html=render(model);
  assert.match(html,/4\s*\/\s*9/);
  assert.match(html,/新一次回传 0 行/);
  assert.match(html,/零新增/);
  assert.doesNotMatch(html,/零业绩|经营为零/);
});
test("V02 现行十渠道按六个实体分列，PARTYKING 两分店独立且历史九渠道不重写",()=>{
  const people=[person("PARTYKING星悦里","抖音来客"),person("PARTYKING钜潮荟","抖音来客")];
  const model=p.operationsVisualModel(ledger(),people,now);
  assert.equal(model.peopleDays[0].total,10);
  assert.deepEqual([...new Set(model.peopleDays[0].entries.map(r=>r.store))].sort(),["PARTYKING星悦里","PARTYKING钜潮荟","江南公社","海屿季","芝小官","苏杭汇"].sort());
  assert.equal(model.summary.total,9);
  const html=render(model);
  assert.match(html,/十渠道|10 渠道/);
  assert.match(html,/PARTYKING星悦里/);
  assert.match(html,/PARTYKING钜潮荟/);
});
test("V03 七日趋势保留真实零、空值断线和补采沿用原因",()=>{
  const rows=[];
  const days=["2025-01-01","2025-01-02","2025-01-03","2025-01-04","2025-01-05","2025-01-06","2025-01-07"];
  for(const d of days)rows.push(metric("苏杭汇","抖音来客",d==="2025-01-03"?0:100+d.length,2,1,{day:d}));
  for(const [store,platform] of [["苏杭汇","美团经营宝"],["江南公社","抖音来客"],["江南公社","美团经营宝"],["海屿季","抖音来客"],["海屿季","美团经营宝"],["芝小官","抖音来客"],["芝小官","美团经营宝"],["PARTYKING","抖音来客"]])
    rows.push(metric(store,platform,0,0,0,{day:"2025-01-03"}));
  rows[4].views=null;rows[4].coverage="部分";
  const people=[person("苏杭汇","抖音来客",100,2,1,{supplementGapAt:"2025-01-08T09:40+08:00"})];
  const model=p.operationsVisualModel(ledger(rows),people,now);
  const views=model.trend.counts.find(s=>s.key==="views");
  const zero=views.points.find(x=>x.day==="2025-01-03");
  const blank=views.points.find(x=>x.day==="2025-01-05");
  assert.equal(zero.value,0);
  assert.equal(zero.realZero,true);
  assert.equal(blank.value,null);
  assert.equal(blank.missing,true);
  assert.match(model.trend.people[0].points.at(-1).note,/补采|沿用/);
  const html=render(model);
  assert.match(html,/真实零/);
  assert.match(html,/断线/);
  assert.match(html,/补采/);
});
test("V04 单日四店横条按 800、600、400、200 排序和比例，不冒充独立顾客",()=>{
  const rows=[metric("苏杭汇","抖音来客",800,8,1),metric("江南公社","抖音来客",600,6,1),metric("海屿季","抖音来客",400,4,1),metric("芝小官","抖音来客",200,2,1)];
  const model=p.operationsVisualModel(ledger(rows),[],now);
  assert.deepEqual(model.ranking.map(r=>[r.store,r.value]),[["苏杭汇",800],["江南公社",600],["海屿季",400],["芝小官",200]]);
  assert.deepEqual(model.ranking.map(r=>r.ratio),[100,75,50,25]);
  const html=render(model);
  assert.match(html,/合计曝光 2,000 次|合计 2,000 次/);
  assert.doesNotMatch(html,/2,000 个独立顾客|独立顾客/);
  const filtered=p.renderOperationsVisual(model,{store:"江南公社"});
  assert.match(filtered,/江南公社/);
  assert.doesNotMatch(filtered,/苏杭汇 · 800/);
});
test("V05 互斥构成 5、3、2 显示 50%、30%、20%、中心总数 10 且键盘可读",()=>{
  const segments=p.compositionSegments([{label:"完整",value:5},{label:"部分",value:3},{label:"缺报",value:2}]);
  assert.deepEqual(segments.map(r=>r.percent),[50,30,20]);
  const html=p.renderComposition(segments);
  assert.match(html,/总数 10/);
  assert.match(html,/完整[\s\S]*50%/);
  assert.match(html,/部分[\s\S]*30%/);
  assert.match(html,/缺报[\s\S]*20%/);
  assert.match(html,/<button/);
  assert.match(html,/aria-label/);
});
test("V06 平台 A 人数 100 与平台 B 次数 100 分口径，不相加不算跨口径增长率",()=>{
  const rows=[metric("苏杭汇","美团经营宝",100,4,1)];
  const people=[person("苏杭汇","抖音来客",100,4,1)];
  const model=p.operationsVisualModel(ledger(rows),people,now);
  assert.equal(model.trend.people[0].unit,"人数");
  assert.equal(model.trend.counts[0].unit,"次数");
  const html=render(model);
  assert.match(html,/人数/);
  assert.match(html,/次数/);
  assert.doesNotMatch(html,/200\s*(?:人|次)/);
  assert.doesNotMatch(html,/跨口径增长率/);
});
test("V07 两组作品曝光 500/1000、收藏 20/10，总收藏率按加权 2%，子组 4% 和 1%，人数不参与",()=>{
  const rows=[postMetric("苏杭汇","抖音","postA",500,20),postMetric("苏杭汇","抖音","postB",1000,10)];
  const people=[person("苏杭汇","抖音来客",100,99,1)];
  const model=p.operationsVisualModel(ledger(rows),people,now);
  assert.equal(model.postPerformance.totalRate,2);
  assert.deepEqual(model.postPerformance.groups.map(r=>[r.post,r.rate]),[["postA",4],["postB",1]]);
  assert.equal(model.postPerformance.excludedPeople,true);
  const html=render(model);
  assert.match(html,/总收藏率 2(?:\.0+)?%/);
  assert.match(html,/postA[\s\S]*4(?:\.0+)?%/);
  assert.match(html,/postB[\s\S]*1(?:\.0+)?%/);
});
test("V08 全空、未授权、等待登录、数据过期和采集失败分别给原因与下一步，不用演示填数",()=>{
  const records=[
    gap("苏杭汇","抖音来客","暂无数据"),gap("苏杭汇","美团经营宝","未授权"),gap("江南公社","抖音来客","登录失效"),gap("江南公社","美团经营宝","口径待核"),gap("海屿季","抖音来客","取数失败")];
  const model=p.operationsVisualModel(ledger([],{records}),[],now);
  const html=render(model);
  for(const word of ["暂无数据","未授权","登录失效","口径待核","取数失败"])assert.match(html,new RegExp(word));
  for(const word of ["补充授权材料","等待本人登录","核对口径","重新取数","确认是否真实全空"])assert.match(html,new RegExp(word));
  assert.doesNotMatch(html,/演示填数|填充演示数据/);
});
test("V09 切换门店与空权限模型不泄旧店数据，浮窗汇总明细同一过滤结果",()=>{
  const rows=[metric("苏杭汇","抖音来客",800,8,1),metric("江南公社","抖音来客",600,6,1)];
  const model=p.operationsVisualModel(ledger(rows),[],now);
  const html=p.renderOperationsVisual(model,{store:"江南公社"});
  assert.match(html,/江南公社/);
  assert.doesNotMatch(html,/苏杭汇 · 800/);
  const empty=p.operationsVisualModel(ledger(),[],now);
  const emptyHtml=render(empty);
  assert.doesNotMatch(emptyHtml,/苏杭汇 · 800|江南公社 · 600/);
  assert.match(emptyHtml,/未收到|缺报/);
});



test("主图按样本量降级：单日用横条，空样本先看覆盖，不用空趋势充数",()=>{
  const single=p.operationsVisualModel(ledger([metric("苏杭汇","抖音来客",800,8,1)]),[],now);
  const singleHtml=render(single);
  assert.match(singleHtml,/单日同口径对比/);
  assert.doesNotMatch(singleHtml,/七日趋势 · 次数口径/);
  const empty=p.operationsVisualModel(ledger(),[],now);
  const emptyHtml=render(empty);
  assert.match(emptyHtml,/样本不足，先看覆盖矩阵/);
  assert.doesNotMatch(emptyHtml,/class="visual-chart"/);
  const multiRows=["2025-01-06","2025-01-07"].map(d=>metric("苏杭汇","抖音来客",d.endsWith("06")?500:800,8,1,{day:d}));
  const multiHtml=render(p.operationsVisualModel(ledger(multiRows),[person("苏杭汇","抖音来客")],now));
  assert.match(multiHtml,/七日趋势 · 次数口径/);
  assert.match(multiHtml,/class="visual-chart"/);
  assert.match(multiHtml,/class="visual-axis-label"[^>]*>01-01<\/text>/);
  assert.match(multiHtml,/class="visual-axis-label"[^>]*>01-07<\/text>/);
  assert.equal((multiHtml.match(/class="visual-chart"/g)||[]).length,1);
  assert.doesNotMatch(multiHtml,/人数仅 1 个可比业务日/);
  const peopleOnly=p.renderOperationsVisual(p.operationsVisualModel(ledger(multiRows),[person("苏杭汇","抖音来客")],now),{metric:"people"});
  assert.match(peopleOnly,/人数仅 1 个可比业务日/);
  assert.match(multiHtml,/有效曝光 · 800 次数 · 2025-01-07/);
});


test("趋势点标出渠道覆盖不完整，缺口不伪装成可比全貌",()=>{
  const rows=[
    metric("苏杭汇","抖音来客",500,5,1,{day:"2025-01-06"}),
    metric("苏杭汇","抖音来客",800,8,1),
    metric("苏杭汇","美团经营宝",700,7,1),
  ];
  const model=p.operationsVisualModel(ledger(rows),[],now);
  const point=model.trend.counts[0].points.find(x=>x.day==="2025-01-06");
  assert.equal(point.covered,1);
  assert.equal(point.expected,9);
  assert.match(point.note,/覆盖 1\/9/);
  const html=render(model);
  assert.match(html,/class="is-partial"/);
  assert.match(html,/空心点表示覆盖不完整/);
});

test("采集状态只有确无新增时才进入零新增说明，已汇入不冒充零新增",()=>{
  assert.equal(p.visualCollectionNote("02 暂无新回执 ｜ 01 暂无新回执"),"02 暂无新回执 ｜ 01 暂无新回执");
  assert.equal(p.visualCollectionNote("02 3 条已汇入 ｜ 01 暂无新回执"),"");
  assert.equal(p.visualCollectionNote("新一次回传 10 行"),"");
  assert.equal(p.visualCollectionNote(""),"");
});

test("筛选联动同改结论、趋势、排名、覆盖和钻取，平台与指标不是装饰",()=>{
  const rows=[
    metric("苏杭汇","抖音来客",800,8,1),
    metric("苏杭汇","美团经营宝",300,30,2),
    metric("江南公社","抖音来客",600,6,1),
  ];
  const model=p.operationsVisualModel(ledger(rows),[],now);
  const platform=p.renderOperationsVisual(model,{platform:"美团经营宝"});
  assert.match(platform,/次数日报 1 \/ 4 个渠道完整/);
  assert.match(platform,/有效曝光 · 300 次数/);
  assert.doesNotMatch(platform,/有效曝光 · 1,100 次数/);
  assert.match(platform,/苏杭汇 · 300/);
  assert.doesNotMatch(platform,/苏杭汇 · 800|江南公社 · 600/);
  const saves=p.renderOperationsVisual(model,{metric:"saves"});
  assert.match(saves,/苏杭汇 · 38/);
  assert.match(saves,/江南公社 · 6/);
  assert.match(saves,/收藏次数/);
  const scoped=p.renderOperationsVisual(model,{store:"江南公社"});
  assert.match(scoped,/次数日报 1 \/ 2 个渠道完整/);
  assert.match(scoped,/江南公社\/抖音来客明细|江南公社明细/);
  assert.match(scoped,/江南公社 · 600<\/span><i style="width:100%"/);
  assert.doesNotMatch(scoped,/苏杭汇 · 800/);
});
test("九十天窗口可按需建模，不被七日默认截断",()=>{
  const rows=[];
  for(let i=0;i<90;i++){
    const d=new Date(Date.parse("2024-10-10")+i*86400000).toISOString().slice(0,10);
    rows.push(metric("苏杭汇","抖音来客",100+i%5,2,1,{day:d}));
  }
  const model=p.operationsVisualModel(ledger(rows),[],now,"",90);
  assert.equal(model.trend.counts[0].points.length,90);
});

test("V10 三十店九十天建模有性能记录，响应式、暗色、钻取与焦点证据入 HTML",()=>{
  const extraStores=Array.from({length:25},(_,i)=>"合成分店"+String(i+1).padStart(2,"0"));
  const extraChannels=extraStores.map(store=>({store,platforms:["抖音来客"]}));
  const rows=[];
  const names=["苏杭汇","江南公社","海屿季","芝小官","PARTYKING",...extraStores];
  for(const store of names)for(let i=0;i<90;i++){
    const d=new Date(Date.parse("2024-10-10")+i*86400000).toISOString().slice(0,10);
    rows.push(metric(store,"抖音来客",100+i%7,2,1,{day:d}));
  }
  const started=performance.performance.now();
  const model=p.operationsVisualModel(ledger(rows,{extraStores,extraChannels}),[],now);
  const elapsed=performance.performance.now()-started;
  const html=p.renderOperationsVisual(model,{width:390,theme:"dark",store:"合成分店07"});
  assert.ok(elapsed<250,"建模超过 250ms："+elapsed);
  assert.equal(model.perf.metricRows,rows.length);
  assert.equal(model.perf.stores,30);
  assert.match(html,/data-visual-width="narrow"/);
  assert.match(html,/data-theme="dark"/);
  assert.match(html,/tabindex|focusable|<button|<a /);
  assert.match(html,/合成分店07/);
});

test("T114 指标选择真正切换人称主趋势、单位和当前变化，不混用次数口径",()=>{
  const rows=[
    metric("苏杭汇","抖音来客",700,7,1,{day:"2025-01-06"}),
    metric("苏杭汇","抖音来客",800,8,1),
    person("苏杭汇","抖音来客",80,7,1,{day:"2025-01-06"}),
  ];
  const people=[person("苏杭汇","抖音来客",100,9,2),person("苏杭汇","抖音来客",80,7,1,{day:"2025-01-06"})];
  const model=p.operationsVisualModel(ledger(rows),people,now);
  const html=p.renderOperationsVisual(model,{metric:"people"});
  assert.match(html,/曝光人数 · 抖音来客 · 100 人数 · 2025-01-07/);
  assert.match(html,/较前一可比日 \+20 人数/);
  assert.match(html,/七日趋势 · 人数口径/);
  assert.match(html,/曝光人数/);
  assert.doesNotMatch(html,/有效曝光 · 800 次数/);
  assert.doesNotMatch(html,/七日趋势 · 次数口径/);
  const saves=p.renderOperationsVisual(model,{metric:"newSaves"});
  assert.match(saves,/新增收藏 · 抖音来客 · 9 人数 · 2025-01-07/);
  assert.match(saves,/较前一可比日 \+2 人数/);
});

test("T113 人数指标按平台分面比较，不跨平台相加或伪装去重顾客",()=>{
  const people=[
    person("苏杭汇","抖音来客",100,8,2),person("苏杭汇","美团经营宝",80,5,1),
    person("江南公社","抖音来客",60,4,1),person("江南公社","美团经营宝",40,3,1),
  ];
  const model=p.operationsVisualModel(ledger(),people,now);
  const html=p.renderOperationsVisual(model,{metric:"people"});
  assert.match(html,/人数按平台分列，不跨平台相加/);
  assert.match(html,/抖音来客分面/);
  assert.match(html,/美团经营宝分面/);
  assert.match(html,/苏杭汇 · 100/);
  assert.match(html,/苏杭汇 · 80/);
  assert.doesNotMatch(html,/苏杭汇 · 180/);
  assert.doesNotMatch(html,/合计\s*180\s*人|去重顾客/);
  const douyin=p.renderOperationsVisual(model,{metric:"people",platform:"抖音来客"});
  assert.match(douyin,/苏杭汇 · 100/);
  assert.match(douyin,/江南公社 · 60/);
  assert.doesNotMatch(douyin,/苏杭汇 · 80|江南公社 · 40/);
});

test("T120 覆盖热力矩阵按门店日期区分完整、零值、部分、缺报、无数据、未接入且可键盘读取",()=>{
  const rows=[
    metric("苏杭汇","抖音来客",100,4,1),
    metric("江南公社","抖音来客",0,0,0),
    metric("海屿季","抖音来客",120,null,2),
  ];
  const records=[
    gap("芝小官","抖音来客","暂无数据"),
    gap("PARTYKING","抖音来客","未授权"),
  ];
  const model=p.operationsVisualModel(ledger(rows,{records}),[],now);
  const html=render(model);
  assert.match(html,/visual-heatmap/);
  assert.match(html,/覆盖热力矩阵/);
  for(const word of ["完整","零值","部分","缺报","无数据","未接入","权限不足"])assert.match(html,new RegExp(word));
  assert.match(html,/<button[^>]+aria-label="[^"]*苏杭汇 \/ 抖音来客[^"]*2025-01-07[^"]*完整/);
  assert.match(html,/<button[^>]+aria-label="[^"]*江南公社 \/ 抖音来客[^"]*2025-01-07[^"]*零值/);
  assert.match(html,/PARTYKING \/ 美团经营宝/);
  assert.match(html,/不依赖颜色/);
});

test("T112 昨天、近七日、近三十日与自定义区间明确实际覆盖，不用七天伪造三十天",()=>{
  const rows=[];
  for(let i=0;i<35;i++){
    const d=new Date(Date.parse("2024-12-04")+i*86400000).toISOString().slice(0,10);
    rows.push(metric("苏杭汇","抖音来客",100+i,2,1,{day:d}));
  }
  const one=p.operationsVisualModel(ledger(rows),[],now,"",1);
  assert.equal(one.days.length,1);
  assert.equal(one.day,"2025-01-07");
  const seven=p.operationsVisualModel(ledger(rows),[],now,"",7);
  const thirty=p.operationsVisualModel(ledger(rows),[],now,"",30);
  assert.equal(seven.days.length,7);
  assert.equal(thirty.days.length,30);
  assert.notEqual(seven.days[0],thirty.days[0]);
  const custom=p.operationsVisualModel(ledger(rows),[],now,"",5,"2025-01-05");
  assert.equal(custom.day,"2025-01-05");
  assert.deepEqual(custom.days,["2025-01-01","2025-01-02","2025-01-03","2025-01-04","2025-01-05"]);
  const html=render(custom);
  assert.match(html,/2025-01-01 至 2025-01-05/);
  assert.match(html,/name="from"[^>]*value="2025-01-01"/);
  assert.match(html,/name="to"[^>]*value="2025-01-05"/);
  assert.match(html,/近三十日/);
  assert.match(html,/实际覆盖 5 个业务日/);
});

test("T125/T126 钻取证据按所选口径回读、可返回比较区，行动草稿带执行复核与观察窗口",()=>{
  const rows=[metric("苏杭汇","抖音来客",800,8,1)];
  const people=[person("苏杭汇","抖音来客",100,8,2)];
  const model=p.operationsVisualModel(ledger(rows),people,now);
  const countHtml=p.renderOperationsVisual(model,{metric:"views"});
  assert.match(countHtml,/href="#visual-ranking"[^>]*>返回门店比较/);
  assert.match(countHtml,/有效曝光 800 次/);
  assert.match(countHtml,/来源 合成来源/);
  const peopleHtml=p.renderOperationsVisual(model,{metric:"people"});
  assert.match(peopleHtml,/曝光人数 100 人/);
  assert.doesNotMatch(peopleHtml,/有效曝光 undefined|曝光人数 0 次/);
  assert.match(peopleHtml,/来源 02 旁聊 abcdef12/);
  assert.match(peopleHtml,/href="#visual-ranking"[^>]*>返回门店比较/);
  for(const word of ["数据截至","下一步","门店范围","指标口径","执行人候选","独立复核人候选","观察期"])assert.match(peopleHtml,new RegExp(word));
  assert.doesNotMatch(peopleHtml,/点击图形不会自动派单、改派或外发。<\/p><\/div>\s*<\/section>/);
});

test("T115/T116 主趋势同屏上期虚线与三日移动平均，缺值不插值不制造伪趋势",()=>{
  const rows=[];
  for(let i=0;i<14;i++){
    const d=new Date(Date.parse("2024-12-25")+i*86400000).toISOString().slice(0,10);
    const current=d>="2025-01-01";
    rows.push(metric("苏杭汇","抖音来客",current?(i-6)*100:(i+1)*50,2,1,{day:d}));
  }
  rows.find(r=>r.day==="2025-01-05").views=null;
  rows.find(r=>r.day==="2025-01-05").coverage="部分";
  const model=p.operationsVisualModel(ledger(rows),[],now);
  const html=render(model);
  assert.match(html,/上期同口径/);
  assert.match(html,/3日移动平均/);
  assert.match(html,/stroke-dasharray="5 5"/);
  assert.match(html,/stroke-dasharray="2 4"/);
  assert.match(html,/对应上期 2024-12-31/);
  assert.match(html,/移动平均仅使用连续有效日，缺失不插值/);
  assert.doesNotMatch(html,/3日移动平均 · 有效曝光 2025-01-07：/);
  const jan4=html.match(/3日移动平均 · 有效曝光 2025-01-04：([\d,]+) 次数/);
  assert.ok(jan4,"1月4日前连续有效时应有移动平均点");
});

test("T111 同一窗口跨旧九渠道与新十渠道时标出断点，断点两侧不做直接环比",()=>{
  const people=[
    person("PARTYKING","抖音来客",120,6,2,{day:"2025-01-06"}),
    person("PARTYKING星悦里","抖音来客",70,4,1),
    person("PARTYKING钜潮荟","抖音来客",50,2,1),
  ];
  const model=p.operationsVisualModel(ledger(),people,now);
  const versions=model.channelVersions;
  assert.equal(versions.find(r=>r.day==="2025-01-06").peopleTotal,9);
  assert.equal(versions.find(r=>r.day==="2025-01-07").peopleTotal,10);
  const html=render(model);
  assert.match(html,/渠道口径断点/);
  assert.match(html,/2025-01-06：人数 9 渠道/);
  assert.match(html,/2025-01-07：人数 10 渠道/);
  assert.match(html,/断点两侧不做直接环比/);
  const peopleHtml=p.renderOperationsVisual(model,{metric:"people"});
  assert.match(peopleHtml,/渠道断点，暂停环比/);
  assert.match(peopleHtml,/渠道口径变化，不与前一交易日直接相连/);
  assert.doesNotMatch(peopleHtml,/较前一可比日/);
});

test("T125 热力格异常可钻取到同店同平台同日期证据并返回矩阵",()=>{
  const rows=[metric("苏杭汇","抖音来客",100,4,1)];
  const records=[gap("芝小官","抖音来客","暂无数据")];
  const model=p.operationsVisualModel(ledger(rows,{records}),[],now);
  const html=render(model);
  const anchor=`visual-cell-${encodeURIComponent("芝小官 / 抖音来客-2025-01-07")}`;
  assert.match(html,new RegExp(`<a[^>]+href="#${anchor}"[^>]+class="visual-cell`));
  assert.match(html,new RegExp(`id="${anchor}"`));
  assert.match(html,/异常日期证据/);
  assert.match(html,/芝小官 \/ 抖音来客 · 2025-01-07 · 无数据/);
  assert.match(html,/合成凭证暂无数据/);
  assert.match(html,/href="#visual-heatmap"[^>]*>返回覆盖热力矩阵/);
  assert.match(html,/<button[^>]+aria-label="[^"]*苏杭汇 \/ 抖音来客[^"]*完整/);
});

test("T124 作品表现按平台小图散点展示样本量与候选异常值，未知内容类型不推断",()=>{
  const rows=[
    postMetric("苏杭汇","抖音","postA",100,1),
    postMetric("苏杭汇","抖音","postB",110,1),
    postMetric("苏杭汇","抖音","postC",105,1),
    postMetric("苏杭汇","抖音","postD",1000,200),
  ];
  const model=p.operationsVisualModel(ledger(rows),[],now);
  const html=render(model);
  assert.match(html,/visual-post-scatter/);
  assert.match(html,/aria-label="抖音作品曝光收藏散点"/);
  assert.match(html,/样本量 4/);
  assert.match(html,/内容类型未接入/);
  assert.match(html,/postD/);
  assert.match(html,/候选异常值/);
  assert.doesNotMatch(html,/视频类型已判定|图文类型已判定/);
});

test("T121-T123 漏斗、评价明细和投放归属未接入时明示边界，不推断流失情感或财务表现",()=>{
  const model=p.operationsVisualModel(ledger(),[],now);
  const html=render(model);
  assert.match(html,/漏斗节点未接入/);
  assert.match(html,/不推断用户流失或跨店转化/);
  assert.match(html,/评价明细未接入/);
  assert.match(html,/星级分布和问题主题不可判/);
  assert.match(html,/投放账号归属未接入/);
  assert.match(html,/不展示财务字段，也不隐式改计划/);
  assert.match(html,/visual-boundaries/);
});

test("T130 可视化声明减少透明、减少动态和高对比样式，状态不只靠颜色",async()=>{
  const {readFileSync}=await import("node:fs");
  const css=readFileSync("src/prism-business.css","utf8")+readFileSync("src/styles.css","utf8");
  assert.match(css,/prefers-reduced-transparency:\s*reduce/);
  assert.match(css,/prefers-reduced-motion:\s*reduce/);
  assert.match(css,/prefers-contrast:\s*more/);
  assert.match(css,/visual-cell\.is-zero/);
  assert.match(css,/visual-cell\.is-offline/);
  const html=render(p.operationsVisualModel(ledger(),[],now));
  assert.match(html,/data-state="缺报"/);
  assert.match(html,/不依赖颜色/);
});

test("T131 人数渠道条有可见口径标签，热力异常证据不挡住作品和行动区",()=>{
  const rows=[metric("苏杭汇","抖音来客",100,4,1),metric("江南公社","抖音来客",80,2,1)];
  const model=p.operationsVisualModel(ledger(rows),[person("PARTYKING星悦里","抖音来客")],now);
  const html=render(model);
  assert.match(html,/人数日报渠道状态（不是次数覆盖）/);
  assert.ok(html.indexOf('class="visual-posts"')===-1||html.indexOf('class="visual-posts"')<html.indexOf('class="visual-cell-drills"'),"作品区应排在热力异常明细前");
  assert.ok(html.indexOf('class="visual-actions"')<html.indexOf('class="visual-cell-drills"'),"行动区应排在热力异常明细前");
});

test("T132 趋势图标出纵轴零线、中值和最大值，不让读者猜比例",()=>{
  const rows=[];
  for(const [d,v] of [["2025-01-06",400],["2025-01-07",800]])rows.push(metric("苏杭汇","抖音来客",v,4,1,{day:d}));
  const html=render(p.operationsVisualModel(ledger(rows),[],now));
  assert.match(html,/class="visual-y-tick"[^>]*>800</);
  assert.match(html,/class="visual-y-tick"[^>]*>400</);
  assert.match(html,/class="visual-y-tick"[^>]*>0</);
  assert.match(html,/class="visual-y-grid"/);
});

test("T124b 作品散图公开曝光和收藏率最大值刻度，不让点位脱离标尺",()=>{
  const rows=[1,2,3,4].map(i=>metric("苏杭汇","抖音",100*i,i,0,{post:"作品"+String(i),daily:{kind:"manual",scope:"作品"}}));
  const html=render(p.operationsVisualModel(ledger(rows),[],now));
  assert.match(html,/class="visual-post-axis"[^>]*>曝光 400 次上限</);
  assert.match(html,/class="visual-post-axis"[^>]*>收藏率 1% 上限</);
});

test("反例：部分覆盖下的已收全零只算已收为零，不能标成完整真实零",()=>{
  const rows=[metric("苏杭汇","抖音来客",0,0,0)];
  const model=p.operationsVisualModel(ledger(rows),[],now);
  const point=model.trend.counts[0].points.find(x=>x.day===day);
  assert.equal(point.value,0);
  assert.equal(point.covered,1);
  assert.equal(point.expected,9);
  assert.equal(point.realZero,false);
  assert.match(point.note,/覆盖 1\/9/);
});

test("反例：九渠道历史日不用十渠道分母标注人数覆盖",()=>{
  const people=[
    person("PARTYKING","抖音来客",120,6,2,{day:"2025-01-06"}),
    person("PARTYKING星悦里","抖音来客",70,4,1),
    person("PARTYKING钜潮荟","抖音来客",50,2,1),
  ];
  const model=p.operationsVisualModel(ledger(),people,now);
  const html=p.renderOperationsVisual(model,{metric:"people"});
  assert.match(html,/2025-01-06：120 人数 · 覆盖 1\/5/);
  assert.doesNotMatch(html,/2025-01-06：120 人数 · 覆盖 1\/6/);
});

test("反例：PARTYKING 两分店作为人数门店进入筛选选项，不只剩旧母品牌",()=>{
  const people=[person("PARTYKING星悦里","抖音来客",70,4,1),person("PARTYKING钜潮荟","抖音来客",50,2,1)];
  const model=p.operationsVisualModel(ledger(),people,now);
  assert.ok(model.filters.stores.includes("PARTYKING星悦里"));
  assert.ok(model.filters.stores.includes("PARTYKING钜潮荟"));
  const html=render(model);
  assert.match(html,/<option value="PARTYKING星悦里"/);
  assert.match(html,/<option value="PARTYKING钜潮荟"/);
});

test("反例：三等分构成图按真实比例闭合，空构成不输出空渐变",()=>{
  const thirds=p.renderComposition(p.compositionSegments([{label:"甲",value:1},{label:"乙",value:1},{label:"丙",value:1}]));
  assert.match(thirds,/% 100%\)/);
  const empty=p.renderComposition(p.compositionSegments([{label:"甲",value:0},{label:"乙",value:0}]));
  assert.doesNotMatch(empty,/conic-gradient\(\)/);
});

test("巡检反例：首屏标题就近写清次数日报和人数日报两套分母并随筛选重算",()=>{
  const rows=[metric("苏杭汇","抖音来客",100,4,1),metric("苏杭汇","美团经营宝",90,3,1),metric("江南公社","抖音来客",80,2,1),metric("江南公社","美团经营宝",70,2,1)];
  const people=[person("PARTYKING星悦里","抖音来客",70,4,1),person("PARTYKING钜潮荟","抖音来客",50,2,1)];
  const model=p.operationsVisualModel(ledger(rows),people,now);
  const html=render(model);
  assert.match(html,/次数日报 4 \/ 9 个渠道完整/);
  assert.match(html,/人数日报 2 \/ 10 个渠道完整/);
  const scoped=p.renderOperationsVisual(model,{store:"苏杭汇"});
  assert.match(scoped,/次数日报 2 \/ 2 个渠道完整/);
  assert.match(scoped,/人数日报 0 \/ 2 个渠道完整/);
});

test("巡检反例：人数九到十不断开次数线，次数变化也不误切人数线",()=>{
  const rows=[
    metric("苏杭汇","抖音来客",100,4,1,{day:"2025-01-06"}),
    metric("苏杭汇","抖音来客",130,4,1),
  ];
  const people=[
    person("PARTYKING","抖音来客",120,6,2,{day:"2025-01-06"}),
    person("PARTYKING星悦里","抖音来客",70,4,1),
    person("PARTYKING钜潮荟","抖音来客",50,2,1),
  ];
  const model=p.operationsVisualModel(ledger(rows),people,now);
  const countHtml=render(model);
  assert.doesNotMatch(countHtml,/有效曝光 2025-01-07：130 次数 · 渠道口径变化/);
  assert.doesNotMatch(countHtml,/有效曝光 · 130 次数 · 2025-01-07 · 渠道断点/);
  const peopleHtml=p.renderOperationsVisual(model,{metric:"people"});
  assert.match(peopleHtml,/渠道口径变化，不与前一交易日直接相连/);

  const countChanged=p.operationsVisualModel(ledger(rows,{extraStores:["合成分店"],extraChannels:[{store:"合成分店",platforms:["抖音来客"]}]}),[person("苏杭汇","抖音来客",100,4,1,{day:"2025-01-06"}),person("苏杭汇","抖音来客",110,4,1)],now);
  const peopleStable=p.renderOperationsVisual(countChanged,{metric:"people"});
  assert.doesNotMatch(peopleStable,/曝光人数 · 抖音来客 2025-01-07：110 人数 · 渠道口径变化/);
});

test("巡检反例：排名百分比标明相对首位，不冒充渠道份额或占比",()=>{
  const rows=[metric("苏杭汇","抖音来客",190,8,1),metric("江南公社","抖音来客",150,6,1)];
  const html=render(p.operationsVisualModel(ledger(rows),[],now));
  assert.match(html,/相对首位 100%/);
  assert.match(html,/相对首位 78\.9%/);
  assert.doesNotMatch(html,/<em>100% · 1 个渠道/);
});
const rec=(kind,store,platform,id,fields,overrides={})=>({kind,store,platform,day, captured:"2025-01-08T09:30:00+08:00",proof:"合成凭证",id,...fields,...overrides});
test("T121 有商品回执时渲染同批漏斗：相邻节点才算率、跳级留空、分母为零不算率",()=>{
  const records=[
    rec("商品","苏杭汇","抖音来客","券A",{state:"上架",expires:"2025-02-01",checked:true,booking:"可预约",unit:"次数",numbers:[100,50,null,20,10,5]}),
    rec("商品","苏杭汇","抖音来客","券B",{state:"上架",expires:"2025-02-01",checked:true,booking:"免预约",unit:"次数",numbers:[0,0,0,0,0,0]}),
  ];
  const model=p.operationsVisualModel(ledger([],{records}),[],now);
  const html=render(model);
  assert.match(html,/商品漏斗/);
  assert.doesNotMatch(html,/漏斗节点未接入/);
  assert.match(html,/50\.0%|50%/);
  assert.match(html,/跳级留空|详情 —|详情<\/i>|缺失/);
  assert.doesNotMatch(html,/流失率|流失 \d|流失\d/);
  // 券B 曝光为零：不得出现 0 分母算出的率或 NaN/Infinity
  assert.doesNotMatch(html,/NaN|Infinity/);
});
test("T121 无商品回执时保留未接入边界，不用样例填充",()=>{
  const model=p.operationsVisualModel(ledger(),[],now);
  const html=render(model);
  assert.match(html,/漏斗节点未接入/);
  assert.doesNotMatch(html,/商品漏斗 · /);
});
test("T122 有评价回执时渲染星级分布与主题计数：五星负面单列、多标签不互斥",()=>{
  const records=[
    rec("评价","苏杭汇","抖音来客","r1",{stars:5,issue:"菜品新鲜",reply:"已回复",template:"有模板",templateId:"T1"}),
    rec("评价","苏杭汇","抖音来客","r2",{stars:5,issue:"等位太久",reply:"未回复",template:"无模板",templateId:""}),
    rec("评价","苏杭汇","抖音来客","r3",{stars:4,issue:"上菜慢但味道好",reply:"未回复",template:"读取失败",templateId:""}),
    rec("评价","苏杭汇","抖音来客","r4",{stars:1,issue:"等位太久且服务差",reply:"未知",template:"未核对",templateId:""}),
  ];
  const model=p.operationsVisualModel(ledger([],{records}),[],now);
  const html=render(model);
  assert.match(html,/评价看板|星级分布/);
  assert.doesNotMatch(html,/评价明细未接入/);
  // 五星两条但其中一条含负面：五星含负面单列计数 1
  assert.match(html,/五星含负面/);
  // 主题计数规则明示
  assert.match(html,/一评可含多个主题|多标签|主题合计不等于评价总数/);
  // 等位主题至少命中 r2 与 r4 两条
  assert.match(html,/等位|排队/);
});
test("T123/F07 有投放回执时渲染近四月非财务日度网格：归属待核标明、无财务字段",()=>{
  const records=[
    rec("投放","苏杭汇","抖音来客","plan1",{account:"本地推A",verified:true,lastActive:"2025-01-05",state:"在投",numbers:[1000,80,60,20,5]}),
    rec("投放","苏杭汇","抖音来客","plan2",{account:"本地推B",verified:false,lastActive:"2024-08-01",state:"结束",numbers:[500,30,20,5,1]}),
  ];
  const model=p.operationsVisualModel(ledger([],{records}),[],now);
  const html=render(model);
  assert.match(html,/近四月日度网格/);
  assert.doesNotMatch(html,/投放账号归属未接入/);
  assert.match(html,/本地推A/);
  assert.match(html,/本地推B/);
  // F07：历史不再折叠成单一时间带；同一回执业务日按日度格保留逐项事实。
  assert.match(html,/2025-01-07｜在投｜计划 1 个｜曝光 1,000/);
  assert.match(html,/2025-01-07｜结束｜计划 1 个｜曝光 500/);
  assert.match(html,/2024-09/);
  // 归属待核必须标明且不被推荐
  assert.match(html,/账号归属待核/);
  assert.doesNotMatch(html,/消耗|花费|金额|成本|元/);
});
test("T123 全未知归属时不做投放建议",()=>{
  const records=[
    rec("投放","苏杭汇","抖音来客","plan9",{account:"未知账号",verified:false,lastActive:"2025-01-03",state:"未知",numbers:[null,null,null,null,null]}),
  ];
  const model=p.operationsVisualModel(ledger([],{records}),[],now);
  const html=render(model);
  assert.doesNotMatch(html,/建议加投|建议停投|推荐投放/);
});
test("latestValues 纯函数：跨空值断点暂停环比，无断点正常环比",()=>{
  const pt=(day,value,extra={})=>({day,value,missing:value===null,realZero:false,note:"",covered:9,expected:9,...extra});
  const series=item=>({key:"people",label:"曝光人数 · 抖音来客",unit:"人数",points:item});
  // 有值(01-04) → 空值断点(01-05) → 有值(01-07)：不得出“较前一可比日”
  const broken=p.latestValues([series([
    pt("2025-01-04",100),pt("2025-01-05",null,{breakBefore:true}),pt("2025-01-06",null),pt("2025-01-07",130),
  ])]);
  assert.doesNotMatch(broken,/较前一可比日/);
  assert.match(broken,/渠道断点，暂停环比/);
  // 有值(01-04) → 空值无断点(01-05) → 有值(01-07)：正常环比 +30
  const intact=p.latestValues([series([
    pt("2025-01-04",100),pt("2025-01-05",null),pt("2025-01-06",null),pt("2025-01-07",130),
  ])]);
  assert.match(intact,/较前一可比日 \+30 人数/);
  assert.doesNotMatch(intact,/渠道断点/);
  // 断点恰在最新有值点：原行为保持暂停
  const atPoint=p.latestValues([series([
    pt("2025-01-04",100),pt("2025-01-07",130,{breakBefore:true}),
  ])]);
  assert.doesNotMatch(atPoint,/较前一可比日/);
});
