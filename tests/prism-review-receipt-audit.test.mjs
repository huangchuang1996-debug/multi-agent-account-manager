// H49-G 评价回复平台回执核销——虚构数据验收: 31 条采集 / 3 条平台展示 / 2 笔状态未明,
// 另含去重合并、版本键、证据冲突、超时只复核、未明禁重发、台账映射与正文隔离。
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const r = await build({stdin: {
  contents: 'export * from "./src/prism-review-receipt-audit";',
  resolveDir: process.cwd(),
}, bundle: true, write: false, platform: "node", format: "esm"});
const {
  auditReviewReceipts, auditApprovalActions, evidenceFromApprovalAction,
  makeReviewReceiptKey, projectRepliesLedger, auditRepliesLedger,
  projectLegacyRepliesLedger, auditLegacyRepliesLedger,
  projectOriginalRepliesLedger, auditOriginalRepliesLedger,
  submitBeforeBatchWindow, beijingBizDay,
  REVIEW_RECEIPT_TIMEOUT_MS,
} = await import("data:text/javascript;base64," + Buffer.from(r.outputFiles[0].contents).toString("base64"));

const NOW = 1_800_000_000_000;
const T = (min) => NOW - min * 60_000; // min 分钟前
const ev = (kind, reviewId, over = {}) => ({
  kind, storeId: "苏杭汇", platform: "美团经营宝",
  reviewId, replyVersion: "v1", atMs: T(5), ...over,
});
const lifecycle = (reviewId, steps, over = {}) =>
  steps.map((kind, i) => ev(kind, reviewId, { atMs: T(30 - i * 5), ref: `${reviewId}-${kind}`, ...over }));

// 31 条虚构评价: 18 仅采集 / 4 拟稿 / 3 预留 / 3 全链已展示 / 2 未明 / 1 冲突
function fixture() {
  const list = [];
  for (let i = 1; i <= 18; i++) list.push(ev("collect", `RV-${i}`));
  for (let i = 19; i <= 22; i++) list.push(...lifecycle(`RV-${i}`, ["collect", "draft"]));
  for (let i = 23; i <= 25; i++) list.push(...lifecycle(`RV-${i}`, ["collect", "draft", "reserve"]));
  for (let i = 26; i <= 28; i++) list.push(...lifecycle(`RV-${i}`, ["collect", "draft", "reserve", "sent", "displayed"]));
  // RV-29: 已发未回执且已超时 → 状态未明,只复核
  list.push(...lifecycle("RV-29", ["collect", "draft", "reserve", "sent"], { atMs: T(40) }));
  // RV-30: 平台回执结果不明 → 状态未明,禁重发
  list.push(...lifecycle("RV-30", ["collect", "draft", "reserve", "sent"]));
  list.push(ev("send_unknown", "RV-30", { atMs: T(4), ref: "RV-30-sent" }));
  // RV-31: 平台已展示 与 发送已证实未执行 并存 → 证据冲突
  list.push(...lifecycle("RV-31", ["collect", "draft", "reserve", "sent", "displayed"]));
  list.push(ev("send_failed", "RV-31", { atMs: T(1), ref: "RV-31-sent" }));
  // 重复证据: RV-1 采集回执重传一次——合并计数,不新增条目
  list.push(ev("collect", "RV-1"));
  return list;
}

test("验收: 31 条采集归并为 31 个去重键,3 展示 2 未明,六态计数正确", () => {
  const report = auditReviewReceipts(fixture(), { now: NOW });
  assert.equal(report.total, 31);
  assert.deepEqual(report.counts, {
    collected: 18, drafted: 4, reserved: 3,
    status_unknown: 2, displayed: 3, conflict: 1,
  });
  const byId = new Map(report.entries.map((e) => [e.reviewId, e]));
  assert.equal(byId.get("RV-1").duplicates, 1); // 重复采集回执被合并
  assert.equal(byId.get("RV-1").stage, "collected");
  assert.equal(byId.get("RV-26").stage, "displayed");
  assert.match(byId.get("RV-26").nextStep, /核销完成/);
  assert.equal(byId.get("RV-29").stage, "status_unknown");
  assert.equal(byId.get("RV-29").overdue, true);
  assert.equal(byId.get("RV-30").stage, "status_unknown");
  assert.equal(byId.get("RV-31").stage, "conflict");
});

test("去重键含版本: 同评价 v1/v2 各自独立核销", () => {
  const report = auditReviewReceipts([
    ...lifecycle("RV-1", ["collect", "draft", "reserve", "sent", "displayed"]),
    ev("collect", "RV-1", { replyVersion: "v2" }),
  ], { now: NOW });
  assert.equal(report.total, 2);
  assert.equal(report.entries.find((e) => e.replyVersion === "v1").stage, "displayed");
  assert.equal(report.entries.find((e) => e.replyVersion === "v2").stage, "collected");
});

test("超时只复核: 已发超过回执上限未展示→状态未明,sendAllowed=false", () => {
  const report = auditReviewReceipts(
    lifecycle("RV-9", ["collect", "draft", "reserve", "sent"], { atMs: T(30) }),
    { now: NOW, sendReceiptTimeoutMs: REVIEW_RECEIPT_TIMEOUT_MS },
  );
  const e = report.entries[0];
  assert.equal(e.stage, "status_unknown");
  assert.equal(e.sendAllowed, false);
  assert.match(e.nextStep, /禁止重发/);
  // 未超时的已发待回执同样未明,但口径是等回执
  const fresh = auditReviewReceipts(
    lifecycle("RV-9", ["collect", "draft", "reserve", "sent"], { atMs: T(2) }),
    { now: NOW },
  );
  assert.equal(fresh.entries[0].stage, "status_unknown");
  assert.match(fresh.entries[0].nextStep, /等待平台回执/);
});

test("未明禁止重发: 未明后同版本再预留/再发送→证据冲突", () => {
  const base = [
    ...lifecycle("RV-7", ["collect", "draft", "reserve", "sent"]),
    ev("send_unknown", "RV-7", { atMs: T(4), ref: "RV-7-sent" }),
  ];
  const reReserve = auditReviewReceipts([...base, ev("reserve", "RV-7", { atMs: T(1) })], { now: NOW });
  assert.equal(reReserve.entries[0].stage, "conflict");
  const reSent = auditReviewReceipts([...base, ev("sent", "RV-7", { atMs: T(1), ref: "RV-7-sent-2" })], { now: NOW });
  assert.equal(reSent.entries[0].stage, "conflict");
  assert.equal(reSent.entries[0].sendAllowed, false);
  // 复核展示是未明态的正当消解,不算冲突
  const resolved = auditReviewReceipts([...base, ev("displayed", "RV-7", { atMs: T(1) })], { now: NOW });
  assert.equal(resolved.entries[0].stage, "displayed");
});

test("发送已证实未执行: 回退拟稿态,可重新预留;已展示+未执行实证→冲突", () => {
  const failed = auditReviewReceipts(
    [...lifecycle("RV-8", ["collect", "draft", "reserve", "sent"]), ev("send_failed", "RV-8", { atMs: T(1), ref: "RV-8-sent" })],
    { now: NOW },
  );
  assert.equal(failed.entries[0].stage, "drafted");
  assert.match(failed.entries[0].nextStep, /重新预留/);
});

test("台账映射: ApprovalActionRecord→证据,blocked/cancelled 非发送事实略过", () => {
  const row = (status, over = {}) => ({
    actionKey: "act-1", approvalId: "ap-1", requestDedupeId: "ded-1", grantId: "g-1",
    decisionId: "d-1", ruleVersion: "v1", workOrderId: "wo-1", subtaskId: "",
    seatId: "seat-1", account: null, accountAlias: "fiction-alias",
    storeId: "PARTYKING", platform: "抖音来客", tool: "browser",
    action: "external_write", resource: "review:RV-9", decision: "allow_once",
    status, firstSeenMs: T(6), lastSeenMs: T(5), deviceId: "dev-1",
    protocolStatus: 0, resultNote: "", ...over,
  });
  assert.equal(evidenceFromApprovalAction(row("reserved")).kind, "reserve");
  assert.equal(evidenceFromApprovalAction(row("decision_sent")).kind, "sent");
  assert.equal(evidenceFromApprovalAction(row("already_processed")).kind, "displayed");
  assert.equal(evidenceFromApprovalAction(row("result_unknown")).kind, "send_unknown");
  assert.equal(evidenceFromApprovalAction(row("failed")).kind, "send_unknown"); // 保守:failed 不证明未执行
  assert.equal(evidenceFromApprovalAction(row("blocked")), null);
  assert.equal(evidenceFromApprovalAction(row("cancelled")), null);
  const report = auditApprovalActions([
    row("reserved"), row("decision_sent"), row("already_processed", { lastSeenMs: T(1) }),
    row("blocked", { actionKey: "act-2", resource: "review:RV-OTHER" }),
  ], { now: NOW });
  assert.equal(report.total, 1);
  assert.equal(report.entries[0].stage, "displayed");
  assert.equal(report.entries[0].reviewId, "RV-9");
  assert.equal(makeReviewReceiptKey({ storeId: "PARTYKING", platform: "抖音来客", reviewId: "RV-9", replyVersion: "v1" }), report.entries[0].key);
});

test("输出不含顾客正文: 报告只含编号/引用/状态/下一步", () => {
  const report = auditReviewReceipts(fixture(), { now: NOW });
  const json = JSON.stringify(report);
  assert.ok(!/排队|等位|难吃|正文|content|body|issue/.test(json));
  for (const e of report.entries) {
    assert.ok(e.nextStep.length > 0);
    assert.ok(!("text" in e) && !("content" in e) && !("issue" in e));
  }
});

test("无效证据直接拒绝: 缺 reviewId / kind 越界", () => {
  assert.throws(() => auditReviewReceipts([ev("collect", "")]), /reviewId 缺失/);
  assert.throws(() => auditReviewReceipts([ev("bogus", "RV-1")]), /kind 无效/);
});

// ── 实机 replies 台账只读脱敏投影 ──

const lrow = (over) => ({
  storeId: "苏杭汇", platform: "美团经营宝", replyVersion: "v1", ...over,
});

test("replies 台账投影: 早班3条与同时段11条按作业归属分桶,不混加", () => {
  const replies = {};
  // 早班批: 3 条平台展示(各带时间与摘要指纹)
  for (const id of ["M1", "M2", "M3"]) {
    replies[`m:${id}`] = lrow({ reviewId: id, jobId: "shift-morning",
      collectedAtMs: T(90), sentAtMs: T(60), displayedAtMs: T(30), displayDigest: `dg-${id}`,
      text: "顾客正文不应进入证据", reply: "回复正文不应进入证据" });
  }
  // 同时段全日批: 11 条平台展示——与早班各自计数
  for (let i = 1; i <= 11; i++) {
    replies[`f:F${i}`] = lrow({ reviewId: `F${i}`, jobId: "shift-fullday",
      collectedAtMs: T(85), sentAtMs: T(55), displayedAtMs: T(25), displayDigest: `dg-F${i}` });
  }
  // 同一评价被两批都报展示(同摘要)——归属混批,标待核不冲突
  replies["m:SH1"] = lrow({ reviewId: "SH1", jobId: "shift-morning", displayedAtMs: T(20), displayDigest: "dg-SH1" });
  replies["f:SH1"] = lrow({ reviewId: "SH1", jobId: "shift-fullday", displayedAtMs: T(19), displayDigest: "dg-SH1" });
  // 缺批次展示——标待核
  replies["x:NB1"] = lrow({ reviewId: "NB1", displayedAtMs: T(18), displayDigest: "dg-NB1" });
  // 展示缺摘要——标待核
  replies["o:ND1"] = lrow({ reviewId: "ND1", jobId: "shift-ops", displayedAtMs: T(17) });
  // 早班一笔已发未展示且超时——状态未明,只回查
  replies["m:UN1"] = lrow({ reviewId: "UN1", jobId: "shift-morning", collectedAtMs: T(80), sentAtMs: T(45) });
  // 脏行: 缺评价编号——跳过记档
  replies["bad-1"] = { storeId: "苏杭汇", platform: "美团经营宝", displayedAtMs: T(10) };

  const report = auditRepliesLedger(replies, { now: NOW });
  assert.equal(report.rowsRead, 20);
  assert.equal(report.skipped.length, 1);
  assert.equal(report.skipped[0].reason, "key_fields_missing");
  // 分桶不混加: 早班 3 展示 + 1 未明,全日 11 展示,归属桶各自独立
  assert.equal(report.byJob["shift-morning"].displayed, 3);
  assert.equal(report.byJob["shift-fullday"].displayed, 11);
  assert.equal(report.byJob["shift-morning"].status_unknown, 1);
  assert.equal(report.byJob["ambiguous"].displayed, 1);
  assert.equal(report.byJob["missing"].displayed, 1);
  assert.equal(report.byJob["shift-ops"].displayed, 1);
  assert.equal(report.counts.displayed, 17);
  assert.equal(report.counts.status_unknown, 1);

  const byId = new Map(report.entries.map((e) => [e.reviewId, e]));
  const shared = byId.get("SH1");
  assert.equal(shared.attribution, "ambiguous");
  assert.equal(shared.stage, "displayed"); // 同摘要非冲突,但混批待核
  assert.equal(shared.pendingReview, true);
  assert.deepEqual(shared.pendingReasons, ["ambiguous_batch"]);
  assert.equal(byId.get("NB1").pendingReview, true);
  assert.deepEqual(byId.get("NB1").pendingReasons, ["missing_batch"]);
  assert.equal(byId.get("ND1").pendingReview, true);
  assert.deepEqual(byId.get("ND1").pendingReasons, ["missing_display_digest"]);
  const un = byId.get("UN1");
  assert.equal(un.stage, "status_unknown");
  assert.equal(un.sendAllowed, false);
  assert.match(un.nextStep, /禁止重发/);
  // 脱敏: 台账正文字段不进入任何输出
  const json = JSON.stringify(report);
  assert.ok(!json.includes("顾客正文") && !json.includes("回复正文"));
});

test("replies 投影: 同键不同展示摘要→证据冲突;缺时间/状态的行记跳过", () => {
  const replies = {
    "a:C1": lrow({ reviewId: "C1", jobId: "shift-a", displayedAtMs: T(30), displayDigest: "dg-A" }),
    "b:C1": lrow({ reviewId: "C1", jobId: "shift-a", displayedAtMs: T(20), displayDigest: "dg-B" }),
    "s1":   lrow({ reviewId: "S1", jobId: "shift-a", status: "sent" }),          // 有状态无时间
    "s2":   lrow({ reviewId: "S2", jobId: "shift-a" }),                          // 皆无
    "blk":  lrow({ reviewId: "B1", jobId: "shift-a", status: "blocked", atMs: T(9) }), // 非发送事实
  };
  const p = projectRepliesLedger(replies);
  assert.equal(p.rowsRead, 5);
  assert.equal(p.skipped.length, 2);
  assert.deepEqual(p.skipped.map((s) => s.reason).sort(), ["no_timestamp_or_status", "status_without_timestamp"]);
  const report = auditRepliesLedger(replies, { now: NOW });
  const c1 = report.entries.find((e) => e.reviewId === "C1");
  assert.equal(c1.stage, "conflict");
  assert.deepEqual(c1.digests, ["dg-A", "dg-B"]);
  assert.equal(report.entries.some((e) => e.reviewId === "B1"), false); // blocked 不投影
});

test("replies 投影行级终态兜底: 仅 status+atMs 亦投影;未明只回查", () => {
  const replies = {
    u1: lrow({ reviewId: "U1", jobId: "shift-a", status: "状态未明", atMs: T(3), ref: "act-u1" }),
    d1: lrow({ reviewId: "D1", jobId: "shift-a", status: "已展示", atMs: T(2), displayDigest: "dg-D1" }),
  };
  const report = auditRepliesLedger(replies, { now: NOW });
  const byId = new Map(report.entries.map((e) => [e.reviewId, e]));
  assert.equal(byId.get("U1").stage, "status_unknown");
  assert.equal(byId.get("U1").sendAllowed, false);
  assert.equal(byId.get("D1").stage, "displayed");
  assert.equal(byId.get("D1").pendingReview, false);
});

// ── 原程序账本 snake_case ISO 兼容层 + 北京 21:30 提交核验 ──

const liso = (over) => ({
  store_id: "苏杭汇", platform: "美团经营宝", reply_version: "v1", ...over,
});

test("兼容层: reserved_at/updated_at 不推算发送;21:30 批次窗口+有效批次核验", () => {
  const replies = {
    // 窗口内正常批次: 21:35 提交,batch-2026-12-20 批次业务日一致→ok
    "w1": liso({ review_id: "W1", job_id: "batch-2026-12-20", status: "sent",
      reserved_at: "2026-12-20T21:28:00+08:00", submitted_at: "2026-12-20T21:35:00+08:00",
      updated_at: "2026-12-20T21:40:00+08:00" }),
    // 早于窗口错时: 06:30 早晨提交(旧逻辑误判 ok)
    "w2": liso({ review_id: "W2", job_id: "batch-2026-12-20",
      submitted_at: "2026-12-20T06:30:00+08:00" }),
    // 早于窗口: 21:29:59
    "w3": liso({ review_id: "W3", job_id: "batch-2026-12-20",
      submitted_at: "2026-12-20T21:29:59+08:00" }),
    // 窗口边界: 21:30:00 开启即有效(不设截止点)
    "w4": liso({ review_id: "W4", job_id: "batch-2026-12-20",
      submitted_at: "2026-12-20T21:30:00+08:00" }),
    // 窗口内: 21:30:01(旧逻辑误判 late)
    "w5": liso({ review_id: "W5", job_id: "batch-2026-12-20",
      submitted_at: "2026-12-20T21:30:01+08:00" }),
    // 窗口内但业务日不符: 批次是前日,提交在今日窗口→待核
    "w6": liso({ review_id: "W6", job_id: "batch-2026-12-19", batch_day: "2026-12-19",
      submitted_at: "2026-12-20T21:40:00+08:00" }),
    // 窗口内缺批次依据(无业务日)→待核
    "w7": liso({ review_id: "W7", job_id: "shift-morning",
      submitted_at: "2026-12-20T21:45:00+08:00" }),
    // 早班只展示: 仅 reserved_at+updated_at,status=displayed——不得推算发送
    "w8": liso({ review_id: "W8", job_id: "batch-2026-12-20", status: "displayed",
      reserved_at: "2026-12-20T08:50:00+08:00", updated_at: "2026-12-20T09:40:00+08:00",
      display_digest: "dg-W8" }),
    // 未明: 声称已发但只有 updated_at→send_unknown,不虚构提交时刻
    "w9": liso({ review_id: "W9", job_id: "batch-2026-12-20", status: "sent",
      updated_at: "2026-12-20T10:00:00+08:00" }),
    // 跨日: 前日 23:40 预留,当日 21:31 窗口内提交,批次日一致→ok
    "w10": liso({ review_id: "W10", job_id: "batch-2026-12-20", batch_day: "2026-12-20",
      reserved_at: "2026-12-19T23:40:00+08:00", submitted_at: "2026-12-20T21:31:00+08:00",
      displayed_at: "2026-12-20T22:05:00+08:00", display_digest: "dg-W10" }),
    // 去重: 同一发送事实(同 ref)在两个行键下重复登记——合并计数不新增条目
    "w11a": liso({ review_id: "W11", job_id: "batch-2026-12-20", ref: "act-W11",
      submitted_at: "2026-12-20T21:33:00+08:00" }),
    "w11b": liso({ review_id: "W11", job_id: "batch-2026-12-20", ref: "act-W11",
      submitted_at: "2026-12-20T21:33:00+08:00" }),
    // 正文隔离: 带顾客正文字段不进入输出
    "w12": liso({ review_id: "W12", job_id: "batch-2026-12-20",
      submitted_at: "2026-12-20T21:50:00+08:00",
      content: "顾客正文不应进入证据", reply_text: "回复正文不应进入证据" }),
  };
  const now = Date.parse("2026-12-20T23:00:00+08:00");
  const report = auditLegacyRepliesLedger(replies, { now });
  const byId = new Map(report.entries.map((e) => [e.reviewId, e]));

  // 窗口内+批次一致→ok;早于窗口→early;批次缺/不符→batch_unverified
  assert.equal(byId.get("W1").submitCheck, "ok");
  assert.equal(byId.get("W1").stage, "status_unknown"); // 已发未回执=未明
  assert.equal(byId.get("W2").submitCheck, "early");
  assert.equal(byId.get("W3").submitCheck, "early");   // 21:29:59 早于窗口
  assert.equal(byId.get("W4").submitCheck, "ok");      // 21:30:00 窗口开启
  assert.equal(byId.get("W5").submitCheck, "ok");      // 21:30:01 正常批次不判错
  assert.equal(byId.get("W6").submitCheck, "batch_unverified");
  assert.ok(byId.get("W6").pendingReasons.includes("batch_day_mismatch"));
  assert.equal(byId.get("W7").submitCheck, "batch_unverified");
  assert.ok(byId.get("W7").pendingReasons.includes("batch_day_missing"));
  assert.deepEqual(report.earlySubmits.map((s) => s.reviewId).sort(), ["W2", "W3"]);
  const earlyById = new Map(report.earlySubmits.map((s) => [s.reviewId, s]));
  assert.equal(earlyById.get("W2").beijingTime, "06:30");
  assert.equal(earlyById.get("W3").beijingTime, "21:29");

  // reserved_at+updated_at 不推算发送: W8 是 displayed 但无 sent 证据
  const w8 = byId.get("W8");
  assert.equal(w8.stage, "displayed");
  assert.equal(w8.submitCheck, "unknown");
  assert.ok(w8.pendingReasons.includes("submit_time_unverifiable"));
  const w9 = byId.get("W9");
  assert.equal(w9.stage, "status_unknown");
  assert.equal(w9.submitCheck, "unknown");
  assert.equal(w9.sendAllowed, false); // 未明禁重发

  // 跨日窗口内提交 ok;去重合并;错时与未知分列;正文隔离
  assert.equal(byId.get("W10").submitCheck, "ok");
  assert.equal(byId.get("W10").stage, "displayed");
  assert.equal(byId.get("W11").duplicates, 1);
  assert.equal(byId.get("W11").submitCheck, "ok");
  assert.equal(byId.get("W12").submitCheck, "ok");
  assert.deepEqual(report.unknownSubmits.map((s) => s.reviewId).sort(), ["W6", "W7", "W8", "W9"]);
  assert.equal(report.total, 12);
  const json = JSON.stringify(report);
  assert.ok(!json.includes("顾客正文") && !json.includes("回复正文"));
});

test("21:30 批次窗口单测: 早于窗口=错时,窗口无截止点", () => {
  assert.equal(submitBeforeBatchWindow(Date.parse("2026-12-20T06:30:00+08:00")), true);
  assert.equal(submitBeforeBatchWindow(Date.parse("2026-12-20T09:15:00+08:00")), true);  // 早晨提交=错时
  assert.equal(submitBeforeBatchWindow(Date.parse("2026-12-20T21:29:59+08:00")), true);
  assert.equal(submitBeforeBatchWindow(Date.parse("2026-12-20T21:30:00+08:00")), false); // 窗口开启
  assert.equal(submitBeforeBatchWindow(Date.parse("2026-12-20T21:30:01+08:00")), false);
  assert.equal(submitBeforeBatchWindow(Date.parse("2026-12-20T23:59:59+08:00")), false); // 无自造截止点
  assert.equal(submitBeforeBatchWindow(Date.parse("2026-12-20T13:30:00+00:00")), false); // 21:30 北京
  assert.equal(submitBeforeBatchWindow(Date.parse("2026-12-20T13:29:59+00:00")), true);  // 21:29:59 北京
  assert.equal(beijingBizDay(Date.parse("2026-12-20T21:35:00+08:00")), "2026-12-20");
  assert.equal(beijingBizDay(Date.parse("2026-12-20T16:30:00+00:00")), "2026-12-21"); // 次日 00:30 北京
});

test("兼容层投影: 分段 ISO 逐段出证;仅键字段缺失记 skipped", () => {
  const p = projectLegacyRepliesLedger({
    ok: liso({ review_id: "OK1", job_id: "j1", collected_at: "2026-12-20T08:00:00+08:00",
      drafted_at: "2026-12-20T08:30:00+08:00", reserved_at: "2026-12-20T08:45:00+08:00",
      submitted_at: "2026-12-20T09:00:00+08:00", displayed_at: "2026-12-20T09:30:00+08:00",
      display_digest: "dg-OK1" }),
    bad: { platform: "美团经营宝" },
    stale: liso({ review_id: "S1", job_id: "j1" }),
  });
  assert.equal(p.rowsRead, 3);
  assert.deepEqual(p.evidence.filter((e) => e.reviewId === "OK1").map((e) => e.kind),
    ["collect", "draft", "reserve", "sent", "displayed"]);
  assert.equal(p.skipped.length, 2);
  // reserved_at 不产生 sent 证据
  const onlyReserved = projectLegacyRepliesLedger({
    r1: liso({ review_id: "R1", job_id: "j1", reserved_at: "2026-12-20T08:45:00+08:00",
      updated_at: "2026-12-20T09:00:00+08:00" }),
  });
  assert.equal(onlyReserved.evidence.some((e) => e.kind === "sent"), false);
  assert.equal(onlyReserved.evidence.every((e) => e.kind === "reserve"), true);
});

// ── 真台账嵌套 review 兼容层(只读/脱敏) ──

const nrow = (review, over = {}) => ({
  review: { store_id: "苏杭汇", platform: "美团经营宝", original_version: "v1", ...review },
  job_id: "batch-2026-12-20", ...over,
});

test("真台账嵌套投影: 双验证独立键汇总;缺依据待核;路径/定位值/正文不外泄", () => {
  const replies = {
    // review_id 正常行: 窗口内提交+批次一致→ok,展示
    n1: nrow({ review_id: "N1" }, {
      reserved_at: "2026-12-20T21:28:00+08:00", submitted_at: "2026-12-20T21:35:00+08:00",
      displayed_at: "2026-12-20T22:10:00+08:00", evidence: { path: "docs/n1.txt", digest: "dg-N1" } }),
    // review_id 空 + 双验证 + 宿主稳定键 → anon 独立键;两行归并同键
    n2a: nrow({ review_id: null, unique_locator: "LOC-RAW-9", locator_unique_verified: true,
      identity_verified: true, stable_key: "sk-7f3a" }, {
      reserved_at: "2026-12-20T21:29:00+08:00", submitted_at: "2026-12-20T21:36:00+08:00",
      evidence: { path: "docs/n2.txt" } }),
    n2b: nrow({ review_id: null, unique_locator: "LOC-RAW-9", locator_unique_verified: true,
      identity_verified: true, stable_key: "sk-7f3a" }, {
      displayed_at: "2026-12-20T22:12:00+08:00", evidence: { path: "docs/n2b.txt", digest: "dg-N2" } }),
    // review_id 空 + 验证齐全但缺稳定键 → 不可键,记 skipped 不漏批
    n3: nrow({ review_id: null, unique_locator: "LOC-RAW-10", locator_unique_verified: true,
      identity_verified: true }, { reserved_at: "2026-12-20T21:30:00+08:00" }),
    // review_id 空 + 验证不全 → 不可键
    n4: nrow({ review_id: null, locator_unique_verified: false, identity_verified: true,
      stable_key: "sk-x" }, { reserved_at: "2026-12-20T21:31:00+08:00" }),
    // 缺 review 对象 → skipped
    n5: { job_id: "batch-2026-12-20", reserved_at: "2026-12-20T21:31:00+08:00" },
    // 早班只展示: state=displayed + updated_at,无提交字段→displayed 但提交未知待核
    n6: nrow({ review_id: "N6", unique_locator: "LOC-RAW-11" }, {
      state: "displayed", reserved_at: "2026-12-20T08:50:00+08:00",
      updated_at: "2026-12-20T09:40:00+08:00", display_digest: "dg-N6" }),
    // 声称已发仅 updated_at → send_unknown,不虚构提交时刻
    n7: nrow({ review_id: "N7" }, { state: "sent", updated_at: "2026-12-20T10:00:00+08:00" }),
    // 展示缺凭证摘要 → 待核
    n8: nrow({ review_id: "N8" }, { displayed_at: "2026-12-20T22:00:00+08:00",
      evidence: { path: "docs/n8.txt" } }),
    // 顾客标识字段不进入输出
    n9: nrow({ review_id: "N9", customer_name: "张三", phone: "138****" }, {
      submitted_at: "2026-12-20T21:45:00+08:00", text: "顾客正文不应进入证据" }),
  };
  const now = Date.parse("2026-12-20T23:00:00+08:00");
  const p = projectOriginalRepliesLedger(replies);
  assert.equal(p.rowsRead, 10);
  assert.deepEqual(p.skipped.map((s) => s.reason).sort(),
    ["review_id_unverifiable", "review_id_unverifiable", "review_missing"]);
  // 投影证据不含原始定位值/路径
  assert.ok(!JSON.stringify(p).includes("LOC-RAW") && !JSON.stringify(p).includes("docs/"));

  const report = auditOriginalRepliesLedger(replies, { now });
  const byId = new Map(report.entries.map((e) => [e.reviewId, e]));
  assert.equal(byId.get("N1").stage, "displayed");
  assert.equal(byId.get("N1").submitCheck, "ok");
  // 独立键: anon:sk-7f3a 汇总两行,不与其他键相混
  const anon = byId.get("anon:sk-7f3a");
  assert.equal(anon.stage, "displayed");
  assert.equal(anon.submitCheck, "ok");
  assert.equal(anon.attribution, "single");
  assert.equal(byId.get("N6").stage, "displayed");
  assert.equal(byId.get("N6").submitCheck, "unknown");          // 无真实提交时刻→待核
  assert.equal(byId.get("N7").stage, "status_unknown");
  assert.equal(byId.get("N7").sendAllowed, false);              // 未明绝不重发
  assert.ok(byId.get("N8").pendingReasons.includes("missing_display_digest"));
  assert.equal(byId.get("N9").submitCheck, "ok");
  assert.equal(report.total, 6);
  // 输出无原始定位值/路径/顾客标识/正文
  const json = JSON.stringify(report);
  for (const bad of ["LOC-RAW", "docs/", "n1.txt", "张三", "138", "顾客正文"]) {
    assert.ok(!json.includes(bad), `输出不应含 ${bad}`);
  }
});
