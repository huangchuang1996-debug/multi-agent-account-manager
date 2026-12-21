// H49-G 1742G 终态只读适配虚构回归:
// 已展示核平台终态 / 超时只回查 / 人工已回跨批次永不重发 /
// 探针前置校验与冲突 / 重启重算稳定 / 零 Node 依赖可进 WebView。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { build } from "esbuild";

const r = await build({stdin: {
  contents: 'export * from "./src/prism-review-terminal-adapter"; export * from "./src/prism-review-batch-verify";',
  resolveDir: process.cwd(),
}, bundle: true, write: false, platform: "node", format: "esm"});
const mod = await import("data:text/javascript;base64," + Buffer.from(r.outputFiles[0].contents).toString("base64"));
const { verifyReviewBatch, adaptTerminalStates, assertTerminalPlanSafe, TERMINAL_ADAPTER_WIRING_GAPS } = mod;

const NOW = Date.parse("2026-12-20T23:30:00+08:00");
const T = (hm) => `2026-12-20T${hm}:00+08:00`;
const nrow = (review_id, rowOver = {}) => ({
  review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v1", review_id },
  job_id: "batch-2026-12-20", ...rowOver,
});

function fixture() {
  return {
    replies: {
      n1: nrow("N1", { submitted_at: T("21:32"), displayed_at: T("21:38"), display_digest: "dg-N1" }),
      n2: nrow("N2", { submitted_at: T("21:40"), displayed_at: T("21:48"), display_digest: "dg-N2" }),
      n3: nrow("N3", { submitted_at: T("21:50") }),                       // 已发未证且超时
      n4: nrow("N4", { state: "sent", updated_at: T("22:00") }),          // 未知——但人工已回
      n5: nrow("N5", { submitted_at: T("21:42") }),                       // 已发,实测不可见
      n6: nrow("N6", { submitted_at: T("21:36"), displayed_at: T("21:44"), display_digest: "dg-N6" }),
      n7: nrow("N7", { state: "sent", updated_at: T("22:05") }),          // 未知,探针却可见
      n8: nrow("N8", { submitted_at: T("21:33"), displayed_at: T("21:41"), display_digest: "dg-N8" }),
      n9: nrow("N9", { submitted_at: T("21:45"), displayed_at: T("21:52"), display_digest: "dg-N9" }),
      n10: nrow("N10", { state: "sent", updated_at: T("22:10") }),        // 未知——人工同批次已回
    },
    readback: [],
    manualReplies: [
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "N4",
        atMs: Date.parse("2026-12-19T22:30:00+08:00"), batchDay: "2026-12-19", ref: "mr-N4" }, // 跨批次人工已回
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "N10",
        atMs: Date.parse(T("22:20")), batchDay: "2026-12-20", ref: "mr-N10" },                  // 同批次人工已回
      { storeId: "", platform: "美团经营宝", reviewId: "BAD", atMs: 0 },                        // 无效登记
    ],
    probes: [
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "N1", visible: true, digest: "dg-N1", observedAtMs: Date.parse(T("22:00")) },
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "N5", visible: false, observedAtMs: Date.parse(T("22:30")) },
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "N6", visible: false, observedAtMs: Date.parse(T("22:31")) },
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "N7", visible: true, digest: "dg-x", observedAtMs: Date.parse(T("22:32")) },
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "N8", visible: true, observedAtMs: Date.parse(T("22:33")) }, // 缺摘要
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "N9", visible: true, digest: "dg-N9", observedAtMs: Date.parse(T("21:00")) }, // 早于提交→拒绝
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "GHOST", visible: true, observedAtMs: Date.parse(T("22:40")) }, // 无对应键
    ],
  };
}

const byReview = (plan) => new Map(plan.entries.map((e) => [e.reviewId, e]));

test("终态适配: 已展示/超时/人工已回跨批次/探针冲突分列,全程不重发", () => {
  const verify = verifyReviewBatch({ replies: fixture().replies, readback: [], now: NOW });
  const fx = fixture();
  const plan = adaptTerminalStates({ verify, manualReplies: fx.manualReplies, probes: fx.probes, now: NOW });
  const by = byReview(plan);

  // 已展示+探针同摘要可见 → 平台终态证实
  assert.equal(by.get("N1").terminal, "visible_confirmed");
  assert.equal(by.get("N1").action, "skip_terminal");
  // 已展示无探针 / 探针缺摘要 / 探针被拒 → 待核
  assert.equal(by.get("N2").terminal, "displayed_unprobed");
  assert.equal(by.get("N8").terminal, "displayed_unprobed");
  assert.deepEqual(by.get("N8").reasons, ["missing_visibility_digest"]);
  assert.equal(by.get("N9").terminal, "displayed_unprobed");
  // 超时未决 → 只回查
  assert.equal(by.get("N3").terminal, "timeout_pending");
  assert.equal(by.get("N3").action, "verify_readonly");
  // 人工已回跨批次 → 终态,永不重发
  const n4 = by.get("N4");
  assert.equal(n4.terminal, "manual_replied");
  assert.equal(n4.manualReply.crossBatch, true);
  assert.equal(n4.manualReply.batchDay, "2026-12-19");
  assert.equal(by.get("N10").terminal, "manual_replied");
  assert.equal(by.get("N10").manualReply.crossBatch, false);
  // 已提交但实测不可见 → 失败类人工处置
  assert.equal(by.get("N5").terminal, "not_visible");
  assert.equal(by.get("N5").action, "hold_manual");
  // 台账展示 vs 实测不可见 → 冲突
  assert.equal(by.get("N6").terminal, "probe_conflict");
  assert.deepEqual(by.get("N6").reasons, ["probe_contradicts_displayed"]);
  // 结果未知 + 回查可见(有摘要) → 只读核销(H51G2 纠正: W03 对"未知+可见"判未明而非冲突),永不重发
  assert.equal(by.get("N7").terminal, "unknown_then_visible");
  assert.equal(by.get("N7").action, "skip_terminal");
  assert.deepEqual(by.get("N7").reasons, ["unknown_recheck_visible"]);
  assert.equal(by.get("N7").resendAllowed, false);

  // 计数
  assert.equal(plan.counts.total, 10);
  assert.equal(plan.counts.visible_confirmed, 1);
  assert.equal(plan.counts.displayed_unprobed, 3);
  assert.equal(plan.counts.timeout_pending, 1);
  assert.equal(plan.counts.manual_replied, 2);
  assert.equal(plan.counts.not_visible, 1);
  assert.equal(plan.counts.probe_conflict, 1);
  assert.equal(plan.counts.unknown_then_visible, 1);

  // 探针前置校验与无效输入
  const reasons = plan.rejected.map((x) => x.reason).sort();
  assert.deepEqual(reasons, ["manual_invalid", "probe_before_submission", "probe_unmatched"]);
  assert.equal(plan.unmatchedProbes, 1);

  // 任何层级不重发 + 安全断言通过
  assert.equal(plan.resendAllowed, false);
  for (const e of plan.entries) assert.equal(e.resendAllowed, false);
  assert.equal(assertTerminalPlanSafe(plan), true);
});

test("跨批次不重发: 人工已回覆盖同评价任意版本/批次的行", () => {
  const fx = fixture();
  // 同一评价 N4 在 12-21 批次又出现一行(v2)——人工 12-19 已回仍覆盖
  const replies = { ...fx.replies,
    n4b: { review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v2", review_id: "N4" },
      job_id: "batch-2026-12-21", state: "sent", updated_at: "2026-12-21T22:00:00+08:00" } };
  const verify = verifyReviewBatch({ replies, readback: [], now: NOW });
  const plan = adaptTerminalStates({ verify, manualReplies: fx.manualReplies, probes: [], now: NOW });
  const n4rows = plan.entries.filter((e) => e.reviewId === "N4");
  assert.equal(n4rows.length, 2);
  for (const e of n4rows) {
    assert.equal(e.terminal, "manual_replied");
    assert.equal(e.resendAllowed, false);
  }
});

test("重启重算: 同输入两次输出一致;篡改计划被安全断言拒绝", () => {
  const fx = fixture();
  const verify = verifyReviewBatch({ replies: fx.replies, readback: [], now: NOW });
  const mk = () => adaptTerminalStates({ verify, manualReplies: fx.manualReplies, probes: fx.probes, now: NOW });
  assert.deepEqual(JSON.parse(JSON.stringify(mk())), JSON.parse(JSON.stringify(mk())));
  const bad = mk();
  bad.entries[0] = { ...bad.entries[0], resendAllowed: true };
  assert.throws(() => assertTerminalPlanSafe(bad), /UNSAFE_TERMINAL_PLAN|unsafe terminal plan/);
});

test("WebView 安全: 模块零 Node 依赖,接线缺口说明存在", () => {
  const src = fs.readFileSync("src/prism-review-terminal-adapter.ts", "utf8");
  assert.ok(!/from\s+["']node:/.test(src), "不得 import node:*");
  assert.ok(!/require\(/.test(src), "不得 require");
  assert.ok(!/createHash/.test(src), "不得用 node:crypto 指纹");
  assert.ok(TERMINAL_ADAPTER_WIRING_GAPS.includes("manualReplies"));
});
