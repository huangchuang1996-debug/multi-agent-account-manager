// H49-G 1455G 评价回复批次核对消费层——主线缺失的实际调用。
// 直接消费宿主脱敏且授权的嵌套台账(OriginalRepliesLedger)与平台回读,
// 按 实体(店)+平台+批次+版本 核对近一次 21:30 批次: 应发/实发/展示/未明。
// 审计规则全部复用 prism-review-receipt-audit,本层只做注入、分类与面板转接。
//
// 主线接入补丁说明(不改共享面板):
//   1. 宿主在读取台账与平台回读后调用 verifyReviewBatch({replies, readback, now});
//   2. 将 out.reviewsFeed 传给 bindH49PanelVerifyFeed({source:"review-batch-verify", reviews: out.reviewsFeed});
//      面板已是结构鸭子类型,无需改动;out.missing/skipped 供运营待核清单,不上屏正文。
//   3. 真实调用示例见文件底部 REVIEW_BATCH_VERIFY_EXAMPLE 注释与同名测试。
// 红线: 不读正文文件、不发评价、不重发未知、不触发送器/设备/网络。

import {
  applySubmitChecks,
  auditReviewReceipts,
  beijingBizDay,
  makeReviewReceiptKey,
  projectOriginalRepliesLedger,
  REVIEW_RECEIPT_TIMEOUT_MS,
  type LegacyLedgerAuditResult,
  type OriginalRepliesLedger,
  type RepliesLedgerSkipped,
  type ReviewReceiptEvidence,
  type SubmitTimeCheck,
} from "./prism-review-receipt-audit";

// 平台回读条目(宿主只读提供): 回读证明平台是否展示该回复。
// reviewId 与台账一致;review_id 缺失的双验证行用 stableKey 对应 anon:<key>。
export interface PlatformReadbackItem {
  storeId: string;
  platform: string;
  reviewId?: string;
  stableKey?: string;      // 宿主不可逆脱敏稳定键——同 anon 键规则
  replyVersion?: string;
  displayed: boolean;      // true=回读确认展示;false=回读确认未展示
  digest?: string;         // 展示摘要指纹(脱敏令牌)
  observedAtMs: number;    // 回读观察时刻
}

export interface ReviewBatchVerifyInput {
  replies: OriginalRepliesLedger;
  readback?: readonly PlatformReadbackItem[];
  now?: number;            // 评估时刻;默认真实时钟
  batchDay?: string;       // 目标批次业务日;默认近一次 21:30 窗口所属业务日
  jobId?: string;          // 本批次任务号(宿主当前运行批次);给定时行任务号须一致,否则按跨批复用拒绝
  storeIds?: readonly string[]; // 本批次门店范围;给定时他店行按 other_store 不计应回/已发/已展示
  sendReceiptTimeoutMs?: number;
}

// 批次绑定(H51G2): 本批次业务日 + 唯一任务号 + 证据时刻不早于本批次 21:30 窗口,才算本批次。
// H53-DG(C06 跨日修复): 门店范围同属绑定——他店行不计本批次。
export type ReviewBatchBinding =
  | "bound"          // 绑定本批次
  | "missing_batch"  // 无任务号/批次业务日(如旧 Windows 台账行)——不显示通过
  | "other_batch"    // 属于其他批次业务日——不计本批次
  | "cross_batch"    // 跨批复用: 多任务号,或提交/展示早于本批次窗口(他日证据挂到本批次)
  | "job_mismatch"   // 业务日相同但任务号不是本批次任务号
  | "other_store";   // 不在本批次门店范围——不计本店批次

export type ReviewBatchCategory =
  | "displayed"               // 回执时限内展示(核销)
  | "displayed_after_timeout" // 超时后展示(核销,但回执曾超时——需查明迟滞)
  | "sent_unproven"           // 已发但展示未证(含回读确认未展示)——只复核不重发
  | "unknown"                 // 未明:回执不明/声称已发无提交时刻/结果不明——绝不重发
  | "conflict"                // 证据冲突
  | "expected_unsent"         // 近一次 21:30 应发但无发送事实
  | "cross_batch_reuse"       // 跨批复用: 他批次/他日证据挂到本批次——拒绝计入本批次
  | "other";                  // 未达发送流程(仅采集/拟稿或他批次)

export interface ReviewBatchMissing {
  key?: string;
  reviewId?: string;
  rowKey?: string;
  item:
    | "missing_submit_time"   // 有展示/未明事实但无真实提交时刻
    | "missing_display_proof" // 已发但无展示证据
    | "missing_readback"      // 已发但无平台回读覆盖
    | "missing_batch_day"     // 缺批次业务日依据
    | "missing_digest"        // 展示缺凭证摘要
    | "expected_not_sent"     // 应发未发
    | "review_id_unverifiable"// review_id 缺失且双验证/稳定键不足,整行不可键
    | "key_fields_missing"
    | "readback_unmatched"    // 回读无法对应台账键
    | "cross_batch_reuse"     // 跨批复用,不计本批次
    | "batch_unbound"         // 无任务号/批次依据,不显示通过
    // H51Z2 终态缺项(桌面在改内容对齐): 枚举合并于此,发射在宿主终态装配消费侧——本层不重复发射。
    | "terminal_unproven"     // 终态未证(缺平台可见证据/超时/未探测)——只回查
    | "terminal_conflict"     // 证据矛盾/证实不可见——人工处置
    | "proof_rejected";       // 人工回复/可见性证明记录被拒
}

export interface ReviewBatchRow {
  key: string;
  storeId: string;
  platform: string;
  reviewId: string;
  replyVersion: string;
  batchDay?: string;
  jobIds: string[];       // 作业归属——运行批次绑定用
  category: ReviewBatchCategory;
  stage: string;
  stageLabel: string;
  nextStep: string;
  sendAllowed: boolean;
  submitCheck: SubmitTimeCheck;
  crossDay: boolean;      // 预留/提交/展示跨北京时间日界
  batchBinding: ReviewBatchBinding;
  batchPass: boolean;     // 本批次展示通过: 绑定 + 展示 + 真实提交核验 ok + 有凭证摘要
  overdue: boolean;
  pendingReview: boolean;
  pendingReasons: string[];
  sentAtMs?: number;
  displayedAtMs?: number;
}

// 面板只读输入(与 bindH49PanelVerifyFeed 的 reviews.entries 结构一致)
export interface ReviewVerifyFeedEntry {
  storeId: string;
  platform: string;
  reviewId: string;
  stage: string;
  stageLabel: string;
  nextStep: string;
  sendAllowed: boolean;
}

export interface ReviewBatchVerifyResult {
  batchDay: string;          // 核对的批次业务日(近一次 21:30 所属日)
  generatedAtMs: number;
  counts: {
    expected: number;             // 应发:本批次进入发送流程的键
    sent: number;                 // 实发:有真实提交时刻
    displayed: number;            // 展示(含超时后展示)
    displayedAfterTimeout: number;
    sentUnproven: number;
    unknown: number;
    conflict: number;
    expectedUnsent: number;
    crossBatchReuse: number;      // 跨批复用(已拒绝)
    unboundBatch: number;         // 缺任务号/批次依据
  };
  // 面板分列(H53-DG/C06): 应回/已发/已展示/待核。四列与 counts 用同一套本批次绑定筛选。
  columns: {
    shouldReply: number;
    sent: number;
    displayed: number;
    pending: number;
  };
  rows: ReviewBatchRow[];
  missing: ReviewBatchMissing[];
  skipped: RepliesLedgerSkipped[];
  rowsRead: number;
  reviewsFeed: { entries: ReviewVerifyFeedEntry[] }; // → bindH49PanelVerifyFeed
  audit: LegacyLedgerAuditResult;                    // 完整六态核销+提交核验
}

// 本批次通过的阻断原因(中文短语);空串=可计本批次通过。消费层(终态装配)复用,口径单一出处。
const HOLD_WHY: Record<ReviewBatchBinding, string> = {
  bound: "", missing_batch: "缺批次依据", other_batch: "非本批次",
  cross_batch: "跨批复用", job_mismatch: "任务号不符", other_store: "非本店",
};
export function batchHoldReason(r: Pick<ReviewBatchRow, "batchBinding" | "stage" | "submitCheck" | "pendingReasons">): string {
  if (HOLD_WHY[r.batchBinding]) return HOLD_WHY[r.batchBinding];
  if (r.stage !== "displayed") return "缺平台展示回执";
  if (r.submitCheck !== "ok") return "缺真实提交时刻";
  return r.pendingReasons.includes("missing_display_digest") ? "缺凭证摘要" : "";
}

// 近一次 21:30 批次的所属业务日: 北京时刻≥21:30 取当日,否则取前一日。
export function latestBatchDay(nowMs: number): string {
  const BJ = 8 * 3600_000;
  const bj = nowMs + BJ;
  const minutes = Math.floor((bj % 86_400_000) / 60_000);
  const today = new Date(bj).toISOString().slice(0, 10);
  if (minutes >= 21 * 60 + 30) return today;
  return new Date(Math.floor(bj / 86_400_000) * 86_400_000 - 86_400_000).toISOString().slice(0, 10);
}

const TOKEN = /^[\w:.-]{1,120}$/;
const cleanTok = (v: unknown): string => typeof v === "string" && TOKEN.test(v) ? v : "";

// 平台回读 → displayed 证据(仅 displayed=true);false 只计覆盖,不产证据。
// 只接受能对上台账键的回读;对不上的记 unmatched(精确缺项),不凭空造键。
function readbackEvidence(
  items: readonly PlatformReadbackItem[],
  ledgerKeys: ReadonlySet<string>,
): { evidence: ReviewReceiptEvidence[]; covered: Set<string>; unmatched: PlatformReadbackItem[] } {
  const evidence: ReviewReceiptEvidence[] = [];
  const covered = new Set<string>();
  const unmatched: PlatformReadbackItem[] = [];
  for (const rb of items) {
    const storeId = cleanTok(rb.storeId) || String(rb.storeId ?? "").trim();
    const platform = cleanTok(rb.platform) || String(rb.platform ?? "").trim();
    const reviewId = cleanTok(rb.reviewId) || (cleanTok(rb.stableKey) ? `anon:${cleanTok(rb.stableKey)}` : "");
    if (!storeId || !platform || !reviewId || !Number.isFinite(rb.observedAtMs)) {
      unmatched.push(rb);
      continue;
    }
    const version = cleanTok(rb.replyVersion) || "v1";
    const key = makeReviewReceiptKey({ storeId, platform, reviewId, replyVersion: version });
    if (!ledgerKeys.has(key)) {
      unmatched.push(rb); // 回读无台账对应——记缺项,不产生幽灵条目
      continue;
    }
    covered.add(key);
    if (rb.displayed === true) {
      evidence.push({
        kind: "displayed", storeId, platform, reviewId,
        replyVersion: version,
        atMs: rb.observedAtMs,
        ref: `readback#${key}`,
        digest: cleanTok(rb.digest) || undefined,
      });
    }
  }
  return { evidence, covered, unmatched };
}

export function verifyReviewBatch(input: ReviewBatchVerifyInput): ReviewBatchVerifyResult {
  const now = input.now ?? Date.now();
  const timeoutMs = input.sendReceiptTimeoutMs ?? REVIEW_RECEIPT_TIMEOUT_MS;
  const batchDay = input.batchDay || latestBatchDay(now);

  // 1. 台账嵌套投影 + 平台回读注入——同一审计引擎,不重复实现
  const p = projectOriginalRepliesLedger(input.replies);
  const ledgerKeys = new Set(p.evidence.map((e) => makeReviewReceiptKey(e)));
  const rb = readbackEvidence(input.readback ?? [], ledgerKeys);
  const allEvidence = [...p.evidence, ...rb.evidence];
  const report = auditReviewReceipts(allEvidence, { now, requireJobAttribution: true });
  const checked = applySubmitChecks(report, allEvidence);

  // 2. 每键时间线(真实提交/展示/预留时刻)——超时后展示与跨日判定
  type Times = { sent: number[]; displayed: number[]; reserved: number[] };
  const times = new Map<string, Times>();
  for (const e of allEvidence) {
    const k = `${e.storeId}|${e.platform}|${e.reviewId}|${e.replyVersion}`;
    const t = times.get(k) ?? { sent: [], displayed: [], reserved: [] };
    if (e.kind === "sent") t.sent.push(e.atMs);
    if (e.kind === "displayed") t.displayed.push(e.atMs);
    if (e.kind === "reserve") t.reserved.push(e.atMs);
    times.set(k, t);
  }

  const jobId = cleanTok(input.jobId) || undefined;
  const storeScope = new Set((input.storeIds ?? []).map((s) => String(s ?? "").trim()).filter(Boolean));
  const windowStartMs = Date.parse(`${batchDay}T21:30:00+08:00`);

  // 3. 分类: 冲突 > 跨批复用 > 超时后展示/展示 > 未明 > 已发未证 > 应发未发 > other
  const rows: ReviewBatchRow[] = checked.entries.map((e) => {
    const t = times.get(e.key) ?? { sent: [], displayed: [], reserved: [] };
    const sentAtMs = t.sent.length ? Math.min(...t.sent) : undefined;
    const displayedAtMs = t.displayed.length ? Math.min(...t.displayed) : undefined;
    const hasUnknownEvidence = e.stage === "status_unknown" && sentAtMs === undefined;
    const inBatch = e.batchDays.includes(batchDay);
    const crossDays = new Set(
      [...t.reserved, ...t.sent, ...t.displayed].map((ms) => beijingBizDay(ms)),
    );
    const crossDay = crossDays.size > 1;

    let batchBinding: ReviewBatchBinding;
    if (!e.jobIds.length || !e.batchDays.length) batchBinding = "missing_batch";
    else if (e.jobIds.length > 1 || e.batchDays.length > 1) batchBinding = "cross_batch";
    else if (e.batchDays[0] !== batchDay) batchBinding = "other_batch";
    else if (jobId && e.jobIds[0] !== jobId) batchBinding = "job_mismatch";
    else if (storeScope.size && !storeScope.has(e.storeId)) batchBinding = "other_store";
    else if ((sentAtMs !== undefined && (sentAtMs < windowStartMs || beijingBizDay(sentAtMs) !== batchDay))
      || (displayedAtMs !== undefined && displayedAtMs < windowStartMs)) batchBinding = "cross_batch";
    else batchBinding = "bound";

    let category: ReviewBatchCategory;
    if (e.stage === "conflict") category = "conflict";
    else if (batchBinding === "cross_batch" || batchBinding === "job_mismatch") category = "cross_batch_reuse";
    else if (e.stage === "displayed") {
      category = sentAtMs !== undefined && displayedAtMs !== undefined && displayedAtMs - sentAtMs >= timeoutMs
        ? "displayed_after_timeout"
        : "displayed";
    } else if (e.stage === "status_unknown" && (hasUnknownEvidence || sentAtMs === undefined)) category = "unknown";
    else if (sentAtMs !== undefined) category = "sent_unproven";
    else if (inBatch && e.stage === "reserved") category = "expected_unsent"; // 本批次已预留却无发送事实
    else category = "other";

    return {
      key: e.key,
      storeId: e.storeId,
      platform: e.platform,
      reviewId: e.reviewId,
      replyVersion: e.replyVersion,
      batchDay: e.batchDays[0],
      jobIds: e.jobIds,
      category,
      stage: e.stage,
      stageLabel: e.stageLabel,
      nextStep: e.nextStep,
      sendAllowed: e.sendAllowed && batchBinding === "bound", // 只减不增: 未绑定本批次一律不放行
      submitCheck: e.submitCheck,
      crossDay,
      batchBinding,
      batchPass: batchBinding === "bound" && e.stage === "displayed" && e.submitCheck === "ok"
        && !e.pendingReasons.includes("missing_display_digest"),
      overdue: e.overdue,
      pendingReview: e.pendingReview,
      pendingReasons: e.pendingReasons,
      sentAtMs,
      displayedAtMs,
    };
  });

  // 4. 计数(H53-DG/C06 跨日修复): 应回/已发/已展示/待核统一用 batchBinding==="bound" 筛选——
  // 禁止期望按声明业务日而发送展示按绑定过滤的两套口径(错标今日业务日、时刻属昨日时
  // 旧口径得 expected=1/sent=0/displayed=0 自相矛盾;统一后该行整行拒绝,三列一致为 0)。
  // crossBatchReuse/unboundBatch 统计的是已被拒绝的行,故不按 bound 筛选。
  const count = (c: ReviewBatchCategory) => rows.filter((r) => r.category === c).length;
  const boundCount = (pred: (r: ReviewBatchRow) => boolean) =>
    rows.filter((r) => r.batchBinding === "bound" && pred(r)).length;
  const counts = {
    expected: boundCount((r) => r.category !== "other"),
    sent: boundCount((r) => r.sentAtMs !== undefined),
    displayed: boundCount((r) => r.category === "displayed" || r.category === "displayed_after_timeout"),
    displayedAfterTimeout: boundCount((r) => r.category === "displayed_after_timeout"),
    sentUnproven: boundCount((r) => r.category === "sent_unproven"),
    unknown: boundCount((r) => r.category === "unknown"),
    conflict: boundCount((r) => r.category === "conflict"),
    expectedUnsent: boundCount((r) => r.category === "expected_unsent"),
    crossBatchReuse: count("cross_batch_reuse"),
    unboundBatch: rows.filter((r) => r.batchBinding === "missing_batch").length,
  };
  const columns = {
    shouldReply: counts.expected,
    sent: counts.sent,
    displayed: counts.displayed,
    pending: boundCount((r) =>
      r.category === "unknown"
      || r.category === "sent_unproven"
      || r.category === "conflict"
      || r.category === "expected_unsent"
      || r.category === "displayed_after_timeout"
      || r.pendingReview
      || (!r.batchPass && (r.category === "displayed" || r.sentAtMs !== undefined)),
    ),
  };

  // 5. 精确缺项——不上正文,只给可追查的键与缺项名
  const missing: ReviewBatchMissing[] = [];
  for (const sk of [...p.skipped]) {
    missing.push({
      rowKey: sk.key,
      item: sk.reason === "review_id_unverifiable" ? "review_id_unverifiable" : "key_fields_missing",
    });
  }
  for (const r of rows) {
    if ((r.stage === "displayed" || r.stage === "status_unknown" || r.stage === "conflict") && r.sentAtMs === undefined) {
      missing.push({ key: r.key, reviewId: r.reviewId, item: "missing_submit_time" });
    }
    if (r.category === "sent_unproven") missing.push({ key: r.key, reviewId: r.reviewId, item: "missing_display_proof" });
    if (r.sentAtMs !== undefined && r.displayedAtMs === undefined && !rb.covered.has(r.key)) {
      missing.push({ key: r.key, reviewId: r.reviewId, item: "missing_readback" }); // 已发未证且无回读——须补回读
    }
    if (r.pendingReasons.includes("batch_day_missing")) missing.push({ key: r.key, reviewId: r.reviewId, item: "missing_batch_day" });
    if (r.pendingReasons.includes("missing_display_digest")) missing.push({ key: r.key, reviewId: r.reviewId, item: "missing_digest" });
    if (r.category === "expected_unsent") missing.push({ key: r.key, reviewId: r.reviewId, item: "expected_not_sent" });
    if (r.category === "cross_batch_reuse") missing.push({ key: r.key, reviewId: r.reviewId, item: "cross_batch_reuse" });
    if (r.batchBinding === "missing_batch" && r.category !== "other" && !r.pendingReasons.includes("batch_day_missing")) {
      missing.push({ key: r.key, reviewId: r.reviewId, item: "batch_unbound" });
    }
  }
  for (const um of rb.unmatched) missing.push({ item: "readback_unmatched", reviewId: um.reviewId });

  // 6. 面板只读转接——字段与 bindH49PanelVerifyFeed 的 reviews.entries 一致。
  // 已展示但未达本批次通过(缺批次/他批次/跨批复用/缺真实提交时刻/缺摘要)降为待核,不显示通过。
  const reviewsFeed = {
    entries: rows.map((r) => {
      const hold = r.stage === "displayed" && !r.batchPass;
      const why = batchHoldReason(r);
      return {
        storeId: r.storeId,
        platform: r.platform,
        reviewId: r.reviewId,
        stage: hold ? "status_unknown" : r.stage,
        stageLabel: hold ? `展示待核·${why}` : r.stageLabel,
        nextStep: hold ? `${why}：不计本批次通过，只回查，禁止重发` : r.nextStep,
        sendAllowed: r.sendAllowed,
      };
    }),
  };

  const audit: LegacyLedgerAuditResult = {
    ...report,
    ...checked,
    skipped: p.skipped,
    rowsRead: p.rowsRead,
  };
  return { batchDay, generatedAtMs: now, counts, columns, rows, missing, skipped: p.skipped, rowsRead: p.rowsRead, reviewsFeed, audit };
}

// 真实调用示例(主线接入补丁说明——不改共享面板):
//
//   import { verifyReviewBatch } from "./prism-review-batch-verify";
//   import { bindH49PanelVerifyFeed } from "./prism-h49-panel";
//
//   // 宿主完成脱敏与授权后,把嵌套台账与平台回读传入:
//   const out = verifyReviewBatch({
//     replies: hostRedactedReplies,   // 宿主授权读取的 replies 映射(嵌套 review 行)
//     readback: hostPlatformReadback, // 宿主平台回读(只读)
//     now: Date.now(),
//   });
//   // 面板只读标注——结构鸭子类型,面板零改动:
//   bindH49PanelVerifyFeed({ source: "review-batch-verify", reviews: out.reviewsFeed });
//   // 运营待核清单(精确缺项,不含正文):
//   //   out.missing → 应发未发/缺提交时刻/缺回读/缺批次日/缺摘要/不可键行
//   //   out.rows    → 逐键分类: 超时后展示/跨日/已发未证/冲突/未明
//   // 任何分类 sendAllowed=false;unknown 绝不重发。
export const REVIEW_BATCH_VERIFY_EXAMPLE = "verifyReviewBatch({replies,readback,now}) → bindH49PanelVerifyFeed({reviews:out.reviewsFeed})";
