import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");

async function load(entry) {
  const dir = mkdtempSync(path.join(tmpdir(), "m4-c24-r2-"));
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

test("R2 真实渲染函数输出长数字、正负百分比和千位分隔，不只输出横杠", async () => {
  const mod = await load(`
    export { m3GlassFunnel, m3FunnelSteps, m3LiveFlowCompare } from "./src/prism-m3-business-render.ts";
    export { m3Money } from "./src/prism-m3-business-columns.ts";
    export { isPrismPage } from "./src/prism-ui.ts";
  `);
  const funnel = mod.m3GlassFunnel([
    { label: "直播曝光", value: 12345678 },
    { label: "进入直播间", value: 2345678 },
    { label: "商品曝光", value: 345678 },
    { label: "商品点击", value: 45678 },
    { label: "成交", value: 5678 },
  ]);
  assert.match(funnel, /12,345,678/);
  assert.match(funnel, /5,678/);
  assert.match(funnel, /19\.00%/);
  assert.match(funnel, /12\.43%/);
  assert.match(funnel, /m3-gfpill">—<\/i>/);
  assert.match(funnel, /成交/);

  const steps = mod.m3FunnelSteps([
    { label: "直播曝光", value: 12345678 },
    { label: "成交", value: 5678 },
  ]);
  assert.match(steps, /12,345,678/);
  assert.match(steps, /0\.05%/);

  const compare = mod.m3LiveFlowCompare({
    period: "夹具场次",
    tableSource: "内存夹具",
    funnelSource: "内存夹具",
    tableRows: [
      { label: "整场累计看播人数", current: 1234567, avg: 1500000 },
      { label: "小时观看人数", current: 88000, avg: 80000 },
    ],
    funnel: [
      { label: "直播曝光", value: 12345678 },
      { label: "进入直播间", value: 2345678 },
      { label: "商品曝光", value: 345678 },
      { label: "商品点击", value: 45678 },
      { label: "成交", value: 5678 },
    ],
  });
  assert.match(compare, /1,234,567/);
  assert.match(compare, /-17\.70%/);
  assert.match(compare, /10\.00%/);
  assert.match(compare, /5,678/);
  assert.equal(mod.m3Money(1234567.5), "¥1,234,567.5");
  assert.equal(mod.isPrismPage("contacts"), false);
  assert.equal(mod.isPrismPage("chats"), false);
  assert.equal(mod.isPrismPage("prism-tasks"), true);
});

test("R2 关闭浮层走真实 closeM3Overlays，焦点回到打开按钮", async () => {
  const mod = await load(`export { closeM3Overlays, mountM3Shell } from "./src/prism-m3-shell.ts";`);
  const focused = [];
  const navBtn = {
    attrs: { "aria-expanded": "true" },
    setAttribute(name, value) { this.attrs[name] = value; },
    focus() { focused.push("nav"); },
  };
  const menuBtn = { focus() { focused.push("menu"); } };
  const biz = {
    classList: {
      open: true,
      contains(name) { return name === "m3-open" && this.open; },
      remove(name) { if (name === "m3-open") this.open = false; },
    },
    querySelector(sel) {
      if (sel.includes("data-m3-menu")) return menuBtn;
      return null;
    },
  };
  const shell = {
    classList: {
      open: true,
      contains(name) { return name === "m3-nav-open" && this.open; },
      remove(name) { if (name === "m3-nav-open") this.open = false; },
    },
    querySelector(sel) {
      if (sel === "[data-m3-nav]") return navBtn;
      if (sel === ".m3-shell.m3-open") return biz.classList.open ? biz : null;
      return null;
    },
  };
  const doc = {
    querySelector(sel) {
      if (sel === ".desktop-shell.wx-desktop") return shell;
      return null;
    },
  };
  mod.closeM3Overlays(doc);
  assert.equal(shell.classList.open, false);
  assert.equal(navBtn.attrs["aria-expanded"], "false");
  assert.deepEqual(focused, ["nav"]);
  assert.equal(biz.classList.open, false);

  shell.classList.open = false;
  biz.classList.open = true;
  focused.length = 0;
  mod.closeM3Overlays(doc);
  assert.equal(biz.classList.open, false);
  assert.deepEqual(focused, ["menu"]);
});

test("R2 主入口源码把 contacts 交给 main 联系人页，设置按钮绑定 openSettingsModal", async () => {
  const { readFileSync } = await import("node:fs");
  const main = readFileSync(path.join(root, "src/main.ts"), "utf8");
  const ui = readFileSync(path.join(root, "src/prism-ui.ts"), "utf8");
  assert.match(main, /desktopTab === "contacts"/);
  assert.match(main, /renderDesktopContactsTab\(state, provider, desktopSearchQuery\)/);
  assert.match(main, /document\.querySelector\("#settings-btn"\)\?\.addEventListener\("click"/);
  assert.match(main, /void openSettingsModal\(\)/);
  assert.match(main, /isPrismPage\(desktopTab\) \? renderPrismPage/);
  assert.match(ui, /id="settings-btn"/);
  assert.match(ui, /data-desktop-tab="contacts"/);
});
