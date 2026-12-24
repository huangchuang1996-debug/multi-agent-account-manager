import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const result=await build({
  stdin:{contents:'export * from "./src/prism-business-visual";export * from "./src/prism-business-roster";export {blankLedger} from "./src/prism-business-data";',resolveDir:process.cwd()},
  bundle:true,write:false,platform:"node",format:"esm",
});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
globalThis.localStorage={getItem:()=>null,setItem:()=>{}};

const now=Date.parse("2026-12-21T12:00:00+08:00");
const key=uuid=>({providerId:"muse",uuid});
const acc=(uuid,alias)=>({...key(uuid),alias,authState:"authenticated",quotaPercent:80,quotaDetail:null,cookieExpiresAtMs:null});

test("可视化列出十条商家路径，总部与分店、抖音与来客分开，缺报不填零",()=>{
  const d=p.blankLedger();
  const model=p.operationsVisualModel(d,[],now);
  assert.equal(model.tenCoverage[0].total,10);
  assert.ok(model.filters.stores.includes("PARTYKING"));
  assert.ok(model.tenCoverage[0].rows.some(r=>r.store==="PARTYKING星悦里"));
  assert.ok(model.tenCoverage[0].rows.some(r=>r.store==="PARTYKING钜潮荟"));
  assert.ok(model.filters.platforms.includes("抖音"));
  assert.ok(model.filters.platforms.includes("抖音来客"));
  const html=p.renderOperationsVisual(model,{});
  assert.match(html,/十条商家路径/);
  assert.match(html,/PARTYKING星悦里 \/ 抖音来客/);
  assert.match(html,/PARTYKING钜潮荟 \/ 抖音来客/);
  assert.match(html,/江南公社 \/ 抖音来客/);
  assert.match(html,/07 江南公社经营/);
  assert.match(html,/退款批次未接入/);
  const ten=html.slice(html.indexOf("十条商家路径"), html.indexOf("入口图曝光访问"));
  assert.match(ten,/PARTYKING星悦里 \/ 抖音来客/);
  assert.doesNotMatch(ten,/PARTYKING \/ 抖音来客/);
  assert.doesNotMatch(ten,/抖音<\/strong>/);
});

test("商品回执展示入口曝光访问、访问支付分母和核销来源；缺支付不算率",()=>{
  const d=p.blankLedger();
  d.records=[{
    kind:"商品",store:"苏杭汇",platform:"抖音来客",day:"2026-12-20",
    captured:"2026-12-21T10:00:00+08:00",proof:"图回执甲",id:"sku1",
    state:"上架",expires:"",checked:true,booking:"可预约",unit:"次数",
    numbers:[100,40,30,10,8,6],
  },{
    kind:"投放",store:"海屿季",platform:"美团经营宝",day:"2026-12-20",
    captured:"2026-12-21T10:00:00+08:00",proof:"投放回执乙",id:"plan1",
    account:"经营宝甲",verified:true,lastActive:"2026-12-20",state:"在投",
    numbers:[200,20,10,null,4],
  }];
  const html=p.renderOperationsVisual(p.operationsVisualModel(d,[],now),{});
  assert.match(html,/曝光 100/);
  assert.match(html,/访问 40/);
  assert.match(html,/访问支付 20.0%/);
  assert.match(html,/核销 6/);
  assert.match(html,/图回执甲/);
  assert.match(html,/缺项不填零/);
  assert.match(html,/投放回执乙/);
});

test("名册进入可视化后同时显示汇总接收人与分店执行人",()=>{
  const s={
    settings:{roleMethodInjectionEnabled:false},localDeviceId:"offline",
    providers:[{id:"muse",enabled:true}],
    accounts:[acc("k02","02 · 商家经营"),acc("k03","03 · 独立主审"),acc("k07","07 · 江南公社经营")],
    prismMembers:[],groupChats:[],
  };
  const html=p.renderOperationsVisual(p.operationsVisualModel(p.blankLedger(),[],now),{roster:p.businessActionRoster(s)});
  assert.match(html,/汇总接收人：02/);
  assert.match(html,/江南公社 执行 07/);
});
