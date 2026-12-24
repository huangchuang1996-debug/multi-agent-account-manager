// M3-D24 验收矩阵:补充验收五项+基础壳行为,真实数据接线,绝不写死底稿样例数
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
function load() {
  const outfile = path.join(root, "tests", ".tmp-m3-bundle.mjs");
  execFileSync(path.join(root, "node_modules", ".bin", "esbuild"), [
    path.join(root, "src", "prism-m3-business-columns.ts"), "--bundle", "--format=esm", "--outfile=" + outfile, "--log-level=error",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  return import(outfile + "?v=" + Date.now());
}
async function loadShell() {
  const outfile = path.join(root, "tests", ".tmp-m3-shell-bundle.mjs");
  execFileSync(path.join(root, "node_modules", ".bin", "esbuild"), [
    path.join(root, "src", "prism-m3-business-shell.ts"), "--bundle", "--format=esm", "--outfile=" + outfile, "--log-level=error",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  return import(outfile + "?v=" + Date.now());
}

// —— 1. 单店明细严格隔离:星悦里视图绝不列钜潮荟行,不出两店合计(原型 amounts() 缺陷修复) ——
test("M3-dual-1: 单店明细仅所选门店,无合计行", async () => {
  const m = await load();
  // 星悦里范围:钜潮荟不得入内
  assert.equal(m.m3InScope("PARTYKING钜潮荟", "PARTYKING", "星悦里"), false);
  assert.equal(m.m3InScope("PARTYKING星悦里", "PARTYKING", "星悦里"), true);
  assert.equal(m.m3InScope("PARTYKING", "PARTYKING", "星悦里"), false, "单店视图 HQ 共享行不得混入明细");
  assert.equal(m.m3InScope("PARTYKING星悦里", "PARTYKING", "钜潮荟"), false);
  // 双店概览:两店+HQ 可入
  assert.equal(m.m3InScope("PARTYKING钜潮荟", "PARTYKING", "双店概览"), true);
  assert.equal(m.m3InScope("PARTYKING星悦里", "PARTYKING", "双店概览"), true);
  // 非 PARTY 品牌:单店即品牌本体
  assert.equal(m.m3InScope("江南公社", "江南公社", "双店概览"), true);
  assert.equal(m.m3InScope("苏杭汇", "江南公社", "双店概览"), false, "跨品牌不得混入");
});

// —— 2. 双店占比:同周期真实重算;缺一店不误报合计 ——
test("M3-dual-2: 占比同周期重算,缺一店不出合计", async () => {
  const m = await load();
  // 完整同周期:比例按真实值算,非静态
  const full = m.m3DualRatio([
    { store: "PARTYKING星悦里", value: 30, day: "2025-01-05" },
    { store: "PARTYKING钜潮荟", value: 10, day: "2025-01-05" },
    { store: "PARTYKING星悦里", value: 999, day: "2024-12-01" },
  ]);
  assert.equal(full.complete, true);
  assert.equal(full.total, 40, "合计仅取同周期(最新日)");
  assert.equal(full.parts[0].pct, 75, "占比真实重算 30/40");
  assert.equal(full.parts[1].pct, 25);
  // 缺一店:不出合计
  const missing = m.m3DualRatio([{ store: "PARTYKING星悦里", value: 30, day: "2025-01-05" }]);
  assert.equal(missing.complete, false);
  assert.equal(missing.total, null, "缺一店合计必须为 null,不误报");
  const bar = m.m3RatioBar(missing);
  assert.ok(bar.includes("待补齐"), "缺数渲染诚实提示");
  assert.ok(!bar.includes("m3-ratio-track"), "缺数不渲染占比条");
  assert.ok(!/\d+(\.\d+)?%/.test(bar), "缺数不出任何占比数值");
  // 一店值为 null(缺失非零)同样不出合计
  const nullVal = m.m3DualRatio([
    { store: "PARTYKING星悦里", value: 30, day: "2025-01-05" },
    { store: "PARTYKING钜潮荟", value: null, day: "2025-01-05" },
  ]);
  assert.equal(nullVal.complete, false, "null 是缺失不是零");
  // 真实零值参与计算:0 是已收数值
  const realZero = m.m3DualRatio([
    { store: "PARTYKING星悦里", value: 0, day: "2025-01-05" },
    { store: "PARTYKING钜潮荟", value: 20, day: "2025-01-05" },
  ]);
  assert.equal(realZero.complete, true, "真实零值算已收");
  assert.equal(realZero.total, 20);
  assert.equal(realZero.parts[0].pct, 0, "零值占比 0%——零与缺失分列实证");
});

// —— 3. 五品牌全 11 栏:独立搜索分析等栏目对全部品牌可用 ——
test("M3-cols-3: 五品牌均有 11 栏目含独立搜索分析", async () => {
  const sh = await loadShell();
  assert.equal(sh.M3_COLUMNS.length, 11);
  assert.ok(sh.M3_COLUMNS.includes("搜索分析"));
  assert.ok(sh.M3_COLUMNS.includes("经营概览") && sh.M3_COLUMNS.includes("行动复盘"));
  assert.equal(sh.M3_STORE_SPACES.length, 5);
  const m = await load();
  const emptyLedger = { records: [], metrics: [], assets: [], plans: [], revision: 0 };
  const emptyVisual = { funnelTrace: [], opsDaily: { ads: [], live: [] }, postPerformance: { groups: [] }, summary: { total: 0, complete: 0, partial: 0, missing: 0, day: "" }, attention: [], ranking: [], rankingTotal: 0, peopleDays: [] };
  for (const space of sh.M3_STORE_SPACES) {
    for (const col of sh.M3_COLUMNS) {
      const html = m.m3RenderColumn(col, { ledger: emptyLedger, visual: emptyVisual, people: [], now: Date.now(), space, branch: "双店概览", platform: "双平台" });
      assert.ok(typeof html === "string" && html.length > 10, `${space}/${col} 渲染非空`);
      // 空账下:缺口诚实无数据状态,不得编造数值
      assert.ok(!/¥\d{2,}|\d{3,} 单/.test(html), `${space}/${col} 空账不得出现编造数值`);
    }
  }
});

// —— 4. 平台栏目随当前平台定位:按实际数据覆盖给选项 ——
test("M3-plat-4: 平台选项按范围真实覆盖,无双平台死写", async () => {
  const m = await load();
  const ledger = {
    revision: 0, assets: [], plans: [], records: [],
    metrics: [
      { store: "江南公社", platform: "抖音来客", alias: "", day: "2025-01-05", views: 1 },
    ],
  };
  const opts = m.m3PlatformOptions({ ledger, space: "江南公社", branch: "双店概览" });
  assert.deepEqual(opts, ["抖音来客"], "单平台不硬加双平台");
  ledger.metrics.push({ store: "江南公社", platform: "美团经营宝", alias: "", day: "2025-01-05", views: 1 });
  const opts2 = m.m3PlatformOptions({ ledger, space: "江南公社", branch: "双店概览" });
  assert.deepEqual(opts2, ["双平台", "抖音来客", "美团经营宝"]);
  // 无覆盖:空数组,不出现任何选项
  assert.deepEqual(m.m3PlatformOptions({ ledger: { revision: 0, metrics: [], records: [], assets: [], plans: [] }, space: "江南公社", branch: "双店概览" }), []);
  // 单店隔离:钜潮荟数据不进星悦里平台选项
  ledger.metrics.push({ store: "PARTYKING钜潮荟", platform: "点评", alias: "", day: "2025-01-05", views: 1 });
  const party = m.m3PlatformOptions({ ledger, space: "PARTYKING", branch: "星悦里" });
  assert.ok(!party.includes("点评"), "分店平台选项按经营地点隔离");
});

// —— 5. 数值纪律:零/缺失/无权限分列;底稿 43/44 绝不写死 ——
test("M3-zero-5: 零是已收数值,缺失为 —,无 43/44 样例残留", async () => {
  const m = await load();
  const statZero = m.m3Stat("测试", 0);
  assert.ok(statZero.includes("0"), "零渲染真实 0");
  assert.ok(!statZero.includes("missing"), "零不算缺失");
  const statNull = m.m3Stat("测试", null);
  assert.ok(statNull.includes("missing"), "缺失标记 missing");
  assert.ok(statNull.includes("—"), "缺失渲染 —");
  // 全模块源码无硬编码样例数
  const fs = await import("node:fs");
  const colSrc = fs.readFileSync(path.join(root, "src", "prism-m3-business-columns.ts"), "utf8");
  const shellSrc = fs.readFileSync(path.join(root, "src", "prism-m3-business-shell.ts"), "utf8");
  for (const bad of ["36192", "03820", "43 场", "44"]) {
    assert.ok(!colSrc.includes(bad) && !shellSrc.includes(bad), `源码不得含底稿样例 ${bad}`);
  }
});

// —— 6. 壳结构:壁纸/侧栏/工具/主题/暂停/五空间/分组 ——
test("M3-shell-6: 壳骨架完整,主题与暂停态切换", async () => {
  const sh = await loadShell();
  const html = sh.m3BusinessShell({ state: { ...sh.M3_DEFAULT_STATE }, bodyHtml: "<p>x</p>", platformOptions: ["双平台"] });
  for (const need of ["m3-wallpaper", "m3-aurora", "m3-glass", "门店空间", "专业空间", "创作账号", "半个同事", "苏杭汇", "江南公社", "海屿季", "芝小官", "PARTYKING", "社媒观察", "竞品追踪", "行业雷达", "热点选题", "素材与实验", "data-m3-theme", "data-m3-pause", "data-m3-search", "m3-wallpaper svg".split(" ")[0]]) {
    assert.ok(html.includes(need), `壳含 ${need}`);
  }
  assert.ok(html.includes("折光"));
  // PARTY 分支段仅 PARTY 空间出现
  const partyHtml = sh.m3BusinessShell({ state: { ...sh.M3_DEFAULT_STATE, space: "PARTYKING" }, bodyHtml: "", platformOptions: [] });
  assert.ok(partyHtml.includes("星悦里") && partyHtml.includes("钜潮荟") && partyHtml.includes("双店概览"));
  const normal = sh.m3BusinessShell({ state: { ...sh.M3_DEFAULT_STATE, space: "苏杭汇" }, bodyHtml: "", platformOptions: [] });
  assert.ok(!normal.includes("data-m3-branch"), "非 PARTY 不出分店切换");
  // 深色+暂停 class
  const dark = sh.m3BusinessShell({ state: { ...sh.M3_DEFAULT_STATE, dark: true, paused: true }, bodyHtml: "", platformOptions: [] });
  assert.ok(dark.includes("m3-night") && dark.includes("m3-still"));
  // 专业空间无 11 栏导航(仅门店空间)
  const pro = sh.m3BusinessShell({ state: { ...sh.M3_DEFAULT_STATE, space: "社媒观察" }, bodyHtml: "", platformOptions: [] });
  assert.ok(!pro.includes('>经营概览</button>'), "专业空间不套门店 11 栏目导航钮");
  assert.ok(pro.includes("m3-tabs"), "R2 专业空间有自有子栏导航");
});

// —— 7. 缺口诚实:搜索分析空账写明待接入,不编造词 ——
test("M3-honest-7: 缺口栏目标明待接入与字段,不写死样例", async () => {
  const m = await load();
  const emptyVisual = { funnelTrace: [], opsDaily: { ads: [], live: [] }, postPerformance: { groups: [] }, summary: { total: 0, complete: 0, partial: 0, missing: 0, day: "" }, attention: [], ranking: [], rankingTotal: 0, peopleDays: [] };
  const ledger = { records: [], metrics: [], assets: [], plans: [], revision: 0 };
  for (const space of ["苏杭汇", "芝小官", "海屿季"]) {
    const html = m.m3RenderColumn("搜索分析", { ledger, visual: emptyVisual, people: [], now: Date.now(), space, branch: "双店概览", platform: "" });
    assert.ok(html.includes("待接入"), `${space} 搜索分析空态诚实`);
    assert.ok(html.includes(space), `${space} 搜索分析以本品牌命名,独立成立`);
    assert.ok(!html.includes("江南公社昆山"), "不写死底稿搜索词");
  }
});

// —— 8. PARTY 双店概览占比真实渲染进经营概览栏目 ——
test("M3-dual-8: 双店占比嵌入经营概览,缺一店诚实待补齐", async () => {
  const m = await load();
  const visual = { funnelTrace: [], opsDaily: { ads: [], live: [] }, postPerformance: { groups: [] }, summary: { total: 1, complete: 1, partial: 0, missing: 0, day: "2025-01-05" }, attention: [], ranking: [], rankingTotal: 0, peopleDays: [] };
  const base = { revision: 0, assets: [], plans: [], records: [], metrics: [
    { store: "PARTYKING星悦里", platform: "抖音来客", alias: "", day: "2025-01-05", views: 30 },
    { store: "PARTYKING钜潮荟", platform: "抖音来客", alias: "", day: "2025-01-05", views: 10 },
  ] };
  const html = m.m3RenderColumn("经营概览", { ledger: base, visual, people: [], now: Date.now(), space: "PARTYKING", branch: "双店概览", platform: "双平台" });
  assert.ok(html.includes("m3-donut"), "R2 双店概览渲染动态占比环");
  assert.ok(html.includes("75") || html.includes("75.0"), "占比真实重算 75%");
  // 缺一店
  const missing = { ...base, metrics: base.metrics.slice(0, 1) };
  const html2 = m.m3RenderColumn("经营概览", { ledger: missing, visual, people: [], now: Date.now(), space: "PARTYKING", branch: "双店概览", platform: "双平台" });
  assert.ok(html2.includes("待补齐"), "缺一店诚实待补齐");
  assert.ok(!html2.includes("m3-donut"), "缺一店不出占比环");
  // 单店视图不出占比(占比属双店概览语义)
  const single = m.m3RenderColumn("经营概览", { ledger: base, visual, people: [], now: Date.now(), space: "PARTYKING", branch: "星悦里", platform: "双平台" });
  assert.ok(!single.includes("m3-donut") && !single.includes("待补齐"), "单店视图不出双店占比块");
});

// —— 9. 筛选守恒:scope 过滤覆盖全数据栏目,切栏不改筛选 ——
test("M3-scope-9: visualScope 筛选在 M3 栏目一致生效", async () => {
  const m = await load();
  const visual = {
    funnelTrace: [
      { location: "江南公社", platform: "抖音来客", account: "a", day: "2025-01-03", exposure: 1, visits: 1, pays: 1, writeoff: 1, visitPay: { rate: 1, reason: "" }, refundNote: "", source: "t" },
      { location: "苏杭汇", platform: "抖音来客", account: "a", day: "2025-01-03", exposure: 2, visits: 2, pays: 2, writeoff: 2, visitPay: { rate: 1, reason: "" }, refundNote: "", source: "t" },
    ],
    opsDaily: { ads: [], live: [] }, postPerformance: { groups: [] },
    summary: { total: 1, complete: 1, partial: 0, missing: 0, day: "2025-01-05" },
    attention: [], ranking: [
      { store: "江南公社", value: 600 }, { store: "苏杭汇", value: 800 },
    ], rankingTotal: 1400, peopleDays: [],
  };
  const ledger = { revision: 0, assets: [], plans: [], records: [], metrics: [] };
  // 无筛选:双店皆现(空间无关——ranking 全域对比行受 scope 过滤)
  const unfiltered = m.m3RenderColumn("经营概览", { ledger, visual, people: [], now: Date.now(), space: "江南公社", branch: "双店概览", platform: "" });
  assert.ok(unfiltered.includes("苏杭汇 · 800"), "未筛选时对比行在");
  // 筛选江南公社:苏杭汇消失
  const filtered = m.m3RenderColumn("经营概览", { ledger, visual, people: [], now: Date.now(), space: "江南公社", branch: "双店概览", platform: "", scope: { store: "江南公社", platform: "" } });
  assert.ok(filtered.includes("江南公社 · 600"));
  assert.ok(!filtered.includes("苏杭汇 · 800"), "筛选后他店行必须消失");
  // 商品交易同纪律
  const trade = m.m3RenderColumn("商品交易", { ledger, visual, people: [], now: Date.now(), space: "江南公社", branch: "双店概览", platform: "", scope: { store: "江南公社", platform: "" } });
  assert.ok(trade.includes("江南公社"));
  assert.ok(!trade.includes("苏杭汇"), "商品交易筛选守恒");
});

// —— 10. 搜索跳转目标真实导航项 ——
test("M3-search-10: 搜索候选覆盖空间/栏目/分店,不写死内容", async () => {
  const m = await load();
  const all = m.m3FindTargets("");
  assert.ok(all.some((h) => h.kind === "space" && h.value === "PARTYKING"));
  assert.ok(all.some((h) => h.kind === "column" && h.value === "搜索分析"));
  assert.ok(all.some((h) => h.kind === "branch" && h.value === "星悦里"));
  const hit = m.m3FindTargets("江南");
  assert.equal(hit.length, 1);
  assert.equal(hit[0].value, "江南公社");
  assert.equal(m.m3FindTargets("不存在的东西xyz").length, 0);
});
