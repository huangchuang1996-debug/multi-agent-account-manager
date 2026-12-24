import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(p, "utf8");

test("index.html first-paint title uses 折光, not the legacy name", () => {
  const html = read("index.html");
  assert.match(html, /<title>折光<\/title>/);
  assert.equal(html.includes("叠号"), false, "index.html must not expose the legacy display name");
});

test("prism shell brand, onboarding, login help and empty states stay on 折光", () => {
  const ui = read("src/prism-ui.ts");
  assert.match(ui, /<span class="pr-brand-name">折光<\/span>/);
  assert.match(ui, /aria-label="折光主导航"/);
  assert.match(ui, /<b>三步开工<\/b>/);
  assert.match(ui, /团队模式 · 请先登录/);
  assert.match(ui, /成员在各自电脑安装同一款折光软件/);
  assert.match(ui, /暂无项目群。/);
  assert.equal(ui.includes("叠号"), false, "src/prism-ui.ts must stay free of the legacy display name");
});

test("writable brand CSS keeps the product name readable on the rail", () => {
  const css = read("src/prism-ui.css");
  assert.match(css, /\.pr-brand-name\{font-size:21px;font-weight:800/);
  assert.match(css, /\.pr-login-banner\{display:flex/);
  assert.match(css, /\.pr-onboarding\{display:flex/);
  assert.equal(css.includes("叠号"), false);
});

test("negative: a legacy HTML title would fail the first-paint contract", () => {
  const legacy = "<title>叠号</title>";
  assert.equal(/<title>折光<\/title>/.test(legacy), false);
  assert.equal(legacy.includes("叠号"), true);
});
