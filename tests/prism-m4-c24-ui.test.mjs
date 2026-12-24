import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(path.join(root, "src/prism-business.css"), "utf8");
const shell = readFileSync(path.join(root, "src/prism-m3-shell.ts"), "utf8");
const shellCss = readFileSync(path.join(root, "src/prism-m3-shell.css"), "utf8");

test("M4-C24 390 侧栏不贴边、有遮罩、收起钮可见", () => {
  assert.match(css, /@media \(max-width: 1050px\)[\s\S]*\.m3-shell \{ overflow: visible; \}/);
  assert.match(css, /\.m3-aside \{ position: fixed; inset: 72px auto 12px 12px;/);
  assert.match(css, /\.m3-shell\.m3-open::after \{ content: ""; position: fixed; inset: 0; z-index: 35;/);
  assert.match(css, /\.m3-brand-fold \{ display: inline-flex; align-items: center; justify-content: center; min-width: 40px; min-height: 40px; \}/);
});

test("M4-C24 直播末层转化 pill 不被 overflow 裁切", () => {
  const bar = css.match(/\/\* R3 实拍版漏斗条[\s\S]*?\.m3-gfbar \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.match(bar, /overflow: visible;/);
  assert.doesNotMatch(bar, /overflow: hidden;/);
  assert.match(css, /\.m3-gfpill \{[^}]*flex: none;[^}]*white-space: nowrap;/);
  assert.match(css, /\.m3-gfval \{[^}]*flex: none;/);
  assert.match(css, /\.m3-gfunnel \{ width: min\(100%, 420px\); \}/);
});

test("M4-C24 11 栏横排并给末栏滚动余量", () => {
  assert.match(css, /\.m3-tabs \{[^}]*overflow-x: auto;[^}]*scroll-padding-inline: 18px;/);
  assert.match(css, /\.m3-tab \{[\s\S]*flex: none; min-width: max-content;[\s\S]*writing-mode: horizontal-tb;/);
  assert.match(css, /\.m3-tab\.on \{[^}]*background: #1462ec12;/);
});

test("M4-C24 外壳可关经营侧栏且不改经营 TS", () => {
  assert.match(shell, /querySelector\("\.m3-shell\.m3-open"\)\?\.classList\.remove\("m3-open"\)/);
  assert.match(shell, /target\.closest\("\.m3-aside"\) \|\| target\.closest\("\[data-m3-menu\]"\)/);
  assert.match(shellCss, /\.wx-desktop\.m3-ops-focus \.m3-nav-toggle \{display:none\}/);
});

test("M4-C24 模型失败态不把异常原文写到界面", () => {
  const model = readFileSync(path.join(root, "src/prism-model-center.ts"), "utf8");
  assert.match(model, /无法读取模型配置。请稍后重试，或检查本机模型连接。/);
  assert.doesNotMatch(model, /无法读取模型配置。" \+ String\(error\)/);
});

test("M4-C24 空数据与来源时间样式可辨", () => {
  assert.match(css, /\.m3-quad-item\.missing \{ border-style: dashed;/);
  assert.match(css, /\.m3-srcnote \{[^}]*font-weight: 500;/);
  assert.match(css, /\.m3-empty \{/);
});
