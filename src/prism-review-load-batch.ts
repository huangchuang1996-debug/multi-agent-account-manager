// H53-DG 真实台账只读装载器——真实只读台账来源与终态装配之间的接线层。
// 职责仅限: 从宿主注入的只读通道装载台账/回读/证明与批次上下文,做缺源拒绝与
// 结构门卫,产出 runReviewTerminalAssembly 可直接消费的 ReviewBatchHostRaw。
// 不做审计、不做分类、不改写任何行——策略全部在下游 prism-review-batch-verify /
// prism-review-terminal-adapter,本层零策略。
//
// 缺源拒绝(一律抛错,由消费层显示「未接入/读取失败」,绝不虚构评价结论):
//   · 未注入 sources 或无任何台账通道(readLedger/readWindowsLedger)
//   · 台账回包为空(null/undefined)——宿主应在文件缺失/不可读时返回空
//   · 回包声明 readOnly===false——非只读契约,拒绝装载
//   · 平台回读/回查证明存在但非数组——结构不符,不显示评价结论
//
// 真实台账形状(review-reply-ledger.json,B Rust LegacyReplyLedgerFile 契约):
//   文档外层 { replies: {<sha256或行id>: 行} }——replies 为映射;数组导出也接受。
//   行: review{platform, merchant_subject, entity_id, review_id可空, revision数字}
//       + state/reserved_at/updated_at(UTC ISO 字符串)/evidence 白名单。
//   正文(body/final_text)、evidence.path 内容、unique_locator、merchant_subject
//   绝不在本层读取或输出——白名单投影在下游,装载器只整体搬运不脱敏展开。
// 红线: 只读。不发送评价、不写台账、不调用任何有副作用接口、不触设备/账号/网络。

import type { PlatformReadbackItem, ReviewBatchVerifyInput } from "./prism-review-batch-verify";
import type { ReviewBatchHostRaw } from "./prism-review-terminal-adapter";

// 宿主只读通道: 值为零参函数(可异步);批次上下文可为值或零参函数。
// 真实接线时由入口按宿主真实只读通道供给——未有通道的宿主不得注入假数据。
export interface ReviewBatchReadonlySources {
  readLedger?: () => unknown | Promise<unknown>;          // 嵌套台账文档或 replies 映射(宿主已脱敏授权)
  readWindowsLedger?: () => unknown | Promise<unknown>;   // 旧 Windows 台账文档/映射(原始行,由装配层合成)
  readReadback?: () => unknown | Promise<unknown>;        // 平台回读条目数组
  readRecheckProofs?: () => unknown | Promise<unknown>;   // 已回查证明记录数组(人工回复/可见性)
  batchDay?: string | (() => string);                     // 本批次业务日(宿主批次上下文)
  businessDay?: string | (() => string);                  // 同 batchDay(B business_day 口径)
  jobId?: string | (() => string);                        // 本批次任务号
  batchId?: string | (() => string);                      // 同 jobId(B ReviewReplyBatch.id)
  storeIds?: readonly string[] | (() => readonly string[]); // 本批次门店范围
  now?: number | (() => number);                          // 评估时刻(测试注入用;生产缺省真实时钟)
}

const rec = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

function resolve<T>(value: T | (() => T) | undefined): T | undefined {
  return typeof value === "function" ? (value as () => T)() : value;
}

// 台账存在性: null/undefined/非对象非数组=不存在。空映射 {} 是合法的零行台账
// (真实文件 {replies:{}} 区别于文件缺失)——零行不抛错,下游计数为 0;
// 「异常与零行不可区分」的辨别责任在宿主通道(文件缺失/损坏必须回 null)。
function ledgerPresent(raw: unknown): boolean {
  if (raw == null) return false;
  if (Array.isArray(raw)) return true;
  return rec(raw);
}

// 文档外层解包: {replies: …} → 内层;无外层键时按 replies 映射本身对待(向后兼容)。
function unwrapReplies(raw: unknown): unknown {
  return rec(raw) && "replies" in raw ? raw.replies : raw;
}

function asArray(raw: unknown, what: string): readonly unknown[] | undefined {
  if (raw == null) return undefined;
  if (!Array.isArray(raw)) throw new Error(`${what}结构不符——不显示评价结论`);
  return raw;
}

/** 缺源/非只读/结构不符一律抛错;成功时返回终态装配可直接消费的只读批次对象。 */
export async function loadReviewBatch(
  sources: ReviewBatchReadonlySources | null | undefined,
): Promise<ReviewBatchHostRaw> {
  if (!sources || typeof sources !== "object") {
    throw new Error("缺源:本机无评价批次数据源——不显示评价结论");
  }
  const hasLedger = typeof sources.readLedger === "function";
  const hasWindows = typeof sources.readWindowsLedger === "function";
  if (!hasLedger && !hasWindows) {
    throw new Error("缺源:本机无评价批次数据源——不显示评价结论");
  }

  const repliesRaw = hasLedger ? await sources.readLedger!() : undefined;
  const windowsRaw = hasWindows ? await sources.readWindowsLedger!() : undefined;
  if (!ledgerPresent(repliesRaw) && !ledgerPresent(windowsRaw)) {
    throw new Error("缺源:评价台账回包为空或结构不符——不显示评价结论");
  }
  if (rec(repliesRaw) && repliesRaw.readOnly === false) {
    throw new Error("评价台账回包非只读——拒绝装载");
  }
  if (rec(windowsRaw) && windowsRaw.readOnly === false) {
    throw new Error("Windows 台账回包非只读——拒绝装载");
  }

  const readback = typeof sources.readReadback === "function"
    ? asArray(await sources.readReadback(), "平台回读") as PlatformReadbackItem[] | undefined
    : undefined;
  const recheckProofs = typeof sources.readRecheckProofs === "function"
    ? asArray(await sources.readRecheckProofs(), "回查证明")
    : undefined;

  const batchDay = resolve(sources.batchDay) || resolve(sources.businessDay);
  const jobId = resolve(sources.jobId) || resolve(sources.batchId);

  return {
    replies: unwrapReplies(repliesRaw) as ReviewBatchVerifyInput["replies"],
    windowsLedger: unwrapReplies(windowsRaw),
    readback,
    recheckProofs,
    batchDay,
    businessDay: batchDay,
    jobId,
    batchId: jobId,
    storeIds: resolve(sources.storeIds),
    now: resolve(sources.now),
  };
}

/** 零参只读端口工厂——签名与 F verify-host `deps.loadReviewBatch` 及
 *  `runReviewTerminalAssembly(port)` 的入参一致,生产装配直接绑定:
 *    deps.loadReviewBatch = createLoadReviewBatch(hostSources) */
export function createLoadReviewBatch(
  sources: ReviewBatchReadonlySources | null | undefined,
): () => Promise<ReviewBatchHostRaw> {
  return () => loadReviewBatch(sources);
}

/** 只需批次核对(不走终态装配)的消费侧: 把装载结果收成 verifyReviewBatch 输入。 */
export function toVerifyInput(raw: ReviewBatchHostRaw): ReviewBatchVerifyInput {
  return {
    replies: (raw.replies ?? {}) as ReviewBatchVerifyInput["replies"],
    readback: raw.readback,
    now: raw.now,
    batchDay: raw.batchDay || raw.businessDay,
    jobId: raw.jobId || raw.batchId,
    storeIds: raw.storeIds,
    sendReceiptTimeoutMs: raw.sendReceiptTimeoutMs,
  };
}

// ─── 入口 loadReviewBatch 接线片段(主线/入口独占实施,本卡不改入口与 verify-host)───
//
//   // scripts/h49-verify-feed-entry.mjs(或 C01 总装)——入口持有宿主只读通道后:
//   import { createLoadReviewBatch } from "../src/prism-review-load-batch";
//
//   deps.loadReviewBatch = createLoadReviewBatch({
//     readLedger: () => hostChannels.readReviewReplyLedger(),   // 宿主真实只读台账通道
//     readWindowsLedger: () => hostChannels.readWindowsLegacyLedger(), // 旧 Windows 台账(如有)
//     readReadback: () => hostChannels.readPlatformReadback(),  // 平台回读(只读)
//     readRecheckProofs: () => hostChannels.readRecheckProofs(),// 已回查证明(只读)
//     batchDay: () => hostChannels.currentBatchDay(),           // 本批次业务日
//     jobId: () => hostChannels.currentBatchId(),               // 本批次任务号
//     storeIds: () => hostChannels.currentBatchStoreIds(),      // 本批次门店范围
//   });
//   // F verify-host reviews() 已按 runReviewTerminalAssembly(deps.loadReviewBatch) 消费;
//   // 缺源时 loadReviewBatch 抛错,面板显示「未接入/读取失败」,不虚构评价结论。
//
// 接线缺口(须主线补,本卡不实施):
//   1. 宿主真实只读台账通道目前不存在: Rust 侧仅有 reconcile_review_reply_ledger_2130
//      (对账/预演),无原始台账只读命令;须主线提供只读读口后再按上片段绑定。
//   2. 宿主批次上下文(业务日/任务号/门店范围)供給通道同上——缺省时行按
//      missing_batch 不显示通过(安全降级,不虚构)。
export const LOAD_REVIEW_BATCH_WIRING =
  "deps.loadReviewBatch = createLoadReviewBatch({readLedger,readWindowsLedger,readReadback,readRecheckProofs,batchDay,jobId,storeIds}) → runReviewTerminalAssembly(deps.loadReviewBatch)";
