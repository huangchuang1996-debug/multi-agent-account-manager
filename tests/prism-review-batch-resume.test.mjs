// H49-G 1523G 选店超时后逐店续核虚构回归:
// 31 条台账(3 展示/2 未知/跨日/版本变化)+ 早晚班回报——
// 早班确诊选店日期 15s 超时可续跑;晚班同因未确诊不得强认;
// 已展示跳过、未知只回查、异常中止本店、任何键不授予重发。
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const r = await build({stdin: {
  contents: 'export * from "./src/prism-review-batch-resume"; export * from "./src/prism-review-batch-verify";',
  resolveDir: process.cwd(),
}, bundle: true, write: false, platform: "node", format: "esm"});
const mod = await import("data:text/javascript;base64," + Buffer.from(r.outputFiles[0].contents).toString("base64"));
const { verifyReviewBatch, planStoreRecovery } = mod;

const NOW = Date.parse("2026-12-20T23:30:00+08:00");
const STORES = { A: "苏杭汇", B: "广州店", C: "北京店", D: "上海店" };
const PLAT = "美团经营宝";

const nrow = (store, review_id, reviewOver = {}, rowOver = {}) => ({
  review: { store_id: store, platform: PLAT, original_version: "v1", review_id, ...reviewOver },
  job_id: "batch-2026-12-20", ...rowOver,
});
const T = (d, hm) => `2026-12-${d}T${hm}:00+08:00`;

// 31 条虚构台账行: 3 displayed / 2 unknown / 4 sent_unproven / 2 expected_unsent / 1 conflict / 19 其他
function fixture() {
  const replies = {};
  const put = (k, row) => { replies[k] = row; };
  // A 苏杭汇 12 条: N1 跨日展示 / N2 已发未证 / N3 应发未发 / N4 未知#1 / N5-N12 采集态
  put("a1", nrow(STORES.A, "N1", {}, {
    reserved_at: T("19", "23:40"), submitted_at: T("20", "21:32"), displayed_at: T("20", "21:38"),
    evidence: { path: "docs/n1.txt", digest: "dg-N1" } }));
  put("a2", nrow(STORES.A, "N2", {}, { submitted_at: T("20", "21:40") }));
  put("a3", nrow(STORES.A, "N3", {}, { reserved_at: T("20", "21:29") }));
  put("a4", nrow(STORES.A, "N4", {}, { state: "sent", updated_at: T("20", "22:00") }));
  for (let i = 5; i <= 12; i++) put(`a${i}`, nrow(STORES.A, `N${i}`, {}, { collected_at: T("20", "20:00") }));
  // B 广州店 8 条: N13 展示 / N14 未知#2 / N15 v2 模板新版已发未证 / N16-N20 拟稿态
  put("b1", nrow(STORES.B, "N13", {}, {
    submitted_at: T("20", "21:35"), displayed_at: T("20", "21:44"), display_digest: "dg-N13" }));
  put("b2", nrow(STORES.B, "N14", {}, { state: "sent", updated_at: T("20", "22:05") }));
  put("b3", nrow(STORES.B, "N15", { original_version: "v2" }, { submitted_at: T("20", "21:38") }));
  for (let i = 16; i <= 20; i++) put(`b${i}`, nrow(STORES.B, `N${i}`, {}, { drafted_at: T("20", "20:30") }));
  // C 北京店 6 条: N21 冲突(展示+已证实未执行) / N22 已发未证 / N23-N26 采集态
  put("c1", nrow(STORES.C, "N21", {}, {
    submitted_at: T("20", "21:36"), displayed_at: T("20", "21:45"),
    failed_at: T("20", "21:50"), not_executed: true, display_digest: "dg-N21" }));
  put("c2", nrow(STORES.C, "N22", {}, { submitted_at: T("20", "21:42") }));
  for (let i = 23; i <= 26; i++) put(`c${i}`, nrow(STORES.C, `N${i}`, {}, { collected_at: T("20", "20:10") }));
  // D 上海店 5 条: N27 展示 / N28 应发未发 / N29 已发未证 / N30-N31 采集态
  put("d1", nrow(STORES.D, "N27", {}, {
    submitted_at: T("20", "21:33"), displayed_at: T("20", "21:39"), display_digest: "dg-N27" }));
  put("d2", nrow(STORES.D, "N28", {}, { reserved_at: T("20", "21:31") }));
  put("d3", nrow(STORES.D, "N29", {}, { submitted_at: T("20", "21:45") }));
  for (const i of [30, 31]) put(`d${i}`, nrow(STORES.D, `N${i}`, {}, { collected_at: T("20", "20:20") }));
  return { replies, readback: [] };
}

// 早晚班执行回报(全部带业务日绑定): A 早班确诊选店日期15s超时;
// B 早班确诊但晚班同因未确诊(同日取最新→挂起);C 异常中止;D 正常完结
const REPORTS = [
  { storeId: STORES.A, platform: PLAT, shift: "早班", batchDay: "2026-12-20", outcome: "selection_timeout",
    diagnosis: { cause: "selection_date_15s_timeout", proven: true, timeoutMs: 15000 }, atMs: Date.parse("2026-12-20T22:30:00+08:00") },
  { storeId: STORES.B, platform: PLAT, shift: "早班", batchDay: "2026-12-20", outcome: "selection_timeout",
    diagnosis: { cause: "selection_date_15s_timeout", proven: true, timeoutMs: 15000 }, atMs: Date.parse("2026-12-20T22:30:00+08:00") },
  { storeId: STORES.B, platform: PLAT, shift: "晚班", batchDay: "2026-12-20", outcome: "selection_timeout",
    diagnosis: { cause: "selection_date_15s_timeout", proven: false, timeoutMs: 3300000 }, atMs: Date.parse("2026-12-21T06:30:00+08:00") },
  { storeId: STORES.C, platform: PLAT, shift: "早班", batchDay: "2026-12-20", outcome: "aborted",
    diagnosis: { cause: "selector_crash", proven: true }, atMs: Date.parse("2026-12-20T22:40:00+08:00") },
  { storeId: STORES.D, platform: PLAT, shift: "早班", batchDay: "2026-12-20", outcome: "completed", atMs: Date.parse("2026-12-20T22:45:00+08:00") },
];

const keyOf = (plan, store, reviewId) =>
  plan.groups.find((g) => g.storeId === store).keys.find((k) => k.reviewId === reviewId);

test("逐店续核: 31条→4店分组,展示跳过/未知回查/异常中止/不重发", () => {
  const verify = verifyReviewBatch({ ...fixture(), now: NOW });
  assert.equal(verify.rows.length, 31);
  assert.equal(verify.counts.displayed, 3);
  assert.equal(verify.counts.unknown, 2);

  const plan = planStoreRecovery(verify, REPORTS, { now: NOW });
  assert.equal(plan.groups.length, 4);
  const byStore = new Map(plan.groups.map((g) => [g.storeId, g]));

  // A 早班确诊 → resume,且续跑仅限只读核验证环节
  const A = byStore.get(STORES.A);
  assert.equal(A.action, "resume");
  assert.equal(A.resumeScope, "read_only_verification");
  assert.match(A.reason, /selection_timeout_proven:selection_date_15s_timeout/);
  assert.equal(A.selection.proven, true);
  assert.equal(keyOf(plan, STORES.A, "N1").action, "skip");          // 已展示跳过
  assert.equal(keyOf(plan, STORES.A, "N1").reason, "already_displayed");
  assert.equal(keyOf(plan, STORES.A, "N1").crossDay, true);          // 跨日带出
  assert.equal(keyOf(plan, STORES.A, "N2").action, "recheck");       // 已发未证→回查
  assert.equal(keyOf(plan, STORES.A, "N3").action, "hold");          // 应发未发→挂起
  assert.equal(keyOf(plan, STORES.A, "N4").action, "recheck");       // 未知#1→只回查
  assert.equal(keyOf(plan, STORES.A, "N4").reason, "unknown_recheck_only");

  // B 晚班同因未确诊 → hold,不强认早班结论
  const B = byStore.get(STORES.B);
  assert.equal(B.action, "hold");
  assert.equal(B.reason, "selection_timeout_cause_unproven_no_inherit");
  assert.equal(B.shift, "晚班");
  assert.equal(B.selection.proven, false);
  assert.equal(keyOf(plan, STORES.B, "N14").action, "recheck");       // 未知#2仍只回查
  assert.deepEqual(B.replyVersions, ["v1", "v2"]);                    // 模板变化按版本分开
  assert.equal(keyOf(plan, STORES.B, "N15").replyVersion, "v2");

  // C 冲突键 + aborted 回报 → abort 本店
  const C = byStore.get(STORES.C);
  assert.equal(C.action, "abort");
  assert.equal(C.reason, "evidence_conflict_in_store");
  assert.equal(keyOf(plan, STORES.C, "N21").action, "abort");
  assert.equal(keyOf(plan, STORES.C, "N21").reason, "evidence_conflict");

  // D 正常完结 → sweep
  const D = byStore.get(STORES.D);
  assert.equal(D.action, "sweep");
  assert.equal(keyOf(plan, STORES.D, "N27").action, "skip");
  assert.equal(keyOf(plan, STORES.D, "N28").action, "hold");

  // 汇总: 22 skip(3展示+19其他) / 6 recheck(2未知+4未证) / 2 hold / 1 abort
  assert.deepEqual(plan.totals, {
    stores: 4, keysTotal: 31, keysSkip: 22, keysRecheck: 6, keysHold: 2, keysAbort: 1,
    storesResume: 1, storesHold: 1, storesAbort: 1, storesSweep: 1,
  });

  // 全部回报同日已绑定消费——无 unbound
  assert.equal(plan.unboundReports.length, 0);

  // 任何层级都不授予重发
  assert.equal(plan.resendAllowed, false);
  for (const g of plan.groups) {
    assert.equal(g.resendAllowed, false);
    for (const k of g.keys) assert.equal(k.resendAllowed, false);
  }

  // 脱敏: 台账行里的 evidence.path 不进恢复清单
  assert.ok(!JSON.stringify(plan).includes("docs/"));
});

// 1531G 反例夹具: 同店平台 X 在 12/18 与 12/19 批次各一条 unknown;Y 同日两班;Z 运行批次绑定
function adversarial() {
  const rows = {
    x1: { review: { store_id: "X店", platform: PLAT, original_version: "v1", review_id: "X18" },
      job_id: "batch-2026-12-18", state: "sent", updated_at: T("18", "22:00") },
    x2: { review: { store_id: "X店", platform: PLAT, original_version: "v1", review_id: "X19" },
      job_id: "batch-2026-12-19", state: "sent", updated_at: T("19", "22:00") },
    y1: { review: { store_id: "Y店", platform: PLAT, original_version: "v1", review_id: "Y1" },
      job_id: "batch-2026-12-20", submitted_at: T("20", "21:40") },
    z1: { review: { store_id: "Z店", platform: PLAT, original_version: "v1", review_id: "Z1" },
      job_id: "batch-2026-12-20", submitted_at: T("20", "21:41") },
  };
  return { replies: rows, readback: [] };
}
const proven = (store, batchDay, extra = {}) => ({
  storeId: store, platform: PLAT, shift: "早班", batchDay, outcome: "selection_timeout",
  diagnosis: { cause: "selection_date_15s_timeout", proven: true, timeoutMs: 15000 },
  atMs: Date.parse("2026-12-19T22:30:00+08:00"), ...extra,
});
const groupOf = (plan, store, batchDay) =>
  plan.groups.find((g) => g.storeId === store && g.batchDay === batchDay);

test("1531G 反例: 12/19 proven 回报绝不裁到 12/18 组,跨日不继承", () => {
  const verify = verifyReviewBatch({ ...adversarial(), now: NOW });
  const plan = planStoreRecovery(verify, [proven("X店", "2026-12-19")], { now: NOW });

  const g19 = groupOf(plan, "X店", "2026-12-19");
  const g18 = groupOf(plan, "X店", "2026-12-18");
  assert.equal(g19.action, "resume");            // 本日绑定→可续核只读环节
  assert.equal(g19.resumeScope, "read_only_verification");
  assert.equal(g18.action, "sweep");             // 12/18 无本日回报→仅清扫,严禁继承 resume
  assert.notEqual(g18.action, "resume");
  // 两日 unknown 均只回查不重发
  assert.equal(g18.keys[0].action, "recheck");
  assert.equal(g19.keys[0].action, "recheck");
  assert.equal(g18.keys[0].resendAllowed, false);
  assert.equal(plan.unboundReports.length, 0);   // 12/19 回报已被本日组消费
});

test("1531G 绑定缺证据: 无行门店/无日期/runId不符 一律unbound不继承", () => {
  const verify = verifyReviewBatch({ ...adversarial(), now: NOW });
  const reports = [
    proven("无行店", "2026-12-20"),                              // 无行门店
    { storeId: "Y店", platform: PLAT, shift: "早班", outcome: "selection_timeout",
      diagnosis: { cause: "selection_date_15s_timeout", proven: true, timeoutMs: 15000 },
      atMs: Date.parse("2026-12-20T22:30:00+08:00") },              // 无日期(batchDay缺失)
    proven("Z店", "2026-12-20", { runId: "wrong-run" }),           // runId 不命中 jobIds
    proven("Z店", "2026-12-18"),                                  // 业务日对不上 Z 的组
  ];
  const plan = planStoreRecovery(verify, reports, { now: NOW });
  const reasons = new Map(plan.unboundReports.map((u) => [`${u.storeId}|${u.batchDay ?? "-"}|${u.runId ?? "-"}`, u.reason]));
  assert.equal(plan.unboundReports.length, 4);
  assert.equal(reasons.get("无行店|2026-12-20|-"), "store_has_no_rows");
  assert.equal(reasons.get("Y店|-|-"), "missing_batch_day");
  assert.equal(reasons.get("Z店|2026-12-20|wrong-run"), "run_id_mismatch");
  assert.equal(reasons.get("Z店|2026-12-18|-"), "batch_day_mismatch");
  // 绑定失败的组一律按无回报清扫,不得因"长得像"而 resume
  assert.equal(groupOf(plan, "Y店", "2026-12-20").action, "sweep");
  assert.equal(groupOf(plan, "Z店", "2026-12-20").action, "sweep");
});

test("1531G runId 命中即绑定;同日不同班取最新,晚班未确诊压过早班确诊", () => {
  const verify = verifyReviewBatch({ ...adversarial(), now: NOW });
  const plan = planStoreRecovery(verify, [
    proven("Z店", "2026-12-20", { runId: "batch-2026-12-20" }),   // runId 命中 jobIds → 绑定
    proven("Y店", "2026-12-20"),                                   // Y 早班确诊
    { storeId: "Y店", platform: PLAT, shift: "晚班", batchDay: "2026-12-20",
      outcome: "selection_timeout", diagnosis: { cause: "selection_date_15s_timeout", proven: false, timeoutMs: 3300000 },
      atMs: Date.parse("2026-12-21T06:30:00+08:00") },             // Y 晚班未确诊(更晚)
  ], { now: NOW });
  assert.equal(groupOf(plan, "Z店", "2026-12-20").action, "resume");
  const yg = groupOf(plan, "Y店", "2026-12-20");
  assert.equal(yg.action, "hold");                                 // 同日跨班不强认
  assert.equal(yg.shift, "晚班");
  assert.equal(yg.reason, "selection_timeout_cause_unproven_no_inherit");
  assert.equal(plan.unboundReports.length, 0);                     // 同日多班均被消费
});

test("重启续核: 重建计划动作稳定,未知仍只回查不重发", () => {
  const fx = fixture();
  const p1 = planStoreRecovery(verifyReviewBatch({ ...fx, now: NOW }), REPORTS, { now: NOW });
  // 模拟重启: 次日早晨以同一台账重算(近一次批次仍为 12-20)
  const NOW2 = Date.parse("2026-12-21T10:00:00+08:00");
  const v2 = verifyReviewBatch({ replies: fx.replies, readback: [], now: NOW2 });
  assert.equal(v2.batchDay, "2026-12-20");
  const p2 = planStoreRecovery(v2, REPORTS, { now: NOW2 });

  const act = (p) => p.groups.map((g) => `${g.storeId}:${g.action}`).sort();
  assert.deepEqual(act(p2), act(p1));
  assert.equal(keyOf(p2, STORES.A, "N4").action, "recheck");
  assert.equal(keyOf(p2, STORES.B, "N14").action, "recheck");
  assert.equal(p2.resendAllowed, false);
});
