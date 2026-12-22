// 1013C：主线脱敏正式数据 → 经营看板的转换与状态来源。
// 六实体十渠道分母只认 advisorRoutes；模拟/自检/台账/客户展示/未知一律不计实绩，
// 演练不能产生经营结果。缺字段只标缺口，不猜值；过期恢复信号与时区跨日不串单。
import { businessDay, dayMs } from "./prism-business-collector";
import { advisorRoutes } from "./prism-cloud-routes";
import { FORMAL_BATCH_SCHEMA, ledgerKey, normalizeFormalBatch, notifyFormalBatch, readLedger, saveLedger, upsertFormalBatch, type FormalBatch, type Ledger } from "./prism-business-data";
import { formalIntakeProbe, operationStatus } from "./prism-business-feed";
import type { PeopleReport } from "./prism-business-advisor";
import { prismEsc as esc, teamGate } from "./prism-team";
import type { ManagerSnapshot } from "./types";

export const BUSINESS_SOURCE_KINDS = ["simulated", "ledger", "selfcheck", "collection", "feishu-original", "customer-display", "unknown"] as const;
export type BusinessSourceKind = typeof BUSINESS_SOURCE_KINDS[number];
export const BUSINESS_SOURCE_LABEL: Record<BusinessSourceKind, string> = {
  simulated: "模拟", ledger: "台账", selfcheck: "自检", collection: "真实取数",
  "feishu-original": "飞书原件", "customer-display": "客户展示", unknown: "未知",
};
const SOURCE_ALIASES: Record<string, BusinessSourceKind> = {
  simulated: "simulated", simulation: "simulated", rehearsal: "simulated", 演练: "simulated", 模拟: "simulated",
  ledger: "ledger", 台账: "ledger",
  selfcheck: "selfcheck", "self-check": "selfcheck", 自检: "selfcheck",
  collection: "collection", collect: "collection", 真实取数: "collection",
  "feishu-original": "feishu-original", feishu: "feishu-original", 飞书原件: "feishu-original",
  "customer-display": "customer-display", display: "customer-display", 客户展示: "customer-display",
  unknown: "unknown", 未知: "unknown",
};
// 只有平台真实取数与飞书正式原件计入实绩；台账是执行记录、自检只是 --check、
// 客户展示是展示证据、模拟与未知都不能当经营结果。
export const BUSINESS_COUNTED_SOURCES: readonly BusinessSourceKind[] = ["collection", "feishu-original"];
export const countsTowardActual = (kind: BusinessSourceKind) => BUSINESS_COUNTED_SOURCES.includes(kind);

// 1116C：正式状态按四类来源严格分列，互不冒认。
// 02十渠道经营日报是唯一计实绩序列；抖音专项20个核验窗口（11历史+9单日不全）、
// 飞书已回读与21:30专项评价是状态序列，只区分已核实/待回传/缺报，不产生经营实绩。
export const BUSINESS_FORMAL_SERIES = ["ops-daily", "douyin-windows", "feishu-readback", "eval-2130", "live-special"] as const;
export type BusinessFormalSeries = typeof BUSINESS_FORMAL_SERIES[number];
export const BUSINESS_FORMAL_SERIES_LABEL: Record<BusinessFormalSeries, string> = {
  "ops-daily": "02十渠道经营日报",
  "douyin-windows": "抖音专项核验窗口",
  "feishu-readback": "飞书已回读",
  "eval-2130": "21:30专项评价",
  "live-special": "直播专项",
};
const SERIES_ALIASES: Record<string, BusinessFormalSeries> = {
  "ops-daily": "ops-daily", ops: "ops-daily", daily: "ops-daily", "经营日报": "ops-daily", "02日报": "ops-daily",
  "douyin-windows": "douyin-windows", windows: "douyin-windows", douyin: "douyin-windows", "专项窗口": "douyin-windows", "核验窗口": "douyin-windows",
  "feishu-readback": "feishu-readback", feishu: "feishu-readback", "飞书回读": "feishu-readback", "已回读": "feishu-readback",
  "eval-2130": "eval-2130", evaluation: "eval-2130", eval: "eval-2130", "专项评价": "eval-2130", "21:30": "eval-2130", review: "eval-2130",
  "live-special": "live-special", live: "live-special", livestream: "live-special", "直播": "live-special", "直播专项": "live-special",
};
const VERIFY_ALIASES: Record<string, "verified" | "pending" | "received" | "unknown"> = {
  verified: "verified", ok: "verified", confirmed: "verified", "已核实": "verified", "已确认": "verified",
  pending: "pending", held: "pending", queued: "pending", "待回传": "pending", "待确认": "pending",
  received: "received", "已收到": "received", "已回读": "received",
  unknown: "unknown", "未知": "unknown",
};
export const DOUYIN_WEEKLY_WINDOWS = 10;
export const DOUYIN_SINGLE_DAY_WINDOWS = 10;
export const DOUYIN_WINDOW_TOTAL = DOUYIN_WEEKLY_WINDOWS + DOUYIN_SINGLE_DAY_WINDOWS;
const WINDOW_ID = (prefix: string, i: number) => prefix + "-" + String(i).padStart(2, "0");
export function defaultDouyinWindows(): {windowId: string; kind: "weekly" | "single-day"}[] {
  const out: {windowId: string; kind: "weekly" | "single-day"}[] = [];
  for (let i = 1; i <= DOUYIN_WEEKLY_WINDOWS; i++) out.push({windowId: WINDOW_ID("weekly", i), kind: "weekly"});
  for (let i = 1; i <= DOUYIN_SINGLE_DAY_WINDOWS; i++) out.push({windowId: WINDOW_ID("single", i), kind: "single-day"});
  return out;
}
const EVAL_STORES = [...new Set(advisorRoutes.map(([s]) => s))];
// 1240C: 直播专项分母——直播回执只存在于抖音来客（records 解析器强制），六实体六条。
const LIVE_STORES = advisorRoutes.filter(([, p]) => p === "抖音来客").map(([s]) => s);

export type BusinessFormalMetricKey = "people" | "newSaves" | "newReviews";
export const BUSINESS_FORMAL_METRICS: readonly BusinessFormalMetricKey[] = ["people", "newSaves", "newReviews"];
export const BUSINESS_FORMAL_METRIC_LABEL: Record<BusinessFormalMetricKey, string> = {
  people: "曝光人数", newSaves: "新增收藏", newReviews: "新增评价",
};

export interface BusinessFormalGap { code: string; message: string; store?: string; platform?: string; day?: string; }
export interface BusinessFormalChannelRow {
  store: string; platform: string; day: string;
  series: BusinessFormalSeries;
  status: "完整" | "部分" | "缺报" | "演练" | "自检" | "台账" | "客户展示" | "未知" | "已过期" | "未生效" | "冲突" | "已核实" | "待回传";
  statusLabel: string;
  sourceKind: BusinessSourceKind;
  sourceLabel: string;
  countsAsActual: boolean;
  people: number | null; newSaves: number | null; newReviews: number | null;
  captured?: string; captureDay?: string; dayLag?: number; requestDay?: string;
  evidenceRef?: string; receiptId?: string;
  windowId?: string; windowKind?: "weekly" | "single-day"; verifyState?: string;
  dayState: "current" | "prior" | "future";
  reason?: string; issues: string[];
}
export interface BusinessFormalSeriesSummary {
  expected: number; verified: number; pending: number; missing: number; other: number;
  weekly?: {expected: number; verified: number; pending: number; missing: number};
  singleDay?: {expected: number; verified: number; pending: number; missing: number};
}
export interface BusinessFormalDetail { series: BusinessFormalSeries; subject: string; day: string; status: string; reason?: string; }
export interface BusinessFormalStatus {
  schema: "business-formal-status-v1";
  day: string;
  generatedAt: number;
  expected: number;
  rows: BusinessFormalChannelRow[];
  series: Record<BusinessFormalSeries, BusinessFormalSeriesSummary>;
  detail: BusinessFormalDetail[];
  summary: {
    expected: number; complete: number; partial: number; missing: number;
    countedComplete: number; countedPartial: number; countedMissing: number;
    simulated: number; selfcheck: number; ledger: number; customerDisplay: number; unknown: number;
    expired: number; notYet: number; conflicts: number;
  };
  gaps: BusinessFormalGap[];
  // 1240C: 自动接入通道暂停的只读诊断（席位/旁聊、首条指令、送达状态）。
  // 暂停只说明通道不可用，与「缺项」明确区分——缺项行照常逐条展示。
  paused?: string;
  stats: {records: number; accepted: number; rejected: number; deduped: number; conflicts: number; otherDayRecords: number};
}
export interface BusinessFormalStored { day: string; report: BusinessFormalStatus }

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const clean = (v: unknown) => typeof v === "string" ? v.trim() : "";
const finiteMs = (v: unknown): number | undefined => typeof v === "number" && Number.isFinite(v) ? v : undefined;
const DAY_RE = /^20\d\d-\d\d-\d\d$/;
const CAPTURED_RE = /^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\+08:00$/;
const validDay = (day: string) => DAY_RE.test(day) && Number.isFinite(Date.parse(day)) && new Date(Date.parse(day)).toISOString().slice(0, 10) === day;
const dayDiff = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / dayMs);

function parseMetric(value: unknown): {ok: true; value: number | null} | {ok: false} {
  if (value === undefined || value === null || value === "") return {ok: true, value: null};
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return {ok: true, value};
  if (typeof value === "string" && /^(0|[1-9]\d{0,11})$/.test(value.trim())) return {ok: true, value: Number(value.trim())};
  return {ok: false};
}
function classifySource(raw: Record<string, unknown>): BusinessSourceKind {
  const flag = (k: string) => raw[k] === true;
  if (flag("rehearsal") || flag("drill") || flag("simulated")) return "simulated";
  if (flag("selfCheck") || flag("checkOnly")) return "selfcheck";
  const explicit = SOURCE_ALIASES[clean(raw.sourceKind)];
  if (explicit) return explicit;
  const legacy = SOURCE_ALIASES[clean(raw.source)];
  return legacy ?? "unknown";
}
function parseTime(raw: Record<string, unknown>): {ok: true; ms?: number; captured?: string; captureDay?: string} | {ok: false; reason: string} {
  const captured = clean(raw.captured);
  const at = finiteMs(raw.at);
  let capturedMs: number | undefined;
  if (captured) {
    if (!CAPTURED_RE.test(captured)) return {ok: false, reason: "captured 格式必须是北京时间 YYYY-MM-DDTHH:mm+08:00"};
    capturedMs = Date.parse(captured);
    if (!Number.isFinite(capturedMs) || businessDay(capturedMs) !== captured.slice(0, 10)) return {ok: false, reason: "captured 与业务日不一致"};
  }
  if (capturedMs !== undefined && at !== undefined && Math.abs(capturedMs - at) > 120000) {
    return {ok: false, reason: "captured 与 at 相差超过两分钟，时间证据矛盾"};
  }
  const ms = capturedMs ?? at;
  if (ms === undefined) return {ok: true};
  return {ok: true, ms, captured: captured || undefined, captureDay: businessDay(ms)};
}
function validity(raw: Record<string, unknown>): {ok: boolean; until?: number; before?: number} {
  const hasUntil = raw.expiresAt !== undefined || raw.validUntil !== undefined;
  const until = finiteMs(raw.expiresAt) ?? finiteMs(raw.validUntil);
  const before = finiteMs(raw.notBefore);
  const ok = (!hasUntil || until !== undefined) && (raw.notBefore === undefined || before !== undefined);
  return {ok, until, before};
}
interface ParsedRecord {
  store: string; platform: string; day: string;
  series: BusinessFormalSeries;
  windowId?: string; windowKind?: "weekly" | "single-day";
  verifyState?: "verified" | "pending" | "received" | "unknown";
  kind: BusinessSourceKind; counts: boolean;
  people: number | null; newSaves: number | null; newReviews: number | null;
  ms?: number; captured?: string; captureDay?: string; dayLag?: number; requestDay?: string;
  evidenceRef?: string; receiptId?: string; reason?: string;
  expired?: boolean; notYet?: boolean; issues: string[];
  fingerprint: string;
}
function parseRecord(raw: unknown, now: number): {ok: true; record: ParsedRecord} | {ok: false; gap: BusinessFormalGap} {
  const gap = (code: string, message: string, extra: Partial<BusinessFormalGap> = {}): {ok: false; gap: BusinessFormalGap} => ({ok: false, gap: {code, message, ...extra}});
  if (!isRecord(raw)) return gap("invalid-record", "记录不是对象");
  const seriesRaw = clean(raw.series ?? raw.seriesKind);
  const series: BusinessFormalSeries | null = seriesRaw ? (SERIES_ALIASES[seriesRaw] ?? null) : "ops-daily";
  if (!series) return gap("invalid-series", "未知正式数据序列", {store: clean(raw.store), platform: clean(raw.platform), day: clean(raw.day)});
  let store = clean(raw.store), platform = clean(raw.platform);
  const day = clean(raw.day);
  const windowId = clean(raw.windowId ?? raw.window) || undefined;
  const windowKindRaw = clean(raw.windowKind ?? raw.windowType);
  const windowKind: "weekly" | "single-day" | undefined =
    windowKindRaw === "single-day" || windowKindRaw === "单日" || windowKindRaw === "单日不全" ? "single-day"
    : windowKindRaw === "weekly" || windowKindRaw === "history" || windowKindRaw === "周" || windowKindRaw === "历史" ? "weekly" : undefined;
  if (windowKindRaw && !windowKind) return gap("invalid-window-kind", "核验窗口类型无法识别", {store, platform, day});
  const verifyRaw = clean(raw.verifyState ?? raw.verify ?? raw.readbackState);
  const verifyState = verifyRaw ? VERIFY_ALIASES[verifyRaw] : undefined;
  if (verifyRaw && !verifyState) return gap("invalid-verify-state", "核验状态无法识别", {store, platform, day});
  const channelOk = advisorRoutes.some(([s, p]) => s === store && p === platform);
  if (series === "ops-daily" || series === "feishu-readback") {
    if (!channelOk) return gap("invalid-channel", "门店/平台组合不在六实体十渠道清单", {store, platform, day});
  } else if (series === "eval-2130") {
    if (!EVAL_STORES.includes(store)) return gap("invalid-store", "21:30评价序列门店不在六实体清单", {store, platform, day});
    if (!platform) platform = "—";
  } else if (series === "live-special") {
    if (!LIVE_STORES.includes(store)) return gap("invalid-store", "直播专项序列门店不在六实体清单", {store, platform, day});
    if (!platform) platform = "抖音来客";
    if (platform !== "抖音来客") return gap("invalid-channel", "直播专项回执仅存在于抖音来客渠道", {store, platform, day});
  } else {
    if (!windowId) return gap("missing-window", "核验窗口缺 windowId", {store, platform, day});
    if (!store) store = "—";
    if (!platform) platform = "—";
  }
  if (!validDay(day)) return gap("invalid-day", "业务日期无效或缺失", {store, platform, day});
  // 请求日只作标注：非法值忽略，不阻断记录本身。
  const requestDayRaw = clean(raw.requestDay);
  const requestDay = validDay(requestDayRaw) ? requestDayRaw : undefined;
  const metrics: Record<BusinessFormalMetricKey, number | null> = {people: null, newSaves: null, newReviews: null};
  for (const key of BUSINESS_FORMAL_METRICS) {
    const parsed = parseMetric(raw[key]);
    if (!parsed.ok) return gap("invalid-metric", `${key} 只接受非负整数或留空`, {store, platform, day});
    metrics[key] = parsed.value;
  }
  const time = parseTime(raw);
  if (!time.ok) return gap("invalid-time", time.reason, {store, platform, day});
  if (time.captureDay && day > time.captureDay) {
    return gap("business-day-future", "业务日晚于北京时间取数日，疑似时区跨日串单", {store, platform, day});
  }
  const kind = classifySource(raw);
  const issues: string[] = [];
  const v = validity(raw);
  if (!v.ok) issues.push("invalid-validity");
  const expired = v.until !== undefined && v.until <= now;
  const notYet = v.before !== undefined && v.before > now;
  if (expired) issues.push("signal-expired");
  if (notYet) issues.push("signal-not-yet-valid");
  // 1027M: 三类误计修正——负向终态/未来取数/来源矛盾一律不计实绩。
  // 1116C: 状态序列里 pending/held/queued 是正常的“待回传”，不算负向终态；
  // failed/error/blocked/unknown 仍记 record-terminal-bad → 未知。
  const bizState = clean(raw.status ?? raw.state);
  const terminalBad = series === "ops-daily"
    ? new Set(["failed", "error", "pending", "timeout", "held", "blocked", "unknown"]).has(bizState)
    : new Set(["failed", "error", "timeout", "blocked", "unknown"]).has(bizState);
  if (terminalBad || raw.ok === false) issues.push("record-terminal-bad");
  if (time.ms !== undefined && time.ms > now) issues.push("capture-in-future");
  const explicitSrc = SOURCE_ALIASES[clean(raw.sourceKind)];
  const legacySrc = SOURCE_ALIASES[clean(raw.source)];
  if (explicitSrc && legacySrc && explicitSrc !== legacySrc) issues.push("source-kind-conflict");
  const hasBlocker = issues.some(i => BLOCKER_ISSUES.has(i));
  const evidenceRef = clean(raw.evidenceRef);
  const hasMetric = BUSINESS_FORMAL_METRICS.some(k => metrics[k] !== null);
  const countedKind = series === "ops-daily" && countsTowardActual(kind) && !expired && !notYet && v.ok;
  if (countedKind && hasMetric && !evidenceRef) issues.push("missing-evidence");
  const counts = countedKind && hasMetric && !!evidenceRef && !!time.ms && !hasBlocker;
  if (countedKind && hasMetric && !time.ms) issues.push("missing-time");
  const fingerprint = JSON.stringify({series, store, platform, day, windowId: windowId ?? null, ...metrics, kind, ms: time.ms ?? null, evidenceRef, verifyState: verifyState ?? null, reason: clean(raw.reason)});
  return {ok: true, record: {
    store, platform, day, series, windowId, windowKind, verifyState, kind, counts,
    people: metrics.people, newSaves: metrics.newSaves, newReviews: metrics.newReviews,
    ms: time.ms, captured: time.captured, captureDay: time.captureDay, requestDay,
    dayLag: time.captureDay ? dayDiff(day, time.captureDay) : undefined,
    evidenceRef: evidenceRef || undefined, receiptId: clean(raw.receiptId) || undefined,
    reason: clean(raw.reason) || undefined,
    expired: expired || undefined, notYet: notYet || undefined,
    issues: [...new Set(issues)], fingerprint,
  }};
}
const BLOCKER_ISSUES = new Set(["record-terminal-bad", "capture-in-future", "source-kind-conflict"]);
const NON_COUNTED_STATUS: Record<BusinessSourceKind, BusinessFormalChannelRow["status"]> = {
  simulated: "演练", ledger: "台账", selfcheck: "自检", collection: "未知",
  "feishu-original": "未知", "customer-display": "客户展示", unknown: "未知",
};
function metricStatus(r: ParsedRecord): {status: BusinessFormalChannelRow["status"]; missing: string[]} {
  const values = BUSINESS_FORMAL_METRICS.map(k => r[k]);
  const missing = BUSINESS_FORMAL_METRICS.filter((_, i) => values[i] === null).map(k => BUSINESS_FORMAL_METRIC_LABEL[k]);
  if (missing.length === 3) return {status: "缺报", missing};
  const sameDay = r.captureDay && r.day === r.captureDay;
  if (missing.length || sameDay || (r.dayLag ?? 0) > 1) return {status: "部分", missing};
  return {status: "完整", missing};
}
export function buildBusinessFormalStatus(input: unknown, options: {now?: () => number} = {}): BusinessFormalStatus {
  const now = options.now?.() ?? Date.now();
  const gaps: BusinessFormalGap[] = [];
  const raw = Array.isArray(input) ? input : isRecord(input) && Array.isArray(input.records) ? input.records : null;
  if (!raw) gaps.push({code: "invalid-report", message: "正式数据必须是数组或含 records 的报告"});
  const dayInput = isRecord(input) ? clean(input.day) || clean(input.businessDay) : "";
  const targetDay = validDay(dayInput) ? dayInput : previousCompleteDay(now);
  if (dayInput && !validDay(dayInput)) gaps.push({code: "invalid-target-day", message: "目标业务日无效，已按最近完整业务日展示", day: dayInput});
  const expected = expectedChannels(isRecord(input) ? input.expectedChannels : undefined, gaps);
  const missingReasons = new Map<string, string>();
  const paused = isRecord(input) ? clean(input.paused) || undefined : undefined;
  if (isRecord(input) && Array.isArray(input.missing)) {
    for (const item of input.missing) {
      if (!isRecord(item)) continue;
      const store = clean(item.store), platform = clean(item.platform);
      const reason = clean(item.reason) || "未收到";
      if (platform) {
        if (!advisorRoutes.some(([s, p]) => s === store && p === platform)) continue;
        missingReasons.set(store + "|" + platform, reason);
      } else if (EVAL_STORES.includes(store)) {
        missingReasons.set(store + "|", reason);
      }
    }
  }
  const parsed: ParsedRecord[] = [];
  let deduped = 0;
  const seenReceipt = new Map<string, string>();
  for (const rawRecord of raw ?? []) {
    const result = parseRecord(rawRecord, now);
    if (!result.ok) { gaps.push(result.gap); continue; }
    const r = result.record;
    if (r.receiptId) {
      const prior = seenReceipt.get(r.receiptId);
      if (prior !== undefined) {
        if (prior === r.fingerprint) { deduped++; continue; }
        gaps.push({code: "receipt-conflict", message: "同一回执号内容不一致，已挂起", store: r.store, platform: r.platform, day: r.day});
        r.issues.push("receipt-conflict");
      } else seenReceipt.set(r.receiptId, r.fingerprint);
    }
    parsed.push(r);
  }
  // 1116C: 仅 ops-daily/feishu-readback/eval-2130 按目标业务日过滤；
  // douyin-windows 核验窗口本身覆盖历史区间，按 windowId 归集，旧业务日标「历史/旧数据」不冒充今日。
  let otherDayRecords = 0;
  const dayScoped = parsed.filter(r => {
    if (r.series === "douyin-windows") return true;
    if (r.day !== targetDay) { otherDayRecords++; return false; }
    return true;
  });
  const groupBy = (key: (r: ParsedRecord) => string) => {
    const map = new Map<string, ParsedRecord[]>();
    for (const r of dayScoped) {
      const k = key(r);
      const list = map.get(k) ?? [];
      list.push(r);
      map.set(k, list);
    }
    for (const list of map.values()) list.sort((a, b) => (a.ms ?? -Infinity) - (b.ms ?? -Infinity) || (a.receiptId ?? "").localeCompare(b.receiptId ?? "") || a.fingerprint.localeCompare(b.fingerprint));
    return map;
  };
  const opsByChannel = groupBy(r => r.series === "ops-daily" ? r.store + "|" + r.platform : "");
  const feishuByChannel = groupBy(r => r.series === "feishu-readback" ? r.store + "|" + r.platform : "");
  const evalByStore = groupBy(r => r.series === "eval-2130" ? r.store : "");
  const liveByStore = groupBy(r => r.series === "live-special" ? r.store : "");
  const windowById = groupBy(r => r.series === "douyin-windows" ? (r.windowId ?? "") : "");
  const rows: BusinessFormalChannelRow[] = [];
  for (const [store, platform] of expected) {
    const list = opsByChannel.get(store + "|" + platform) ?? [];
    const conflict = hasReceiptConflict(list);
    const actual = [...list].reverse().find(r => r.counts)
      ?? [...list].reverse().find(r => countsTowardActual(r.kind) && !r.expired && !r.notYet && !r.issues.includes("invalid-validity") && !r.issues.some(i => BLOCKER_ISSUES.has(i)));
    const latest = list[list.length - 1];
    const issues = [...new Set(list.flatMap(r => r.issues))];
    if (conflict) issues.push("receipt-conflict");
    let status: BusinessFormalChannelRow["status"];
    let countsAsActual = false;
    let chosen: ParsedRecord | undefined = actual;
    if (conflict) {
      status = "冲突";
    } else if (actual) {
      const m = metricStatus(actual);
      // 1027M: 凭证/时间缺失的 fallback 记录不计实绩——行状态不得写完整/部分误导。
      status = actual.counts ? m.status : (m.status === "缺报" ? "缺报" : NON_COUNTED_STATUS[actual.kind]);
      countsAsActual = actual.counts && m.status !== "缺报";
      if (actual.dayLag !== undefined && actual.dayLag > 1) issues.push("business-day-lag");
    } else if (latest) {
      chosen = latest;
      if (latest.issues.includes("record-terminal-bad") || latest.issues.includes("source-kind-conflict")) status = "未知";
      else if (latest.expired) status = "已过期";
      else if (latest.notYet || latest.issues.includes("capture-in-future")) status = "未生效";
      else status = NON_COUNTED_STATUS[latest.kind];
      if (status === "未知" && latest.kind === "unknown") issues.push("source-kind-unknown");
    } else {
      status = "缺报";
      issues.push("not-received");
    }
    const missingReason = status === "缺报" ? (missingReasons.get(store + "|" + platform) ?? missingReasons.get(store + "|") ?? latest?.reason ?? "未收到") : latest?.reason;
    const baseLabel = status === "演练" ? "演练不计实绩" : status === "自检" ? "自检不计实绩" : status === "台账" ? "台账不计实绩" : status === "客户展示" ? "客户展示不计实绩" : status === "已过期" ? "信号过期不计实绩" : status === "未生效" ? "未生效不计实绩" : status;
    rows.push({
      store, platform, day: targetDay, series: "ops-daily", dayState: "current", status,
      statusLabel: !countsAsActual && (status === "完整" || status === "部分") ? baseLabel + "·不计实绩" : baseLabel,
      sourceKind: chosen?.kind ?? "unknown",
      sourceLabel: chosen ? BUSINESS_SOURCE_LABEL[chosen.kind] : "未知",
      countsAsActual,
      people: countsAsActual ? chosen?.people ?? null : null,
      newSaves: countsAsActual ? chosen?.newSaves ?? null : null,
      newReviews: countsAsActual ? chosen?.newReviews ?? null : null,
      captured: chosen?.captured, captureDay: chosen?.captureDay, dayLag: chosen?.dayLag, requestDay: chosen?.requestDay,
      evidenceRef: chosen?.evidenceRef, receiptId: chosen?.receiptId,
      verifyState: chosen?.verifyState,
      reason: missingReason, issues,
    });
  }
  // 1116C: 其余三类状态序列——只分已核实/待回传/缺报，不产生经营实绩。
  for (const [store, platform] of expected) {
    rows.push(statusSeriesRow({
      series: "feishu-readback", store, platform, day: targetDay,
      list: feishuByChannel.get(store + "|" + platform) ?? [], targetDay,
      missingReason: missingReasons.get(store + "|" + platform) ?? missingReasons.get(store + "|"),
    }));
  }
  for (const store of expectedEvalStores(isRecord(input) ? input.expectedEvalStores : undefined, gaps)) {
    rows.push(statusSeriesRow({
      series: "eval-2130", store, platform: "—", day: targetDay,
      list: evalByStore.get(store) ?? [], targetDay,
      missingReason: missingReasons.get(store + "|"),
    }));
  }
  for (const store of expectedLiveStores(isRecord(input) ? input.expectedLiveStores : undefined, gaps)) {
    rows.push(statusSeriesRow({
      series: "live-special", store, platform: "抖音来客", day: targetDay,
      list: liveByStore.get(store) ?? [], targetDay,
      missingReason: missingReasons.get(store + "|抖音来客") ?? missingReasons.get(store + "|"),
    }));
  }
  for (const w of expectedWindows(isRecord(input) ? input.expectedWindows : undefined, gaps)) {
    rows.push(statusSeriesRow({
      series: "douyin-windows", store: "—", platform: "—", day: targetDay,
      windowId: w.windowId, windowKind: w.kind,
      list: windowById.get(w.windowId) ?? [], targetDay,
    }));
  }
  const opsRows = rows.filter(r => r.series === "ops-daily");
  const count = (s: BusinessFormalChannelRow["status"], scope: BusinessFormalChannelRow[] = opsRows) => scope.filter(r => r.status === s).length;
  const summary: BusinessFormalStatus["summary"] = {
    expected: opsRows.length,
    complete: count("完整"), partial: count("部分"), missing: count("缺报") + count("冲突"),
    countedComplete: opsRows.filter(r => r.countsAsActual && r.status === "完整").length,
    countedPartial: opsRows.filter(r => r.countsAsActual && r.status === "部分").length,
    countedMissing: opsRows.filter(r => !r.countsAsActual).length,
    simulated: count("演练"), selfcheck: count("自检"), ledger: count("台账"),
    customerDisplay: count("客户展示"), unknown: count("未知") + count("已过期") + count("未生效"),
    expired: count("已过期"), notYet: count("未生效"), conflicts: count("冲突"),
  };
  const series = {} as Record<BusinessFormalSeries, BusinessFormalSeriesSummary>;
  for (const key of BUSINESS_FORMAL_SERIES) {
    const scope = rows.filter(r => r.series === key);
    const n = (st: string) => scope.filter(r => r.status === st).length;
    const sum: BusinessFormalSeriesSummary = {
      expected: scope.length, verified: n("已核实"), pending: n("待回传"),
      missing: n("缺报") + n("冲突"), other: scope.length - n("已核实") - n("待回传") - n("缺报") - n("冲突"),
    };
    if (key === "douyin-windows") {
      for (const [name, kind] of [["weekly", "weekly"], ["singleDay", "single-day"]] as const) {
        const wr = scope.filter(r => r.windowKind === kind);
        const wn = (st: string) => wr.filter(r => r.status === st).length;
        sum[name] = {expected: wr.length, verified: wn("已核实"), pending: wn("待回传"), missing: wn("缺报") + wn("冲突")};
      }
    }
    series[key] = sum;
  }
  const detail: BusinessFormalDetail[] = rows.map(r => ({
    series: r.series,
    subject: r.windowId ? `窗口 ${r.windowId}` : `${r.store} · ${r.platform}`,
    day: r.day, status: r.statusLabel, reason: r.reason,
  }));
  const accepted = parsed.filter(r => r.counts || r.ms !== undefined).length;
  return {
    schema: "business-formal-status-v1", day: targetDay, generatedAt: now, expected: opsRows.length, rows, series, detail, summary, gaps, paused,
    stats: {records: raw?.length ?? 0, accepted, rejected: gaps.length, deduped, conflicts: summary.conflicts, otherDayRecords},
  };
}
function hasReceiptConflict(list: ParsedRecord[]): boolean {
  if (list.length < 2) return false;
  const latest = list[list.length - 1], prev = list[list.length - 2];
  if ((latest.ms ?? -Infinity) === (prev.ms ?? -Infinity) && latest.fingerprint !== prev.fingerprint) return true;
  return list.some(r => r.issues.includes("receipt-conflict"));
}
function statusSeriesRow(opts: {
  series: Exclude<BusinessFormalSeries, "ops-daily">; store: string; platform: string; day: string;
  windowId?: string; windowKind?: "weekly" | "single-day";
  list: ParsedRecord[]; targetDay: string; missingReason?: string;
}): BusinessFormalChannelRow {
  const {series, store, platform, targetDay} = opts;
  const list = opts.list;
  const conflict = hasReceiptConflict(list);
  const latest = list[list.length - 1];
  const issues = [...new Set(list.flatMap(r => r.issues))];
  if (conflict) issues.push("receipt-conflict");
  let status: BusinessFormalChannelRow["status"];
  if (conflict) status = "冲突";
  else if (!latest) { status = "缺报"; issues.push("not-received"); }
  else if (latest.issues.includes("record-terminal-bad") || latest.issues.includes("source-kind-conflict")) status = "未知";
  else if (latest.expired) status = "已过期";
  else if (latest.notYet || latest.issues.includes("capture-in-future")) status = "未生效";
  else if (latest.verifyState === "unknown") status = "未知";
  // 1123C: 已核实必须有可验证展示凭据；时间/回复状态不能单独证明归属，缺证降级待回传。
  else if (latest.verifyState === "verified") {
    if (latest.evidenceRef) status = "已核实";
    else { status = "待回传"; issues.push("missing-evidence"); }
  } else status = "待回传";
  const chosen = latest;
  const singleDayPartial = series === "douyin-windows" && opts.windowKind === "single-day" && status === "已核实";
  if (singleDayPartial) issues.push("single-day-incomplete");
  const rowDay = series === "douyin-windows" ? (chosen?.day ?? targetDay) : targetDay;
  const dayState: BusinessFormalChannelRow["dayState"] = rowDay === targetDay ? "current" : rowDay < targetDay ? "prior" : "future";
  const statusLabel = status === "已核实" && singleDayPartial ? "已核实·单日不全" : status === "缺报" ? "缺报·未收到" : status;
  return {
    store, platform, day: rowDay, series, dayState, status, statusLabel,
    sourceKind: chosen?.kind ?? "unknown",
    sourceLabel: chosen ? BUSINESS_SOURCE_LABEL[chosen.kind] : "未知",
    countsAsActual: false, people: null, newSaves: null, newReviews: null,
    captured: chosen?.captured, captureDay: chosen?.captureDay, dayLag: chosen?.dayLag, requestDay: chosen?.requestDay,
    evidenceRef: chosen?.evidenceRef, receiptId: chosen?.receiptId,
    windowId: opts.windowId, windowKind: opts.windowKind, verifyState: chosen?.verifyState,
    reason: status === "缺报" ? (opts.missingReason ?? latest?.reason ?? "未收到") : latest?.reason,
    issues,
  };
}
function expectedEvalStores(input: unknown, gaps: BusinessFormalGap[]): string[] {
  if (input === undefined) return EVAL_STORES;
  if (!Array.isArray(input)) { gaps.push({code: "invalid-expected-eval", message: "expectedEvalStores 必须是数组"}); return EVAL_STORES; }
  const valid = new Set(EVAL_STORES);
  const out = input.map(v => clean(v)).filter(v => valid.has(v));
  for (const v of input.map(v => clean(v)).filter(v => v && !valid.has(v))) gaps.push({code: "invalid-expected-store", message: "21:30评价期望门店不在六实体清单", store: v});
  return out.length ? [...new Set(out)] : EVAL_STORES;
}
function expectedLiveStores(input: unknown, gaps: BusinessFormalGap[]): string[] {
  if (input === undefined) return LIVE_STORES;
  if (!Array.isArray(input)) { gaps.push({code: "invalid-expected-live", message: "expectedLiveStores 必须是数组"}); return LIVE_STORES; }
  const valid = new Set(LIVE_STORES);
  const out = input.map(v => clean(v)).filter(v => valid.has(v));
  for (const v of input.map(v => clean(v)).filter(v => v && !valid.has(v))) gaps.push({code: "invalid-expected-store", message: "直播专项期望门店不在六实体清单", store: v});
  return out.length ? [...new Set(out)] : LIVE_STORES;
}
function expectedWindows(input: unknown, gaps: BusinessFormalGap[]): {windowId: string; kind: "weekly" | "single-day"}[] {
  if (input === undefined) return defaultDouyinWindows();
  if (!Array.isArray(input)) { gaps.push({code: "invalid-expected-windows", message: "expectedWindows 必须是数组"}); return defaultDouyinWindows(); }
  const out: {windowId: string; kind: "weekly" | "single-day"}[] = [];
  for (const item of input) {
    const rec = isRecord(item) ? item : {};
    const id = clean(rec.windowId ?? rec.id ?? (typeof item === "string" ? item : ""));
    const k = clean(rec.kind ?? rec.windowKind);
    const kind: "weekly" | "single-day" = k === "single-day" || k === "单日" || k === "单日不全" ? "single-day" : "weekly";
    if (!id) { gaps.push({code: "invalid-expected-window", message: "期望核验窗口缺 windowId"}); continue; }
    if (!out.some(w => w.windowId === id)) out.push({windowId: id, kind});
  }
  return out.length ? out : defaultDouyinWindows();
}
function previousCompleteDay(now: number) {
  const today = businessDay(now);
  return new Date(Date.parse(today) - dayMs).toISOString().slice(0, 10);
}
function expectedChannels(input: unknown, gaps: BusinessFormalGap[]): [string, string][] {
  if (input === undefined) return advisorRoutes.map(([s, p]) => [s, p] as [string, string]);
  if (!Array.isArray(input)) { gaps.push({code: "invalid-expected", message: "expectedChannels 必须是数组"}); return advisorRoutes.map(([s, p]) => [s, p] as [string, string]); }
  const valid = new Set(advisorRoutes.map(([s, p]) => s + "|" + p));
  const out: [string, string][] = [];
  for (const item of input) {
    const pair = Array.isArray(item) ? [clean(item[0]), clean(item[1])] : isRecord(item) ? [clean(item.store), clean(item.platform)] : ["", ""];
    if (!valid.has(pair[0] + "|" + pair[1])) { gaps.push({code: "invalid-expected-channel", message: "期望渠道不在六实体十渠道清单", store: pair[0], platform: pair[1]}); continue; }
    if (!out.some(([s, p]) => s === pair[0] && p === pair[1])) out.push([pair[0], pair[1]]);
  }
  return out.length ? out : advisorRoutes.map(([s, p]) => [s, p] as [string, string]);
}
export function renderBusinessFormalStatus(status?: BusinessFormalStatus | null): string {
  if (!status) return "";
  const dayMark = (r: BusinessFormalChannelRow) => r.dayState === "prior" ? (r.series === "douyin-windows" ? "（历史业务日）" : "（旧数据·非当期）") : r.dayState === "future" ? "（未来业务日）" : "";
  const rows = status.rows.map(r => `<tr>
    <td>${esc(BUSINESS_FORMAL_SERIES_LABEL[r.series])}</td>
    <td>${r.windowId ? esc("窗口 " + r.windowId + (r.windowKind === "single-day" ? "·单日" : "·周")) : esc(r.store + " · " + r.platform)}</td>
    <td>${esc(r.day + dayMark(r))}</td><td>${esc(r.statusLabel)}</td><td>${esc(r.sourceLabel)}</td>
    <td>${r.countsAsActual ? esc(String(r.people ?? "—")) : "—"}</td><td>${r.countsAsActual ? esc(String(r.newSaves ?? "—")) : "—"}</td><td>${r.countsAsActual ? esc(String(r.newReviews ?? "—")) : "—"}</td>
    <td>${esc(r.captured?.slice(0, 16).replace("T", " ") ?? "—")}</td><td>${esc(r.reason ?? (r.issues.length ? r.issues.join("、") : "—"))}</td>
    <td>${esc(r.evidenceRef ?? "—")}</td>
  </tr>`).join("");
  const s = status.summary;
  const w = status.series["douyin-windows"];
  const seriesLine = [
    `02日报实绩 ${s.countedComplete} 完整 / ${s.countedPartial} 部分 / ${s.countedMissing} 未计实绩（应到 ${s.expected} 渠道）`,
    `抖音窗口 已核实 ${w.verified} / 待回传 ${w.pending} / 缺报冲突 ${w.missing}（周 ${w.weekly?.verified ?? 0}/${w.weekly?.expected ?? 0}，单日不全 ${w.singleDay?.verified ?? 0}/${w.singleDay?.expected ?? 0}）`,
    `飞书回读 已核实 ${status.series["feishu-readback"].verified} / 待回传 ${status.series["feishu-readback"].pending} / 缺报冲突 ${status.series["feishu-readback"].missing}`,
    `21:30评价 已核实 ${status.series["eval-2130"].verified} / 待回传 ${status.series["eval-2130"].pending} / 缺报冲突 ${status.series["eval-2130"].missing}`,
    `直播专项 已核实 ${status.series["live-special"].verified} / 待回传 ${status.series["live-special"].pending} / 缺报冲突 ${status.series["live-special"].missing}`,
  ].join(" · ");
  const drill = BUSINESS_FORMAL_SERIES.map(key => {
    const items = status.detail.filter(d => d.series === key);
    if (!items.length) return "";
    const sum = status.series[key];
    const head = key === "ops-daily"
      ? `应到 ${sum.expected} · 实绩完整 ${s.countedComplete} / 部分 ${s.countedPartial} / 未计 ${s.countedMissing}`
      : `应到 ${sum.expected} · 已核实 ${sum.verified} · 待回传 ${sum.pending} · 缺报/冲突 ${sum.missing}`;
    return `<details><summary>${esc(BUSINESS_FORMAL_SERIES_LABEL[key])} · ${esc(head)}</summary>
      <div class="biz-scroll"><table class="biz-table"><thead><tr><th>对象</th><th>业务日</th><th>状态</th><th>缺因</th></tr></thead><tbody>${items.map(d =>
        `<tr><td>${esc(d.subject)}</td><td>${esc(d.day)}</td><td>${esc(d.status)}</td><td>${esc(d.reason ?? "—")}</td></tr>`).join("")}</tbody></table></div></details>`;
  }).join("");
  return `<section class="biz-formal"><h4>正式数据状态 · ${esc(status.day)} · ${esc(seriesLine)}</h4>
    ${status.paused ? `<p role="status"><b>暂停 · 请核对 02 日报旁聊的首条指令、消息与送达状态：${esc(status.paused)}</b></p>` : ""}
    <p class="pr-muted">五类来源严格分列：02十渠道经营日报是唯一计实绩序列；抖音专项20个核验窗口（10周、10单日不全）、飞书已回读、21:30专项评价与直播专项只分已核实/待回传/缺报，不产生经营实绩。旧业务日标「旧数据/历史」不冒充今日。记录 ${status.stats.records}，跨日记录 ${status.stats.otherDayRecords}，冲突 ${status.stats.conflicts}。</p>
    <div class="biz-scroll"><table class="biz-table"><thead><tr><th>序列</th><th>对象</th><th>业务日</th><th>状态</th><th>来源</th><th>曝光人数</th><th>新增收藏</th><th>新增评价</th><th>取数时间</th><th>缺因/问题</th><th>证据</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${drill}
    ${status.gaps.length ? `<p class="pr-muted">转换缺口 ${status.gaps.length} 项：${esc(status.gaps.map(g => g.code).join("、"))}</p>` : ""}
  </section>`;
}
export function isBusinessFormalStatus(value: unknown): value is BusinessFormalStatus {
  return isRecord(value) && value.schema === "business-formal-status-v1" && Array.isArray(value.rows) && isRecord(value.summary);
}

// H07: 已入账历史必须有默认只读回读入口。这里只渲染白名单字段，
// 不整段倒回未知 JSON；旧业务日仍不参与上方当前目标日实绩。
const clipText=(value:unknown,max=72)=>{
  const text=clean(value);
  return text.length>max?text.slice(0,max-1)+"…":text;
};
function formalRecordSummary(item:unknown):string{
  if(!isRecord(item))return "非对象记录 · 解析阶段已计缺口";
  const parts:string[]=[];
  const push=(name:string,value:unknown,max=72)=>{
    const text=clipText(value,max);
    if(text)parts.push(name+" "+text);
  };
  push("序列",item.series??item.seriesKind,32);
  push("对象",[clipText(item.store,40),clipText(item.platform,32)].filter(Boolean).join("/")||"",80);
  push("业务日",item.day,16);
  push("窗口",item.windowId??item.window,40);
  push("核验",item.verifyState??item.verify??item.readbackState,24);
  push("取数",item.captured,32);
  push("来源",item.sourceKind??item.source,32);
  for(const key of BUSINESS_FORMAL_METRICS){
    const value=item[key];
    if(typeof value==="number"&&Number.isFinite(value))parts.push(BUSINESS_FORMAL_METRIC_LABEL[key]+" "+value);
  }
  push("证据",item.evidenceRef??item.receiptId,96);
  push("缺因",item.reason,96);
  return parts.join(" · ")||"对象记录 · 无可展示白名单字段";
}
function formalMissingSummary(item:unknown):string{
  if(!isRecord(item))return "非对象缺项";
  return [clipText(item.store,40),clipText(item.platform,32),clipText(item.reason,96)].filter(Boolean).join(" · ")||"对象缺项 · 无可展示白名单字段";
}
function formalBatchHtml(batch:FormalBatch,index:number):string{
  const at=Number.isFinite(batch.at)?new Date(batch.at).toISOString().slice(0,16).replace("T"," "):"未知时间";
  const rows=batch.records.slice(0,20).map(item=>`<li>${esc(formalRecordSummary(item))}</li>`).join("");
  const missing=(batch.missing??[]).slice(0,10).map(item=>`<li>${esc(formalMissingSummary(item))}</li>`).join("");
  const more=batch.records.length>20?`<li>另有 ${batch.records.length-20} 条记录未展开，仍保留在账本。</li>`:"";
  const moreMissing=(batch.missing??[]).length>10?`<li>另有 ${(batch.missing??[]).length-10} 条缺项未展开。</li>`:"";
  return `<details${index===0?" open":""}><summary>${esc([batch.day||"未标业务日","键 "+batch.key,"rev "+batch.revision,batch.source||"来源未标","入账 "+at,"记录 "+batch.records.length,"缺项 "+(batch.missing??[]).length].join(" · "))}</summary>
    <small>指纹 ${esc((batch.fingerprint??"").slice(0,16)||"—")}。仅展示白名单摘要，不回显未知字段原文。</small>
    <ul>${rows||"<li>本批无记录。</li>"}${more}</ul>
    ${missing||moreMissing?`<b>批次缺项</b><ul>${missing}${moreMissing}</ul>`:""}
  </details>`;
}
function formalStatusRowSummary(row:BusinessFormalChannelRow):string{
  const metrics=[row.people===null?"":"曝光人数 "+row.people,row.newSaves===null?"":"新增收藏 "+row.newSaves,row.newReviews===null?"":"新增评价 "+row.newReviews].filter(Boolean);
  return [row.series,row.store,row.platform,row.day,row.statusLabel||row.status,row.sourceLabel,...metrics,row.captured?"取数 "+row.captured:"",row.evidenceRef?"证据 "+row.evidenceRef:row.receiptId?"证据 "+row.receiptId:"",row.reason?"缺因 "+row.reason:""].filter(Boolean).join(" · ");
}
function formalReportHtml(item:{day:string;report:unknown},index:number):string{
  if(!isBusinessFormalStatus(item.report))return "";
  const report=item.report;
  const rows=report.rows.slice(0,30).map(row=>`<li>${esc(formalStatusRowSummary(row))}</li>`).join("");
  const more=report.rows.length>30?`<li>另有 ${report.rows.length-30} 行未展开，仍保留在入账快照。</li>`:"";
  return `<details${index===0?" open":""}><summary>${esc(["状态快照 "+item.day,"实绩完整 "+report.summary.countedComplete,"部分 "+report.summary.countedPartial,"未计 "+report.summary.countedMissing,"记录 "+report.rows.length].join(" · "))}</summary>
    <ul>${rows||"<li>快照无记录行。</li>"}${more}</ul>
  </details>`;
}
export function renderFormalIntakeHistory(d:Pick<Ledger,"formalBatches"|"formalReports">):string{
  const allBatches=d.formalBatches??[];
  const batches=[...allBatches].sort((a,b)=>b.at-a.at||b.day.localeCompare(a.day)||b.revision-a.revision).slice(0,12);
  const allReports=(d.formalReports??[]).filter(item=>isBusinessFormalStatus(item.report));
  const reports=allReports.slice(0,5);
  const batchMore=allBatches.length>batches.length?`<p class="pr-muted">另有 ${allBatches.length-batches.length} 个信封批次保留在账本，未在首屏展开。</p>`:"";
  const reportMore=allReports.length>reports.length?`<p class="pr-muted">另有 ${allReports.length-reports.length} 份状态快照保留在账本，未在首屏展开。</p>`:"";
  return `<section class="biz-formal-history" data-formal-intake-history><details open><summary>正式批次入账历史 · 信封 ${allBatches.length} · 状态快照 ${allReports.length}</summary>
    <p class="pr-muted">这是已入账证据的只读回读入口，按批次与快照分列；旧业务日不冒充当前实绩，不改变上方目标业务日统计。未知字段不整段原文外显。</p>
    ${batches.length?`<h5>信封批次</h5>${batches.map(formalBatchHtml).join("")}`:"<p>暂无 business-formal-batch-v1 信封批次。</p>"}${batchMore}
    ${reports.length?`<h5>ingest 状态快照</h5>${reports.map(formalReportHtml).join("")}`:"<p>暂无 ingestBusinessFormalReport 状态快照。</p>"}${reportMore}
  </details></section>`;
}
export function ingestBusinessFormalReport(s: ManagerSnapshot, input: unknown, now = Date.now()): BusinessFormalStatus {
  const gate = teamGate(s);
  if (gate.teamMode || !gate.canAdmin) throw Error("请在本机个人模式核对正式经营数据");
  const status = buildBusinessFormalStatus(input, {now: () => now});
  const key = ledgerKey(s);
  const d = readLedger(s);
  const stored = (d.formalReports ?? []).filter(item => item.day !== status.day);
  stored.push({day: status.day, report: status});
  stored.sort((a, b) => b.day.localeCompare(a.day));
  d.formalReports = stored.slice(0, 14);
  // 1116C: 原始记录同步进入只读 inbox，正式只读视图经 collectBusinessFormalInput 回读；
  // 业务日非当期的记录只计入跨日统计，不冒充今日实绩。
  const raw = Array.isArray(input) ? input : isRecord(input) && Array.isArray(input.records) ? input.records : [];
  if (raw.length) d.formalInbox = [...(d.formalInbox ?? []), ...raw].slice(-200);
  saveLedger(s, key, d);
  return status;
}
export function businessFormalReport(s: ManagerSnapshot, day = ""): BusinessFormalStatus | null {
  try {
    const reports = readLedger(s).formalReports ?? [];
    const hit = day ? reports.find(item => item.day === day) : reports[0];
    return hit && isBusinessFormalStatus(hit.report) ? hit.report : null;
  } catch { return null; }
}

// 1116C 正式只读状态接入：看板不再依赖用户粘贴 JSON。
// collectBusinessFormalInput 只读汇总本机已入账数据——
// 02十渠道经营日报来自参谋人数回执（advisor people），
// 21:30专项评价与缺口原因来自本机运营记录（OpsRecord），
// 抖音专项窗口与飞书已回读来自主线程序化接收的 formalInbox（receiveBusinessFormalBatch）。
export function collectBusinessFormalInput(s: ManagerSnapshot, options: {now?: number; day?: string; people?: PeopleReport[]} = {}) {
  const now = options.now ?? Date.now();
  const targetDay = options.day && validDay(options.day) ? options.day : previousCompleteDay(now);
  const records: unknown[] = [];
  const missing: {store: string; platform: string; reason: string}[] = [];
  const people = options.people ?? (() => { try { return operationStatus(s, now).people ?? []; } catch { return []; } })();
  for (const r of people) {
    const at = Date.parse(r.captured);
    records.push({
      series: "ops-daily", store: r.store, platform: r.platform, day: r.day,
      captured: r.captured, at: Number.isFinite(at) ? at : undefined,
      ...(r.requestDay ? {requestDay: r.requestDay} : {}),
      people: r.people ?? null, newSaves: r.newSaves ?? null, newReviews: r.newReviews ?? null,
      sourceKind: r.identity === "verified" ? "collection" : "unknown",
      source: "advisor-people", evidenceRef: r.source || "02 旁聊回执",
    });
  }
  let d: ReturnType<typeof readLedger> | undefined;
  try { d = readLedger(s); } catch { d = undefined; }
  for (const r of d?.records ?? []) {
    if (r.kind === "评价") {
      // 1123C: 运营记录「评价」只是已收到的回执（按日/店/渠道归集），
      // 已回复不等于21:30专项评价已核实；只有正式批次 verifyState=verified 且带凭据才算已核实。
      records.push({
        series: "eval-2130", store: r.store, platform: r.platform || "—", day: r.day,
        verifyState: "pending",
        source: "ops-record", evidenceRef: `ops-record:${r.id}`,
      });
    } else if (r.kind === "直播") {
      // 1240C: 「直播」运营回执进直播专项序列（仅抖音来客），已收到回执=待回传，
      // 与经营日报分列展示；已核实仍须正式批次 verifyState=verified 且带凭据。
      records.push({
        series: "live-special", store: r.store, platform: "抖音来客", day: r.day,
        verifyState: "pending",
        source: "ops-record", evidenceRef: `ops-record:${r.id}`,
      });
    } else if (r.kind === "缺口" && r.day === targetDay) {
      // 缺口原因只归属自身业务日，前一日缺口不串到当天。
      missing.push({store: r.store, platform: "", reason: r.cause});
    }
  }
  // 1133C: 自动接入的正式批次（02 旁聊/文件导入同一信封通道）——
  // 记录全量进入按日/店/渠道/凭据归集；missing 只在批次业务日=目标日时生效。
  for (const b of d?.formalBatches ?? []) {
    for (const item of b.records ?? []) records.push(item);
    if (b.day === targetDay && Array.isArray(b.missing)) {
      for (const m of b.missing) {
        if (!isRecord(m)) continue;
        missing.push({store: clean(m.store), platform: clean(m.platform), reason: clean(m.reason) || "未收到"});
      }
    }
  }
  for (const item of d?.formalInbox ?? []) records.push(item);
  // 1240C: 自动接入通道暂停诊断——结构/首条指令/送达问题单列，不混入缺项。
  let paused = "";
  if (teamGate(s).teamMode) paused = "团队模式不汇入本机 02 独立旁聊";
  else { try { paused = formalIntakeProbe(s).paused; } catch { paused = ""; } }
  return {day: targetDay, records, missing, paused: paused || undefined};
}
export function businessFormalLiveStatus(s: ManagerSnapshot, options: {now?: number; day?: string; people?: PeopleReport[]} = {}): BusinessFormalStatus {
  const now = options.now ?? Date.now();
  return buildBusinessFormalStatus(collectBusinessFormalInput(s, {...options, now}), {now: () => now});
}
// 主线程序化接收入口：正式只读数据由主线/收件链路调用，不经用户粘贴。
// 接受 business-formal-batch-v1 信封或旧 {day,records,missing} 形状；
// 先整体核验（buildBusinessFormalStatus 干跑），再按业务键+revision 幂等入账 formalBatches。
export function receiveBusinessFormalBatch(s: ManagerSnapshot, input: unknown, now = Date.now()): {status: BusinessFormalStatus; stored: number; action: "added" | "replaced" | "deduped" | "conflict" | "rejected"} {
  const gate = teamGate(s);
  if (gate.teamMode || !gate.canAdmin) throw Error("请在本机个人模式接收正式数据");
  const status = buildBusinessFormalStatus(input, {now: () => now});
  const envelope = isRecord(input) && input.schema === FORMAL_BATCH_SCHEMA ? input
    : Array.isArray(input) ? {schema: FORMAL_BATCH_SCHEMA, records: input}
    : isRecord(input) && (Array.isArray(input.records) || input.day !== undefined || input.businessDay !== undefined)
      ? {schema: FORMAL_BATCH_SCHEMA, day: input.day ?? input.businessDay, records: input.records, missing: input.missing}
    : input;
  const norm = normalizeFormalBatch(envelope, {at: now});
  let stored = 0;
  let action: "added" | "replaced" | "deduped" | "conflict" | "rejected" = "rejected";
  if (norm.ok) {
    const key = ledgerKey(s);
    const d = readLedger(s);
    const upserted = upsertFormalBatch(d, norm.batch);
    action = upserted;
    // 冲突保留已入账版本不写盘；deduped 幂等回放也不写盘。
    if (upserted === "added" || upserted === "replaced") { stored = norm.batch.records.length; saveLedger(s, key, d); notifyFormalBatch(); }
  }
  return {status, stored, action};
}
