import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { build } from "esbuild";

// H51Z2 统一入口回归：CLI 经正式宿主（createH49ProductionVerifyPorts）出裁决，
// 文件=一次完整读取；ok:false/负数/缺行号/重复行号拒；mock 不确认；毫秒日期归一。
const SCRIPT = path.resolve("scripts/h49-verify-feed-entry.mjs");
const DAY = "2026-12-19";
const r = await build({ stdin: { contents: 'export {h49DailyExpectations} from "./src/prism-h49-verify-host";', resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "esm" });
const p = await import("data:text/javascript;base64," + Buffer.from(r.outputFiles[0].contents).toString("base64"));
const fields = ["门店", "平台", "业务日期", "曝光人数", "新增收藏", "新增评价", "来源"];
const rows = p.h49DailyExpectations(DAY).map(({ locator: l }) => [l.store, l.platform, DAY, 100, 11, 3, "prism-controlled"]);
const ids = rows.map((_, i) => "rec" + i);
const run = (payload, extra = []) => {
  const res = spawnSync(process.execPath, [SCRIPT, "--day", DAY, "--feishu", "/dev/stdin", ...extra], { input: JSON.stringify(payload), encoding: "utf8", timeout: 60_000 });
  return { code: res.status, stderr: res.stderr, json: () => JSON.parse(res.stdout) };
};
const env = (data, record_id_list = ids, ok = true) => ({ ok, data: { fields, data, record_id_list } });

test("H51Z2 CLI 对照：经正式宿主十渠道 confirmed，单次读取", () => {
  const o = run(env(rows));
  assert.equal(o.code, 0, o.stderr);
  const j = o.json();
  assert.equal(j.verdict, "confirmed");
  assert.equal(j.feishuSummary.ok, 10);
  assert.equal(j.invokes, 1, "一份导出=一次完整读取");
  assert.equal(j.feedRows.length, 10);
});

test("H51Z2 CLI 拒：ok:false / 负数 / 缺行号 / 重复行号 / 空格行号 / 截断日期", () => {
  for (const [name, payload, re] of [
    ["ok:false", env(rows, ids, false), /ok=false/],
    ["负数", env(rows.map((a) => a.with(3, -2))), /负数/],
    ["缺行号", env(rows, []), /缺行号/],
    ["重复行号", env(rows, ids.map(() => "rec1")), /重复/],
    ["空格行号", env(rows, ids.map((x, i) => i === 3 ? " " : x)), /行号/],
    ["null行号", env(rows, ids.map((x, i) => i === 3 ? null : x)), /行号/],
    ["截断日期", env(rows.map((a) => a.with(2, DAY + "9"))), /业务日期非法/],
    ["小数", env(rows.map((a) => a.with(4, 1.5))), /非整数/],
  ]) {
    const o = run(payload);
    assert.equal(o.code, 2, `${name} 应拒绝`);
    assert.match(o.stderr, re, name);
  }
});

test("H51Z2 CLI 模拟/人工/空来源：不确认，--require-pass 非零退出", () => {
  for (const src of ["mock-readback", "manual", ""]) {
    const o = run(env(rows.map((a) => a.with(6, src))));
    assert.equal(o.code, 0);
    const j = o.json();
    assert.equal(j.verdict, "not-confirmed", `来源 ${src}`);
    assert.equal(j.feishuSummary.ok, 0);
    assert.equal(j.invokes, 1);
    assert.equal(run(env(rows.map((a) => a.with(6, src))), ["--require-pass", "1"]).code, 3);
  }
});

test("H51Z2 CLI 毫秒日期：北京时间归一为当日并确认", () => {
  const o = run(env(rows.map((a) => a.with(2, Date.parse(DAY + "T01:00:00Z")))));
  assert.equal(o.code, 0, o.stderr);
  assert.equal(o.json().verdict, "confirmed");
});

test("H51Z2 CLI 平铺矩阵与行对象数组：同一宿主裁决", () => {
  const flat = run({ fields, data: rows, record_id_list: ids });
  assert.equal(flat.json().verdict, "confirmed");
  const arr = run(rows.map((a, i) => ({ 记录ID: ids[i], ...Object.fromEntries(fields.map((f, k) => [f, a[k]])) })));
  assert.equal(arr.json().verdict, "confirmed");
});
