/**
 * 苏杭汇派发轨迹持久台账(A00-R4-1224-0142「trace 消费展示」)。
 * 宿主 ingest 产出的 shhDispatches 不得产生后丢弃——本模块是唯一消费落点:
 *   1) localStorage 持久化(scope 隔离:ownerKey+deviceId,重启可溯)
 *   2) 去重滚动(同轨迹键不重复入账,上限 200 条FIFO)
 *   3) 渲染数据供应——工单看板按 workOrderId 关联展示
 * 诚实纪律:轨迹原样入账(含 rejected/blocked),不得只留成功;在途与收敛同链可溯。
 */
import type { ShhDispatchTrace } from "./prism-shh-ops-host-consume";

export const SHH_TRACE_LEDGER_SCHEMA = "prism-shh-trace-ledger-v1";
export const SHH_TRACE_MAX_ROWS = 200;

export type ShhTraceRow = {
  key: string;
  subtaskId: string;
  entrypoint: string;
  outcome: string;
  reason?: string;
  approvalId?: string;
  workOrderId?: string;
  /** 0553 项2:补采目标维度——采集事实归属,补采闭环评估依据 */
  coverageDimension?: string;
  /** 0653 项2a:采集上下文——店/平台/业务日入账物化。
   * 跨店跨日异平台采集不得补当前缺项;缺上下文的旧行不构成任何补齐依据 */
  storeId?: string;
  platform?: string;
  businessDay?: string;
  at: number;
};

export type ShhTraceLedger = {
  schema: typeof SHH_TRACE_LEDGER_SCHEMA;
  ownerKey: string;
  rows: ShhTraceRow[];
  updatedAt: number;
};

export function emptyShhTraceLedger(ownerKey: string, now: number): ShhTraceLedger {
  return { schema: SHH_TRACE_LEDGER_SCHEMA, ownerKey, rows: [], updatedAt: now };
}

function traceKey(trace: ShhDispatchTrace): string {
  return `${trace.workOrderId ?? ""}:${trace.subtaskId}:${trace.outcome}:${trace.at}`;
}

export function validShhTraceLedger(raw: unknown): ShhTraceLedger | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== SHH_TRACE_LEDGER_SCHEMA || typeof obj.ownerKey !== "string") return null;
  if (!Array.isArray(obj.rows)) return null;
  const rows: ShhTraceRow[] = [];
  for (const row of obj.rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (typeof r.key !== "string" || typeof r.subtaskId !== "string" || typeof r.outcome !== "string") continue;
    if (typeof r.at !== "number" || !Number.isFinite(r.at)) continue;
    rows.push({
      key: r.key,
      subtaskId: r.subtaskId,
      entrypoint: typeof r.entrypoint === "string" ? r.entrypoint : "",
      outcome: r.outcome,
      reason: typeof r.reason === "string" ? r.reason : undefined,
      approvalId: typeof r.approvalId === "string" ? r.approvalId : undefined,
      workOrderId: typeof r.workOrderId === "string" ? r.workOrderId : undefined,
      coverageDimension: typeof r.coverageDimension === "string" && r.coverageDimension.trim() ? r.coverageDimension.trim() : undefined,
      storeId: typeof r.storeId === "string" && r.storeId.trim() ? r.storeId.trim() : undefined,
      platform: typeof r.platform === "string" && r.platform.trim() ? r.platform.trim() : undefined,
      businessDay: typeof r.businessDay === "string" && r.businessDay.trim() ? r.businessDay.trim() : undefined,
      at: r.at,
    });
  }
  return { schema: SHH_TRACE_LEDGER_SCHEMA, ownerKey: obj.ownerKey, rows, updatedAt: typeof obj.updatedAt === "number" ? obj.updatedAt : 0 };
}

/** 追加入账:同键去重——幂等安全(重复 ingest 不产生重复行);FIFO 滚动上限。 */
export function appendShhTraces(ledger: ShhTraceLedger, traces: ShhDispatchTrace[], now: number): { ledger: ShhTraceLedger; appended: number } {
  const existing = new Set(ledger.rows.map((r) => r.key));
  const additions: ShhTraceRow[] = [];
  for (const trace of traces) {
    const key = traceKey(trace);
    if (existing.has(key)) continue;
    existing.add(key);
    additions.push({
      key,
      subtaskId: trace.subtaskId,
      entrypoint: trace.entrypoint,
      outcome: trace.outcome,
      reason: trace.reason,
      approvalId: trace.approvalId,
      workOrderId: trace.workOrderId,
      coverageDimension: typeof trace.coverageDimension === "string" && trace.coverageDimension.trim() ? trace.coverageDimension.trim() : undefined,
      storeId: typeof trace.storeId === "string" && trace.storeId.trim() ? trace.storeId.trim() : undefined,
      platform: typeof trace.platform === "string" && trace.platform.trim() ? trace.platform.trim() : undefined,
      businessDay: typeof trace.businessDay === "string" && trace.businessDay.trim() ? trace.businessDay.trim() : undefined,
      at: trace.at,
    });
  }
  if (!additions.length) return { ledger, appended: 0 };
  const rows = [...ledger.rows, ...additions];
  const trimmed = rows.length > SHH_TRACE_MAX_ROWS ? rows.slice(rows.length - SHH_TRACE_MAX_ROWS) : rows;
  return { ledger: { ...ledger, rows: trimmed, updatedAt: now }, appended: additions.length };
}

/** 按工单号取关联轨迹——看板行内嵌展示的数据源;时间升序,在途→收敛同链可溯。 */
export function shhTracesForWorkOrder(ledger: ShhTraceLedger | null, workOrderId: string): ShhTraceRow[] {
  if (!ledger || !workOrderId) return [];
  return ledger.rows.filter((r) => r.workOrderId === workOrderId).sort((a, b) => a.at - b.at);
}

export const SHH_TRACE_OUTCOME_LABEL: Record<string, string> = {
  executed: "已核验收敛",
  dispatched: "在途待回执",
  failed: "执行失败",
  blocked: "授权不足阻塞",
  denied: "合同拒绝",
  blocked_unknown: "状态未知阻塞",
  rejected: "拒绝",
  recollect_required: "须补采",
};

// ============ 0553 项2:采集事实派生——补采闭环的事实源 ============
// trace 台账已收敛(reviewed/executed)记录按维度归属:直接维度入口取注册表
// coverageDimension 映射;coverage_recover 取 trace 自携目标维度。
// 在途/失败/拒绝不构成采集事实;同维度补齐后再次评估赖此收敛。

export function shhTraceLedgerStorageKey(ownerKey: string): string {
  return `prism:shh-traces:${ownerKey || "default"}`;
}

type KeyValueStorageLike = { getItem(key: string): string | null };

export function readShhTraceLedgerFromStorage(ownerKey: string, storage?: KeyValueStorageLike): ShhTraceLedger | null {
  const store = storage ?? (globalThis as { localStorage?: KeyValueStorageLike }).localStorage;
  if (!store) return null;
  try {
    const raw = store.getItem(shhTraceLedgerStorageKey(ownerKey));
    if (!raw) return null;
    return validShhTraceLedger(JSON.parse(raw));
  } catch {
    return null;
  }
}

export type ShhCoverageCollectedRow = {
  ref: string; at: number; dimension?: string;
  entrypoint?: string; storeId?: string; platform?: string; businessDay?: string;
};

export function deriveShhCoverageCollected(ledger: ShhTraceLedger | null): ShhCoverageCollectedRow[] {
  if (!ledger) return [];
  const out: ShhCoverageCollectedRow[] = [];
  for (const row of ledger.rows) {
    if (row.outcome !== "executed" && row.outcome !== "reviewed") continue;
    // 维度入账时已物化(consume 注册表映射+explicit 优先)——读取零查表零漂移
    if (!row.coverageDimension) continue;
    // 0653 项2a:上下文随事实保留——店/平台/业务日缺失(旧行/断链)如实保留空值,
    // 评估侧按「缺上下文不得补齐」判定,此处不伪造
    out.push({
      ref: row.key, at: row.at, dimension: row.coverageDimension,
      entrypoint: row.entrypoint,
      ...(row.storeId ? { storeId: row.storeId } : {}),
      ...(row.platform ? { platform: row.platform } : {}),
      ...(row.businessDay ? { businessDay: row.businessDay } : {}),
    });
  }
  return out;
}
