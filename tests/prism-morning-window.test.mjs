import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const bundle=await build({stdin:{contents:'export * from "./src/prism-business-visual";export * from "./src/prism-business-data";export * from "./src/prism-business-records";export * from "./src/prism-business-panels";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const now=Date.parse("2025-01-08T10:00:00+08:00");
const ledger=(extra={})=>({revision:0,metrics:[],assets:[],plans:[],...extra});
const render=model=>p.renderOperationsVisual(model);
// 用真实解析器构造投放回执：门店,平台,业务日期,取数时间,凭证编号,计划编号,账号别名,归属,最近实投日,状态,曝光,点击,访问,订单,核销
const adText=rows=>"02 投放回执 V1\n"+rows.map(r=>r.join(",")).join("\n");
const base=(day,captured,plan,account,lastActive,state="在投")=>["苏杭汇","抖音来客",day,captured,"凭证"+plan+day,plan,account,"归属已核",lastActive,state,"1000","80","60","20","5"];
const parseAds=(rows,parseNow=now)=>p.parseRecords(adText(rows),[],parseNow);

test("P0-3 lastActive 空值进 records 后单列「窗口未定位」，不得标「窗口外」",()=>{
  const rows=parseAds([base("2025-01-06","2025-01-07T12:00:00+08:00","planK","本地推空","")]);
  assert.equal(rows[0].lastActive,"");
  const html=render(p.operationsVisualModel(ledger({records:rows}),[],now));
  assert.match(html,/窗口未定位/);
  const rowHtml=html.split("本地推空")[1]?.slice(0,600)??"";
  assert.doesNotMatch(rowHtml,/窗口外/);
});
test("P0-3 未来日期（相对所选截止日）排除出时间带，且上下界端点计入",()=>{
  // 自选截止日 2025-01-03；lastActive 2025-01-05 超过截止日
  const future=parseAds([base("2025-01-05","2025-01-05T12:00:00+08:00","planF","本地推未来","2025-01-05")]);
  const htmlF=render(p.operationsVisualModel(ledger({records:future}),[],now,"",7,"2025-01-03"));
  const rowF=htmlF.split("本地推未来")[1]?.slice(0,700)??"";
  assert.match(rowF,/超出截止日/);
  assert.doesNotMatch(rowF,/visual-ad-track"><i/);
  // 下界端点：since=adWindow("2025-01-07")=2024-09-07，恰在端点计入
  const lower=parseAds([base("2025-01-06","2025-01-07T12:00:00+08:00","planL","本地推下界","2024-09-07")]);
  const htmlL=render(p.operationsVisualModel(ledger({records:lower}),[],now));
  const rowL=htmlL.split("本地推下界")[1]?.slice(0,700)??"";
  assert.match(rowL,/visual-ad-track"><i/);
  assert.doesNotMatch(rowL,/窗口外/);
  // 上界端点：lastActive == 截止日 2025-01-07 计入
  const upper=parseAds([base("2025-01-07","2025-01-07T12:00:00+08:00","planU","本地推上界","2025-01-07")]);
  const htmlU=render(p.operationsVisualModel(ledger({records:upper}),[],now));
  const rowU=htmlU.split("本地推上界")[1]?.slice(0,700)??"";
  assert.match(rowU,/visual-ad-track"><i/);
  // 上界之外一天 2025-01-08 不可能（受 captured 约束），但相对短窗口即未来：上面已覆盖
});
test("P0-3 同一账号不同业务日的多条回执在时间带中只列最新一条，不混入历史值",()=>{
  const rows=parseAds([
    base("2025-01-02","2025-01-03T12:00:00+08:00","planA","本地推重","2024-12-20","暂停"),
    base("2025-01-06","2025-01-07T12:00:00+08:00","planA","本地推重","2025-01-05","在投"),
  ]);
  const html=render(p.operationsVisualModel(ledger({records:rows}),[],now));
  const section=html.split("投放活跃")[1]?.split("</section>")[0]??"";
  const rowCount=(section.match(/visual-ad-row/g)??[]).length;
  assert.equal(rowCount,1,"同账号只应有一行时间带，实际 "+rowCount);
  // 最新回执的状态（在投）生效，旧的（暂停）不得混入
  assert.match(section,/在投/);
  assert.doesNotMatch(section,/暂停/);
  // 明示历史回执被折叠
  assert.match(section,/回执|最新/);
});
test("P0-3 评价与商品按所选窗口过滤：窗口外历史不计入分布且明示条数",()=>{
  const reviewText="02 评价回执 V1\n"+[
    ["苏杭汇","抖音来客","2025-01-05","2025-01-06T12:00:00+08:00","凭证R1","rv1","5","服务好","未知","未核对",""].join(","),
    ["苏杭汇","抖音来客","2024-11-20","2024-11-21T12:00:00+08:00","凭证R2","rv2","1","等位太久","未回复","无模板",""].join(","),
  ].join("\n");
  const reviews=p.parseRecords(reviewText,[],now);
  const prodText="02 商品回执 V1\n"+[
    ["苏杭汇","抖音来客","2025-01-05","2025-01-06T12:00:00+08:00","凭证P1","sp1","上架","","限制已核","免预约","人数","100","80","60","20","10","5"].join(","),
    ["苏杭汇","抖音来客","2024-11-20","2024-11-21T12:00:00+08:00","凭证P2","sp2","上架","","限制已核","免预约","人数","200","160","120","40","20","10"].join(","),
  ].join("\n");
  const products=p.parseRecords(prodText,[],now);
  const html=render(p.operationsVisualModel(ledger({records:[...reviews,...products]}),[],now));
  // 窗口 2025-01-01 至 2025-01-07：rv1/sp1 在内，rv2/sp2（2024-11）在外
  const reviewSection=html.split("评价看板")[1]?.split("</section>")[0]??"";
  assert.match(reviewSection,/窗口外历史 1 条未计入/);
  // 窗口内只有 1 条五星：一星计数必须为 0（rv2 不混入）
  const oneStar=reviewSection.split("1 星")[1]?.slice(0,120)??"";
  assert.match(oneStar,/<b>0<\/b>/);
  const funnelSection=html.split("商品漏斗")[1]?.split("</section>")[0]??"";
  assert.match(funnelSection,/sp1/);
  assert.doesNotMatch(funnelSection,/sp2/);
  assert.match(funnelSection,/窗口外历史 1 条未计入/);
});
test("P0-3 rankAds 空值单列「实投时间未定位」，与无近期实投区分；与面板同一分组口径",()=>{
  const rows=parseAds([
    base("2025-01-06","2025-01-07T12:00:00+08:00","planE","本地推空2",""),
    base("2025-01-06","2025-01-07T12:00:00+08:00","planO","本地推旧","2024-08-01","结束"),
  ]);
  const ranked=p.rankAds(rows,"2025-01-07");
  const emptyAcc=ranked.find(r=>r.account==="本地推空2");
  const oldAcc=ranked.find(r=>r.account==="本地推旧");
  assert.equal(emptyAcc.eligible,false);
  assert.equal(oldAcc.eligible,false);
  assert.notEqual(emptyAcc.windowState,oldAcc.windowState,"空值与窗口外必须区分");
  assert.equal(emptyAcc.windowState,"unknown");
  assert.equal(oldAcc.windowState,"outside");
  // recordsPanel 文案区分
  const d=ledger({records:rows});
  const html=p.recordsPanel(d,"ads",false,[], "");
  assert.match(html,/实投时间未定位/);
  assert.match(html,/无近期实投依据/);
});
