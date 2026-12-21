// H53-DG 真实台账只读装载器虚构回归:
// 缺源拒绝(无通道/空回包/非只读/结构不符);文档外层解包;批次上下文解析;
// 真实形状台账经装载器→终态装配端到端: 未知只回查不重发、跨日/跨店不计、
// 21:30 窗口核验、应回/已发/已展示/待核同一套绑定筛选(C06 跨日修复)。
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const r = await build({stdin: {
  contents: 'export * from "./src/prism-review-load-batch"; export * from "./src/prism-review-terminal-adapter"; export * from "./src/prism-review-batch-verify";',
  resolveDir: process.cwd(),
}, bundle: true, write: false, platform: "node", format: "esm"});
const mod = await import("data:text/javascript;base64," + Buffer.from(r.outputFiles[0].contents).toString("base64"));
const { loadReviewBatch, createLoadReviewBatch, toVerifyInput, runReviewTerminalAssembly, LOAD_REVIEW_BATCH_WIRING } = mod;

const NOW = Date.parse("2026-12-20T09:00:00+08:00"); // 近一次批次业务日 2026-12-19
const realRow = (review_id, over) => ({
  sha256: "", // 真实行常无内联 sha256——映射键即 sha256
  review: { platform: "douyin", merchant_subject: "merchant-fictional", entity_id: "fictional-store",
    review_id, revision: 3 },
  ...over,
});

// 真实形状文档(虚构值): {replies: {<sha256键>: 行}}
function realDoc() {
  return { replies: {
    "aa11": realRow("fictional-timeout-a", { state: "submission_unknown",
      reserved_at: "2026-12-19T13:20:00Z", updated_at: "2026-12-19T13:30:00Z",
      evidence: { path: "evidence/x.png", note: "DROP" }, body: "BODY-DROP" }),
    "bb22": realRow("fictional-timeout-b", { state: "submission_unknown",
      reserved_at: "2026-12-19T13:21:00Z" }),
    "cc33": realRow("fictional-manual", { state: "pending",
      reserved_at: "2026-12-19T13:22:00Z", updated_at: "2026-12-19T13:32:00Z" }),
  } };
}

test("缺源拒绝: 无sources/无通道/空回包/非只读/回读与证明结构不符 一律抛错", async () => {
  for (const bad of [null, undefined, {}, { readLedger: "notfn" }]) {
    await assert.rejects(() => loadReviewBatch(bad), /缺源/);
  }
  await assert.rejects(() => loadReviewBatch({ readLedger: () => null }), /缺源/);
  await assert.rejects(() => loadReviewBatch({ readLedger: () => null, readWindowsLedger: () => undefined }), /缺源/);
  await assert.rejects(() => loadReviewBatch({ readLedger: () => ({ readOnly: false, replies: {} }) }), /非只读/);
  await assert.rejects(() => loadReviewBatch({ readWindowsLedger: () => ({ readOnly: false, replies: {} }) }), /非只读/);
  await assert.rejects(() => loadReviewBatch({ readLedger: () => ({ replies: {} }), readReadback: () => ({ not: "array" }) }), /平台回读结构不符/);
  await assert.rejects(() => loadReviewBatch({ readLedger: () => ({ replies: {} }), readRecheckProofs: () => "bad" }), /回查证明结构不符/);
  // 空映射 {} 是合法零行台账——不抛错
  const empty = await loadReviewBatch({ readLedger: () => ({ replies: {} }) });
  assert.deepEqual(empty.replies, {});
});

test("装载解包与上下文: 文档外层replies解包/平铺透传/别名与函数解析/storeIds下传", async () => {
  const doc = realDoc();
  const out = await loadReviewBatch({
    readLedger: () => doc,
    readReadback: () => [],
    readRecheckProofs: () => [],
    batchDay: "2026-12-19",
    batchId: "fictional-batch-2026-12-19-2130", // batchId→jobId 别名
    storeIds: () => ["fictional-store"],
    now: () => NOW,
  });
  assert.equal(Object.keys(out.replies).length, 3);       // 外层已解包
  assert.equal(out.batchDay, "2026-12-19");
  assert.equal(out.jobId, "fictional-batch-2026-12-19-2130");
  assert.deepEqual(out.storeIds, ["fictional-store"]);
  assert.equal(out.now, NOW);
  // 平铺映射(无外层)透传
  const plain = await loadReviewBatch({ readLedger: () => doc.replies });
  assert.equal(Object.keys(plain.replies).length, 3);
  // businessDay→batchDay 别名
  const biz = await loadReviewBatch({ readLedger: () => doc.replies, businessDay: () => "2026-12-19" });
  assert.equal(biz.batchDay, "2026-12-19");
});

test("端到端: 真实形状台账经装载器→终态装配,未知两条只回查不重发,无证明不通过", async () => {
  const port = createLoadReviewBatch({
    readWindowsLedger: () => realDoc(),
    batchDay: "2026-12-19",
    jobId: "fictional-batch-2026-12-19-2130",
    now: NOW,
  });
  const asm = await runReviewTerminalAssembly(port, { now: NOW });
  assert.equal(asm.terminal.entries.length, 3);
  const feed = new Map(asm.reviewsFeed.entries.map((e) => [e.reviewId, e]));
  for (const id of ["fictional-timeout-a", "fictional-timeout-b", "fictional-manual"]) {
    assert.equal(feed.get(id).sendAllowed, false);
    assert.notEqual(feed.get(id).stage, "displayed");   // 缺批次依据+缺可见证据——无一显示通过
    assert.notEqual(feed.get(id).stage, "reserved");
  }
  assert.equal(feed.get("fictional-timeout-a").stageLabel, "结果未知·只回查");
  assert.deepEqual(asm.pass.passedKeys, []);
  assert.equal(asm.pass.ok, false);
  assert.equal(asm.terminal.resendAllowed, false);
  // 脱敏: 正文与 evidence.path 不出装配层
  const json = JSON.stringify(asm);
  assert.ok(!json.includes("BODY-DROP") && !json.includes("evidence/x.png") && !json.includes("merchant-fictional"));
});

test("C06 跨日修复: 错标今日业务日+时刻属昨日 → 应回/已发/已展示一致为0(修前 1/0/0 矛盾)", async () => {
  // 反例: 行声明 batch-2026-12-19 任务号与业务日,但提交/展示时刻属 12-18(早于 12-19 21:30 窗口)
  const rows = { m1: { review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v1", review_id: "M1" },
    job_id: "batch-2026-12-19", batch_day: "2026-12-19",
    submitted_at: "2026-12-18T21:40:00+08:00", displayed_at: "2026-12-18T21:48:00+08:00", display_digest: "dg-M1" } };
  const port = createLoadReviewBatch({ readLedger: () => rows, batchDay: "2026-12-19", now: NOW });
  const asm = await runReviewTerminalAssembly(port, { now: NOW });
  assert.equal(asm.verify.rows[0].batchBinding, "cross_batch");
  assert.equal(asm.verify.rows[0].category, "cross_batch_reuse");
  // 统一口径: 应回/已发/已展示三列一致为 0(修前 expected 按声明业务日计 1,与 sent/displayed 的 0 矛盾)
  assert.equal(asm.verify.counts.expected, 0);
  assert.equal(asm.verify.counts.sent, 0);
  assert.equal(asm.verify.counts.displayed, 0);
  assert.equal(asm.verify.counts.crossBatchReuse, 1);
  assert.equal(asm.verify.columns.shouldReply, 0);
  assert.equal(asm.verify.columns.sent, 0);
  assert.equal(asm.verify.columns.displayed, 0);
  // 正例: 时刻属本批次窗口的行仍正常计数
  const good = { g1: { review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v1", review_id: "G1" },
    job_id: "batch-2026-12-19", batch_day: "2026-12-19",
    submitted_at: "2026-12-19T21:35:00+08:00", displayed_at: "2026-12-19T21:40:00+08:00", display_digest: "dg-G1" } };
  const asm2 = await runReviewTerminalAssembly(createLoadReviewBatch({
    readLedger: () => good, batchDay: "2026-12-19", jobId: "batch-2026-12-19", now: NOW }), { now: NOW });
  assert.equal(asm2.verify.counts.expected, 1);
  assert.equal(asm2.verify.counts.sent, 1);
  assert.equal(asm2.verify.counts.displayed, 1);
  assert.equal(asm2.verify.columns.shouldReply, 1);
});

test("跨店: storeIds 给定时他店行 other_store 不计本批次;本店行正常", async () => {
  const mk = (store, id) => ({ review: { store_id: store, platform: "美团经营宝", original_version: "v1", review_id: id },
    job_id: "batch-2026-12-19", batch_day: "2026-12-19",
    submitted_at: "2026-12-19T21:35:00+08:00", displayed_at: "2026-12-19T21:40:00+08:00", display_digest: `dg-${id}` });
  const rows = { a: mk("苏杭汇", "S1"), b: mk("他店", "S2") };
  const asm = await runReviewTerminalAssembly(createLoadReviewBatch({
    readLedger: () => rows, batchDay: "2026-12-19", jobId: "batch-2026-12-19",
    storeIds: ["苏杭汇"], now: NOW }), { now: NOW });
  const by = new Map(asm.verify.rows.map((r2) => [r2.reviewId, r2]));
  assert.equal(by.get("S1").batchBinding, "bound");
  assert.equal(by.get("S2").batchBinding, "other_store");
  assert.equal(asm.verify.counts.expected, 1);   // 只计本店
  assert.equal(asm.verify.counts.displayed, 1);
  assert.equal(asm.verify.columns.shouldReply, 1);
  assert.equal(asm.verify.columns.displayed, 1);
  // 他店行只减不增: 即便到面板也不显示通过
  const feed = new Map(asm.reviewsFeed.entries.map((e) => [e.reviewId, e]));
  assert.notEqual(feed.get("S2").stage, "displayed");
  assert.equal(feed.get("S2").sendAllowed, false);
  // 不给 storeIds 时两店都计
  const all = await runReviewTerminalAssembly(createLoadReviewBatch({
    readLedger: () => rows, batchDay: "2026-12-19", jobId: "batch-2026-12-19", now: NOW }), { now: NOW });
  assert.equal(all.verify.counts.displayed, 2);
});

test("toVerifyInput 窄化: 装载结果可直接喂 verifyReviewBatch;接线片段常量存在", async () => {
  const raw = await loadReviewBatch({
    readLedger: () => realDoc(), batchDay: "2026-12-19", jobId: "j1", storeIds: ["fictional-store"], now: NOW,
  });
  const input = toVerifyInput(raw);
  assert.equal(input.batchDay, "2026-12-19");
  assert.equal(input.jobId, "j1");
  assert.deepEqual(input.storeIds, ["fictional-store"]);
  assert.equal(input.now, NOW);
  assert.ok(input.replies && typeof input.replies === "object");
  assert.equal(typeof LOAD_REVIEW_BATCH_WIRING, "string");
  assert.ok(LOAD_REVIEW_BATCH_WIRING.includes("createLoadReviewBatch"));
});
