import assert from "node:assert/strict";
import test from "node:test";
import {
  CLOUD_COLUMNS,
  classifyCloudFact,
  filterCloudFacts,
  renderCloudColumn,
  splitOwnedFacts,
} from "../src/prism-cloud-columns.ts";

const fact = (over) => ({
  store: "江南公社",
  platform: "美团",
  day: "2026-12-23",
  metric: "成交金额",
  value: 12,
  unit: "元",
  source: "飞书云端·江南公社月库·经营趋势",
  recordId: "r1",
  collectedAt: "2026-12-24T10:00:00.000Z",
  ...over,
});

test("11 columns match the existing M3 column names", () => {
  assert.deepEqual([...CLOUD_COLUMNS], [
    "经营概览", "流量来源", "搜索分析", "商品交易", "投放营销", "直播大屏",
    "内容分析", "评价口碑", "顾客资产", "行业竞争", "行动复盘",
  ]);
});

test("classify uses original category and metric names, never guesses", () => {
  assert.equal(classifyCloudFact(fact({ category: "商品交易", metric: "成交金额" })), "商品交易");
  assert.equal(classifyCloudFact(fact({ category: "直播", metric: "直播间观看人数" })), "直播大屏");
  assert.equal(classifyCloudFact(fact({ metric: "直播间曝光人数", category: "" })), "直播大屏");
  assert.equal(classifyCloudFact(fact({ metric: "直播间观看人数", category: "" })), "直播大屏");
  assert.equal(classifyCloudFact(fact({ metric: "花费（元）", category: "投放" })), "投放营销");
  assert.equal(classifyCloudFact(fact({ metric: "星级", category: "评价" })), "评价口碑");
  assert.equal(classifyCloudFact(fact({ metric: "未知指标XYZ", category: "" })), null);
  assert.equal(classifyCloudFact(fact({ metric: "观看", category: "" })), "内容分析");
  assert.notEqual(classifyCloudFact(fact({ metric: "观看", category: "" })), "流量来源");
});

test("unowned and unknown stores stay out of store columns", () => {
  const rows = [
    fact({ store: "江南公社", recordId: "own" }),
    fact({ store: "", recordId: "empty" }),
    fact({ store: "未归属作品", recordId: "loose" }),
    fact({ store: "PARTYKING", recordId: "hq" }),
  ];
  const owned = splitOwnedFacts(rows);
  assert.deepEqual(owned.kept.map((r) => r.recordId), ["own"]);
  assert.deepEqual(owned.rejected.map((r) => r.recordId).sort(), ["empty", "hq", "loose"]);
});

test("PARTY two stores stay separate; HQ is not split onto a branch", () => {
  const rows = [
    fact({ store: "PARTYKING星悦里", recordId: "xy", metric: "成交金额", value: 10 }),
    fact({ store: "PARTYKING钜潮荟", recordId: "jc", metric: "成交金额", value: 20 }),
    fact({ store: "PARTYKING", recordId: "hq", metric: "成交金额", value: 99 }),
  ];
  const xy = filterCloudFacts(rows, { store: "PARTYKING星悦里" });
  const jc = filterCloudFacts(rows, { store: "PARTYKING钜潮荟" });
  assert.deepEqual(xy.map((r) => r.recordId), ["xy"]);
  assert.deepEqual(jc.map((r) => r.recordId), ["jc"]);
  assert.equal(xy.some((r) => r.store === "PARTYKING钜潮荟" || r.store === "PARTYKING"), false);
});

test("split platforms and combined 美团+点评 are not recomputed", () => {
  const rows = [
    fact({ platform: "美团", metric: "成交金额", value: 10, recordId: "mt" }),
    fact({ platform: "点评", metric: "成交金额", value: 7, recordId: "dp" }),
    fact({ platform: "美团+点评", metric: "成交金额", value: 20, recordId: "sum" }),
  ];
  const combined = filterCloudFacts(rows, { store: "江南公社", platform: "美团+点评" });
  const meituan = filterCloudFacts(rows, { store: "江南公社", platform: "美团" });
  assert.deepEqual(combined.map((r) => [r.platform, r.value]), [["美团+点评", 20]]);
  assert.deepEqual(meituan.map((r) => [r.platform, r.value]), [["美团", 10]]);
  const html = renderCloudColumn(rows, { store: "江南公社", column: "商品交易" });
  assert.match(html, /美团\+点评/);
  assert.match(html, />20</);
  assert.equal(html.includes(">17<"), false);
  assert.equal(html.includes(">37<"), false);
});

test("zero, gap, source, unit and business day are kept; views are not exposure", () => {
  const rows = [
    fact({ metric: "成交金额", value: 0, unit: "元", recordId: "zero", day: "2026-12-22" }),
    fact({ metric: "成交人数", value: null, unit: "人", recordId: "gap", day: "2026-12-22", source: "飞书云端·江南公社月库·经营趋势" }),
    fact({ metric: "观看", value: 88, unit: "次", recordId: "view", category: "内容", platform: "抖音" }),
    fact({ metric: "曝光", value: 120, unit: "次", recordId: "expo", category: "流量", platform: "抖音" }),
  ];
  const html = renderCloudColumn(rows, { store: "江南公社", day: "2026-12-22", column: "商品交易" });
  assert.match(html, /成交金额/);
  assert.match(html, />0</);
  assert.match(html, /成交人数/);
  assert.match(html, /—/);
  assert.match(html, /元/);
  assert.match(html, /2026-12-22/);
  assert.match(html, /飞书云端·江南公社月库·经营趋势/);
  const content = renderCloudColumn(rows, { store: "江南公社", column: "内容分析" });
  assert.match(content, /观看/);
  assert.equal(content.includes("曝光"), false);
  const traffic = renderCloudColumn(rows, { store: "江南公社", column: "流量来源" });
  assert.match(traffic, /曝光/);
  assert.equal(traffic.includes("观看"), false);
});

test("filter by location, platform, date, category and object", () => {
  const rows = [
    fact({ store: "苏杭汇", platform: "美团", day: "2026-12-23", category: "商品交易", object: "套餐A", recordId: "a" }),
    fact({ store: "苏杭汇", platform: "点评", day: "2026-12-23", category: "商品交易", object: "套餐A", recordId: "b" }),
    fact({ store: "苏杭汇", platform: "美团", day: "2026-12-22", category: "商品交易", object: "套餐A", recordId: "c" }),
    fact({ store: "苏杭汇", platform: "美团", day: "2026-12-23", category: "直播", object: "晚场", recordId: "d", metric: "直播间观看人数" }),
    fact({ store: "海屿季", platform: "美团", day: "2026-12-23", category: "商品交易", object: "套餐A", recordId: "e" }),
  ];
  const hit = filterCloudFacts(rows, {
    store: "苏杭汇",
    platform: "美团",
    day: "2026-12-23",
    category: "商品交易",
    object: "套餐A",
  });
  assert.deepEqual(hit.map((r) => r.recordId), ["a"]);
});

test("six-store mixed sample never leaks across stores or unowned rows", () => {
  const stores = ["苏杭汇", "江南公社", "海屿季", "芝小官", "PARTYKING星悦里", "PARTYKING钜潮荟"];
  const rows = [
    ...stores.map((store, i) => fact({
      store,
      platform: i % 2 ? "点评" : "美团",
      metric: "成交金额",
      value: i,
      recordId: `s${i}`,
      category: "商品交易",
      source: `飞书云端·${store}月库·经营趋势`,
    })),
    fact({ store: "", recordId: "none", value: 9 }),
    fact({ store: "半个同事", recordId: "creative", value: 3 }),
    fact({ store: "PARTYKING", recordId: "brand", value: 50 }),
    fact({ store: "江南公社", platform: "美团+点评", metric: "成交金额", value: 40, recordId: "combo", source: "飞书云端·江南公社月库·经营趋势" }),
    fact({ store: "江南公社", platform: "抖音", metric: "观看", value: 5, recordId: "watch", category: "内容", source: "飞书云端·江南公社月库·经营指标明细" }),
  ];
  for (const store of stores) {
    const html = renderCloudColumn(rows, { store, column: "商品交易" });
    assert.match(html, new RegExp(store));
    for (const other of stores.filter((s) => s !== store)) {
      assert.equal(html.includes(other), false, `${store} leaked ${other}`);
    }
    assert.equal(html.includes("半个同事"), false);
    assert.equal(html.includes("未归属"), false);
    assert.equal(html.includes(">50<"), false);
  }
  const jn = renderCloudColumn(rows, { store: "江南公社", column: "商品交易" });
  assert.match(jn, /美团\+点评/);
  assert.match(jn, />40</);
  const content = renderCloudColumn(rows, { store: "江南公社", column: "内容分析" });
  assert.match(content, /观看/);
  assert.equal(content.includes("曝光"), false);
});
