import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");

async function load(entry) {
  const dir = mkdtempSync(path.join(tmpdir(), "m4-c24-r3-"));
  const outfile = path.join(dir, "bundle.mjs");
  await build({
    stdin: { contents: entry, resolveDir: root, loader: "ts" },
    bundle: true,
    outfile,
    format: "esm",
    platform: "node",
    loader: { ".css": "empty", ".png": "empty", ".svg": "empty" },
  });
  return import(pathToFileURL(outfile).href);
}

test("R3 主页同屏区分次数日报覆盖口径与正式回执口径，不硬写 9 或 10", async () => {
  const mod = await load(`export { labelHomeBusinessLines } from "./src/prism-m3-shell.ts";`);
  const labeled = mod.labelHomeBusinessLines([
    "2026-12-23 · 应到 9 渠道 · 完整 0 · 部分 0 · 缺报 9 ｜ 人数单列 · 0 渠道完整 · 0 部分 · 9 缺报 ｜ 正式回执实绩 0 完整 / 0 部分 / 10 未计实绩 · 应到 10 渠道",
  ]);
  assert.match(labeled[0], /次数日报覆盖口径/);
  assert.match(labeled[0], /正式回执口径/);
  assert.match(labeled[0], /应到 9 渠道/);
  assert.match(labeled[0], /应到 10 渠道/);
  assert.equal(labeled[0].includes("应到 9 渠道") && labeled[0].includes("应到 10 渠道"), true);
  const split = mod.labelHomeBusinessLines([
    "2026-12-23 · 应到 10 渠道 · 完整 0 · 部分 0 · 缺报 10 ｜ 正式回执实绩 1 完整 / 0 部分 / 9 未计实绩 · 应到 10 渠道",
  ]);
  assert.match(split[0], /次数日报覆盖口径 · 2026-12-23 · 应到 10 渠道/);
  assert.match(split[0], /正式回执口径 · 正式回执实绩/);
});

test("R3 iOS 根渲染接入真实折光页、工作台入口和回到聊天，不只保留三栏底栏", () => {
  const main = readFileSync(path.join(root, "src/main.ts"), "utf8");
  assert.match(main, /function isMobilePlatform/);
  assert.match(main, /platform === "ios"/);
  assert.match(main, /mobileWorkbenchOpen/);
  assert.match(main, /data-mobile-workbench/);
  assert.match(main, /data-mobile-back-chat/);
  assert.match(main, /isPrismPage\(desktopTab\) \? renderPrismPage\(snapshot, desktopTab\)/);
  assert.match(main, /renderPrismSidebar\(snapshot, desktopTab/);
  const iosBlock = main.slice(main.indexOf("if (isMobile && !iosWorkbench)"), main.indexOf("} else {\n    syncDesktopNoticeAutoDismiss"));
  assert.match(iosBlock, /mobile-shell mobile-im-shell wx-mobile/);
  assert.match(iosBlock, /data-mobile-tab="messages"/);
  assert.match(iosBlock, /data-mobile-tab="contacts"/);
  assert.match(iosBlock, /data-mobile-tab="me"/);
  assert.match(iosBlock, /data-mobile-workbench/);
  const workbenchBlock = main.slice(main.indexOf("} else {\n    syncDesktopNoticeAutoDismiss"), main.indexOf("bindEvents(snapshot, provider);"));
  assert.match(workbenchBlock, /m3-ios-workbench/);
  assert.match(workbenchBlock, /renderPrismSidebar\(snapshot, desktopTab/);
  assert.match(workbenchBlock, /renderPrismPage\(snapshot, desktopTab\)/);
  assert.match(workbenchBlock, /data-mobile-back-chat/);
  assert.match(main, /querySelectorAll<HTMLElement>\("\[data-mobile-workbench\]"\)/);
  assert.match(main, /querySelectorAll<HTMLElement>\("\[data-mobile-back-chat\]"\)/);
  assert.match(main, /next === "chats"/);
  assert.match(main, /renderMobileMeTab/);
  assert.match(main, /id="settings-btn"/);
  assert.match(main, /void openSettingsModal\(\)/);
  assert.match(main, /desktopTab === "contacts"/);
  assert.match(main, /renderDesktopContactsTab\(state, provider, desktopSearchQuery\)/);
});

test("R3 工作台仍走真实运营壳栏目与六地点，不复制页面", async () => {
  const mod = await load(`
    export { M3_STORE_SPACES, M3_COLUMNS, M3_PRO_SPACES, M3_BRANCHES } from "./src/prism-m3-business-shell.ts";
    export { isPrismPage, PRISM_PAGE_TABS } from "./src/prism-ui.ts";
  `);
  assert.deepEqual([...mod.M3_STORE_SPACES], ["苏杭汇", "江南公社", "海屿季", "芝小官", "PARTYKING"]);
  assert.equal(mod.M3_COLUMNS.length, 11);
  assert.ok(mod.M3_PRO_SPACES.includes("社媒观察"));
  assert.ok(mod.M3_BRANCHES.includes("星悦里") && mod.M3_BRANCHES.includes("钜潮荟"));
  assert.equal(mod.isPrismPage("prism-ops"), true);
  assert.equal(mod.isPrismPage("prism-connect"), true);
  assert.equal(mod.isPrismPage("prism-tasks"), true);
  assert.equal(mod.isPrismPage("prism-creative"), true);
  assert.equal(mod.isPrismPage("contacts"), false);
  const main = readFileSync(path.join(root, "src/main.ts"), "utf8");
  assert.doesNotMatch(main, /m4-c24-r3-ios-nav/);
  assert.match(readFileSync(path.join(root, "index.html"), "utf8"), /src="\/src\/main.ts"/);
});
