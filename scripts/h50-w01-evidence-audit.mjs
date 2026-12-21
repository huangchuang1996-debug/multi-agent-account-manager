#!/usr/bin/env node
// PRISM H50-W01 P0 五店十渠道证据审计（离线、仅 Node 内置模块、无网络/无外发/不写文件）。
// 复用既有领域规则（不修改任何既有文件）：
// - prism-evidence-identity：ledgerGrade 只认 bot-confirmed / feishu-original；
//   api-reply / web-relay 仅为参考；unknown/缺失拒收；Bot 实收需 accountId。
// - prism-business-formal：来源分类（仅 collection / feishu-original 计实绩）、
//   北京时间归日、未来取数/跨日串单/过期与未生效、非负整数指标、evidenceRef 必填、去重与冲突。
// - prism-cloud-routes：advisorRoutes 五品牌六店十渠道固定分母。
// - prism-business-collector：非负整数计数，三项指标允许 0，未知不得留空冒充。
//
// 输入：stdin 或文件中的 JSON —— 记录数组，或 {day?, now?, records:[...]}。
// 输出：stdout JSON 审计报告；退出码 0=通过，1=审计未通过（拒绝/缺证据/缺渠道），2=用法或输入错误。

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const SCHEMA = "prism-h50-w01-evidence-audit-v1";
export const TOOL = "h50-w01-evidence-audit";

// 与 src/prism-cloud-routes.ts 的 advisorRoutes 完全一致（五品牌：苏杭汇/江南公社/海屿季/芝小官/PARTYKING）。
export const ROUTES = Object.freeze([
  {store: "苏杭汇", platform: "抖音来客"},
  {store: "苏杭汇", platform: "美团经营宝"},
  {store: "江南公社", platform: "抖音来客"},
  {store: "江南公社", platform: "美团经营宝"},
  {store: "海屿季", platform: "抖音来客"},
  {store: "海屿季", platform: "美团经营宝"},
  {store: "芝小官", platform: "抖音来客"},
  {store: "芝小官", platform: "美团经营宝"},
  {store: "PARTYKING星悦里", platform: "抖音来客"},
  {store: "PARTYKING钜潮荟", platform: "抖音来客"},
]);

export const BRANDS = Object.freeze(["苏杭汇", "江南公社", "海屿季", "芝小官", "PARTYKING"]);
export const brandOf = (store) => (String(store).startsWith("PARTYKING") ? "PARTYKING" : String(store));

export const NONFINANCIAL_METRICS = Object.freeze(["people", "newSaves", "newReviews"]);
export const METRIC_LABEL = Object.freeze({people: "曝光人数", newSaves: "新增收藏", newReviews: "新增评价"});

// 身份四分类 + 未知，对齐 prism-evidence-identity。
export const EVIDENCE_KINDS = Object.freeze(["bot-confirmed", "api-reply", "web-relay", "feishu-original", "unknown"]);
export const LEDGER_KINDS = new Set(["bot-confirmed", "feishu-original"]);
const IDENTITY_NEEDS_ACCOUNT = new Set(["bot-confirmed", "api-reply", "web-relay"]);

// 来源类别，对齐 prism-business-formal 的 BUSINESS_SOURCE_KINDS / SOURCE_ALIASES。
export const SOURCE_ALIASES = Object.freeze({
  simulated: "simulated", simulation: "simulated", rehearsal: "simulated", "演练": "simulated", "模拟": "simulated",
  ledger: "ledger", "台账": "ledger",
  selfcheck: "selfcheck", "self-check": "selfcheck", "自检": "selfcheck",
  collection: "collection", collect: "collection", "真实取数": "collection",
  "feishu-original": "feishu-original", feishu: "feishu-original", "飞书原件": "feishu-original",
  "customer-display": "customer-display", display: "customer-display", "客户展示": "customer-display",
  unknown: "unknown", "未知": "unknown",
});
export const COUNTED_SOURCES = new Set(["collection", "feishu-original"]);

const DAY_RE = /^20\d\d-\d\d-\d\d$/;
const CAPTURED_RE = /^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\+08:00$/;
const METRIC_RE = /^(0|[1-9]\d{0,11})$/;
const SENSITIVE_RE = /https?:\/\/\S*\?|(?:密钥|密码|cookie|token|secret|api[-_ ]?key|bearer|password)\s*[:=： ]|sk-[a-z0-9_-]{12,}|(?:^|\D)1[3-9]\d{9}(?:\D|$)|[\w.+-]+@[\w.-]+\.[a-z]+/i;
const FINANCIAL_KEY_RE = /revenue|amount|gmv|sales|profit|cost|income|refund|营业额|收入|金额|营收|利润|成本|流水|客单价|毛利|结算|充值|投放费用|退款额|财务/i;
const TERMINAL_BAD = new Set(["failed", "error", "timeout", "blocked", "unknown", "pending", "held"]);
const dayMs = 86400000;
const ZONE = 8 * 3600000;

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const clean = (v) => (typeof v === "string" ? v.trim() : "");

export function businessDay(ms) {
  return new Date(ms + ZONE).toISOString().slice(0, 10);
}

export function validDay(day) {
  return DAY_RE.test(day) && Number.isFinite(Date.parse(day))
    && new Date(Date.parse(day)).toISOString().slice(0, 10) === day;
}

function parseTimeMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Date.parse(value))) return Date.parse(value);
  return undefined;
}

function parseMetric(value) {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    return {ok: false, missing: true};
  }
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 999999999999) {
    return {ok: true, value};
  }
  if (typeof value === "string" && METRIC_RE.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) ? {ok: true, value: n} : {ok: false, missing: false};
  }
  return {ok: false, missing: false};
}

function normalizeSourceKind(value) {
  const v = clean(value);
  if (!v) return "";
  return SOURCE_ALIASES[v] ?? SOURCE_ALIASES[v.toLowerCase()] ?? "";
}

// 商户全名必须能落到目标门店；PARTYKING 两店按店名后缀识别，防止错店证据混入。
export function merchantMatches(store, merchant) {
  const m = String(merchant).normalize("NFKC").toUpperCase();
  if (!m) return true;
  const s = String(store).normalize("NFKC").toUpperCase();
  if (String(store).startsWith("PARTYKING")) {
    const suffix = s.slice("PARTYKING".length);
    return m.includes(s) || (m.includes("PARTYKING") && m.includes(suffix));
  }
  return m.includes(s);
}

export function ledgerGrade(kind) {
  if (!kind || !EVIDENCE_KINDS.includes(kind) || kind === "unknown") return "rejected";
  return LEDGER_KINDS.has(kind) ? "ledger" : "reference";
}

function validateRecord(raw, {now, targetDay, index}) {
  const codes = [];
  const reasons = [];
  const add = (code, reason) => {
    codes.push(code);
    reasons.push(`${code}: ${reason}`);
  };
  if (!isRecord(raw)) {
    return {
      ok: false,
      rejected: {index, store: "", platform: "", evidenceRef: "", codes: ["invalid-record"], reasons: ["invalid-record: 证据记录必须是对象"]},
    };
  }

  const store = clean(raw.store);
  const platformRaw = clean(raw.platform);
  const channelRaw = clean(raw.channel);
  const platform = platformRaw || channelRaw;
  const evidenceRef = clean(raw.evidenceRef);
  const reject = () => ({ok: false, rejected: {index, store, platform, evidenceRef, codes, reasons}});

  // 财务字段不得混入非财务日报证据。
  for (const key of Object.keys(raw)) {
    if (FINANCIAL_KEY_RE.test(key)) add("financial-metric-forbidden", `字段「${key}」属于财务指标，不在三项非财务指标内`);
  }

  // 门店 / 渠道：严格五店十渠道清单（先查门店，再查门店×渠道组合）。
  const storeKnown = ROUTES.some(r => r.store === store);
  const platformKnown = ROUTES.some(r => r.platform === platform);
  if (!store) add("wrong-store", "缺少门店");
  else if (!storeKnown) add("wrong-store", `门店「${store}」不在五店十渠道清单`);
  else if (!platform) add("invalid-channel", "缺少渠道");
  else if (!ROUTES.some(r => r.store === store && r.platform === platform)) {
    add("invalid-channel", platformKnown
      ? `门店「${store}」未接入渠道「${platform}」`
      : `渠道「${platform}」不在十渠道清单`);
  }
  if (platformRaw && channelRaw && platformRaw !== channelRaw) {
    add("channel-mismatch", `platform「${platformRaw}」与 channel「${channelRaw}」不一致`);
  }
  const observedStore = clean(raw.observedStore ?? raw.observedMerchantStore ?? raw.targetStore);
  if (observedStore && observedStore !== store) {
    add("wrong-store", `观测门店「${observedStore}」与声明门店「${store}」不一致`);
  }
  if (raw.merchant !== undefined && raw.merchant !== null && String(raw.merchant).trim()) {
    if (!merchantMatches(store, String(raw.merchant))) {
      add("wrong-store", `商户「${String(raw.merchant).trim()}」与目标门店「${store}」不符`);
    }
  }

  // 来源身份（prism-evidence-identity）：业务入账只认 bot-confirmed 与 feishu-original。
  const kind = clean(raw.kind ?? raw.evidenceKind ?? raw.identityKind);
  const grade = ledgerGrade(kind);
  if (!kind) add("missing-source", "缺少来源身份类别 kind");
  else if (!EVIDENCE_KINDS.includes(kind)) add("unknown-source", `来源身份「${kind}」不在四分类登记内`);
  else if (grade === "reference") add("reference-only", `来源身份「${kind}」仅作参考，不得入账`);
  else if (grade === "rejected") add("unknown-source", "来源身份未知拒收");
  if (IDENTITY_NEEDS_ACCOUNT.has(kind) && !clean(raw.accountId)) {
    add("identity-incomplete", `来源身份「${kind}」缺 accountId，身份要素不全`);
  }

  // 来源类别（prism-business-formal）：只计 collection / feishu-original，且与身份不冲突。
  let sourceKind = "";
  const skRaw = clean(raw.sourceKind);
  const legacyRaw = clean(raw.source);
  if (skRaw) {
    const v = normalizeSourceKind(skRaw);
    if (!v) add("unknown-source-kind", `来源类别「${skRaw}」无法识别`);
    else if (!COUNTED_SOURCES.has(v)) add("non-counted-source", `来源类别「${v}」不计实绩`);
    else sourceKind = v;
  }
  if (legacyRaw) {
    const v = normalizeSourceKind(legacyRaw);
    if (!v) add("unknown-source-kind", `来源类别「${legacyRaw}」无法识别`);
    else if (!COUNTED_SOURCES.has(v)) add("non-counted-source", `来源类别「${v}」不计实绩`);
    else if (sourceKind && sourceKind !== v) add("source-conflict", `sourceKind「${sourceKind}」与 source「${v}」矛盾`);
    else sourceKind = sourceKind || v;
  }
  if (sourceKind && LEDGER_KINDS.has(kind)) {
    const expected = kind === "feishu-original" ? "feishu-original" : "collection";
    if (sourceKind !== expected) add("source-conflict", `来源身份「${kind}」与来源类别「${sourceKind}」矛盾`);
  }
  if (raw.rehearsal === true || raw.drill === true || raw.simulated === true) {
    add("simulated-source", "演练/模拟记录不计实绩");
  }
  if (raw.selfCheck === true || raw.checkOnly === true) {
    add("selfcheck-source", "自检记录不计实绩");
  }
  const bizState = clean(raw.status ?? raw.state).toLowerCase();
  if (TERMINAL_BAD.has(bizState) || raw.ok === false) {
    add("record-terminal-bad", "记录终态失败/未知，不计实绩");
  }

  // 业务日期与取数时间（北京时间）。
  const day = clean(raw.day ?? raw.businessDay);
  const dayValid = validDay(day);
  if (!day) add("missing-day", "缺少业务日期 day");
  else if (!dayValid) add("invalid-day", `业务日期「${day}」无效`);
  else if (targetDay && day !== targetDay) add("wrong-day", `业务日期 ${day} 不是审计日 ${targetDay}`);

  const capturedRaw = clean(raw.captured);
  let ms;
  if (capturedRaw) {
    if (!CAPTURED_RE.test(capturedRaw)) {
      add("invalid-time", "captured 必须是北京时间 YYYY-MM-DDTHH:mm[:ss]+08:00");
    } else {
      const t = Date.parse(capturedRaw);
      if (!Number.isFinite(t) || businessDay(t) !== capturedRaw.slice(0, 10)) {
        add("invalid-time", "captured 归日与北京时间不一致");
      } else ms = t;
    }
  }
  let atMs;
  const atRaw = raw.at;
  if (atRaw !== undefined && atRaw !== null && atRaw !== "") {
    if (typeof atRaw === "number" && Number.isFinite(atRaw)) atMs = atRaw;
    else if (typeof atRaw === "string" && Number.isFinite(Date.parse(atRaw))) atMs = Date.parse(atRaw);
    else add("invalid-time", "at 必须是有限毫秒或有效时间字符串");
  }
  if (ms !== undefined && atMs !== undefined && Math.abs(ms - atMs) > 120000) {
    add("time-mismatch", "captured 与 at 相差超过两分钟");
  }
  if (ms === undefined) ms = atMs;
  if (ms === undefined && !codes.includes("invalid-time")) add("missing-time", "缺少可验证取数时间");

  if (ms !== undefined) {
    if (ms > now) add("capture-in-future", "取数时间晚于审计基准时间");
    const captureDay = businessDay(ms);
    if (dayValid) {
      if (day > captureDay) add("business-day-future", "业务日晚于北京时间取数日，疑似时区跨日串单");
      else if (day === captureDay) add("same-day-incomplete", "业务日当日取数未日结，不能作为完整日报证据");
      else {
        const lag = Math.round((Date.parse(captureDay) - Date.parse(day)) / dayMs);
        if (lag > 1) add("stale-capture", `取数日滞后业务日 ${lag} 天，超过 1 天`);
      }
    }
  }

  // 恢复信号/有效期。
  const hasUntil = raw.expiresAt !== undefined || raw.validUntil !== undefined;
  if (hasUntil) {
    const rawUntil = raw.expiresAt !== undefined ? raw.expiresAt : raw.validUntil;
    const until = parseTimeMs(rawUntil);
    if (until === undefined) add("invalid-validity", "expiresAt/validUntil 无效");
    else if (until <= now) add("signal-expired", "证据信号已过期");
  }
  if (raw.notBefore !== undefined) {
    const before = parseTimeMs(raw.notBefore);
    if (before === undefined) add("invalid-validity", "notBefore 无效");
    else if (before > now) add("not-yet-valid", "证据信号尚未生效");
  }

  // 三项非财务指标必须全部给出非负整数（0 合法，缺一项即失败）。
  const metrics = {};
  for (const key of NONFINANCIAL_METRICS) {
    const parsed = parseMetric(raw[key]);
    if (parsed.ok) metrics[key] = parsed.value;
    else if (parsed.missing) add(`missing-metric:${key}`, `缺少非财务指标 ${key}（${METRIC_LABEL[key]}）`);
    else add(`invalid-metric:${key}`, `指标 ${key}（${METRIC_LABEL[key]}）必须是非负整数`);
  }

  // 原件凭据必填（缺证据必须失败）。
  if (!evidenceRef) {
    add("missing-evidence", "缺 evidenceRef 原件凭据，证据不足");
  } else if (evidenceRef.length > 200 || /[\u0000-\u001f\u007f]/.test(evidenceRef) || SENSITIVE_RE.test(evidenceRef)) {
    add("invalid-evidence", "evidenceRef 格式无效或含敏感信息");
  }

  let receiptId = clean(raw.receiptId ?? raw.id) || undefined;
  if (receiptId && (receiptId.length > 120 || /[\u0000-\u001f\u007f]/.test(receiptId) || SENSITIVE_RE.test(receiptId))) {
    add("invalid-receipt", "receiptId 格式无效或含敏感信息");
    receiptId = undefined;
  }

  if (codes.length) return reject();

  const captureDay = businessDay(ms);
  const fingerprint = JSON.stringify({
    day, store, platform, kind, ms, people: metrics.people, newSaves: metrics.newSaves, newReviews: metrics.newReviews, evidenceRef,
  });
  return {
    ok: true,
    record: {
      index, evidenceRef, receiptId, store, platform, day, kind,
      sourceKind: sourceKind || (kind === "feishu-original" ? "feishu-original" : "collection"),
      people: metrics.people, newSaves: metrics.newSaves, newReviews: metrics.newReviews,
      ms, captureDay, fingerprint,
    },
  };
}

const routeKey = (store, platform) => `${store}/${platform}`;
const channelDayKey = (r) => `${r.day}|${r.store}|${r.platform}`;
const observationKey = (r) => JSON.stringify({store: r.store, platform: r.platform, day: r.day, kind: r.kind, ms: r.ms, people: r.people, newSaves: r.newSaves, newReviews: r.newReviews});

function publicRecord(r, extra = {}) {
  return {
    index: r.index, evidenceRef: r.evidenceRef, receiptId: r.receiptId, store: r.store, platform: r.platform,
    day: r.day, kind: r.kind, sourceKind: r.sourceKind,
    people: r.people, newSaves: r.newSaves, newReviews: r.newReviews, captureDay: r.captureDay,
    ...extra,
  };
}

function mkRejected(r, codes, reasons) {
  return {
    index: r.index, store: r.store, platform: r.platform, evidenceRef: r.evidenceRef,
    codes: [...new Set(codes)], reasons: [...new Set(reasons)],
  };
}

export function auditEvidence(input, options = {}) {
  const arrayInput = Array.isArray(input);
  if (!arrayInput && (!isRecord(input) || !Array.isArray(input.records))) {
    throw new Error("输入必须是证据记录数组，或含 records 数组的对象");
  }
  const rawRecords = arrayInput ? input : input.records;
  const envelope = arrayInput ? {} : input;
  const targetDayRaw = clean(options.day ?? envelope.day ?? envelope.businessDay);
  const targetDay = targetDayRaw && validDay(targetDayRaw) ? targetDayRaw : null;
  const now = options.now ?? parseTimeMs(envelope.now) ?? Date.now();
  if (!Number.isFinite(now)) throw new Error("审计基准时间无效");

  const gaps = [];
  if (targetDayRaw && !targetDay) {
    gaps.push({code: "invalid-target-day", message: `审计业务日「${targetDayRaw}」无效`});
  }

  let valid = [];
  const rejected = [];
  const deduped = [];
  const superseded = [];

  rawRecords.forEach((raw, index) => {
    const res = validateRecord(raw, {now, targetDay, index});
    if (res.ok) valid.push(res.record);
    else rejected.push(res.rejected);
  });

  // 同一凭证号/凭证引用只能对应同一观察；内容相同去重，内容不同则冲突拒收。
  const dedupeOrRejectByIdentity = (keyFn, conflictCode, dedupReason, conflictMessage) => {
    const byKey = new Map();
    for (const r of valid) {
      const k = keyFn(r);
      if (!k) continue;
      const arr = byKey.get(k) ?? [];
      arr.push(r);
      byKey.set(k, arr);
    }
    const removed = new Set();
    for (const arr of byKey.values()) {
      if (arr.length < 2) continue;
      const fps = new Set(arr.map(r => r.fingerprint));
      if (fps.size === 1) {
        const sorted = [...arr].sort((a, b) => a.index - b.index);
        for (const dup of sorted.slice(1)) {
          deduped.push(publicRecord(dup, {of: sorted[0].index, reason: dedupReason}));
          removed.add(dup.index);
        }
      } else {
        for (const r of arr) {
          removed.add(r.index);
          rejected.push(mkRejected(r, [conflictCode], [`${conflictCode}: ${conflictMessage}`]));
        }
      }
    }
    valid = valid.filter(r => !removed.has(r.index));
  };
  dedupeOrRejectByIdentity(r => r.receiptId, "receipt-conflict", "duplicate-receipt", "同一回执号内容不一致");
  dedupeOrRejectByIdentity(r => r.evidenceRef, "evidence-reuse", "duplicate-evidence", "同一 evidenceRef 对应不同观察，疑似复用证据");

  // 同门店同渠道同业务日：同观察去重；同取数时间内容冲突拒收；不同取数时间取最新、旧记录归档。
  const groups = new Map();
  for (const r of valid) {
    const k = channelDayKey(r);
    const arr = groups.get(k) ?? [];
    arr.push(r);
    groups.set(k, arr);
  }
  const winners = [];
  for (const arr of groups.values()) {
    arr.sort((a, b) => a.ms - b.ms || a.evidenceRef.localeCompare(b.evidenceRef) || a.index - b.index);
    const seenObs = new Map();
    const kept = [];
    for (const r of arr) {
      const ok = observationKey(r);
      const first = seenObs.get(ok);
      if (first) {
        deduped.push(publicRecord(r, {of: first.index, reason: "duplicate-observation"}));
      } else {
        seenObs.set(ok, r);
        kept.push(r);
      }
    }
    if (!kept.length) continue;
    const maxMs = Math.max(...kept.map(r => r.ms));
    const latest = kept.filter(r => r.ms === maxMs);
    if (latest.length > 1) {
      for (const r of kept) {
        rejected.push(mkRejected(r, ["conflict"], ["conflict: 同门店同渠道同业务日在同一取数时间出现冲突内容"]));
      }
      continue;
    }
    const win = latest[0];
    for (const r of kept) {
      if (r.index !== win.index) {
        superseded.push(publicRecord(r, {supersededBy: win.index, reason: "older-capture"}));
      }
    }
    winners.push(win);
  }
  winners.sort((a, b) => a.day.localeCompare(b.day) || a.index - b.index);

  let coverage = null;
  const channels = [];
  if (targetDay) {
    const winByRoute = new Map(winners.map(r => [routeKey(r.store, r.platform), r]));
    const rejByRoute = new Map();
    for (const r of rejected) {
      const k = routeKey(r.store, r.platform);
      const arr = rejByRoute.get(k) ?? [];
      arr.push(r);
      rejByRoute.set(k, arr);
    }
    const missing = [];
    for (const route of ROUTES) {
      const key = routeKey(route.store, route.platform);
      const win = winByRoute.get(key);
      const rej = rejByRoute.get(key) ?? [];
      if (win) {
        channels.push({
          store: route.store, platform: route.platform, status: "ok",
          evidenceRef: win.evidenceRef, captureDay: win.captureDay,
          metrics: {people: win.people, newSaves: win.newSaves, newReviews: win.newReviews},
          issues: [],
        });
      } else {
        const codes = [...new Set(rej.flatMap(r => r.codes))];
        const status = codes.includes("conflict") ? "conflict" : codes.length ? "rejected" : "missing";
        channels.push({store: route.store, platform: route.platform, status, evidenceRef: null, captureDay: null, metrics: null, issues: codes});
        missing.push(route);
        gaps.push({code: "missing-channel", message: `缺渠道证据：${route.store} · ${route.platform}`, store: route.store, platform: route.platform});
      }
    }
    coverage = {expected: ROUTES.length, covered: ROUTES.length - missing.length, missing: missing.map(r => routeKey(r.store, r.platform))};
  }
  if (!rawRecords.length) {
    gaps.push({code: "missing-evidence", message: "输入没有任何证据记录"});
  }

  // 未指定审计日时按天列出覆盖，至少任一渠道赢得有效证据且无拒绝。
  const ok = rejected.length === 0 && gaps.length === 0 && (coverage ? coverage.missing.length === 0 : winners.length > 0);
  const counts = {
    input: rawRecords.length,
    accepted: winners.length,
    deduped: deduped.length,
    superseded: superseded.length,
    rejected: rejected.length,
    channelsExpected: coverage ? coverage.expected : null,
    channelsCovered: coverage ? coverage.covered : null,
    channelsMissing: coverage ? coverage.missing.length : null,
  };
  return {
    schema: SCHEMA, tool: TOOL, day: targetDay ?? targetDayRaw ?? null, now, ok, counts,
    coverage, channels, gaps,
    accepted: winners.map(r => publicRecord(r)),
    rejected, deduped, superseded,
  };
}

export function parseCliArgs(argv) {
  const opts = {input: null, day: null, now: null, pretty: true};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return {...opts, help: true};
    if (arg === "--compact") { opts.pretty = false; continue; }
    if (arg === "--input" || arg === "--day" || arg === "--now") {
      const value = argv[++i];
      if (value === undefined || value === "" || value.startsWith("--")) throw new Error(`${arg} 缺少参数值`);
      if (arg === "--input") opts.input = value;
      else if (arg === "--day") opts.day = value;
      else opts.now = value;
      continue;
    }
    if (arg.startsWith("--")) throw new Error(`未知参数：${arg}`);
    if (opts.input !== null) throw new Error(`只能指定一个输入文件：${arg}`);
    opts.input = arg;
  }
  return opts;
}

const HELP = `用法: h50-w01-evidence-audit.mjs [input.json] [--input file] [--day YYYY-MM-DD] [--now ISO|ms] [--compact]
从 stdin（未给文件时）或 JSON 文件读取证据记录，审计五店十渠道非财务日报证据。
退出码: 0 通过; 1 审计未通过（拒绝/缺证据/缺渠道）; 2 用法或输入错误。`;

export function runCli(argv, io = {}) {
  const stdout = io.stdout ?? ((s) => process.stdout.write(s));
  const stderr = io.stderr ?? ((s) => process.stderr.write(s));
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (e) {
    stderr(`${e instanceof Error ? e.message : String(e)}\n${HELP}\n`);
    return 2;
  }
  if (opts.help) {
    stdout(`${HELP}\n`);
    return 0;
  }
  let text;
  try {
    text = opts.input ? readFileSync(opts.input, "utf8") : readFileSync(0, "utf8");
  } catch (e) {
    stderr(`读取输入失败：${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    stderr(`输入不是有效 JSON：${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  let now;
  if (opts.now !== null) {
    now = /^\d+$/.test(opts.now) ? Number(opts.now) : Date.parse(opts.now);
    if (!Number.isFinite(now) || now <= 0) {
      stderr(`--now 无效：${opts.now}\n`);
      return 2;
    }
  }
  let result;
  try {
    result = auditEvidence(data, {day: opts.day ?? undefined, now});
  } catch (e) {
    stderr(`审计输入无效：${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  stdout(JSON.stringify(result, null, opts.pretty ? 2 : 0) + "\n");
  return result.ok ? 0 : 1;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exitCode = runCli(process.argv.slice(2));
}
