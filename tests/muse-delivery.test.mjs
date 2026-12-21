import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const source = readFileSync("src-tauri/src/session_manager/webview_scripts.rs", "utf8");
const start = source.indexOf("const museDelivery = () =>");
const end = source.indexOf("const displayName =", start);
assert.ok(start > 0 && end > start);
const probe = source.slice(start, end) + "museDelivery()";
function signal(label, {host = "muse.ai", online = true, hidden = false, excluded = false,
                         visible = true, tail = false, pending = false, busy = false, age = 9000} = {}) {
  const el = {
    childElementCount: 0,
    firstChild: {nodeValue: label},
    closest: () => excluded,
    getAttribute: () => null,
    getClientRects: () => visible ? [{}] : []
  };
  return runInNewContext(probe, {
    host, navigator: {onLine: online},
    document: {hidden, querySelectorAll: sel => sel.startsWith("span,") === tail ? [el] : []},
    window: {__maamWebReplyTracker: {pending, sawBusy: busy, sentAt: Date.now() - age}}
  });
}
test("separate offline, failed, waiting, and warmup signals", () => {
  assert.equal(signal("", {online:false}), 1);
  assert.equal(signal("网络连接失败"), 2);
  assert.equal(signal("仍在发送中…"), 3);
  assert.equal(signal("deepseek 正在预热"), 4);
  assert.equal(signal("Still sending..."), 3);
  assert.equal(signal("已连接"), 0);
});
test("ignore non-Muse, hidden, quoted, typing and unrelated text", () => {
  assert.equal(signal("连接失败", {host:"othermuse.ai"}), 0);
  for (const opts of [{hidden:true}, {visible:false}, {excluded:true}]) {
    assert.equal(signal("连接失败",opts), 0);
  }
  for (const label of ["Assistant 正在输入","正在工作","如何处理连接失败","账号未登录"]) {
    assert.equal(signal(label), 0);
  }
});
test("inspect plain status text only on slow, unanswered sends", () => {
  const opts = {tail:true,pending:true};
  assert.equal(signal("仍在发送中", opts), 3);
  for (const change of [{age:500}, {busy:true}, {pending:false}]) {
    assert.equal(signal("仍在发送中", {...opts,...change}), 0);
  }
});
