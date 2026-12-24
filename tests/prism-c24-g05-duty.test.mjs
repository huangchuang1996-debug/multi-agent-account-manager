import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";

const result=await build({
  stdin:{contents:'export * from "./src/prism-c24-g05-duty";',resolveDir:process.cwd()},
  bundle:true,write:false,platform:"node",format:"esm",
});
const d=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

test("十条商家路径：分店与总部、抖音与来客分开",()=>{
  assert.equal(d.merchantTenPaths.length,10);
  assert.deepEqual(d.merchantTenPaths.map(p=>p.location+"|"+p.platform),[
    "苏杭汇|抖音来客","苏杭汇|美团经营宝",
    "江南公社|抖音来客","江南公社|美团经营宝",
    "海屿季|抖音来客","海屿季|美团经营宝",
    "芝小官|抖音来客","芝小官|美团经营宝",
    "PARTYKING星悦里|抖音来客","PARTYKING钜潮荟|抖音来客",
  ]);
  assert.equal(d.merchantTenPaths.some(p=>p.location==="PARTYKING"),false);
  assert.equal(d.merchantTenPaths.some(p=>p.platform==="抖音"),false);
  assert.equal(d.isSocialPlatform("抖音"),true);
  assert.equal(d.isMerchantPlatform("抖音来客"),true);
  assert.equal(d.isHqMergedStore("PARTYKING"),true);
});

test("分工：02 汇总，江南公社07、海屿季08、芝小官09，PARTYKING 两分店归02",()=>{
  assert.equal(d.merchantExecutorSeat("苏杭汇"),"02");
  assert.equal(d.merchantExecutorSeat("PARTYKING星悦里"),"02");
  assert.equal(d.merchantExecutorSeat("PARTYKING钜潮荟"),"02");
  assert.equal(d.merchantExecutorSeat("江南公社"),"07");
  assert.equal(d.merchantExecutorSeat("海屿季"),"08");
  assert.equal(d.merchantExecutorSeat("芝小官"),"09");
  assert.equal(d.merchantExecutorSeat("未登记店"),"");
  assert.equal(d.merchantOwnerLabel("江南公社"),"07 江南公社经营");
  assert.equal(d.merchantOwnerLabel("未登记店"),"未安排");
});

test("无账号、待定、暂停、未安排不造补采",()=>{
  assert.equal(d.recaptureAllowed({hasAccount:true,assigned:true}),true);
  assert.equal(d.recaptureAllowed({hasAccount:false,assigned:true}),false);
  assert.equal(d.recaptureAllowed({hasAccount:true,pending:true,assigned:true}),false);
  assert.equal(d.recaptureAllowed({hasAccount:true,paused:true,assigned:true}),false);
  assert.equal(d.recaptureAllowed({hasAccount:true,assigned:false}),false);
  assert.match(d.recaptureBlockReason({hasAccount:false}),/无账号/);
  assert.match(d.recaptureBlockReason({hasAccount:true,pending:true}),/待定/);
  assert.match(d.recaptureBlockReason({hasAccount:true,paused:true}),/暂停/);
  assert.match(d.recaptureBlockReason({hasAccount:true,assigned:false}),/未安排/);
});

test("按地点平台账号日期指标去重，缺项不填零",()=>{
  const rows=[
    {location:"苏杭汇",platform:"抖音来客",account:"甲",day:"2026-12-20",metric:"曝光",captured:"2026-12-21T10:00:00+08:00",value:null},
    {location:"苏杭汇",platform:"抖音来客",account:"甲",day:"2026-12-20",metric:"曝光",captured:"2026-12-21T11:00:00+08:00",value:12},
    {location:"苏杭汇",platform:"抖音来客",account:"乙",day:"2026-12-20",metric:"曝光",captured:"2026-12-21T11:00:00+08:00",value:3},
    {location:"江南公社",platform:"美团经营宝",account:"甲",day:"2026-12-20",metric:"曝光",captured:"2026-12-21T11:00:00+08:00",value:0},
  ];
  const deduped=d.dedupeDutyRows(rows);
  assert.equal(deduped.length,3);
  assert.equal(deduped.find(r=>r.account==="甲"&&r.location==="苏杭汇").value,12);
  assert.equal(d.visitPayRate(null,3).rate,null);
  assert.equal(d.visitPayRate(0,3).reason,"访问分母为零不算率");
  assert.equal(d.visitPayRate(10,2).rate,0.2);
});

test("入口图曝光访问、访问支付分母、退款核销批次可追溯来源",()=>{
  const traces=d.traceFunnelRecords([
    {kind:"商品",store:"苏杭汇",platform:"抖音来客",day:"2026-12-20",captured:"2026-12-21T10:00:00+08:00",proof:"图回执甲",id:"sku1",numbers:[100,40,30,10,8,6]},
    {kind:"投放",store:"江南公社",platform:"美团经营宝",day:"2026-12-20",captured:"2026-12-21T10:00:00+08:00",proof:"投放回执乙",id:"plan1",account:"经营宝甲",numbers:[200,20,10,null,4]},
    {kind:"商品",store:"苏杭汇",platform:"抖音",day:"2026-12-20",captured:"2026-12-21T10:00:00+08:00",proof:"社媒",id:"skip",numbers:[1,1,1,1,1,1]},
  ]);
  assert.equal(traces.length,2);
  const product=traces.find(r=>r.kind==="商品");
  assert.equal(product.exposure,100);
  assert.equal(product.visits,40);
  assert.equal(product.pays,8);
  assert.equal(product.writeoff,6);
  assert.equal(product.refund,null);
  assert.match(product.refundNote,/退款批次未接入/);
  assert.match(product.source,/图回执甲/);
  assert.equal(product.visitPay.rate,0.2);
  const ad=traces.find(r=>r.kind==="投放");
  assert.equal(ad.visits,10);
  assert.equal(ad.pays,null);
  assert.equal(ad.visitPay.rate,null);
  assert.match(ad.visitPay.reason,/缺项不填零/);
  assert.equal(ad.writeoff,4);
});
