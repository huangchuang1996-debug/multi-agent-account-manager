import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { build } from "esbuild";

const read = (p) => readFileSync(p, "utf8");

const TOKENS = [
  "--m3-ink",
  "--m3-muted",
  "--m3-blue",
  "--m3-line",
  "--m3-glass",
  "--m3-shadow",
  "--m3-radius",
  "--m3-space",
];

test("shared M3 tokens exist for light and dark shells", () => {
  const css = read("src/prism-ui.css") + "\n" + (existsSync("src/prism-m3-shell.css") ? read("src/prism-m3-shell.css") : "");
  for (const token of TOKENS) {
    assert.match(css, new RegExp(`${token}\\s*:`), `${token} must be defined`);
  }
  assert.match(css, /:root\[data-theme="dark"\][\s\S]*--m3-ink\s*:/);
  assert.match(css, /--m3-ink:\s*#121f39/);
  assert.match(css, /--m3-blue:\s*#1462ec/);
});

test("shell CSS keeps liquid glass, reduced motion, pause, and 390 navigation", () => {
  assert.equal(existsSync("src/prism-m3-shell.css"), true, "prism-m3-shell.css must exist");
  const css = read("src/prism-m3-shell.css");
  assert.match(css, /backdrop-filter:\s*blur\(25px\)/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /\.m3-still/);
  assert.match(css, /data-perf-mode/);
  assert.match(css, /max-width:\s*1050px/);
  assert.match(css, /max-width:\s*390px|max-width:\s*700px/);
  assert.match(css, /glass-topbar-left[\s\S]*min-width:\s*44px/);
  assert.match(css, /\.m3-nav-toggle[\s\S]*flex:\s*none/);
  assert.match(css, /\.m3-nav-open/);
  assert.match(css, /\.m3-nav-open \.pr-sidebar[\s\S]*z-index:\s*8/);
  assert.match(css, /\.wx-desktop \.pr-page[\s\S]*background:transparent/);
  assert.doesNotMatch(css, /\.m3-search-toggle/);
  assert.match(css, /\.m3-ops-focus/);
  assert.match(css, /max-width:\s*390px[\s\S]*flex-wrap:\s*nowrap/);
  assert.match(css, /#topbar-model-btn b\s*\{display:\s*none\}/);
  assert.match(css, /\.pr-home-cols section[\s\S]*border-radius:\s*var\(--m3-radius\)/);
  const stretchAt = css.lastIndexOf(".wx-desktop.m3-ops-focus .glass-topbar .m3-ops-bar {margin:0;flex:1 1 220px");
  const compactAt = css.lastIndexOf(".wx-desktop.m3-ops-focus .glass-topbar .m3-ops-bar {\n    margin:0 0 0 auto");
  assert.ok(stretchAt >= 0 && compactAt > stretchAt, "390 ops bar must stay compact after the desktop stretch rule");
  assert.match(css, /m3-ops-focus \.glass-topbar-right[\s\S]*overflow:\s*visible/);
  assert.match(css, /m3-ops-focus \.m3-nav-toggle \{display:none\}/);
  assert.doesNotMatch(css, /\.visual-ops-panel|\.visual-heatmap/);
});

test("existing navigation entries stay, approval wiring stays, Muse copy is not pasted in", () => {
  const ui = read("src/prism-ui.ts");
  for (const label of ["工作台", "智库办公室", "项目空间", "任务中心", "运营日历", "知识库", "运营中心", "营销策划", "创作空间", "连接中心", "成员与账号", "快捷键帮助", "设置"]) {
    assert.match(ui, new RegExp(label));
  }
  assert.match(ui, /approvalInboxTodoRows/);
  assert.match(ui, /mountM3Shell/);
  assert.match(ui, /class="pr-logo"/);
  assert.match(ui, /data-prism-search/);
  assert.match(ui, /pr-nav-icon/);
  const shell = read("src/prism-m3-shell.ts") + read("src/prism-m3-shell.css");
  assert.doesNotMatch(shell, /江南公社|苏杭汇|PARTYKING|奥特莱斯|1521|4332/);
});

test("shell helpers pause motion and treat 390 as overlay navigation", async () => {
  assert.equal(existsSync("src/prism-m3-shell.ts"), true, "prism-m3-shell.ts must exist");
  const result = await build({
    stdin: { contents: 'export * from "./src/prism-m3-shell.ts";', resolveDir: process.cwd() },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    loader: { ".css": "empty" },
  });
  const mod = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));
  assert.equal(mod.m3IsNarrow(390), true);
  assert.equal(mod.m3IsNarrow(1440), false);
  assert.equal(mod.m3MotionPaused({ reduceMotion: true }), true);
  assert.equal(mod.m3MotionPaused({ performanceMode: true }), true);
  assert.equal(mod.m3MotionPaused({ still: true }), true);
  assert.equal(mod.m3MotionPaused({ prefersReduced: true }), true);
  assert.equal(mod.m3MotionPaused({}), false);
  assert.match(mod.m3WallpaperMarkup(), /m3-aurora/);
  assert.match(mod.m3WallpaperMarkup(), /ocean/);
});

test("home keeps entries, shortens onboarding, and lifts composer plus inbox", () => {
  const ui = read("src/prism-ui.ts");
  assert.match(ui, /data-pr-onboarding-agents/);
  assert.match(ui, /data-pr-onboarding-done/);
  assert.doesNotMatch(ui, /1\. 建团队（发起对话一键拉群或下方直接开团）/);
  const home = ui.slice(ui.indexOf('<div class="pr-page pr-home">'), ui.indexOf("function renderWorkOrderEditForm"));
  const composerAt = home.indexOf('id="pr-home-input"');
  const inboxAt = home.indexOf('id="p2-inbox"');
  const onboardAt = home.indexOf("pr-onboarding");
  const projectsAt = home.indexOf("从模板开始");
  assert.ok(composerAt > 0 && inboxAt > 0 && onboardAt > 0 && projectsAt > 0);
  assert.ok(composerAt < onboardAt, "composer should sit above onboarding");
  assert.ok(inboxAt < projectsAt, "inbox should sit above project templates");
  assert.match(ui, /labelHomeBusinessLines/);
  assert.match(ui, /data-pr-avatar-fallback/);
});

test("business highlight labels keep source numbers and split summary from detail", async () => {
  const result = await build({
    stdin: { contents: 'export * from "./src/prism-m3-shell.ts";', resolveDir: process.cwd() },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    loader: { ".css": "empty" },
  });
  const mod = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));
  const labeled = mod.labelHomeBusinessLines([
    "2026-12-23 · 应到 9 渠道 · 完整 0 · 部分 0 · 缺报 9 · 苏杭汇 抖音来客 未收到门店日汇总 ｜ 人数单列 · 0 渠道完整 · 0 部分 · 9 缺报 ｜ 正式回执实绩 0 完整 / 0 部分 / 10 未计实绩 · 应到 10 渠道",
    "抖音来客人数日报 · 未收到",
  ]);
  assert.match(labeled[0], /次数日报覆盖口径 · 2026-12-23 · 应到 9 渠道/);
  assert.match(labeled[0], /人数摘要 · 人数单列 · 0 渠道完整/);
  assert.match(labeled[0], /正式回执口径 · 正式回执实绩 0 完整 \/ 0 部分 \/ 10 未计实绩 · 应到 10 渠道/);
  assert.equal(labeled[1], "明细 · 抖音来客人数日报 · 未收到");
  assert.match(labeled[0], /应到 9 渠道/);
  assert.match(labeled[0], /应到 10 渠道/);
  assert.doesNotMatch(read("src/prism-m3-shell.ts"), /苏杭汇|江南公社/);
});

test("shell does not inject a second top search control", () => {
  const shell = read("src/prism-m3-shell.ts");
  assert.doesNotMatch(shell, /data-m3-search|m3-search-toggle/);
  assert.match(read("src/prism-ui.ts"), /data-prism-search/);
});

test("shell stylesheet loads from main entry, not from shell module side effect", () => {
  assert.doesNotMatch(read("src/prism-m3-shell.ts"), /import\s+["']\.\/prism-m3-shell\.css["']/);
  assert.equal(existsSync("src/main.ts"), true, "main.ts must be staged for the cascade wiring");
  const main = read("src/main.ts");
  const modelAt = main.indexOf('import "./prism-model-center.css"');
  const shellAt = main.indexOf('import "./prism-m3-shell.css"');
  assert.ok(modelAt >= 0 && shellAt > modelAt, "prism-m3-shell.css must load after the original style entry");
});

test("ops focus keeps return and original ops entries when business shell is present", () => {
  const ui = read("src/prism-ui.ts");
  assert.match(ui, /回折光/);
  assert.match(ui, /m3-ops-bar/);
  assert.match(ui, /m3-ops-more[\s\S]*团队与连接/);
  assert.match(ui, /data-desktop-tab="prism-home"/);
  for (const label of ["门店经营", "内容排期", "发布回执", "作品复盘", "选题与对标", "团队消息", "顾客评价", "投放", "团队与连接"]) {
    assert.match(ui, new RegExp(label));
  }
  assert.match(read("src/prism-m3-shell.ts"), /m3-ops-focus/);
  assert.match(read("src/prism-m3-shell.ts"), /export function releaseM3ShellColumnBubble/);
  assert.match(read("src/prism-ui.ts"), /bindBusiness\(ctx\);\s*releaseM3ShellColumnBubble\(\)/);
});

test("focus summary splits coverage and formal receipt onto separate rows", () => {
  assert.equal(existsSync("src/prism-focus.ts"), true, "prism-focus.ts must be in the isolated stage");
  const focus = read("src/prism-focus.ts");
  assert.match(focus, /export function splitFocusSignalLines/);
  assert.match(focus, /p2-signal-row/);
  assert.match(focus, /split\(\/\\s\*｜\\s\*\/\)/);
  assert.doesNotMatch(focus, /<summary>\$\{esc\(lines\[0\]\)\}<\/summary>/);
  assert.match(focus, /查看门店数据/);
});

test("negative: baseline chrome without M3 tokens would fail the contract", () => {
  const missing = ":root{--pr-ink:#171a26}";
  assert.equal(/--m3-ink\s*:/.test(missing), false);
});
