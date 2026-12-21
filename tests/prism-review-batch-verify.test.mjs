// H45G 1455G/1506G 评价回复批次核对消费层虚构回归:
// 应发/实发/展示/未明分列;2 条终态未知绝不重发;提交时间与平台展示分离;
// 超时后重启查询只复核;面板 reviews 输入结构兼容;精确缺项。
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const r = await build({stdin: {
  contents: 'export * from "./src/prism-review-batch-verify"; export * from "./src/prism-review-receipt-audit";',
  resolveDir: process.cwd(),
}, bundle: true, write: false, platform: "node", format: "esm"});
const mod = await import("data:text/javascript;base64," + Buffer.from(r.outputFiles[0].contents).toString("base64"));
const { verifyReviewBatch, latestBatchDay, REVIEW_BATCH_VERIFY_EXAMPLE } = mod;

const NOW = Date.parse("2026-12-20T23:30:00+08:00"); // 当日 23:30 ≥21:30 → 批次业务日 12-20

const nrow = (review, over = {}) => ({
  review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v1", ...review },
  job_id: "batch-2026-12-20", ...over,
});

// 虚构批次台账 + 平台回读——含原账本 2 条"声称已发仅 updated_at"终态未知
function fixture() {
  return {
    replies: {
      // N1 窗口内展示: 提交21:32 展示21:38(<10min)
      r1: nrow({ review_id: "N1" }, {
        reserved_at: "2026-12-20T21:28:00+08:00", submitted_at: "2026-12-20T21:32:00+08:00",
        displayed_at: "2026-12-20T21:38:00+08:00", evidence: { path: "docs/n1.txt", digest: "dg-N1" } }),
      // N2 提交21:33 台账无展示;回读22:10确认展示 → 超时后展示
      r2: nrow({ review_id: "N2" }, {
        reserved_at: "2026-12-20T21:29:00+08:00", submitted_at: "2026-12-20T21:33:00+08:00" }),
      // N3 跨日: 前日23:40预留,当日21:31提交21:39展示
      r3: nrow({ review_id: "N3" }, {
        reserved_at: "2026-12-19T23:40:00+08:00", submitted_at: "2026-12-20T21:31:00+08:00",
        displayed_at: "2026-12-20T21:39:00+08:00", display_digest: "dg-N3" }),
      // N4 已发但展示未证: 回读确认未展示
      r4: nrow({ review_id: "N4" }, {
        reserved_at: "2026-12-20T21:30:00+08:00", submitted_at: "2026-12-20T21:40:00+08:00" }),
      // N5 冲突: 已展示与"已证实未执行"并存
      r5: nrow({ review_id: "N5" }, {
        submitted_at: "2026-12-20T21:36:00+08:00", displayed_at: "2026-12-20T21:45:00+08:00",
        failed_at: "2026-12-20T21:50:00+08:00", not_executed: true, display_digest: "dg-N5" }),
      // N6/N7 原账本 2 条终态未知: state=sent 仅 updated_at,无提交时刻
      r6: nrow({ review_id: "N6" }, { state: "sent", updated_at: "2026-12-20T22:00:00+08:00" }),
      r7: nrow({ review_id: "N7" }, { state: "sent", updated_at: "2026-12-20T22:05:00+08:00" }),
      // N8 应发未发: 已预留无发送事实
      r8: nrow({ review_id: "N8" }, { reserved_at: "2026-12-20T21:29:00+08:00" }),
      // N9 双验证缺 review_id + 宿主稳定键 → anon 独立键,回读确认展示
      r9: nrow({ review_id: null, unique_locator: "LOC-RAW-9", locator_unique_verified: true,
        identity_verified: true, stable_key: "sk-b9" }, {
        reserved_at: "2026-12-20T21:30:00+08:00", submitted_at: "2026-12-20T21:36:00+08:00" }),
      // r10 双验证但缺稳定键 → 整行不可键,记缺项不漏批
      r10: nrow({ review_id: null, unique_locator: "LOC-RAW-10", locator_unique_verified: true,
        identity_verified: true }, { reserved_at: "2026-12-20T21:31:00+08:00" }),
      // N11 已发未证且无回读
      r11: nrow({ review_id: "N11" }, {
        reserved_at: "2026-12-20T21:35:00+08:00", submitted_at: "2026-12-20T21:42:00+08:00" }),
      // N12 提交时间与展示分离: 仅 updated_at 的展示事实——不产生 sent
      r12: nrow({ review_id: "N12" }, {
        state: "displayed", updated_at: "2026-12-20T22:10:00+08:00",
        evidence: { digest: "dg-N12" } }),
    },
    readback: [
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "N2", displayed: true, digest: "dg-N2", observedAtMs: Date.parse("2026-12-20T22:10:00+08:00") },
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "N4", displayed: false, observedAtMs: Date.parse("2026-12-20T22:15:00+08:00") },
      { storeId: "苏杭汇", platform: "美团经营宝", stableKey: "sk-b9", displayed: true, digest: "dg-b9", observedAtMs: Date.parse("2026-12-20T21:44:00+08:00") },
      { storeId: "苏杭汇", platform: "美团经营宝", reviewId: "GHOST", displayed: true, observedAtMs: Date.parse("2026-12-20T22:20:00+08:00") },
    ],
  };
}

test("批次核对: 应发/实发/展示/未明分列,六类区分", () => {
  const out = verifyReviewBatch({ ...fixture(), now: NOW });
  assert.equal(out.batchDay, "2026-12-20");
  const byId = new Map(out.rows.map((r) => [r.reviewId, r]));

  // 分类断言
  assert.equal(byId.get("N1").category, "displayed");
  assert.equal(byId.get("N2").category, "displayed_after_timeout"); // 超时后展示
  assert.equal(byId.get("N3").category, "displayed");
  assert.equal(byId.get("N3").crossDay, true);                     // 跨日单列
  assert.equal(byId.get("N4").category, "sent_unproven");          // 已发展示未证(回读否定)
  assert.equal(byId.get("N5").category, "conflict");
  assert.equal(byId.get("N6").category, "unknown");
  assert.equal(byId.get("N7").category, "unknown");
  assert.equal(byId.get("N8").category, "expected_unsent");
  assert.equal(byId.get("anon:sk-b9").category, "displayed");
  assert.equal(byId.get("N11").category, "sent_unproven");
  assert.equal(byId.get("N12").category, "displayed");

  // 计数
  assert.deepEqual(out.counts, {
    expected: 11, sent: 7, displayed: 5, displayedAfterTimeout: 1,
    sentUnproven: 2, unknown: 2, conflict: 1, expectedUnsent: 1,
    crossBatchReuse: 0, unboundBatch: 0,
  });

  // 2 条终态未知: 绝不重发,提交时刻为空(未拿 updated_at 冒充)
  for (const id of ["N6", "N7"]) {
    const r = byId.get(id);
    assert.equal(r.stage, "status_unknown");
    assert.equal(r.sendAllowed, false);
    assert.equal(r.sentAtMs, undefined);
    assert.match(r.nextStep, /禁止重发/);
    assert.equal(r.submitCheck, "unknown");
  }

  // 提交时间与平台展示分离: N12 有展示无提交;N2 回读展示带回读 ref
  assert.equal(byId.get("N12").sentAtMs, undefined);
  assert.equal(byId.get("N12").displayedAtMs, Date.parse("2026-12-20T22:10:00+08:00"));
  assert.equal(byId.get("N12").submitCheck, "unknown");
  assert.equal(byId.get("N1").crossDay, false);

  // 精确缺项
  const items = (it) => out.missing.filter((m) => m.item === it);
  assert.deepEqual(items("missing_submit_time").map((m) => m.reviewId).sort(), ["N12", "N6", "N7"]);
  assert.deepEqual(items("missing_display_proof").map((m) => m.reviewId).sort(), ["N11", "N4"]);
  assert.deepEqual(items("missing_readback").map((m) => m.reviewId), ["N11"]);
  assert.deepEqual(items("expected_not_sent").map((m) => m.reviewId), ["N8"]);
  assert.equal(items("review_id_unverifiable").length, 1);
  assert.equal(items("readback_unmatched").length, 1);

  // 面板 reviews 输入结构兼容: 恰好七个字段,未知行 sendAllowed=false
  assert.equal(out.reviewsFeed.entries.length, 11);
  for (const e of out.reviewsFeed.entries) {
    assert.deepEqual(Object.keys(e).sort(),
      ["nextStep", "platform", "reviewId", "sendAllowed", "stage", "stageLabel", "storeId"].sort());
    if (e.reviewId === "N6" || e.reviewId === "N7") assert.equal(e.sendAllowed, false);
  }
});

test("超时后重启查询: 同台账不同 now 只复核不重发,分类随证据更新", () => {
  const fx = fixture();
  const early = verifyReviewBatch({ ...fx, now: Date.parse("2026-12-20T21:45:00+08:00") });
  const late = verifyReviewBatch({ ...fx, now: Date.parse("2026-12-21T09:00:00+08:00") });
  const byE = new Map(early.rows.map((r) => [r.reviewId, r]));
  const byL = new Map(late.rows.map((r) => [r.reviewId, r]));

  // 未知两行在两个时间点都未明禁重发——重启后查询不产生发送授权
  assert.equal(byE.get("N6").sendAllowed, false);
  assert.equal(byL.get("N6").sendAllowed, false);
  assert.equal(byE.get("N7").category, "unknown");
  assert.equal(byL.get("N7").category, "unknown");

  // N11 已发未证随时间过期为 overdue,仍是 sent_unproven 不重发
  assert.equal(byE.get("N11").overdue, false);
  assert.equal(byL.get("N11").overdue, true);
  assert.equal(byL.get("N11").sendAllowed, false);
  assert.equal(byL.get("N11").category, "sent_unproven");

  // N2 超时后展示在两时点都为 displayed_after_timeout(回读证据已注入)
  assert.equal(byE.get("N2").category, "displayed_after_timeout");
  assert.equal(byL.get("N2").category, "displayed_after_timeout");

  // 重启后批次业务日轮换: 凌晨查询仍归前一日批次
  assert.equal(latestBatchDay(Date.parse("2026-12-21T09:00:00+08:00")), "2026-12-20");
});

test("latestBatchDay: 21:30 窗口边界", () => {
  assert.equal(latestBatchDay(Date.parse("2026-12-20T21:29:59+08:00")), "2026-12-19");
  assert.equal(latestBatchDay(Date.parse("2026-12-20T21:30:00+08:00")), "2026-12-20");
  assert.equal(latestBatchDay(Date.parse("2026-12-20T06:30:00+08:00")), "2026-12-19"); // 早晨属前一批次日
});

test("脱敏与示例: 输出无原始定位值/路径/正文,主线调用示例常量存在", () => {
  const out = verifyReviewBatch({ ...fixture(), now: NOW });
  const json = JSON.stringify(out);
  for (const bad of ["LOC-RAW", "docs/", "顾客正文"]) assert.ok(!json.includes(bad));
  assert.ok(typeof REVIEW_BATCH_VERIFY_EXAMPLE === "string" && REVIEW_BATCH_VERIFY_EXAMPLE.includes("bindH49PanelVerifyFeed"));
});

// H51G2 反例: 12/18 提交已展示的评价放进 12/19 批次不得算当日展示;按当前日、任务号拒绝跨批复用。
test("H51G2 跨批复用: 他日证据/双任务号/他批次/缺批次 不计本批次展示,不显示通过", () => {
  const NOW19 = Date.parse("2026-12-19T23:30:00+08:00");
  const R = (review_id, over) => ({ review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v1", review_id }, ...over });
  const replies = {
    c1: R("C1", { job_id: "batch-2026-12-19", submitted_at: "2026-12-18T21:40:00+08:00",
      displayed_at: "2026-12-18T21:48:00+08:00", display_digest: "dg-C1" }),                 // 12/18 证据挂到 12/19 批次
    c2: R("C2", { job_id: "batch-2026-12-19", submitted_at: "2026-12-19T21:35:00+08:00",
      displayed_at: "2026-12-19T21:40:00+08:00", display_digest: "dg-C2" }),                 // 本批次真实展示
    c3a: R("C3", { job_id: "batch-2026-12-18", submitted_at: "2026-12-18T21:41:00+08:00",
      displayed_at: "2026-12-18T21:45:00+08:00", display_digest: "dg-C3" }),
    c3b: R("C3", { job_id: "batch-2026-12-19", displayed_at: "2026-12-19T22:00:00+08:00", display_digest: "dg-C3" }), // 同键双任务号
    c4: R("C4", { job_id: "batch-2026-12-18", submitted_at: "2026-12-18T21:40:00+08:00",
      displayed_at: "2026-12-18T21:45:00+08:00", display_digest: "dg-C4" }),                 // 他批次行
    c5: R("C5", { displayed_at: "2026-12-19T22:00:00+08:00", display_digest: "dg-C5" }),       // 无任务号
    c6: R("C6", { reserved_at: "2026-12-19T21:31:00+08:00" }),                                 // 无任务号的预留
  };
  const out = verifyReviewBatch({ replies, now: NOW19 });
  assert.equal(out.batchDay, "2026-12-19");
  const by = new Map(out.rows.map((r) => [r.reviewId, r]));
  assert.equal(by.get("C1").batchBinding, "cross_batch");
  assert.equal(by.get("C1").category, "cross_batch_reuse");
  assert.equal(by.get("C2").batchBinding, "bound");
  assert.equal(by.get("C2").batchPass, true);
  assert.equal(by.get("C3").batchBinding, "cross_batch");
  assert.equal(by.get("C3").category, "cross_batch_reuse");
  assert.equal(by.get("C4").batchBinding, "other_batch");
  assert.equal(by.get("C5").batchBinding, "missing_batch");
  assert.equal(by.get("C6").batchBinding, "missing_batch");
  assert.equal(by.get("C6").sendAllowed, false);           // 只减不增: 未绑定本批次不放行
  // 当日展示/实发只计本批次绑定行
  assert.equal(out.counts.displayed, 1);
  assert.equal(out.counts.sent, 1);
  assert.equal(out.counts.crossBatchReuse, 2);
  assert.equal(out.counts.unboundBatch, 2);
  // 面板: 仅 C2 为 displayed;其余已展示行降为待核,标出原因
  const feed = new Map(out.reviewsFeed.entries.map((e) => [e.reviewId, e]));
  assert.equal(feed.get("C2").stage, "displayed");
  assert.equal(feed.get("C1").stage, "status_unknown");
  assert.equal(feed.get("C1").stageLabel, "展示待核·跨批复用");
  assert.equal(feed.get("C4").stageLabel, "展示待核·非本批次");
  assert.equal(feed.get("C5").stageLabel, "展示待核·缺批次依据");
  for (const e of out.reviewsFeed.entries) if (e.reviewId !== "C2") assert.notEqual(e.stage, "displayed");
  for (const e of out.reviewsFeed.entries) assert.equal(e.sendAllowed, false);
  const items = out.missing.map((m) => `${m.reviewId}:${m.item}`);
  assert.ok(items.includes("C1:cross_batch_reuse") && items.includes("C3:cross_batch_reuse"));
  assert.ok(items.includes("C5:batch_unbound"));

  // 按任务号: 宿主给出本批次任务号,行任务号不一致 → 任务号不符,拒绝计入
  const other = verifyReviewBatch({ replies: { c2: replies.c2 }, now: NOW19, jobId: "batch-2026-12-19-rerun" });
  assert.equal(other.rows[0].batchBinding, "job_mismatch");
  assert.equal(other.rows[0].category, "cross_batch_reuse");
  assert.equal(other.counts.displayed, 0);
  const same = verifyReviewBatch({ replies: { c2: replies.c2 }, now: NOW19, jobId: "batch-2026-12-19" });
  assert.equal(same.rows[0].batchPass, true);
  assert.equal(same.counts.displayed, 1);
});
