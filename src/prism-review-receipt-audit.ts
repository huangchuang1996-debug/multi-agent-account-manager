// H49-G 评价回复平台回执核销——按 门店+平台+评价编号+回复版本 去重键归并回执证据,
// 区分 采集/拟稿/预留/状态未明/平台已展示/证据冲突 六态,输出不含顾客正文的
// 状态与下一步。已发未回执超时后只复核;状态未明与冲突一律禁止重发。
// 只读取既有审批台账类型(ApprovalActionRecord)做证据映射,不改发送器与后端。

import type { ApprovalActionRecord } from "./types";

// 评价回复生命周期六态(输出态,非输入证据种类)。
export type ReviewReplyStage =
  | "collected"       // 采集:评价已入台账,尚无拟稿
  | "drafted"         // 拟稿:回复草稿完成(含发送已证实未执行的回落),未预留
  | "reserved"        // 预留:发送动作已审批放行,尚未发出
  | "status_unknown"  // 状态未明:已发未回执(含超时)/回执不明——只复核,禁止重发
  | "displayed"       // 平台已展示:核销完成
  | "conflict";       // 证据冲突:同一去重键出现互斥终态或重发嫌疑——人工核对

export const REVIEW_STAGE_LABEL: Record<ReviewReplyStage, string> = {
  collected: "采集",
  drafted: "拟稿",
  reserved: "预留",
  status_unknown: "状态未明",
  displayed: "平台已展示",
  conflict: "证据冲突",
};

// 已发未回执的复核等待上限——超时即状态未明,只复核不重发。
export const REVIEW_RECEIPT_TIMEOUT_MS = 10 * 60_000;

// 输入证据——只有引用与事实,不含评价/回复正文。
export type ReviewReceiptEvidenceKind =
  | "collect"       // 平台侧采集到该评价
  | "draft"         // 回复拟稿完成
  | "reserve"       // 发送动作已预留(审批放行)
  | "sent"          // 已向平台提交回复,回执未确认
  | "send_failed"   // 发送已证实未执行(回退拟稿态,可重新预留)
  | "send_unknown"  // 发送结果不明(回执缺失/超时/矛盾)——禁止重发
  | "displayed";    // 平台已展示该回复(核销凭证,也是未明态的复核结论)

export interface ReviewReceiptEvidence {
  kind: ReviewReceiptEvidenceKind;
  storeId: string;
  platform: string;
  reviewId: string;
  replyVersion: string;
  atMs: number;
  ref?: string;     // 凭证/动作引用号——不得含顾客或回复正文
  jobId?: string;   // 作业归属/批次号——缺失或混批记待核,不跨批归并
  digest?: string;  // 展示摘要指纹(脱敏短令牌,非正文)——同键不同摘要=证据冲突
  batchDay?: string; // 批次声明的业务日 YYYY-MM-DD——窗口开启后按所属业务日核验
}

export const makeReviewReceiptKey = (e: {
  storeId: string; platform: string; reviewId: string; replyVersion: string;
}) => `${e.storeId}|${e.platform}|${e.reviewId}|${e.replyVersion}`;

export interface ReviewReceiptAuditEntry {
  key: string;
  storeId: string;
  platform: string;
  reviewId: string;
  replyVersion: string;
  stage: ReviewReplyStage;
  stageLabel: string;
  nextStep: string;
  sendAllowed: boolean;    // 当前是否允许执行发送动作;未明/已展示/冲突一律 false
  overdue: boolean;
  duplicates: number;    // 完全相同的重复证据被合并的条数
  evidenceCount: number; // 有效(非重复)证据条数
  lastEventAtMs: number;
  refs: string[];        // 去重后的凭证/动作引用号
  jobIds: string[];      // 本键出现的作业归属(去重)
  attribution: "single" | "ambiguous" | "missing"; // 批次归属:单一/混批/缺批次
  digests: string[];     // 平台展示摘要指纹(去重)——>1 即冲突
  batchDays: string[];   // 批次声明的业务日(去重)——与提交北京日核对
  pendingReview: boolean;   // 待核:冲突/混批/缺批次/展示缺摘要——只回查不核销
  pendingReasons: string[];
}

export interface ReviewReceiptAuditReport {
  generatedAtMs: number;
  total: number;
  counts: Record<ReviewReplyStage, number>;
  // 按作业归属分桶的六态计数——不同批次各自成桶,绝不混加;
  // 归属不明/缺批次进 "ambiguous"/"missing" 桶,不挤占任一作业计数。
  byJob: Record<string, Record<ReviewReplyStage, number>>;
  entries: ReviewReceiptAuditEntry[];
}

export interface ReviewReceiptAuditOptions {
  now?: number;
  sendReceiptTimeoutMs?: number;
  requireJobAttribution?: boolean; // 台账投影开启——缺批次证据标待核
}

const EVIDENCE_KINDS = new Set<ReviewReceiptEvidenceKind>([
  "collect", "draft", "reserve", "sent", "send_failed", "send_unknown", "displayed",
]);

function assertEvidence(e: ReviewReceiptEvidence, index: number): void {
  const where = `第 ${index + 1} 条证据`;
  if (!e || typeof e !== "object") throw new Error(`${where}: 无效`);
  for (const f of ["storeId", "platform", "reviewId", "replyVersion"] as const) {
    if (typeof e[f] !== "string" || !e[f].trim()) throw new Error(`${where}: ${f} 缺失`);
  }
  if (!EVIDENCE_KINDS.has(e.kind)) throw new Error(`${where}: kind 无效`);
  if (!Number.isFinite(e.atMs)) throw new Error(`${where}: atMs 无效`);
  if (e.ref !== undefined && (typeof e.ref !== "string" || !e.ref.trim())) {
    throw new Error(`${where}: ref 无效`);
  }
}

interface KeyState {
  head: ReviewReceiptEvidence;   // 首条证据(承载 storeId/platform/reviewId/replyVersion)
  duplicates: number;
  fingerprints: Set<string>;     // kind|ref|atMs ——完全相同的证据只计一次
  collected: boolean;
  drafted: boolean;
  reserved: boolean;
  sendRefs: Set<string>;         // 发送类证据引用——≥2 个不同引用=同版本重发嫌疑
  sentAtMs: number;              // 最早一次 sent 事件时间
  sendKnownFailed: boolean;      // 已有"未执行"实证
  unknownSinceMs: number;        // 首个 send_unknown 事件时间(事件时,非评估时)
  advanceAfterUnknown: boolean;  // 未明之后再走 reserve/sent=重发嫌疑
  displayed: boolean;
  displayedWithoutDigest: boolean; // 有展示事实但缺摘要指纹——待核
  jobless: number;                 // 缺批次证据条数
  refs: Set<string>;
  jobIds: Set<string>;
  digests: Set<string>;
  batchDays: Set<string>;
  lastEventAtMs: number;
}

// 审批台账行 → 回执证据。reserved→预留;decision_sent→已发待回执;
// already_processed→平台已展示;result_unknown/failed→发送不明(failed 不证明未执行,
// 有未执行实证的由调用方显式给 send_failed);blocked/cancelled 非发送事实→null。
export function evidenceFromApprovalAction(a: ApprovalActionRecord): ReviewReceiptEvidence | null {
  const kindByStatus: Partial<Record<ApprovalActionRecord["status"], ReviewReceiptEvidenceKind>> = {
    reserved: "reserve",
    decision_sent: "sent",
    already_processed: "displayed",
    result_unknown: "send_unknown",
    failed: "send_unknown",
  };
  const kind = kindByStatus[a.status];
  if (!kind) return null;
  return {
    kind,
    storeId: a.storeId,
    platform: a.platform,
    reviewId: a.resource.replace(/^review[:|]/, "") || a.resource,
    replyVersion: a.ruleVersion || "v1",
    atMs: a.lastSeenMs,
    ref: a.actionKey || a.requestDedupeId || a.approvalId,
    jobId: a.workOrderId || undefined, // 台账动作的作业归属=工单号
  };
}

export function auditReviewReceipts(
  evidence: readonly ReviewReceiptEvidence[],
  opts: ReviewReceiptAuditOptions = {},
): ReviewReceiptAuditReport {
  const now = opts.now ?? Date.now();
  const timeoutMs = opts.sendReceiptTimeoutMs ?? REVIEW_RECEIPT_TIMEOUT_MS;
  const states = new Map<string, KeyState>();

  // 按事件时间归并——未明后再推进的判定不依赖输入顺序。
  const sorted = evidence
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.atMs - b.e.atMs || a.i - b.i);

  for (const { e, i } of sorted) {
    assertEvidence(e, i);
    const key = makeReviewReceiptKey(e);
    let s = states.get(key);
    if (!s) {
      s = {
        head: e, duplicates: 0, fingerprints: new Set(),
        collected: false, drafted: false, reserved: false,
        sendRefs: new Set(), sentAtMs: Infinity, sendKnownFailed: false,
        unknownSinceMs: Infinity, advanceAfterUnknown: false, displayed: false,
        displayedWithoutDigest: false, jobless: 0,
        refs: new Set(), jobIds: new Set(), digests: new Set(), batchDays: new Set(),
        lastEventAtMs: 0,
      };
      states.set(key, s);
    }
    const fp = `${e.kind}|${e.ref ?? ""}|${e.atMs}|${e.digest ?? ""}`;
    if (s.fingerprints.has(fp)) { s.duplicates++; continue; }
    s.fingerprints.add(fp);
    s.lastEventAtMs = Math.max(s.lastEventAtMs, e.atMs);
    if (e.ref) s.refs.add(e.ref);
    if (e.jobId) s.jobIds.add(e.jobId); else s.jobless++;
    if (e.batchDay) s.batchDays.add(e.batchDay);
    if (e.atMs > s.unknownSinceMs && (e.kind === "reserve" || e.kind === "sent")) {
      s.advanceAfterUnknown = true;
    }
    switch (e.kind) {
      case "collect": s.collected = true; break;
      case "draft": s.drafted = true; break;
      case "reserve": s.reserved = true; break;
      case "sent":
        s.sendRefs.add(e.ref ?? `sent@${e.atMs}`);
        s.sentAtMs = Math.min(s.sentAtMs, e.atMs);
        break;
      case "send_failed": s.sendKnownFailed = true; break;
      case "send_unknown":
        // 无引用的不明回执记到既有发送上;仅当从未见过发送才单独记一笔。
        if (e.ref) s.sendRefs.add(e.ref);
        else if (s.sendRefs.size === 0) s.sendRefs.add(`unknown@${e.atMs}`);
        s.unknownSinceMs = Math.min(s.unknownSinceMs, e.atMs);
        break;
      case "displayed":
        s.displayed = true;
        if (e.digest) s.digests.add(e.digest);
        else s.displayedWithoutDigest = true;
        break;
    }
  }

  const entries: ReviewReceiptAuditEntry[] = [...states.entries()].map(([key, s]) => {
    const overdue = s.sentAtMs !== Infinity && now - s.sentAtMs >= timeoutMs;
    const hasUnknownEvent = s.unknownSinceMs !== Infinity;
    const sentPending = s.sendRefs.size > 0 && !s.sendKnownFailed;

    let stage: ReviewReplyStage;
    if ((s.displayed && s.sendKnownFailed) || s.sendRefs.size > 1 ||
        s.advanceAfterUnknown || s.digests.size > 1) {
      stage = "conflict"; // 互斥终态并存 / 同版本两次发送 / 未明后再推进 / 展示摘要不一致
    } else if (s.displayed) {
      stage = "displayed"; // 复核见展示——未明态的正常消解
    } else if (s.sendKnownFailed) {
      stage = "drafted"; // 已证实未送达——回退拟稿态,可重新预留
    } else if (hasUnknownEvent || sentPending) {
      stage = "status_unknown"; // 含已发未回执(未超时亦未明,只等回执)
    } else if (s.reserved) {
      stage = "reserved";
    } else if (s.drafted) {
      stage = "drafted";
    } else {
      stage = "collected";
    }

    const nextStep = ({
      collected: "仅已采集：拟稿并经审批预留后才可回复平台，勿直接发送",
      drafted: s.sendKnownFailed
        ? "发送已证实未执行：核对草稿仍为当前版本后可重新预留"
        : "拟稿待审：审批放行预留后才可发送",
      reserved: "已预留：按批准通道发送一次，并等平台回执",
      status_unknown: hasUnknownEvent
        ? "发送结果不明：人工回查平台展示或原回执，禁止重发"
        : overdue
          ? "已发未回执且超时：只复核平台展示，禁止重发"
          : "已发待回执：等待平台回执，超时只复核不重发",
      displayed: "平台已展示：核销完成，勿重复发送",
      conflict: "证据冲突：人工核对原始回执与平台现状，核销前不得再发",
    } satisfies Record<ReviewReplyStage, string>)[stage];

    const attribution: ReviewReceiptAuditEntry["attribution"] =
      s.jobIds.size > 1 ? "ambiguous" : (s.jobIds.size === 1 && s.jobless === 0) ? "single" : "missing";
    const pendingReasons: string[] = [];
    if (stage === "conflict") pendingReasons.push("evidence_conflict");
    if (attribution === "ambiguous") pendingReasons.push("ambiguous_batch");
    if (attribution === "missing" && opts.requireJobAttribution) pendingReasons.push("missing_batch");
    if (stage === "displayed" && s.displayedWithoutDigest) pendingReasons.push("missing_display_digest");

    return {
      key,
      storeId: s.head.storeId,
      platform: s.head.platform,
      reviewId: s.head.reviewId,
      replyVersion: s.head.replyVersion,
      stage,
      stageLabel: REVIEW_STAGE_LABEL[stage],
      nextStep,
      sendAllowed: stage === "reserved",
      overdue,
      duplicates: s.duplicates,
      evidenceCount: s.fingerprints.size,
      lastEventAtMs: s.lastEventAtMs,
      refs: [...s.refs].sort(),
      jobIds: [...s.jobIds].sort(),
      attribution,
      digests: [...s.digests].sort(),
      batchDays: [...s.batchDays].sort(),
      pendingReview: pendingReasons.length > 0,
      pendingReasons,
    };
  }).sort((a, b) => a.key.localeCompare(b.key));

  const counts: Record<ReviewReplyStage, number> = {
    collected: 0, drafted: 0, reserved: 0, status_unknown: 0, displayed: 0, conflict: 0,
  };
  const byJob: ReviewReceiptAuditReport["byJob"] = {};
  for (const e of entries) {
    counts[e.stage]++;
    const bucket = e.attribution === "single" ? e.jobIds[0] : e.attribution;
    (byJob[bucket] ??= { collected: 0, drafted: 0, reserved: 0, status_unknown: 0, displayed: 0, conflict: 0 })[e.stage]++;
  }
  return { generatedAtMs: now, total: entries.length, counts, byJob, entries };
}

// 台账便捷入口——ApprovalActionRecord[] 先映射为证据再核销,规则同上。
export function auditApprovalActions(
  actions: readonly ApprovalActionRecord[],
  opts: ReviewReceiptAuditOptions = {},
): ReviewReceiptAuditReport {
  return auditReviewReceipts(
    actions.map(evidenceFromApprovalAction).filter((e): e is ReviewReceiptEvidence => e !== null),
    opts,
  );
}

// ---------------- 实机 replies 台账只读脱敏投影 ----------------
// 台账行只取白名单字段:编号/平台/批次/时间戳/状态/摘要指纹/引用。
// text、content、body、reply、issue 等任何正文字段一律不读,不进入证据链。

export interface RepliesLedgerRow {
  reviewId: string;
  storeId: string;
  platform: string;
  replyVersion?: string;
  jobId?: string;        // 作业归属(批次号)——缺失→缺批次待核
  batchId?: string;      // 批次字段别名
  status?: string;       // 行级终态: collected|drafted|reserved|sent|displayed|unknown|failed|not_executed|blocked|cancelled
  notExecuted?: boolean; // failed 且已证实未执行→send_failed;否则→send_unknown
  ref?: string;          // 凭证/动作引用号
  atMs?: number;         // 行状态时间(无分段时间戳时的兜底)
  collectedAtMs?: number;
  draftedAtMs?: number;
  reservedAtMs?: number;
  sentAtMs?: number;
  displayedAtMs?: number;
  failedAtMs?: number;
  unknownAtMs?: number;
  displayDigest?: string; // 平台展示摘要指纹(脱敏令牌,非正文)
  digest?: string;        // 摘要字段别名
  [k: string]: unknown;   // 其余字段(含正文)忽略
}

// 实机台账 replies 映射: { businessKey: row } 或行数组。
export type RepliesLedger = Record<string, RepliesLedgerRow> | readonly RepliesLedgerRow[];

export interface RepliesLedgerSkipped {
  key: string;
  reason: string;
}

export interface RepliesLedgerProjection {
  evidence: ReviewReceiptEvidence[];
  skipped: RepliesLedgerSkipped[];
  rowsRead: number;
}

export interface RepliesLedgerAuditResult extends ReviewReceiptAuditReport {
  skipped: RepliesLedgerSkipped[];
  rowsRead: number;
}

// 摘要/批次/引用只采令牌形态——词组、句子、带空白或换行的一律按缺失处理。
const LEDGER_TOKEN = /^[\w:.\-]{1,120}$/;
const cleanToken = (v: unknown): string =>
  typeof v === "string" && LEDGER_TOKEN.test(v) ? v : "";
const cleanMs = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

const ROW_STATUS_KIND: Record<string, ReviewReceiptEvidenceKind | "none"> = {
  collected: "collect", "采集": "collect",
  drafted: "draft", draft: "draft", "拟稿": "draft",
  reserved: "reserve", reserve: "reserve", "预留": "reserve",
  sent: "sent", "已发": "sent",
  displayed: "displayed", "已展示": "displayed", "平台已展示": "displayed",
  unknown: "send_unknown", status_unknown: "send_unknown", send_unknown: "send_unknown", "未明": "send_unknown", "状态未明": "send_unknown",
  failed: "send_failed", send_failed: "send_failed", not_executed: "send_failed", "未执行": "send_failed",
  blocked: "none", cancelled: "none", // 非发送事实——不投影
};

// replies 映射 → 回执证据流。一行可投影多段(各时间戳各出一条);
// 分段时间戳缺失时按行级 status+atMs 兜底;两者皆无→skipped,不猜状态。
export function projectRepliesLedger(replies: RepliesLedger): RepliesLedgerProjection {
  const rows: [string, RepliesLedgerRow][] = Array.isArray(replies)
    ? replies.map((row, i) => [`row-${i}`, row])
    : Object.entries(replies ?? {});
  const evidence: ReviewReceiptEvidence[] = [];
  const skipped: RepliesLedgerSkipped[] = [];
  const push = (base: Omit<ReviewReceiptEvidence, "kind" | "atMs">, kind: ReviewReceiptEvidenceKind, atMs: number | undefined) => {
    if (atMs === undefined) return;
    evidence.push({ ...base, kind, atMs, ref: base.ref ? `${base.ref}#${kind}` : undefined });
  };
  for (const [rowKey, row] of rows) {
    if (!row || typeof row !== "object") { skipped.push({ key: rowKey, reason: "row_invalid" }); continue; }
    const storeId = cleanToken(row.storeId) || String(row.storeId ?? "").trim();
    const platform = cleanToken(row.platform) || String(row.platform ?? "").trim();
    const reviewId = cleanToken(row.reviewId) || String(row.reviewId ?? "").trim();
    if (!storeId || !platform || !reviewId) {
      skipped.push({ key: rowKey, reason: "key_fields_missing" });
      continue;
    }
    const base = {
      storeId, platform, reviewId,
      replyVersion: cleanToken(row.replyVersion) || "v1",
      ref: cleanToken(row.ref) || cleanToken(rowKey) || undefined,
      jobId: cleanToken(row.jobId) || cleanToken(row.batchId) || undefined,
    };
    const before = evidence.length;
    const sentAt = cleanMs(row.sentAtMs);
    const failedAt = cleanMs(row.failedAtMs);
    const unknownAt = cleanMs(row.unknownAtMs);
    const displayedAt = cleanMs(row.displayedAtMs);
    const digest = cleanToken(row.displayDigest) || cleanToken(row.digest) || undefined;
    push(base, "collect", cleanMs(row.collectedAtMs));
    push(base, "draft", cleanMs(row.draftedAtMs));
    push(base, "reserve", cleanMs(row.reservedAtMs));
    if (sentAt !== undefined) push(base, "sent", sentAt);
    if (failedAt !== undefined) push(base, row.notExecuted === true ? "send_failed" : "send_unknown", failedAt);
    if (unknownAt !== undefined) push(base, "send_unknown", unknownAt);
    if (displayedAt !== undefined) push({ ...base, digest }, "displayed", displayedAt);
    const statusKind = row.status ? ROW_STATUS_KIND[String(row.status)] : undefined;
    if (statusKind === "none") continue; // blocked/cancelled 非发送事实
    if (statusKind && cleanMs(row.atMs) !== undefined) {
      push({ ...base, digest: statusKind === "displayed" ? digest : undefined }, statusKind, cleanMs(row.atMs));
    }
    if (evidence.length === before) {
      skipped.push({
        key: rowKey,
        reason: statusKind && cleanMs(row.atMs) === undefined
          ? "status_without_timestamp"
          : "no_timestamp_or_status",
      });
    }
  }
  return { evidence, skipped, rowsRead: rows.length };
}

// 主线调用点——实机 replies 台账直接核销:缺批次/混批/展示缺摘要标待核;
// byJob 分桶各自计数,早班 3 条与同时段 11 条不混加;只读,不触发送器。
export function auditRepliesLedger(
  replies: RepliesLedger,
  opts: ReviewReceiptAuditOptions = {},
): RepliesLedgerAuditResult {
  const p = projectRepliesLedger(replies);
  return {
    ...auditReviewReceipts(p.evidence, { ...opts, requireJobAttribution: true }),
    skipped: p.skipped,
    rowsRead: p.rowsRead,
  };
}

// ---------------- 原程序账本 snake_case ISO 兼容层(只读/脱敏) ----------------
// 原程序账本时间字段带偏移 ISO: reserved_at=预留, submitted_at/sent_at=实际提交,
// displayed_at=平台展示, updated_at=状态更新时间。
// 铁律: reserved_at 与 updated_at 永远不得推算为发送时刻——即使状态是 displayed。

export interface LegacyRepliesLedgerRow {
  review_id: string;
  store_id: string;
  platform: string;
  reply_version?: string;
  job_id?: string;
  batch_id?: string;
  batch_day?: string;    // 批次声明的业务日 YYYY-MM-DD(亦可从 batch_id/job_id 解析)
  biz_day?: string;
  business_day?: string;
  status?: string;
  not_executed?: boolean;
  ref?: string;
  collected_at?: string;
  drafted_at?: string;
  reserved_at?: string;
  submitted_at?: string;  // 实际提交时间(唯一可作 sent 的字段,另有 sent_at 别名)
  sent_at?: string;
  displayed_at?: string;
  failed_at?: string;
  unknown_at?: string;
  updated_at?: string;    // 状态更新时间——只兜底非 sent 终态,绝不推算发送
  display_digest?: string;
  digest?: string;
  [k: string]: unknown;   // 正文等其余字段一律不读
}

export type LegacyRepliesLedger =
  Record<string, LegacyRepliesLedgerRow> | readonly LegacyRepliesLedgerRow[];

const cleanIsoMs = (v: unknown): number | undefined =>
  typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : undefined;

const DAY_STRICT = /^20\d\d-\d\d-\d\d$/;
const cleanDay = (v: unknown): string => typeof v === "string" && DAY_STRICT.test(v.trim()) ? v.trim() : "";
// 批次号内嵌业务日: batch-2026-12-20 / night-20261220 → "2026-12-20"
const batchDayOf = (v: unknown): string => {
  if (typeof v !== "string") return "";
  const m = v.match(/(20\d\d)-?(\d\d)-?(\d\d)/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
};

export function projectLegacyRepliesLedger(replies: LegacyRepliesLedger): RepliesLedgerProjection {
  const rows: [string, LegacyRepliesLedgerRow][] = Array.isArray(replies)
    ? replies.map((row, i) => [`row-${i}`, row])
    : Object.entries(replies ?? {});
  const evidence: ReviewReceiptEvidence[] = [];
  const skipped: RepliesLedgerSkipped[] = [];
  const push = (base: Omit<ReviewReceiptEvidence, "kind" | "atMs">, kind: ReviewReceiptEvidenceKind, atMs: number | undefined) => {
    if (atMs === undefined) return;
    evidence.push({ ...base, kind, atMs, ref: base.ref ? `${base.ref}#${kind}` : undefined });
  };
  for (const [rowKey, row] of rows) {
    if (!row || typeof row !== "object") { skipped.push({ key: rowKey, reason: "row_invalid" }); continue; }
    const storeId = cleanToken(row.store_id) || String(row.store_id ?? "").trim();
    const platform = cleanToken(row.platform) || String(row.platform ?? "").trim();
    const reviewId = cleanToken(row.review_id) || String(row.review_id ?? "").trim();
    if (!storeId || !platform || !reviewId) {
      skipped.push({ key: rowKey, reason: "key_fields_missing" });
      continue;
    }
    const base = {
      storeId, platform, reviewId,
      replyVersion: cleanToken(row.reply_version) || "v1",
      ref: cleanToken(row.ref) || cleanToken(rowKey) || undefined,
      jobId: cleanToken(row.job_id) || cleanToken(row.batch_id) || undefined,
      batchDay: cleanDay(row.batch_day) || cleanDay(row.biz_day) || cleanDay(row.business_day)
        || batchDayOf(row.batch_id) || batchDayOf(row.job_id) || undefined,
    };
    const before = evidence.length;
    const collectedAt = cleanIsoMs(row.collected_at);
    const draftedAt = cleanIsoMs(row.drafted_at);
    const reservedAt = cleanIsoMs(row.reserved_at);
    const submittedAt = cleanIsoMs(row.submitted_at) ?? cleanIsoMs(row.sent_at);
    const failedAt = cleanIsoMs(row.failed_at);
    const unknownAt = cleanIsoMs(row.unknown_at);
    const displayedAt = cleanIsoMs(row.displayed_at);
    const updatedAt = cleanIsoMs(row.updated_at);
    const digest = cleanToken(row.display_digest) || cleanToken(row.digest) || undefined;
    push(base, "collect", collectedAt);
    push(base, "draft", draftedAt);
    push(base, "reserve", reservedAt);
    // 实际提交时刻只认 submitted_at/sent_at——reserved_at/updated_at 不得冒充
    push(base, "sent", submittedAt);
    if (failedAt !== undefined) push(base, row.not_executed === true ? "send_failed" : "send_unknown", failedAt);
    push(base, "send_unknown", unknownAt);
    push({ ...base, digest }, "displayed", displayedAt);
    // updated_at=状态更新时间:仅在该终态缺真实时间戳时兜底,且 sent/send_failed
    // 降为 send_unknown——绝不推算发送时刻(即使状态是 displayed 也只记展示观察)。
    const statusKind = row.status ? ROW_STATUS_KIND[String(row.status)] : undefined;
    if (statusKind && statusKind !== "none" && updatedAt !== undefined) {
      const realTs: Partial<Record<ReviewReceiptEvidenceKind, number | undefined>> = {
        collect: collectedAt, draft: draftedAt, reserve: reservedAt,
        sent: submittedAt, displayed: displayedAt,
        send_failed: failedAt, send_unknown: unknownAt ?? failedAt,
      };
      if (realTs[statusKind] === undefined) {
        const fallback: Record<string, ReviewReceiptEvidenceKind> = {
          collect: "collect", draft: "draft", reserve: "reserve",
          displayed: "displayed",
          sent: "send_unknown", send_failed: "send_unknown", send_unknown: "send_unknown",
        };
        const kind = fallback[statusKind] ?? "send_unknown";
        push({ ...base, digest: kind === "displayed" ? digest : undefined }, kind, updatedAt);
      }
    }
    if (evidence.length === before) {
      skipped.push({
        key: rowKey,
        reason: statusKind && statusKind !== "none" && updatedAt === undefined
          ? "status_without_timestamp"
          : "no_timestamp_or_status",
      });
    }
  }
  return { evidence, skipped, rowsRead: rows.length };
}

// ---------------- 提交时刻核验:北京每日 21:30 批次窗口 ----------------
// 语义修正(1400G): 21:30 是批次启动时刻而非截止点——窗口开启后不设自造截止;
// 早于当日北京 21:30 的提交=错时单列;窗口内提交按所属业务日+有效批次核验;
// 缺真实提交时刻或批次依据只报待核。展示/更新时间不等于提交,超时未明绝不重发。

export const REPLY_BATCH_WINDOW_START = "21:30+08:00";
const BJ_OFFSET_MS = 8 * 3600_000;
const WINDOW_START_MINUTES = 21 * 60 + 30;

// 提交时刻在其北京时间当日是否早于 21:30 窗口(早于窗口=错时)。
export const submitBeforeBatchWindow = (sentAtMs: number): boolean => {
  const bj = sentAtMs + BJ_OFFSET_MS;
  const minutes = Math.floor((bj % 86_400_000) / 60_000);
  return minutes < WINDOW_START_MINUTES;
};

// 提交时刻的所属业务日=北京时间当日(YYYY-MM-DD)。
export const beijingBizDay = (ms: number): string =>
  new Date(ms + BJ_OFFSET_MS).toISOString().slice(0, 10);

const beijingHHMM = (ms: number): string => {
  const m = Math.floor(((ms + BJ_OFFSET_MS) % 86_400_000) / 60_000);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

export type SubmitTimeCheck =
  | "ok"               // 窗口内提交且批次业务日一致
  | "early"            // 早于当日北京 21:30 窗口——错时
  | "batch_unverified" // 窗口内但缺批次依据/业务日不符——待核
  | "unknown"          // 有展示/未明事实但无真实提交时刻可核验
  | "none";            // 未进入发送流程

export interface SubmitCheckItem {
  key: string;
  reviewId: string;
  jobIds: string[];
  sentAtMs?: number;
  beijingTime?: string;  // HH:mm(北京时间,仅已知提交时刻时给出)
  reason?: string;
}

export interface LegacyLedgerAuditResult extends RepliesLedgerAuditResult {
  // 错时与未知分别报告——都不触发重发。
  earlySubmits: SubmitCheckItem[];   // 早于 21:30 窗口的错时提交
  unknownSubmits: SubmitCheckItem[]; // 无真实提交时刻/批次依据不足,只报待核
  entries: (ReviewReceiptAuditEntry & { submitCheck: SubmitTimeCheck })[];
}

// 原程序账本核销主线:兼容层投影→六态核销→21:30 批次窗口+有效批次核验。
// 核验只读不阻断:early/batch_unverified/unknown 分列报告并加待核原因,绝不重发。
export function auditLegacyRepliesLedger(
  replies: LegacyRepliesLedger,
  opts: ReviewReceiptAuditOptions = {},
): LegacyLedgerAuditResult {
  const p = projectLegacyRepliesLedger(replies);
  const report = auditReviewReceipts(p.evidence, { ...opts, requireJobAttribution: true });
  return {
    ...report, ...applySubmitChecks(report, p.evidence),
    skipped: p.skipped, rowsRead: p.rowsRead,
  };
}

// 提交核验共用: 对投影证据重算每键 sent 时刻,按 21:30 窗口+批次核验标注。
// 导出供消费层在注入平台回读证据后复用——审计规则单一出处,不重写。
export function applySubmitChecks(
  report: ReviewReceiptAuditReport,
  evidence: readonly ReviewReceiptEvidence[],
): Pick<LegacyLedgerAuditResult, "entries" | "earlySubmits" | "unknownSubmits"> {
  const sentByKey = new Map<string, number[]>();
  for (const e of evidence) {
    if (e.kind !== "sent") continue;
    const k = makeReviewReceiptKey(e);
    const arr = sentByKey.get(k) ?? [];
    arr.push(e.atMs);
    sentByKey.set(k, arr);
  }
  const earlySubmits: SubmitCheckItem[] = [];
  const unknownSubmits: SubmitCheckItem[] = [];
  const entries = report.entries.map((e) => {
    const sends = sentByKey.get(e.key) ?? [];
    const pendingReasons = [...e.pendingReasons];
    let submitCheck: SubmitTimeCheck = "none";
    if (sends.length) {
      const sentAtMs = Math.min(...sends);
      const item = { key: e.key, reviewId: e.reviewId, jobIds: e.jobIds, sentAtMs, beijingTime: beijingHHMM(sentAtMs) };
      if (submitBeforeBatchWindow(sentAtMs)) {
        submitCheck = "early"; // 早于当日 21:30 窗口——错时单列
        pendingReasons.push("submit_before_2130_window");
        earlySubmits.push({ ...item, reason: "submit_before_2130_window" });
      } else if (!e.jobIds.length || e.batchDays.length !== 1) {
        submitCheck = "batch_unverified"; // 缺批次依据——只报待核
        const reason = !e.jobIds.length ? "batch_missing"
          : e.batchDays.length > 1 ? "batch_day_ambiguous" : "batch_day_missing";
        pendingReasons.push(reason);
        unknownSubmits.push({ ...item, reason });
      } else if (e.batchDays[0] !== beijingBizDay(sentAtMs)) {
        submitCheck = "batch_unverified"; // 批次业务日与提交所属日不符——待核
        pendingReasons.push("batch_day_mismatch");
        unknownSubmits.push({ ...item, reason: "batch_day_mismatch" });
      } else {
        submitCheck = "ok";
      }
    } else if (e.stage === "displayed" || e.stage === "status_unknown" || e.stage === "conflict") {
      submitCheck = "unknown"; // 已展示/结果不明却无真实提交时刻——不可核验
      pendingReasons.push("submit_time_unverifiable");
      unknownSubmits.push({ key: e.key, reviewId: e.reviewId, jobIds: e.jobIds, reason: "submit_time_unverifiable" });
    }
    return { ...e, submitCheck, pendingReasons, pendingReview: pendingReasons.length > 0 };
  });
  return { entries, earlySubmits, unknownSubmits };
}

// ---------------- 真台账嵌套 review 兼容层(只读/脱敏) ----------------
// 原始台账 replies 行: review 嵌套 store_id/platform/review_id(可空)/
// unique_locator/locator_unique_verified/identity_verified/original_version;
// 外层 state/reserved_at/updated_at/evidence.path。
// 只读转接说明: 本层不读 evidence.path 指向的正文文件,不输出 unique_locator
// 原始定位值、路径或顾客标识;review_id 缺失时仅当 locator_unique_verified 与
// identity_verified 双真且宿主给出不可逆脱敏稳定键(stable_key/redacted_key)
// 才按 anon:<stable_key> 独立键汇总,否则记 skipped——不猜、不并错、不重发。

export interface OriginalReviewRef {
  store_id?: string;
  platform?: string;
  review_id?: string | null;
  unique_locator?: string;             // 原始定位值——绝不进入输出
  locator_unique_verified?: boolean;
  identity_verified?: boolean;
  original_version?: string;
  stable_key?: string;                 // 宿主提供不可逆脱敏稳定键
  redacted_key?: string;               // 稳定键别名
  [k: string]: unknown;
}

export interface OriginalRepliesRow {
  review?: OriginalReviewRef;
  state?: string;
  ref?: string;
  job_id?: string;
  batch_id?: string;
  batch_day?: string;
  biz_day?: string;
  business_day?: string;
  not_executed?: boolean;
  reserved_at?: string;
  collected_at?: string;
  drafted_at?: string;
  submitted_at?: string;
  sent_at?: string;
  displayed_at?: string;
  failed_at?: string;
  unknown_at?: string;
  updated_at?: string;
  display_digest?: string;
  evidence?: { path?: string; digest?: string; [k: string]: unknown }; // path 绝不读取/输出
  [k: string]: unknown;
}

export type OriginalRepliesLedger =
  Record<string, OriginalRepliesRow> | readonly OriginalRepliesRow[];

export function projectOriginalRepliesLedger(replies: OriginalRepliesLedger): RepliesLedgerProjection {
  const rows: [string, OriginalRepliesRow][] = Array.isArray(replies)
    ? replies.map((row, i) => [`row-${i}`, row])
    : Object.entries(replies ?? {});
  const evidence: ReviewReceiptEvidence[] = [];
  const skipped: RepliesLedgerSkipped[] = [];
  const push = (base: Omit<ReviewReceiptEvidence, "kind" | "atMs">, kind: ReviewReceiptEvidenceKind, atMs: number | undefined) => {
    if (atMs === undefined) return;
    evidence.push({ ...base, kind, atMs, ref: base.ref ? `${base.ref}#${kind}` : undefined });
  };
  for (const [rowKey, row] of rows) {
    if (!row || typeof row !== "object") { skipped.push({ key: rowKey, reason: "row_invalid" }); continue; }
    const review = row.review;
    if (!review || typeof review !== "object") {
      skipped.push({ key: rowKey, reason: "review_missing" });
      continue;
    }
    const storeId = cleanToken(review.store_id) || String(review.store_id ?? "").trim();
    const platform = cleanToken(review.platform) || String(review.platform ?? "").trim();
    if (!storeId || !platform) {
      skipped.push({ key: rowKey, reason: "key_fields_missing" });
      continue;
    }
    // review_id 可空: 双验证 + 宿主不可逆脱敏稳定键 → anon 独立键;否则跳过不猜
    let reviewId = cleanToken(review.review_id);
    if (!reviewId) {
      const dualVerified = review.locator_unique_verified === true && review.identity_verified === true;
      const stableKey = cleanToken(review.stable_key) || cleanToken(review.redacted_key);
      if (dualVerified && stableKey) {
        reviewId = `anon:${stableKey}`;
      } else {
        skipped.push({ key: rowKey, reason: "review_id_unverifiable" });
        continue;
      }
    }
    const base = {
      storeId, platform, reviewId,
      replyVersion: cleanToken(review.original_version) || "v1",
      ref: cleanToken(row.ref) || cleanToken(rowKey) || undefined,
      jobId: cleanToken(row.job_id) || cleanToken(row.batch_id) || undefined,
      batchDay: cleanDay(row.batch_day) || cleanDay(row.biz_day) || cleanDay(row.business_day)
        || batchDayOf(row.batch_id) || batchDayOf(row.job_id) || undefined,
    };
    const before = evidence.length;
    const collectedAt = cleanIsoMs(row.collected_at);
    const draftedAt = cleanIsoMs(row.drafted_at);
    const reservedAt = cleanIsoMs(row.reserved_at);
    const submittedAt = cleanIsoMs(row.submitted_at) ?? cleanIsoMs(row.sent_at);
    const failedAt = cleanIsoMs(row.failed_at);
    const unknownAt = cleanIsoMs(row.unknown_at);
    const displayedAt = cleanIsoMs(row.displayed_at);
    const updatedAt = cleanIsoMs(row.updated_at);
    const digest = cleanToken(row.display_digest) || cleanToken(row.evidence?.digest) || undefined;
    push(base, "collect", collectedAt);
    push(base, "draft", draftedAt);
    push(base, "reserve", reservedAt);
    push(base, "sent", submittedAt); // 仅真实提交字段可产 sent——reserved_at/updated_at 不行
    if (failedAt !== undefined) push(base, row.not_executed === true ? "send_failed" : "send_unknown", failedAt);
    push(base, "send_unknown", unknownAt);
    push({ ...base, digest }, "displayed", displayedAt);
    const statusKind = row.state ? ROW_STATUS_KIND[String(row.state)] : undefined;
    if (statusKind && statusKind !== "none" && updatedAt !== undefined) {
      const realTs: Partial<Record<ReviewReceiptEvidenceKind, number | undefined>> = {
        collect: collectedAt, draft: draftedAt, reserve: reservedAt,
        sent: submittedAt, displayed: displayedAt,
        send_failed: failedAt, send_unknown: unknownAt ?? failedAt,
      };
      if (realTs[statusKind] === undefined) {
        const fallback: Record<string, ReviewReceiptEvidenceKind> = {
          collect: "collect", draft: "draft", reserve: "reserve",
          displayed: "displayed",
          sent: "send_unknown", send_failed: "send_unknown", send_unknown: "send_unknown",
        };
        const kind = fallback[statusKind] ?? "send_unknown";
        push({ ...base, digest: kind === "displayed" ? digest : undefined }, kind, updatedAt);
      }
    }
    if (evidence.length === before) {
      skipped.push({
        key: rowKey,
        reason: statusKind && statusKind !== "none" && updatedAt === undefined
          ? "status_without_timestamp"
          : "no_timestamp_or_status",
      });
    }
  }
  return { evidence, skipped, rowsRead: rows.length };
}

// 真台账核销主线:嵌套投影→六态核销→21:30 窗口+批次核验。
// 缺可靠批次/凭证摘要/真实提交时刻一律待核;展示与提交分列;
// 行不可键→skipped 记档不漏批;任何路径不触发重发。
export function auditOriginalRepliesLedger(
  replies: OriginalRepliesLedger,
  opts: ReviewReceiptAuditOptions = {},
): LegacyLedgerAuditResult {
  const p = projectOriginalRepliesLedger(replies);
  const report = auditReviewReceipts(p.evidence, { ...opts, requireJobAttribution: true });
  return {
    ...report, ...applySubmitChecks(report, p.evidence),
    skipped: p.skipped, rowsRead: p.rowsRead,
  };
}
