// H51G1 真实调用装配虚构回归:
// 宿主 loadReviewBatch 可绑定 → 旧Windows snake台账合成 + 已回查证明映射
// → 批次核对 → 终态适配。缺平台可见证据不得算通过;未知两条只回查不发送。
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const r = await build({stdin: {
  contents: 'export * from "./src/prism-review-terminal-adapter";',
  resolveDir: process.cwd(),
}, bundle: true, write: false, platform: "node", format: "esm"});
const mod = await import("data:text/javascript;base64," + Buffer.from(r.outputFiles[0].contents).toString("base64"));
const { runReviewTerminalAssembly, normalizeWindowsLedger, mapRecheckProofs, MAINLINE_ASSEMBLY_PATCH } = mod;

const NOW = Date.parse("2026-12-20T23:30:00+08:00");
const T = (hm) => `2026-12-20T${hm}:00+08:00`;
const MS = (hm) => Date.parse(T(hm));

// 宿主原始数据(虚构): snake 平铺旧Windows行 + 已嵌套行 + 回查证明
function hostRaw() {
  return {
    windowsLedger: {
      // snake 平铺(旧Windows格式): 身份字段在顶层
      w1: { store_id: "苏杭汇", platform: "美团经营宝", review_id: "W1", original_version: "v1",
        job_id: "batch-2026-12-20", submitted_at: T("21:32"), displayed_at: T("21:38"), display_digest: "dg-W1" },
      // 已嵌套行原样透传
      w2: { review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v1", review_id: "W2" },
        job_id: "batch-2026-12-20", submitted_at: T("21:40") },
      wbad: { foo: "bar" }, // 非台账行→skipped
    },
    replies: {
      n4: { review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v1", review_id: "N4" },
        job_id: "batch-2026-12-20", state: "sent", updated_at: T("22:00") },
      n6: { review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v1", review_id: "N6" },
        job_id: "batch-2026-12-20", state: "sent", updated_at: T("22:05") },
      n7: { review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v1", review_id: "N7" },
        job_id: "batch-2026-12-20", state: "sent", updated_at: T("22:06") },
      n8: { review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v1", review_id: "N8" },
        job_id: "batch-2026-12-20", submitted_at: T("21:33"), displayed_at: T("21:41"), display_digest: "dg-N8" },
    },
    recheckProofs: [
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "N4", type: "manual_reply",
        at: "2026-12-19T22:30:00+08:00", batchDay: "2026-12-19", ref: "mr-N4" },      // 跨批次人工已回
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "W1", type: "visible", digest: "dg-W1", observedAtMs: MS("22:00") },
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "W2", type: "not_visible", observedAtMs: MS("22:30") },
      { platform: "美团经营宝", type: "visible" },                                    // 无效证明→rejected
    ],
    readback: [],
    now: NOW,
  };
}

test("装配: snake台账合成+证明映射,通过纪律与未知只回查", async () => {
  // 宿主可绑定端口——异步函数,签名同 F verify-host 的 loadReviewBatch
  const loadReviewBatch = async () => hostRaw();
  const asm = await runReviewTerminalAssembly(loadReviewBatch, { now: NOW });

  // 合成输入可查: w1 已提升为嵌套行
  assert.equal(asm.input.replies.w1.review.review_id, "W1");
  assert.equal(asm.input.replies.w1.submitted_at, T("21:32"));
  assert.deepEqual(asm.ledgerSkipped, [{ key: "wbad", reason: "not_windows_ledger_row" }]);

  const by = new Map(asm.terminal.entries.map((e) => [e.reviewId, e]));
  // W1: 展示+探针同摘要 → 通过
  assert.equal(by.get("W1").terminal, "visible_confirmed");
  // N4: 跨批次人工已回 → 通过(终态)
  assert.equal(by.get("N4").terminal, "manual_replied");
  assert.equal(by.get("N4").manualReply.crossBatch, true);
  // W2: 实测不可见 → 失败类,不通过
  assert.equal(by.get("W2").terminal, "not_visible");
  assert.equal(by.get("W2").action, "hold_manual");
  // N8: 已展示但缺平台可见证据 → 不得算通过
  assert.equal(by.get("N8").terminal, "displayed_unprobed");
  assert.equal(by.get("N8").action, "verify_readonly");
  // 未知两条: 只回查,绝不触发发送
  for (const id of ["N6", "N7"]) {
    assert.equal(by.get(id).action, "verify_readonly");
    assert.equal(by.get(id).resendAllowed, false);
    assert.ok(!asm.pass.passedKeys.includes(by.get(id).key));
  }

  // 通过纪律: W1 本批次通过;N4 人工已回=跳过(不计通过);ok=false(有 blocked 与 rejected)
  assert.equal(asm.pass.counts.total, 6);
  assert.equal(asm.pass.counts.passed, 1);
  assert.equal(asm.pass.counts.skipped, 1);
  assert.equal(asm.pass.counts.blocked, 4);
  assert.equal(asm.pass.counts.rejected, 2); // 无效证明1 + wbad行1
  assert.equal(asm.pass.ok, false);
  assert.deepEqual(asm.pass.passedKeys, [by.get("W1").key]);
  assert.deepEqual(asm.pass.skippedKeys, [by.get("N4").key]);
  assert.deepEqual(asm.pass.blocked.map((b) => b.reviewId).sort(), ["N6", "N7", "N8", "W2"]);
  assert.equal(asm.terminal.resendAllowed, false);
});

test("装配: 全部达终态且零拒绝才 ok", async () => {
  const raw = hostRaw();
  // 只留可通过的两条: W1(探针可见)+N4(人工已回)
  raw.windowsLedger = { w1: raw.windowsLedger.w1 };
  raw.replies = { n4: raw.replies.n4 };
  raw.recheckProofs = raw.recheckProofs.filter((p) => p.reviewId === "W1" || p.reviewId === "N4");
  const asm = await runReviewTerminalAssembly(async () => raw, { now: NOW });
  assert.equal(asm.pass.counts.total, 2);
  assert.equal(asm.pass.counts.passed, 1);  // W1 本批次可见已证
  assert.equal(asm.pass.counts.skipped, 1); // N4 人工已回跳过
  assert.equal(asm.pass.counts.rejected, 0);
  assert.equal(asm.pass.ok, true);
});

test("合成与映射单元行为: 嵌套透传/snake提升/证明类型分发", () => {
  const norm = normalizeWindowsLedger({
    a: { review: { store_id: "X", platform: "P", review_id: "R1" }, submitted_at: T("21:30") },
    b: { store_id: "X", platform: "P", review_id: "R2", state: "sent", updated_at: T("22:00") },
    c: null,
  });
  assert.equal(norm.rows.a.review.review_id, "R1");            // 嵌套透传
  assert.equal(norm.rows.b.review.review_id, "R2");            // snake 提升
  assert.equal(norm.rows.b.review.store_id, "X");
  assert.equal(norm.rows.b.state, "sent");                     // 外层字段保留
  assert.deepEqual(norm.skipped, [{ key: "c", reason: "row_invalid" }]);

  const mp = mapRecheckProofs([
    { storeId: "X", platform: "P", reviewId: "R1", type: "人工回复", atMs: MS("21:00") },
    { store_id: "X", platform: "P", review_id: "R2", type: "visible", at: T("22:00"), digest: "dg" },
    { storeId: "X", platform: "P", reviewId: "R3", type: "???", atMs: 1 },
  ]);
  assert.equal(mp.manualReplies.length, 1);
  assert.equal(mp.probes.length, 1);
  assert.equal(mp.probes[0].visible, true);
  assert.deepEqual(mp.rejected, [{ index: 2, reason: "proof_type_unknown" }]);

  assert.ok(MAINLINE_ASSEMBLY_PATCH.includes("runReviewTerminalAssembly"));
});

// ─── H51G2: B review-reply-ledger.json 真实形状(虚构值)可接性 ───
const DAY_RE = /^20\d\d-\d\d-\d\d$/;
const NOW_REAL = Date.parse("2026-12-20T09:00:00+08:00"); // 近一次批次业务日 12-19
const realReview = (review_id) => ({ platform: "douyin", merchant_subject: "merchant-fictional",
  entity_id: "fictional-store", review_id, revision: 3 });
function realLedger() {
  return {
    "row-early": { sha256: "a1b2c3", review: realReview("fictional-early"), state: "displayed",
      reserved_at: "2026-12-19T22:42:51.144386+00:00", updated_at: "2026-12-19T22:42:58+00:00",
      evidence: { path: "evidence/fictional-early.png", note: "MUST-DROP" }, body: "CUSTOMER-TEXT-MUST-DROP" },
    "row-timeout-a": { sha256: "t0a", review: realReview("fictional-timeout-a"), state: "submission_unknown",
      reserved_at: "2026-12-19T14:20:00Z", updated_at: "2026-12-19T14:30:00Z" },
    "row-timeout-b": { sha256: "t0b", review: realReview("fictional-timeout-b"), state: "submission_unknown",
      reserved_at: "2026-12-19T14:21:00Z" },                                   // 缺 updated_at 也不得落成可发送预留
    "row-manual": { sha256: "m01", review: { ...realReview("fictional-manual"), unique_locator: "LOC-RAW-M" },
      state: "pending", reserved_at: "2026-12-19T14:22:00Z", updated_at: "2026-12-19T14:32:00Z" },
  };
}
const realHost = (proofs) => async () => ({
  windowsLedger: realLedger(), recheckProofs: proofs, now: NOW_REAL,
  batchId: "fictional-batch-2026-12-19-2130", businessDay: "2026-12-19",
});

test("H51G2 真实台账: 无回查证明时 2 条结果未知只回查、不发送,旧程序展示缺批次不通过", async () => {
  const asm = await runReviewTerminalAssembly(realHost([]), { now: NOW_REAL });
  assert.equal(asm.terminal.entries.length, 4);                     // entity_id/revision 已合成,无行被跳过
  assert.equal(asm.verify.skipped.length, 0);
  const by = new Map(asm.terminal.entries.map((e) => [e.reviewId, e]));
  assert.equal(by.get("fictional-timeout-a").replyVersion, "rev3");
  const rows = new Map(asm.verify.rows.map((r) => [r.reviewId, r]));
  for (const id of ["fictional-timeout-a", "fictional-timeout-b"]) {
    assert.equal(rows.get(id).stage, "status_unknown");           // submission_unknown → 状态未明,绝非预留
    assert.equal(rows.get(id).sendAllowed, false);
    assert.equal(by.get(id).action, "verify_readonly");
    assert.equal(by.get(id).resendAllowed, false);
  }
  assert.equal(rows.get("fictional-early").batchBinding, "missing_batch");
  const feed = new Map(asm.reviewsFeed.entries.map((e) => [e.reviewId, e]));
  assert.equal(feed.get("fictional-timeout-a").stageLabel, "结果未知·只回查");
  assert.equal(feed.get("fictional-early").stage, "status_unknown");
  for (const e of asm.reviewsFeed.entries) {
    assert.notEqual(e.stage, "displayed");                         // 缺批次/缺可见证据: 一条都不显示通过
    assert.notEqual(e.stage, "reserved");
    assert.equal(e.sendAllowed, false);
  }
  assert.equal(asm.pass.counts.passed, 0);
  assert.equal(asm.pass.ok, false);
  // F 消费端读取口径: 顶层 batchDay + reviewsFeed.entries + missing[].item
  assert.ok(DAY_RE.test(asm.batchDay) && asm.batchDay === "2026-12-19");
  assert.ok(asm.reviewsFeed.entries.every((e) => e.storeId && e.platform && e.stage));
  const items = new Set(asm.missing.map((m) => m.item));
  assert.ok(items.has("missing_submit_time") && items.has("batch_unbound") && items.has("missing_visibility_proof"));
  // 脱敏: 正文、evidence.path、原始定位值、商户主体不出装配层
  const json = JSON.stringify(asm);
  for (const bad of ["CUSTOMER-TEXT", "MUST-DROP", "evidence/fictional", "LOC-RAW", "merchant-fictional"]) {
    assert.ok(!json.includes(bad), bad);
  }
});

test("H51G2 真实台账: 回查证明下未知只读核销、人工回复跳过,均不计通过且不重发", async () => {
  const at = Date.parse("2026-12-20T08:00:00+08:00");
  const asm = await runReviewTerminalAssembly(realHost([
    { entity_id: "fictional-store", platform: "douyin", review_id: "fictional-timeout-a", revision: 3,
      type: "visible", digest: "dg-ta", observedAtMs: at },                       // 未知后回查可见
    { entity_id: "fictional-store", platform: "douyin", review_id: "fictional-timeout-b", revision: 3,
      type: "not_visible", observedAtMs: at },                                    // 未知后回查仍不可见
    { entity_id: "fictional-store", platform: "douyin", review_id: "fictional-early", revision: 3,
      type: "visible", digest: "dg-early", observedAtMs: at },                    // 旧程序展示且可见,但无批次
    { entity_id: "fictional-store", platform: "douyin", review_id: "fictional-manual",
      type: "manual_reply", at: "2026-12-19T22:00:00+08:00", ref: "mr-01" },      // 人工已回
  ]), { now: NOW_REAL });
  const by = new Map(asm.terminal.entries.map((e) => [e.reviewId, e]));
  assert.equal(by.get("fictional-timeout-a").terminal, "unknown_then_visible");
  assert.equal(by.get("fictional-timeout-b").action, "verify_readonly");        // 不可见仍只回查,不转人工发送
  assert.notEqual(by.get("fictional-timeout-b").terminal, "not_visible");
  assert.equal(by.get("fictional-manual").terminal, "manual_replied");
  assert.equal(by.get("fictional-early").terminal, "visible_confirmed");
  assert.deepEqual(asm.pass.passedKeys, []);                                      // 缺批次: 可见也不算通过
  assert.deepEqual(asm.pass.skippedKeys.map((k) => k.split("|")[2]).sort(), ["fictional-manual", "fictional-timeout-a"]);
  const early = asm.pass.blocked.find((b) => b.reviewId === "fictional-early");
  assert.ok(early.reasons.includes("batch_not_passed:缺批次依据"));
  const feed = new Map(asm.reviewsFeed.entries.map((e) => [e.reviewId, e]));
  assert.equal(feed.get("fictional-manual").stageLabel, "人工已回·跳过");
  assert.equal(feed.get("fictional-timeout-a").stageLabel, "未知后回查可见·只读核销");
  assert.equal(feed.get("fictional-early").stageLabel, "可见但不计本批次·缺批次依据");
  assert.equal(asm.pass.ok, false);
  assert.equal(asm.terminal.resendAllowed, false);
  for (const e of asm.reviewsFeed.entries) assert.equal(e.sendAllowed, false);
});

test("H51G2 跨批复用经装配: 12/18 证据挂 12/19 任务号不通过;宿主任务号不符不通过", async () => {
  const NOW19 = Date.parse("2026-12-19T23:30:00+08:00");
  const R = (review_id, over) => ({ review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v1", review_id }, ...over });
  const replies = {
    c1: R("C1", { job_id: "batch-2026-12-19", submitted_at: "2026-12-18T21:40:00+08:00",
      displayed_at: "2026-12-18T21:48:00+08:00", display_digest: "dg-C1" }),
    c2: R("C2", { job_id: "batch-2026-12-19", submitted_at: "2026-12-19T21:35:00+08:00",
      displayed_at: "2026-12-19T21:40:00+08:00", display_digest: "dg-C2" }),
  };
  const probes = ["C1", "C2"].map((id) => ({ storeId: "苏杭汇", platform: "美团经营宝", reviewId: id,
    type: "visible", digest: `dg-${id}`, observedAtMs: Date.parse("2026-12-19T22:30:00+08:00") }));
  const asm = await runReviewTerminalAssembly(async () => ({ replies, recheckProofs: probes, now: NOW19,
    batchId: "batch-2026-12-19", businessDay: "2026-12-19" }), { now: NOW19 });
  assert.deepEqual(asm.pass.passedKeys.map((k) => k.split("|")[2]), ["C2"]);
  const c1 = asm.pass.blocked.find((b) => b.reviewId === "C1");
  assert.ok(c1.reasons.includes("batch_not_passed:跨批复用"));
  assert.equal(asm.verify.counts.displayed, 1);

  const rerun = await runReviewTerminalAssembly(async () => ({ replies: { c2: replies.c2 }, recheckProofs: probes.slice(1),
    now: NOW19, batchId: "batch-2026-12-19-rerun", businessDay: "2026-12-19" }), { now: NOW19 });
  assert.deepEqual(rerun.pass.passedKeys, []);
  assert.ok(rerun.pass.blocked[0].reasons.includes("batch_not_passed:任务号不符"));
});
