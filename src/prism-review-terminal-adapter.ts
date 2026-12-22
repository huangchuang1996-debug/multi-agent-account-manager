// H49-G 1742G 评价回执只读终态适配——回收 W03 cef59bc 与 C06 e026cbd 的可靠部分。
// 复用自 W03: 实际可见探针独立于平台回读的第三通道、探针不得早于最早提交、
//   正面观察摘要须一致、无提交却可见=互斥冲突、证据缺失失败关闭。
// 复用自 C06: 跨批次日隔离键语义、计划安全断言(assertPlanSafe 对应物)、
//   纯函数+可序列化输入输出的重启纪律。不采用其 node:crypto 指纹——
//   本模块零 Node 依赖,可进 WebView;只用字符串拼接指纹。
// 新增覆盖: 人工已回跨批次终态——宿主登记的人工回复一旦命中同 店|平台|评价
//   (任意版本/任意批次日),该评价所有行终态 manual_replied,永不重发。
//
// 主线接入(主线独占,禁止增加发送): 
//   const out = verifyReviewBatch({replies, readback, now});
//   const term = adaptTerminalStates({verify: out, manualReplies, probes, now});
//   assertTerminalPlanSafe(term);  // 接线缺口见文件底部注释
// 红线: 不读正文、不发评价、不重发、不触设备/网络/账号;输入全部宿主脱敏。
import { draftReviewReply, writeoffBusinessObject } from "./prism-review-writeoff.js";

import { batchHoldReason, verifyReviewBatch } from "./prism-review-batch-verify";
import type {
  PlatformReadbackItem,
  ReviewBatchVerifyInput,
  ReviewBatchVerifyResult,
} from "./prism-review-batch-verify";

// 宿主人工回复登记(脱敏): 人工在平台/后台直接回复的评价。
export interface ManualReplyRecord {
  storeId: string;
  platform: string;
  reviewId: string;
  atMs: number;            // 人工回复时刻
  batchDay?: string;       // 人工回复发生时的批次业务日(可空=跨批次不区分)
  digest?: string;         // 回复摘要指纹(脱敏令牌)
  ref?: string;            // 宿主登记引用号
}

// 实际可见探针(独立于平台回读的第三通道——W03 通道语义)。
export interface VisibilityProbe {
  storeId: string;
  platform: string;
  reviewId: string;
  replyVersion?: string;   // 缺省 v1
  visible: boolean;        // true=实测可见;false=实测不可见
  digest?: string;
  observedAtMs: number;
  ref?: string;
}

export interface TerminalAdaptInput {
  verify: ReviewBatchVerifyResult;
  manualReplies?: readonly ManualReplyRecord[];
  probes?: readonly VisibilityProbe[];
  now?: number;
}

export type TerminalState =
  | "manual_replied"      // 人工已回(可跨批次)——终态核销,永不重发
  | "visible_confirmed"   // 平台终态: 展示证据与实际可见探针一致(同摘要)
  | "displayed_unprobed"  // 台账/回读已展示但无实际可见探针——待核
  | "not_visible"         // 探针证实不可见(有提交事实)——失败类,人工处置
  | "probe_conflict"      // 探针与展示/提交证据矛盾
  | "timeout_pending"     // 回执超时未决——只回查
  | "unknown_then_visible"// 结果未知/超时后回查可见(同摘要)——只读核销,不计本批次通过,永不重发
  | "unproven";           // 其余未证——只回查

export type TerminalAction =
  | "skip_terminal"   // 终态(人工已回/可见证实)——跳过
  | "verify_readonly" // 只读回查——超时/未证/未探测
  | "hold_manual";    // 冲突/失败类——人工处置,不自动做任何事

export interface TerminalEntry {
  key: string;
  storeId: string;
  platform: string;
  reviewId: string;
  replyVersion: string;
  batchDay?: string;
  terminal: TerminalState;
  action: TerminalAction;
  reasons: string[];
  manualReply?: { atMs: number; batchDay?: string; ref?: string; crossBatch: boolean };
  probe?: { visible: boolean; observedAtMs: number; digest?: string };
  resendAllowed: false;    // 恒 false
}

export interface TerminalRejection {
  reviewId?: string;
  reason: "probe_before_submission" | "probe_unmatched" | "probe_invalid" | "manual_invalid";
}

export interface TerminalAdaptation {
  generatedAtMs: number;
  entries: TerminalEntry[];
  counts: Record<TerminalState, number> & { total: number };
  rejected: TerminalRejection[];
  unmatchedProbes: number;
  resendAllowed: false;    // 计划级恒 false
}

const TOKEN = /^[\w:.-]{1,120}$/;
const tok = (v: unknown): string => typeof v === "string" && TOKEN.test(v) ? v : "";

export function adaptTerminalStates(input: TerminalAdaptInput): TerminalAdaptation {
  const now = input.now ?? Date.now();
  const rows = input.verify.rows;
  const rejected: TerminalRejection[] = [];
  for (const row of rows) {
    const reviewId = typeof row.reviewId === "string" ? row.reviewId : undefined;
    writeoffBusinessObject({
      kind: "unresolved_review",
      objectId: reviewId,
      submitState: row.category === "unknown" ? "unknown" : "none",
    });
    draftReviewReply({
      reviewId,
      platform: row.platform,
      templates: [{ id: "platform-default", source: "platform", body: "感谢评价", platform: row.platform }],
      submitState: row.category === "unknown" ? "unknown" : "none",
    });
  }

  // 1. 人工回复索引: 店|平台|评价 —— 跨批次跨版本命中(评价本体已回)
  const manualIndex = new Map<string, ManualReplyRecord[]>();
  for (const m of input.manualReplies ?? []) {
    const storeId = tok(m.storeId) || String(m.storeId ?? "").trim();
    const platform = tok(m.platform) || String(m.platform ?? "").trim();
    const reviewId = tok(m.reviewId);
    if (!storeId || !platform || !reviewId || !Number.isFinite(m.atMs)) {
      rejected.push({ reviewId: reviewId || undefined, reason: "manual_invalid" });
      continue;
    }
    const k = `${storeId}|${platform}|${reviewId}`;
    const arr = manualIndex.get(k) ?? [];
    arr.push(m);
    manualIndex.set(k, arr);
  }

  // 2. 探针索引 + 前置校验(W03): 观察不得早于该键最早真实提交
  const probeIndex = new Map<string, VisibilityProbe[]>();
  let unmatchedProbes = 0;
  const rowKeys = new Set(rows.map((r) => r.key));
  const firstSubmitByKey = new Map<string, number>();
  for (const r of rows) {
    if (r.sentAtMs !== undefined) {
      const cur = firstSubmitByKey.get(r.key);
      if (cur === undefined || r.sentAtMs < cur) firstSubmitByKey.set(r.key, r.sentAtMs);
    }
  }
  for (const p of input.probes ?? []) {
    const storeId = tok(p.storeId) || String(p.storeId ?? "").trim();
    const platform = tok(p.platform) || String(p.platform ?? "").trim();
    const reviewId = tok(p.reviewId);
    const version = tok(p.replyVersion) || "v1";
    if (!storeId || !platform || !reviewId || !Number.isFinite(p.observedAtMs) || typeof p.visible !== "boolean") {
      rejected.push({ reviewId: reviewId || undefined, reason: "probe_invalid" });
      continue;
    }
    const key = `${storeId}|${platform}|${reviewId}|${version}`;
    if (!rowKeys.has(key)) {
      unmatchedProbes++;
      rejected.push({ reviewId, reason: "probe_unmatched" });
      continue;
    }
    const firstSubmit = firstSubmitByKey.get(key);
    if (firstSubmit !== undefined && p.observedAtMs < firstSubmit) {
      rejected.push({ reviewId, reason: "probe_before_submission" });
      continue;
    }
    const arr = probeIndex.get(key) ?? [];
    arr.push(p);
    probeIndex.set(key, arr);
  }

  // 3. 逐键终态裁决: 人工已回 > 探针冲突 > 可见证实 > 不可见失败 > 超时 > 未证
  const entries: TerminalEntry[] = rows.map((r) => {
    const reasons: string[] = [];
    const idKey = `${r.storeId}|${r.platform}|${r.reviewId}`;
    const manuals = manualIndex.get(idKey) ?? [];
    // 人工已回跨批次: 任意批次日/版本的人工回复都覆盖本行
    const manual = manuals
      .filter((m) => m.atMs <= now)
      .sort((a, b) => b.atMs - a.atMs)[0];

    const probes = (probeIndex.get(r.key) ?? []).sort((a, b) => b.observedAtMs - a.observedAtMs);
    const probe = probes[0];
    const probeDigest = probe?.digest ? tok(probe.digest) || undefined : undefined;

    let terminal: TerminalState;
    let action: TerminalAction;
    if (manual) {
      terminal = "manual_replied";
      action = "skip_terminal";
      reasons.push("manual_reply_terminal");
    } else if (probe?.visible === true && r.stage === "status_unknown") {
      // 结果未知(含真实台账 submission_unknown)回查可见: W03 对"未知+可见"判未明而非冲突;
      // 有摘要才核销,缺摘要失败关闭只回查。两种情况都不计本批次通过、永不重发。
      terminal = probeDigest === undefined ? "unproven" : "unknown_then_visible";
      action = probeDigest === undefined ? "verify_readonly" : "skip_terminal";
      reasons.push(probeDigest === undefined ? "missing_visibility_digest" : "unknown_recheck_visible");
    } else if (probe?.visible === true && r.sentAtMs === undefined && r.stage !== "displayed") {
      terminal = "probe_conflict"; // 无任何发送尝试却可见=互斥矛盾(W03 visibility_without_submission)
      action = "hold_manual";
      reasons.push("visibility_without_submission");
    } else if (probe?.visible === true && r.stage === "displayed") {
      if (probeDigest === undefined) {
        terminal = "displayed_unprobed"; // 可见探针缺摘要——按 W03 缺证据失败关闭,只回查
        action = "verify_readonly";
        reasons.push("missing_visibility_digest");
      } else {
        terminal = "visible_confirmed";
        action = "skip_terminal";
        reasons.push("probe_matches_displayed");
      }
    } else if (probe?.visible === false && r.stage === "displayed") {
      terminal = "probe_conflict"; // 台账称已展示但实测不可见
      action = "hold_manual";
      reasons.push("probe_contradicts_displayed");
    } else if (probe?.visible === false && r.sentAtMs !== undefined) {
      terminal = "not_visible"; // 已提交但实测不可见——失败类
      action = "hold_manual";
      reasons.push("submitted_but_not_visible");
    } else if (r.stage === "displayed") {
      terminal = "displayed_unprobed";
      action = "verify_readonly";
      reasons.push("displayed_without_probe");
    } else if (r.overdue && (r.category === "sent_unproven" || r.category === "unknown")) {
      terminal = "timeout_pending";
      action = "verify_readonly";
      reasons.push("receipt_timeout_unresolved");
    } else if (probe?.visible === true && r.sentAtMs !== undefined) {
      terminal = "visible_confirmed"; // 有提交+实测可见(台账展示证据未到时)
      action = "skip_terminal";
      reasons.push("probe_confirms_submission");
    } else {
      terminal = "unproven";
      action = "verify_readonly";
      reasons.push("terminal_unproven");
    }

    return {
      key: r.key, storeId: r.storeId, platform: r.platform,
      reviewId: r.reviewId, replyVersion: r.replyVersion, batchDay: r.batchDay,
      terminal, action, reasons,
      manualReply: manual && {
        atMs: manual.atMs, batchDay: manual.batchDay, ref: manual.ref,
        crossBatch: manual.batchDay !== undefined && manual.batchDay !== r.batchDay,
      },
      probe: probe && { visible: probe.visible, observedAtMs: probe.observedAtMs, digest: probeDigest },
      resendAllowed: false,
    };
  });
  entries.sort((a, b) => a.key.localeCompare(b.key));

  const counts = {
    total: entries.length,
    manual_replied: 0, visible_confirmed: 0, displayed_unprobed: 0,
    not_visible: 0, probe_conflict: 0, timeout_pending: 0, unknown_then_visible: 0, unproven: 0,
  } as TerminalAdaptation["counts"];
  for (const e of entries) counts[e.terminal]++;

  return { generatedAtMs: now, entries, counts, rejected, unmatchedProbes, resendAllowed: false };
}

// C06 assertPlanSafe 对应物: 任何一层出现重发授权即抛错——接线前的最后防线。
export function assertTerminalPlanSafe(plan: TerminalAdaptation): true {
  const fail = (msg: string): never => {
    const err = new Error(`unsafe terminal plan: ${msg}`);
    (err as Error & { code?: string }).code = "UNSAFE_TERMINAL_PLAN";
    throw err;
  };
  if (!plan || typeof plan !== "object") fail("not an object");
  if (plan.resendAllowed !== false) fail("plan.resendAllowed must be false");
  for (const e of plan.entries ?? []) {
    if (e.resendAllowed !== false) fail(`entry ${e.key} resendAllowed must be false`);
    if (!["skip_terminal", "verify_readonly", "hold_manual"].includes(e.action)) {
      fail(`entry ${e.key} action=${e.action}`);
    }
  }
  return true;
}

// 接线缺口(主线接入时须补,本模块不补):
//   1. manualReplies 来源: 宿主须把人工在平台/后台直接回复的登记脱敏导出——
//      目前主线无此登记通道,接入前人工已回无法命中(安全默认: 不命中不核销)。
//   2. probes 来源: 实际可见探针须宿主以只读方式观察平台页面后给出,
//      本模块不发起任何观察;无探针时 displayed 一律 displayed_unprobed 待核。
//   3. adaptTerminalStates 输出尚未接 bindH49PanelVerifyFeed——
//      需要主线决定终态如何映射到面板 stage(skip_terminal→displayed 标注)。
export const TERMINAL_ADAPTER_WIRING_GAPS = "manualReplies通道/probes通道/面板映射 三处待主线接线";

// ─── H51G1 真实调用装配: 宿主 loadReviewBatch 可绑定 ───────────────────────
// 不再建审计工具——这里是把 F 的宿主端口(verify-host.ts 的 loadReviewBatch 同签名)
// 接到既有 verifyReviewBatch → adaptTerminalStates → assertTerminalPlanSafe 的真实调用链。
// 本段只做两件事的合成,不重写任何审计/核对逻辑:
//   1. 旧 Windows 台账合成: snake 平铺行 → 嵌套 review 行(纯字段改名,键不合规即 skipped);
//   2. 已回查证明映射: 宿主回查证明记录 → manualReplies/probes(无效记录进 rejected 不静默丢)。
// 判通过纪律: 仅 visible_confirmed/manual_replied 算通过;缺平台可见证据、未明、
// 超时、冲突、未探测一律不算通过;证明记录被拒绝同样封堵通过。

// 宿主 loadReviewBatch 返回的原始形状(在 F 端口形状上扩展,鸭子类型不进 F 文件)。
export interface ReviewBatchHostRaw {
  // 已嵌套规范化的台账映射/数组(宿主已按 OriginalRepliesLedger 整形)
  replies?: ReviewBatchVerifyInput["replies"];
  // 旧 Windows 台账原始行(嵌套或 snake 平铺,键值对或数组)——由本层合成
  windowsLedger?: unknown;
  // 已回查证明记录(人工回复/可见性观察,异构字段)
  recheckProofs?: readonly unknown[];
  readback?: readonly PlatformReadbackItem[];
  now?: number;
  batchDay?: string;
  businessDay?: string;    // 同 batchDay(B 批次 business_day 口径)
  batchId?: string;        // 本批次任务号(B ReviewReplyBatch.id);行 job_id 须一致才绑定本批次
  jobId?: string;          // 同 batchId
  storeIds?: readonly string[]; // 本批次门店范围(B 批次门店口径);他店行不计本批次
  sendReceiptTimeoutMs?: number;
}

// 与 F verify-host 同签名的可绑定端口: () => Promise<ReviewBatchHostRaw>。
export type LoadReviewBatchPort = () => Promise<ReviewBatchHostRaw> | ReviewBatchHostRaw;

const rec = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const ISOish = (v: unknown): number | undefined => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const ms = Date.parse(v.trim());
    if (Number.isFinite(ms)) return ms;
  }
  return undefined;
};

// 旧 Windows 台账合成(H51G2 对齐 B review-reply-ledger.json 真实形状):
//   review{platform, merchant_subject, entity_id, review_id, revision:数字} + 外层 state/reserved_at/updated_at(UTC)/
//   sha256/evidence.path/body。entity_id→store_id,revision→original_version "rev<N>";
//   旧程序状态词表 submission_unknown/pending/timeout/submitted→send_unknown(只回查),shown/replied→displayed,
//   rejected→blocked;未知态缺 updated_at 时以 reserved_at 作"未明起点"(非发送时刻),防止落成可发送的预留。
//   白名单输出: 正文(body/final_text)、evidence.path、unique_locator、merchant_subject 一律不出本层。
// snake 平铺行同样提升为嵌套行。返回 { rows: 合成后的键→行映射, skipped }。不读正文、不取 evidence.path 内容。
const REVIEW_KEEP = ["store_id", "platform", "review_id", "original_version",
  "locator_unique_verified", "identity_verified", "stable_key", "redacted_key"] as const;
const OUTER_KEEP = ["state", "ref", "job_id", "batch_id", "batch_day", "biz_day", "business_day",
  "collected_at", "drafted_at", "reserved_at", "submitted_at", "sent_at", "failed_at", "unknown_at",
  "displayed_at", "updated_at", "not_executed", "display_digest", "sha256"] as const;
const LEGACY_STATE: Record<string, string> = {
  submission_unknown: "send_unknown", pending: "send_unknown", timeout: "send_unknown", submitted: "send_unknown",
  shown: "displayed", replied: "displayed", rejected: "blocked",
};
export function normalizeWindowsLedger(raw: unknown): {
  rows: Record<string, Record<string, unknown>>;
  skipped: { key: string; reason: string }[];
} {
  const entries: [string, unknown][] = Array.isArray(raw)
    ? raw.map((row, i) => [`row-${i}`, row])
    : rec(raw) ? Object.entries(raw) : [];
  const rows: Record<string, Record<string, unknown>> = {};
  const skipped: { key: string; reason: string }[] = [];
  for (const [key, row] of entries) {
    if (!rec(row)) { skipped.push({ key, reason: "row_invalid" }); continue; }
    const src = rec(row.review) ? row.review : row;
    const review: Record<string, unknown> = {};
    for (const f of REVIEW_KEEP) if (src[f] !== undefined) review[f] = src[f];
    if (review.store_id === undefined && src.entity_id !== undefined) review.store_id = src.entity_id;
    const rev = src.revision;
    if (review.original_version === undefined && typeof rev === "number" && Number.isSafeInteger(rev) && rev >= 0) {
      review.original_version = `rev${rev}`;
    }
    if (review.store_id === undefined && review.platform === undefined && review.review_id === undefined) {
      skipped.push({ key, reason: "not_windows_ledger_row" });
      continue;
    }
    const out: Record<string, unknown> = { review };
    for (const f of OUTER_KEEP) if (row[f] !== undefined) out[f] = row[f];
    if (rec(row.evidence) && typeof row.evidence.digest === "string") out.evidence = { digest: row.evidence.digest };
    const st = typeof out.state === "string" ? out.state.trim().toLowerCase() : "";
    if (LEGACY_STATE[st]) out.state = LEGACY_STATE[st];
    if (out.state === "send_unknown" && out.updated_at === undefined && out.unknown_at === undefined
      && out.reserved_at !== undefined) out.unknown_at = out.reserved_at;
    rows[key] = out;
  }
  return { rows, skipped };
}

// 已回查证明 → manualReplies/probes。接受的证明类型:
//   manual_reply/人工回复 → ManualReplyRecord;visible/not_visible/可见性 → VisibilityProbe。
// 时刻字段 atMs/observedAtMs/at(ISO)宽容解析;无效证明进 rejected,绝不静默丢弃。
export function mapRecheckProofs(proofs: readonly unknown[]): {
  manualReplies: ManualReplyRecord[];
  probes: VisibilityProbe[];
  rejected: { index: number; reason: string }[];
} {
  const manualReplies: ManualReplyRecord[] = [];
  const probes: VisibilityProbe[] = [];
  const rejected: { index: number; reason: string }[] = [];
  proofs.forEach((raw, index) => {
    if (!rec(raw)) { rejected.push({ index, reason: "proof_invalid" }); return; }
    const storeRaw = raw.storeId ?? raw.store_id ?? raw.entityId ?? raw.entity_id; // 真实台账 entity_id=门店
    const storeId = tok(storeRaw) || String(storeRaw ?? "").trim(); // 店名可含中文——与适配层同口径
    const platform = tok(raw.platform) || String(raw.platform ?? "").trim();
    const reviewId = tok(raw.reviewId) || tok(raw.review_id);
    const atMs = ISOish(raw.atMs) ?? ISOish(raw.observedAtMs) ?? ISOish(raw.at);
    if (!storeId || !platform || !reviewId || atMs === undefined) {
      rejected.push({ index, reason: "proof_fields_missing" });
      return;
    }
    const type = String(raw.type ?? raw.kind ?? "").trim();
    const digest = tok(raw.digest) || undefined;
    const ref = tok(raw.ref) || undefined;
    const batchDay = typeof raw.batchDay === "string" && /^20\d\d-\d\d-\d\d$/.test(raw.batchDay) ? raw.batchDay : undefined;
    if (type === "manual_reply" || type === "manual" || type === "人工回复") {
      manualReplies.push({ storeId, platform, reviewId, atMs, batchDay, digest, ref });
    } else if (type === "visible" || type === "not_visible" || type === "visibility") {
      const visible = type === "not_visible" ? false
        : typeof raw.visible === "boolean" ? raw.visible
        : type === "visible" ? true : undefined;
      if (visible === undefined) { rejected.push({ index, reason: "proof_visibility_missing" }); return; }
      probes.push({
        storeId, platform, reviewId,
        replyVersion: tok(raw.replyVersion) || tok(raw.reply_version)
          || (typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 0
            ? `rev${raw.revision}` : undefined),
        visible, digest, observedAtMs: atMs, ref,
      });
    } else {
      rejected.push({ index, reason: "proof_type_unknown" });
    }
  });
  return { manualReplies, probes, rejected };
}

export interface ReviewTerminalAssembly {
  // F prism-verify-feed-consumer 读取的顶层字段: batchDay / reviewsFeed.entries / missing[].item
  batchDay: string;
  generatedAtMs: number;
  reviewsFeed: { entries: { storeId: string; platform: string; reviewId: string; stage: string;
    stageLabel: string; nextStep: string; sendAllowed: false }[] };
  missing: { key?: string; reviewId?: string; rowKey?: string; item: string }[];
  input: ReviewBatchVerifyInput;          // 实际进入 verify 的合成输入(已白名单脱敏,可查)
  ledgerSkipped: { key: string; reason: string }[];
  proofRejected: { index: number; reason: string }[];
  verify: ReviewBatchVerifyResult;
  terminal: TerminalAdaptation;
  pass: {
    ok: boolean;                          // 全部键达终态且零拒绝才算通过
    passedKeys: string[];                 // 本批次通过: 平台可见已证 + 绑定本批次 + 真实提交核验 ok + 有摘要
    skippedKeys: string[];                // 跳过(不计通过、永不重发): 人工已回 / 未知后回查可见
    blocked: { key: string; reviewId: string; terminal: TerminalState; action: TerminalAction; reasons: string[] }[];
    counts: { total: number; passed: number; skipped: number; blocked: number; rejected: number };
  };
}

// 真实调用链: 绑定宿主 loadReviewBatch → 合成台账/证明 → 批次核对 → 终态适配 → 安全断言。
// 未知/超时/缺可见证据一律 blocked 不算通过;任何路径不触发发送。
export async function runReviewTerminalAssembly(
  loadReviewBatch: LoadReviewBatchPort,
  opts?: { now?: number },
): Promise<ReviewTerminalAssembly> {
  if (typeof loadReviewBatch !== "function") throw new TypeError("loadReviewBatch port is required");
  const raw = await loadReviewBatch();
  const now = opts?.now ?? raw?.now ?? Date.now();

  // 1. 台账合成: windowsLedger 与已嵌套 replies 一并过白名单合成(replies 同名键优先);数组行加来源前缀防撞键
  const keyed = (v: unknown, prefix: string): [string, unknown][] =>
    Array.isArray(v) ? v.map((row, i) => [`${prefix}-${i}`, row]) : rec(v) ? Object.entries(v) : [];
  const norm = normalizeWindowsLedger(Object.fromEntries([
    ...keyed(raw?.windowsLedger, "win"), ...keyed(raw?.replies, "row"),
  ]));

  // 2. 证明映射
  const proofs = mapRecheckProofs(raw?.recheckProofs ?? []);

  // 3. 真实调用: 批次核对 → 终态适配 → 安全断言。本批次任务号/业务日由宿主批次上下文给出,不从行推断
  const input: ReviewBatchVerifyInput = {
    replies: norm.rows as ReviewBatchVerifyInput["replies"],
    readback: raw?.readback,
    now,
    batchDay: raw?.batchDay || raw?.businessDay,
    jobId: tok(raw?.jobId) || tok(raw?.batchId) || undefined,
    storeIds: raw?.storeIds,
    sendReceiptTimeoutMs: raw?.sendReceiptTimeoutMs,
  };
  const verify = verifyReviewBatch(input);
  const terminal = adaptTerminalStates({
    verify, manualReplies: proofs.manualReplies, probes: proofs.probes, now,
  });
  assertTerminalPlanSafe(terminal);

  // 4. 通过纪律: 通过=平台可见已证且本批次通过(batchPass);人工已回/未知后回查可见=跳过;其余阻断。
  //    缺平台可见证据、缺批次/跨批复用/任务号不符、缺真实提交时刻一律不显示通过;任何路径 sendAllowed=false。
  const rowByKey = new Map(verify.rows.map((r) => [r.key, r]));
  const feedByKey = new Map(verify.rows.map((r, i) => [r.key, verify.reviewsFeed.entries[i]]));
  const passedKeys: string[] = [];
  const skippedKeys: string[] = [];
  const blocked: ReviewTerminalAssembly["pass"]["blocked"] = [];
  const entries: ReviewTerminalAssembly["reviewsFeed"]["entries"] = [];
  const missing: ReviewTerminalAssembly["missing"] = [...verify.missing];
  for (const e of terminal.entries) {
    const row = rowByKey.get(e.key)!;
    const base = feedByKey.get(e.key)!;
    const ids = { storeId: e.storeId, platform: e.platform, reviewId: e.reviewId };
    const hold = batchHoldReason(row);
    let stage: string; let stageLabel: string; let nextStep: string;
    if (e.terminal === "visible_confirmed" && row.batchPass) {
      passedKeys.push(e.key);
      [stage, stageLabel, nextStep] = ["displayed", "平台可见已证·本批次", "本批次核销完成，勿重复发送"];
    } else if (e.terminal === "manual_replied" || e.terminal === "unknown_then_visible") {
      skippedKeys.push(e.key);
      [stage, stageLabel, nextStep] = e.terminal === "manual_replied"
        ? ["displayed", "人工已回·跳过", "人工已回复：跳过，不计本批次通过，禁止再发"]
        : ["displayed", "未知后回查可见·只读核销", "回查已可见：核销，不计本批次通过，禁止重发"];
    } else {
      const reasons = e.terminal === "visible_confirmed" ? [...e.reasons, `batch_not_passed:${hold}`] : e.reasons;
      blocked.push({ key: e.key, reviewId: e.reviewId, terminal: e.terminal, action: e.action, reasons });
      if (e.terminal === "displayed_unprobed") missing.push({ key: e.key, reviewId: e.reviewId, item: "missing_visibility_proof" });
      if (e.action === "hold_manual") {
        [stage, stageLabel, nextStep] = ["conflict",
          e.terminal === "not_visible" ? "已提交但平台不可见·人工处置" : "可见性证据矛盾·人工处置", "人工核对原始凭据，禁止重发"];
      } else if (e.terminal === "unproven" && ["collected", "drafted", "reserved"].includes(row.stage)) {
        [stage, stageLabel, nextStep] = [base.stage, base.stageLabel, base.nextStep]; // 未进发送流程: 保留原阶段,不授予发送
      } else {
        const label = e.terminal === "visible_confirmed" ? `可见但不计本批次·${hold}`
          : e.terminal === "displayed_unprobed" ? `展示待核·缺平台可见证据${hold ? `·${hold}` : ""}`
          : e.terminal === "timeout_pending" ? "回执超时·只回查"
          : row.category === "unknown" ? "结果未知·只回查" : "状态未证·只回查";
        [stage, stageLabel, nextStep] = ["status_unknown", label, "只回查，不计本批次通过，禁止重发"];
      }
    }
    entries.push({ ...ids, stage, stageLabel, nextStep, sendAllowed: false });
  }
  for (const sk of norm.skipped) missing.push({ rowKey: sk.key, item: "ledger_row_skipped" });
  for (const pr of proofs.rejected) missing.push({ rowKey: `proof-${pr.index}`, item: "recheck_proof_rejected" });
  for (const tr of terminal.rejected) missing.push({ reviewId: tr.reviewId, item: `recheck_${tr.reason}` });

  const rejectedCount = terminal.rejected.length + proofs.rejected.length + norm.skipped.length + verify.skipped.length;
  const ok = terminal.entries.length > 0 && blocked.length === 0 && rejectedCount === 0;
  return {
    batchDay: verify.batchDay,
    generatedAtMs: verify.generatedAtMs,
    reviewsFeed: { entries },
    missing,
    input,
    ledgerSkipped: norm.skipped,
    proofRejected: proofs.rejected,
    verify,
    terminal,
    pass: {
      ok, passedKeys, skippedKeys, blocked,
      counts: { total: terminal.entries.length, passed: passedKeys.length, skipped: skippedKeys.length,
        blocked: blocked.length, rejected: rejectedCount },
    },
  };
}

// 主线最小装配(主线独占实施,本分支不动 F verify-host.ts/主线 UI;H51G2 纠正 6f8e8b0 说明):
//   6f8e8b0 建议的 return {verify, terminal, pass} 缺顶层 batchDay/reviewsFeed,
//   F prism-verify-feed-consumer 会判"缺业务日"整路剔除——作废。正确差异(verify-host.ts reviews() 一处):
//       - const input = await deps.loadReviewBatch();
//       - return verifyReviewBatch(input);
//       + return runReviewTerminalAssembly(deps.loadReviewBatch); // 顶层 batchDay/reviewsFeed/missing 与 F 兼容
//   import 由 verifyReviewBatch 换为 runReviewTerminalAssembly(来自 ./prism-review-terminal-adapter)。
//   宿主 loadReviewBatch 返回对象(向后兼容,均可空):
//       windowsLedger: review-reply-ledger.json 的 replies 映射原样传入(本层白名单脱敏,不读 body/evidence.path);
//       recheckProofs: 已回查证明(人工回复/可见性观察,带 storeId|entity_id、reviewId、revision、at、digest);
//       batchId + businessDay: B ReviewReplyBatch.id / business_day——行 job_id 须等于 batchId 才计本批次。
//   未接装配前(主线现状直连 verifyReviewBatch)已自动获得: 跨批复用拒绝、缺批次/缺提交时刻展示降为待核、
//   未绑定本批次行 sendAllowed=false;但真实台账(entity_id/revision/submission_unknown)须经装配层合成才可接。
export const MAINLINE_ASSEMBLY_PATCH =
  "verify-host.reviews: return runReviewTerminalAssembly(deps.loadReviewBatch);宿主补 windowsLedger/recheckProofs/batchId/businessDay";
