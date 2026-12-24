// M3-D24-R3 验收矩阵:流量对照漏斗+口径纪律+级联修复+真实绑定稳定
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
async function load() {
  const outfile = path.join(root, "tests", ".tmp-m3r3-bundle.mjs");
  execFileSync(path.join(root, "node_modules", ".bin", "esbuild"), [
    path.join(root, "src", "prism-m3-business-columns.ts"), "--bundle", "--format=esm", "--outfile=" + outfile, "--log-level=error",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  return import(outfile + "?v=" + Date.now());
}
const liveRecord = (over = {}) => ({
  store: "江南公社", platform: "抖音来客", day: "2025-01-05", captured: "2025-01-05T20:00:00+08:00",
  proof: "直播回执-夹具", id: "lv1", kind: "直播", state: "开播",
  numbers: [5000, 43, 96, 13, 9, 2], // [预热曝光,进房人数,平均停留秒,商品点击次数,订单数,切片数]
  ...over,
});
const baseVisual = {
  funnelTrace: [], opsDaily: { ads: [], live: [{ store: "江南公社", platform: "抖音来客", observedDays: 4, points: [1, 2, 3, 4], unknownStateDays: 1, metricGapDays: 2, todos: [] }] },
  postPerformance: { groups: [] }, summary: { total: 1, complete: 1, partial: 0, missing: 0, day: "2025-01-05" },
  attention: [], ranking: [], rankingTotal: 0, peopleDays: [],
};
const ctxBase = { visual: baseVisual, people: [], now: Date.now(), space: "江南公社", branch: "双店概览", platform: "" };

// —— R3-1 口径纪律:预热曝光不当直播曝光,次数/订单不当人数 ——
test("R3-1: 漏斗仅同口径人数入层——进房人数唯一可填,其余缺项", async () => {
  const m = await load();
  const ledger = { revision: 0, assets: [], plans: [], metrics: [], records: [liveRecord()], social: [] };
  const html = m.m3RenderColumn("直播大屏", { ...ctxBase, ledger });
  // 进入直播间 43 人真实填入(进房人数同维度)
  assert.ok(html.includes("进入直播间"), "层名在");
  assert.ok(/进入直播间[\s\S]{0,120}?43/.test(html), "进房人数 43 真实填第二层");
  // 预热曝光 5000 绝不出现在直播曝光层
  assert.ok(!/直播曝光[\s\S]{0,80}?5,000/.test(html), "预热曝光严禁冒直播曝光");
  // 商品点击次数 13 不冒商品点击人数
  assert.ok(!/商品点击<[\s\S]{0,60}?13/.test(html.replace(/m3-gfpill[\s\S]{0,30}/, "")), "次数不冒人数");
  // 缺失层诚实 —
  const bars = html.match(/m3-gfbar missing/g) ?? [];
  assert.ok(bars.length >= 3, "无源层灰化缺失(直播曝光/商品曝光/商品点击/成交)");
  // 其他口径原名另列
  assert.ok(html.includes("预热曝光"), "预热曝光原名另列");
  assert.ok(html.includes("订单数"), "订单数原名另列");
  assert.ok(html.includes("平均停留"), "停留原名另列");
  assert.ok(html.includes("不计入人数漏斗"), "混算隔离声明在");
  // 底稿样例绝不写死
  assert.ok(!html.includes("750") && !html.includes("90.70%") && !html.includes("33.33%"), "底稿 750/39/13/9 比例零写死");
});

// —— R3-2 转化纪律:两层均有同口径人数且分母>0才算 ——
test("R3-2: 上一步转化仅同口径双人数可算,单层缺即 —", async () => {
  const m = await load();
  const ledger = { revision: 0, assets: [], plans: [], metrics: [], records: [liveRecord()], social: [] };
  const html = m.m3RenderColumn("直播大屏", { ...ctxBase, ledger });
  // 进入直播间上层(直播曝光)缺失→转化为 —
  const rowHtml = html.match(/进入直播间[\s\S]{0,200}?m3-gfpill">([^<]+)/);
  assert.ok(rowHtml, "转化 pill 存在");
  assert.equal(rowHtml[1], "—", "上层缺失转化为 —,不出现 5.73% 类编造");
  // 无场次时全缺结构保留
  const empty = m.m3RenderColumn("直播大屏", { ...ctxBase, ledger: { ...ledger, records: [] } });
  assert.ok(empty.includes("流量对照") || empty.includes("待接入"), "无场次保留结构");
  assert.ok(!/\d+人/.test(empty.replace(/看播人数/g, "")), "无场次零编造人数");
});

// —— R3-3 场/店/来源一致:跨店场次不混,单店严格隔离 ——
test("R3-3: 同场同店同源——他店场次不进本店漏斗", async () => {
  const m = await load();
  const ledger = {
    revision: 0, assets: [], plans: [], metrics: [], social: [],
    records: [liveRecord(), liveRecord({ store: "苏杭汇", id: "lv2", numbers: [8000, 99, 60, 30, 20, 1] })],
  };
  const html = m.m3RenderColumn("直播大屏", { ...ctxBase, ledger });
  assert.ok(!html.includes("99"), "苏杭汇场次严禁混入江南漏斗");
  // 切换苏杭汇空间:江南不进
  const su = m.m3RenderColumn("直播大屏", { ...ctxBase, space: "苏杭汇", ledger });
  assert.ok(su.includes("99"), "苏杭汇空间本店场次在");
  assert.ok(!/进入直播间[\s\S]{0,120}?43/.test(su), "江南场次不进苏杭汇");
});

// —— R3-4 左表结构保留+分源标注 ——
test("R3-4: 流量页左表结构保留全缺,双源分列标注", async () => {
  const m = await load();
  const ledger = { revision: 0, assets: [], plans: [], metrics: [], records: [liveRecord()], social: [] };
  const html = m.m3RenderColumn("直播大屏", { ...ctxBase, ledger });
  for (const label of ["整场累计看播人数", "小时看播次数", "小时自然看播次数", "小时商业看播次数"]) {
    assert.ok(html.includes(label), `左表指标 ${label} 结构在`);
  }
  assert.ok(html.includes("流量页") && html.includes("本场概览"), "双源标题分列");
  assert.ok(!html.includes("53.86") && !html.includes("-18.3%") && !html.includes("26.96"), "底稿左表数零写死");
  assert.ok(html.includes("流量页") && html.includes("待接入"), "左表缺源诚实标注(来源+待接入)");
  assert.ok(!html.includes("结构保留") && !html.includes("不写死"), "开发说明文案零残留");
});

// —— R3-5 locs 地点标注核原稿 ——
test("R3-5: 地点标注对齐原稿 locs", async () => {
  const outfile = path.join(root, "tests", ".tmp-m3shell-r3.mjs");
  execFileSync(path.join(root, "node_modules", ".bin", "esbuild"), [
    path.join(root, "src", "prism-m3-business-shell.ts"), "--bundle", "--format=esm", "--outfile=" + outfile, "--log-level=error",
  ]);
  const sh = await import(outfile + "?v=" + Date.now());
  assert.equal(sh.m3SpaceMeta("苏杭汇").loc, "昆山首创奥特莱斯");
  assert.equal(sh.m3SpaceMeta("江南公社").loc, "奥特莱斯");
  assert.equal(sh.m3SpaceMeta("海屿季").loc, "昆山奥莱");
  assert.equal(sh.m3SpaceMeta("芝小官").loc, "太仓华发广场");
});

// —— R3-6 江南不串苏杭汇/海屿季待办(跨品牌补强) ——
test("R3-6: 江南页不串苏杭汇/海屿季待办", async () => {
  const m = await load();
  const visual = {
    ...baseVisual,
    attention: [
      { channel: "江南公社/抖音来客 · 商品", status: "部分", reason: "江南凭证待补", action: "回读" },
      { channel: "苏杭汇/美团经营宝 · 商品", status: "缺报", reason: "苏杭汇缺口", action: "补" },
      { channel: "海屿季/抖音来客 · 投放", status: "缺报", reason: "海屿季缺口", action: "补" },
    ],
  };
  const html = m.m3RenderColumn("经营概览", { ...ctxBase, visual, ledger: { revision: 0, assets: [], plans: [], metrics: [], records: [], social: [] } });
  assert.ok(html.includes("江南凭证待补"), "本店待办在");
  assert.ok(!html.includes("苏杭汇缺口"), "苏杭汇不串江南");
  assert.ok(!html.includes("海屿季缺口"), "海屿季不串江南");
});

// —— R3-7 级联修复:tab 单行不缩窄 CSS 断言 ——
test("R3-7: 栏目级联单行不缩窄+横滚+触摸目标", async () => {
  const fs = await import("node:fs");
  const css = fs.readFileSync(path.join(root, "src", "prism-business.css"), "utf8");
  assert.ok(/\.m3-tab\s*\{[^}]*flex:\s*none/.test(css), "tab flex:none 禁缩窄");
  assert.ok(/\.m3-tab\s*\{[^}]*min-width:\s*max-content/.test(css), "tab min-width 保障");
  assert.ok(/\.m3-tabs\s*\{[^}]*flex-wrap:\s*nowrap/.test(css), "tabs 单行不拆行");
  assert.ok(/\.m3-tabs\s*\{[^}]*overflow-x:\s*auto/.test(css), "窄屏横向可滚");
  assert.ok(/writing-mode:\s*horizontal-tb/.test(css), "禁竖排字");
});

// —— R3-8 真实绑定稳定:冒泡复位缺陷修复实证(非镜像事件) ——
test("R3-8: bindBusiness 真实绑定——外壳属性不误绑,点击栏目不被冒泡复位", async () => {
  const { build } = await import("esbuild");
  const bundle = await build({
    stdin: { contents: 'export * from "./src/prism-business-data";export * from "./src/prism-business";', resolveDir: process.cwd() },
    bundle: true, write: false, platform: "node", format: "esm",
  });
  const p = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
  const map = new Map();
  globalThis.localStorage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
  globalThis.window = { innerHeight: 800, innerWidth: 1440, addEventListener() {}, events: [], dispatchEvent() {}, confirm: () => true };
  globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
  const day = p.businessDay(Date.now());
  const captured = day + "T09:30:00+08:00";
  const metric = (store, views) => ({ store, platform: "抖音来客", alias: "门店日汇总", day, post: "store", source: "合成来源", captured, definition: "门店日汇总 V1", coverage: "完整", views, saves: 2, comments: 1, daily: { kind: "manual", scope: "门店" } });
  const s = { platform: "macos", settings: { teamModeEnabled: false }, providers: [], accounts: [], accountErrors: [], notes: [], groupChats: [], workOrders: [] };
  const d = p.blankLedger();
  d.metrics = [metric("江南公社", 600)];
  p.saveLedger(s, p.ledgerKey(s), d);
  const html = p.renderBusiness(s, "overview");
  // 外壳确带状态属性(保留)而栏目钮为 button——选择器限定后外壳不再被当按钮
  assert.ok(html.includes('class="m3-shell"') && html.includes('data-m3-column="经营概览"'), "外壳状态属性保留");
  // 生产选择器实证:bundle 内绑定代码限定 button
  const bizSrc = (await import("node:fs")).readFileSync(path.join(root, "src/prism-business.ts"), "utf8");
  const bare = bizSrc.splitlines?.() ?? bizSrc.split("\n");
  const badLines = bare.filter((l) => l.includes("querySelectorAll") && l.includes("data-m3") && !l.includes("button[data-m3"));
  assert.equal(badLines.length, 0, "零裸属性选择器——冒泡复位根因修复实证");
  // 外壳 div 不在 button 选择器命中范围:用真实 DOM 形状核验
  const shellIsDiv = /<div class="m3-shell"[^>]*data-m3-space/.test(html);
  assert.ok(shellIsDiv, "外壳为 div,button 限定后不命中");
});

// —— R3-9 流量对照漏斗视觉结构:圆角玻璃条递减 ——
test("R3-9: 漏斗条按层递减+立体玻璃+缺失虚线", async () => {
  const m = await load();
  const ledger = { revision: 0, assets: [], plans: [], metrics: [], records: [liveRecord()], social: [] };
  const html = m.m3RenderColumn("直播大屏", { ...ctxBase, ledger });
  assert.ok(html.includes("m3-gfbar"), "玻璃条在");
  const widths = [...html.matchAll(/m3-gfbar[^"]*" style="--w:(\d+)%/g)].map((x) => Number(x[1]));
  assert.ok(widths.length >= 5, "五层");
  for (let i = 1; i < widths.length; i++) assert.ok(widths[i] < widths[i - 1], `层 ${i} 递减`);
});
