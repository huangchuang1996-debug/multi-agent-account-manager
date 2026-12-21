import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
// 1413A：补采范围拆分——确证缺项才实补，他席在途/冻结/已核一律跳过。
const result=await build({stdin:{contents:'export {supplementCollectRoutes} from "./src/prism-advisor-schedule";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const DAY="2026-12-19";
const NOW=Date.parse("2026-12-20T10:00:00+08:00");
const route=(store,platform,decision,reason)=>({store,platform,decision,reason});
const lease=(targetStore,platform,over={})=>({taskId:"t",seat:"02",environmentAlias:"env",persistentId:"p",targetStore,platform,businessDay:DAY,acquiredAt:NOW-60000,expiresAt:NOW+600000,active:true,...over});
const mixedPlan={businessDay:DAY,routes:[
  route("苏杭汇","抖音来客","collect","日期待核"),
  route("苏杭汇","美团经营宝","skip","已核完整"),
  route("江南公社","抖音来客","skip","身份冻结"),
  route("江南公社","美团经营宝","skip","身份冻结"),
  route("海屿季","抖音来客","collect","日期待核"),
  route("海屿季","美团经营宝","collect","需要授权"),
  route("芝小官","抖音来客","collect","报表不可达"),
  route("芝小官","美团经营宝","skip","已核完整"),
  route("PARTYKING星悦里","抖音来客","collect","报表不可达"),
  route("PARTYKING钜潮荟","抖音来客","collect","报表不可达"),
]};
test("1413A 十路混合：冻结与已核跳过、确证缺项实补、他席在途租约让路",()=>{
  const {collect,skipped}=p.supplementCollectRoutes(mixedPlan,[
    lease("苏杭汇","抖音来客"),
    lease("PARTYKING钜潮荟","抖音来客",{active:false}),
    lease("海屿季","美团经营宝",{businessDay:"2026-12-18"}),
    lease("芝小官","抖音来客",{expiresAt:NOW-1}),
  ],NOW);
  const keys=a=>a.map(r=>r.store+"/"+r.platform).sort();
  assert.deepEqual(keys(collect),["PARTYKING钜潮荟/抖音来客","PARTYKING星悦里/抖音来客","海屿季/美团经营宝","海屿季/抖音来客","芝小官/抖音来客"].sort());
  const skipMap=new Map(skipped.map(r=>[r.store+"/"+r.platform,r.reason]));
  assert.equal(skipMap.get("苏杭汇/抖音来客"),"他席在途");
  assert.equal(skipMap.get("苏杭汇/美团经营宝"),"已核完整");
  assert.equal(skipMap.get("江南公社/抖音来客"),"身份冻结");
  assert.equal(skipMap.get("江南公社/美团经营宝"),"身份冻结");
  assert.equal(skipMap.get("芝小官/美团经营宝"),"已核完整");
});
test("1413A 全部在途零发：collect 为空时前端不产生任何路由参数",()=>{
  const allLeases=["苏杭汇/抖音来客","海屿季/抖音来客","海屿季/美团经营宝","芝小官/抖音来客","PARTYKING星悦里/抖音来客","PARTYKING钜潮荟/抖音来客"]
    .map(x=>{const [s,pl]=x.split("/");return lease(s,pl);});
  const {collect}=p.supplementCollectRoutes(mixedPlan,allLeases,NOW);
  assert.equal(collect.length,0,"他席全在途时不得产生补采路由");
});
test("1413A 无租约时只补确证缺项：冻结与已核结构性排除，非全量",()=>{
  const {collect,skipped}=p.supplementCollectRoutes(mixedPlan,[],NOW);
  assert.equal(collect.length,6);
  assert.ok(!collect.some(r=>r.store==="江南公社"),"冻结路由永不进入补采");
  assert.ok(!collect.some(r=>r.reason==="已核完整"),"已核完整永不重取");
  assert.equal(skipped.filter(r=>r.reason==="身份冻结").length,2);
});
