#!/usr/bin/env node
// PRISM1222-G05 · 六实体十路 × 连续三个北京时间 10 分钟窗独立只读验收。
// 读取脱敏的五店机原件索引与原任务回执，输出 30 格及开播/投放/评价子项。
// 不改 F02/F03/F07，不启生产调度，不连设备，不写业务文件。
// 离线夹具即使 30 格全齐也只能输出模拟，不得宣布业务验收。
// 缺有效现场来源时明确无法验证。错误返回非零。

import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";

export const TOOL = "prism-ops-window-audit";
export const SCHEMA = "prism-ops-window-audit-v2";
export const INPUT_FORMAT = "prism-ops-window-audit-input/v2";
export const INDEX_FORMAT = "prism-five-store-original-index/v2";
export const TEN_MINUTES_MS = 600_000;
export const BEIJING_OFFSET_MS = 8 * 3_600_000;
export const DAY_MS = 86_400_000;
export const EXPECTED_CELLS = 30;
export const EXPECTED_ROUTES = 10;
export const EXPECTED_WINDOWS = 3;
export const MACHINE_TRANSITION_SCHEMA = "ops-fivestore-machine-transition-v1";
export const REVIEWER_SEAT = "03";

export const TEN_ROUTES = Object.freeze([
  {storeId: "S1", brand: "苏杭汇", entity: "昆山首创奥特莱斯店", platform: "抖音来客", member: "02", sharedLogin: null},
  {storeId: "S1", brand: "苏杭汇", entity: "昆山首创奥特莱斯店", platform: "美团经营宝", member: "02", sharedLogin: null},
  {storeId: "S2", brand: "江南公社", entity: "奥特莱斯店", platform: "抖音来客", member: "07", sharedLogin: null},
  {storeId: "S2", brand: "江南公社", entity: "奥特莱斯店", platform: "美团经营宝", member: "07", sharedLogin: null},
  {storeId: "S3", brand: "海屿季", entity: "昆山奥莱店", platform: "抖音来客", member: "08", sharedLogin: null},
  {storeId: "S3", brand: "海屿季", entity: "昆山奥莱店", platform: "美团经营宝", member: "08", sharedLogin: null},
  {storeId: "S4", brand: "芝小官", entity: "太仓华发广场店", platform: "抖音来客", member: "09", sharedLogin: null},
  {storeId: "S4", brand: "芝小官", entity: "太仓华发广场店", platform: "美团经营宝", member: "09", sharedLogin: null},
  {storeId: "S5", brand: "PARTYKING", entity: "工业园区星悦里", platform: "抖音来客", member: "02", sharedLogin: "partyking"},
  {storeId: "S6", brand: "PARTYKING", entity: "昆山钜潮荟", platform: "抖音来客", member: "02", sharedLogin: "partyking"},
]);

export const LIVE_STATES = Object.freeze(["未开播", "待开播", "直播中", "中断", "已结束", "无法确认", "不适用"]);
export const ADS_STATES = Object.freeze(["无异常", "需优化", "异常", "无投放", "无法确认", "不适用"]);
export const REVIEW_STATES = Object.freeze(["无新增", "新增差评", "好评含负面", "无法确认"]);
export const FIELD_SOURCE_KINDS = new Set(["five-store-field-original", "member-direct"]);
export const FIXTURE_SOURCE_KINDS = new Set(["offline-fixture", "simulated", "simulation"]);
export const FORWARD_SOURCE_KINDS = new Set(["forwarded", "forward", "relay", "转发"]);
export const LEGACY_SOURCE_KINDS = new Set(["legacy-job", "legacy-nine", "old-job", "旧作业"]);
export const KNOWN_SOURCE_KINDS = new Set([
  "five-store-field-original",
  "member-direct",
  "offline-fixture",
  "forwarded",
  "legacy-job",
]);
export const REVIEW_PASS_VALUES = new Set(["passed", "pass", "通过"]);
export const REVIEW_FAIL_VALUES = new Set(["failed", "fail", "rejected", "未通过", "失败"]);

const STORE_ALIASES = Object.freeze({
  S1: "S1", 苏杭汇: "S1", 昆山首创奥特莱斯店: "S1",
  S2: "S2", 江南公社: "S2", 奥特莱斯店: "S2",
  S3: "S3", 海屿季: "S3", 昆山奥莱店: "S3",
  S4: "S4", 芝小官: "S4", 太仓华发广场店: "S4",
  S5: "S5", PARTYKING星悦里: "S5", 工业园区星悦里: "S5",
  S6: "S6", PARTYKING钜潮荟: "S6", 昆山钜潮荟: "S6",
});

const BJ_MINUTE_RE = /^(20\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\+08:00$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const SENSITIVE_RE = /https?:\/\/\S+|cookie|token|secret|password|bearer|api[-_ ]?key|sk-[a-z0-9_-]{8,}|密钥|密码|验证码|[\w.+-]+@[\w.-]+\.[a-z]+/i;

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const clean = (v) => (typeof v === "string" ? v.trim() : "");
const routeKey = (storeId, platform) => `${storeId}|${platform}`;
const cellKey = (windowStart, storeId, platform) => `${windowStart}|${storeId}|${platform}`;

export function sha256Hex(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

export function parseBeijingMinute(stamp) {
  const text = clean(stamp);
  const m = BJ_MINUTE_RE.exec(text);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6] ?? 0);
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second) - BEIJING_OFFSET_MS;
  if (!Number.isFinite(utcGuess)) return null;
  const back = new Date(utcGuess + BEIJING_OFFSET_MS);
  if (
    back.getUTCFullYear() !== year
    || back.getUTCMonth() + 1 !== month
    || back.getUTCDate() !== day
    || back.getUTCHours() !== hour
    || back.getUTCMinutes() !== minute
    || back.getUTCSeconds() !== second
  ) return null;
  return utcGuess;
}

export function formatBeijingMinute(ms) {
  const d = new Date(ms + BEIJING_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}+08:00`;
}

export function slotLabel(ms) {
  const d = new Date(ms + BEIJING_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}

export function canonicalStoreId(store) {
  const text = clean(store);
  if (!text) return null;
  if (text === "PARTYKING") return "PARTYKING";
  return STORE_ALIASES[text] ?? null;
}

export function expectedTaskIds(windowStart, storeId, platform) {
  const ms = parseBeijingMinute(windowStart);
  if (ms == null) return [];
  const slot = slotLabel(ms);
  return [`OPS-${slot}-${storeId}`, `OPS-${slot}-${storeId}-${platform}`];
}

export function routeByKey(storeId, platform) {
  return TEN_ROUTES.find((row) => row.storeId === storeId && row.platform === platform) ?? null;
}

const GENERIC_MACHINE_IDS = new Set(["windows", "storemachine", "wudian", "wudianji", "五店机"]);

function canonicalMachineId(value) {
  return clean(value).replace(/\s+/g, " ");
}

function machineIdIsGeneric(value) {
  const canonical = canonicalMachineId(value).toLowerCase();
  const compact = canonical.replace(/[^a-z0-9\u4e00-\u9fff]/g, "");
  return GENERIC_MACHINE_IDS.has(canonical) || GENERIC_MACHINE_IDS.has(compact);
}

function machineEndpoint(input) {
  if (!isObj(input)) return null;
  const machineId = canonicalMachineId(input.machineId);
  const label = clean(input.label);
  if (!machineId || !label || machineIdIsGeneric(machineId)) return null;
  const hostDeviceIds = Array.isArray(input.hostDeviceIds) ? input.hostDeviceIds.map(canonicalMachineId).filter(Boolean) : [];
  const hostDeviceNames = Array.isArray(input.hostDeviceNames) ? input.hostDeviceNames.map(canonicalMachineId).filter(Boolean) : [];
  if ([...hostDeviceIds, ...hostDeviceNames].some(machineIdIsGeneric)) return null;
  return {
    machineId,
    label,
    hostDeviceIds,
    hostDeviceNames,
  };
}

function machineEndpointTokens(machine) {
  return new Set([
    machine.machineId,
    ...(machine.hostDeviceIds ?? []),
    ...(machine.hostDeviceNames ?? []),
  ].map(canonicalMachineId).filter(Boolean));
}

function normalizeMachineTransition(input) {
  if (!isObj(input)) return {ok: false, reason: "缺经核机器切换记录"};
  if (clean(input.schema) !== MACHINE_TRANSITION_SCHEMA) return {ok: false, reason: "机器切换记录 schema 不符"};
  const transitionId = clean(input.transitionId);
  const evidenceRef = clean(input.evidenceRef);
  const effectiveAtMs = Number(input.effectiveAtMs);
  const verifiedAtMs = Number(input.verifiedAtMs);
  if (!transitionId || /\s/.test(transitionId)) return {ok: false, reason: "机器切换记录缺有效切换号"};
  if (clean(input.verificationStatus) !== "verified") return {ok: false, reason: "机器切换记录未核验，不得用于验收"};
  if (!Number.isFinite(effectiveAtMs)) return {ok: false, reason: "机器切换记录缺有效生效时间"};
  if (!Number.isFinite(verifiedAtMs)) return {ok: false, reason: "机器切换记录缺核验时间"};
  if (verifiedAtMs < effectiveAtMs) return {ok: false, reason: "机器切换核验时间早于生效时间，计划或预演不得冒充已核验切换"};
  if (!evidenceRef) return {ok: false, reason: "机器切换记录缺证据引用"};
  const legacy = machineEndpoint(input.legacy);
  const next = machineEndpoint(input.next);
  if (!legacy || !next) return {ok: false, reason: "机器切换记录两端必须是显式机器身份，不得用五店机/windows 泛称"};
  if (legacy.machineId === next.machineId) return {ok: false, reason: "机器切换记录两端必须相异"};
  const legacyTokens = machineEndpointTokens(legacy);
  const overlap = [...machineEndpointTokens(next)].filter((token) => legacyTokens.has(token));
  if (overlap.length) return {ok: false, reason: "机器切换记录两端主机匹配凭据重叠，无法证明两台相异机器"};
  return {ok: true, value: {
    schema: MACHINE_TRANSITION_SCHEMA,
    transitionId,
    verificationStatus: "verified",
    effectiveAtMs,
    verifiedAtMs,
    evidenceRef,
    legacy,
    next,
  }};
}

function machineSideById(transition, machineId) {
  const canonical = canonicalMachineId(machineId);
  if (!canonical || machineIdIsGeneric(canonical)) return null;
  if (canonical === transition.legacy.machineId) return "legacy";
  if (canonical === transition.next.machineId) return "next";
  return null;
}

function machineForTime(transition, atMs) {
  if (!Number.isFinite(atMs)) return null;
  return atMs < transition.effectiveAtMs ? transition.legacy.machineId : transition.next.machineId;
}

function timeOverlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

function businessDayForWindow(windowStart) {
  return clean(windowStart).slice(0, 10);
}

function hasSensitive(value, key = "") {
  if (value == null) return false;
  if (typeof value === "string") {
    if (SENSITIVE_RE.test(value)) return true;
    if (SHA256_RE.test(value.toLowerCase()) || /sha256|hash/i.test(key)) return false;
    let digits = 0;
    for (const ch of value) {
      if (ch >= "0" && ch <= "9") {
        digits += 1;
        if (digits >= 11) return true;
      } else digits = 0;
    }
    return false;
  }
  if (Array.isArray(value)) return value.some((item) => hasSensitive(item, key));
  if (isObj(value)) return Object.entries(value).some(([childKey, child]) => hasSensitive(child, childKey));
  return false;
}

export function normalizeSourceKind(value) {
  const raw = clean(value);
  const text = raw.toLowerCase();
  if (!text) return "";
  if (text === "member-direct" || raw === "member-direct") return "member-direct";
  if (text === "five-store-field-original" || raw === "five-store-field-original") return "five-store-field-original";
  if (FIXTURE_SOURCE_KINDS.has(text) || text === "offline-fixture") return "offline-fixture";
  if (FORWARD_SOURCE_KINDS.has(text) || FORWARD_SOURCE_KINDS.has(raw)) return "forwarded";
  if (LEGACY_SOURCE_KINDS.has(text) || LEGACY_SOURCE_KINDS.has(raw)) return "legacy-job";
  return "unknown";
}

export function normalizeReviewResult(value) {
  const raw = clean(value);
  const text = raw.toLowerCase();
  if (!text) return "";
  if (REVIEW_PASS_VALUES.has(text) || REVIEW_PASS_VALUES.has(raw)) return "passed";
  if (REVIEW_FAIL_VALUES.has(text) || REVIEW_FAIL_VALUES.has(raw)) return "failed";
  return "unknown";
}

function expectedDirectReceiptSource(inputKind) {
  return inputKind === "field-index" || inputKind === "field" ? "member-direct" : "offline-fixture";
}

function expectedOriginalSource(inputKind) {
  return inputKind === "field-index" || inputKind === "field" ? "five-store-field-original" : "offline-fixture";
}

function inWindow(stampMs, windowStartMs) {
  return stampMs >= windowStartMs && stampMs < windowStartMs + TEN_MINUTES_MS;
}

function parseReceiptText(text) {
  const raw = clean(text);
  if (!raw) return {ok: false, reason: "回执正文缺失"};
  const lines = raw.split(/\r?\n/);
  if (lines[0] !== "02门店回执 V1") return {ok: false, reason: "回执首行不是 02门店回执 V1"};
  const taskLine = lines[1] ?? "";
  const timeLine = lines[2] ?? "";
  if (!taskLine.startsWith("任务号：")) return {ok: false, reason: "回执第二行缺少任务号"};
  if (!timeLine.startsWith("检查时间：")) return {ok: false, reason: "回执第三行缺少检查时间"};
  const channels = [];
  for (const line of lines.slice(3)) {
    if (!line.startsWith("渠道：")) continue;
    const fields = {};
    for (const part of line.split("｜").slice(1)) {
      const idx = part.indexOf("=");
      if (idx < 0) continue;
      fields[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
    const platform = line.slice("渠道：".length).split("｜")[0].trim();
    channels.push({platform, live: fields["直播"] ?? "", ads: fields["投放"] ?? "", review: fields["负面"] ?? ""});
  }
  return {
    ok: true,
    taskId: taskLine.slice("任务号：".length).trim(),
    checkedAt: timeLine.slice("检查时间：".length).trim(),
    channels,
  };
}

function machineTimingFindings({transition, machineTransitionId, machineId, issuedAtMs, evidenceAtMs, label}) {
  const out = [];
  const canonical = canonicalMachineId(machineId);
  if (clean(machineTransitionId) !== transition.transitionId) {
    out.push({code: "machine-transition", message: `${label}机器切换号不符`});
  }
  const side = machineSideById(transition, canonical);
  if (!canonical || machineIdIsGeneric(canonical) || !side) {
    out.push({code: "machine-identity", message: `${label}缺独立机器身份，或误用五店机/windows 泛称/第三台机器`});
    return out;
  }
  const expectedAtIssue = machineForTime(transition, issuedAtMs);
  if (!expectedAtIssue || expectedAtIssue !== canonical) {
    out.push({code: "machine-side", message: `${label}挑战签发时间不属于 ${canonical} 执行轨`});
  }
  const expectedAtEvidence = machineForTime(transition, evidenceAtMs);
  if (!expectedAtEvidence || expectedAtEvidence !== canonical) {
    out.push({code: "machine-side", message: `${label}执行/采集时间不属于 ${canonical} 执行轨`});
  }
  return out;
}

function usageError(reason) {
  return {
    ok: false,
    exitCode: 2,
    schema: SCHEMA,
    tool: TOOL,
    verdict: "input-error",
    businessAccepted: false,
    fieldVerified: false,
    simulationOnly: true,
    cannotVerify: true,
    reason,
    cells: [],
    reports: [],
    accountTotals: [],
    findings: [{code: "input-error", message: reason}],
  };
}

function finding(code, message, extra = {}) {
  return {code, message, ...extra};
}

export function auditWindowBundle(input) {
  if (!isObj(input)) return usageError("输入必须是 JSON 对象");
  if (hasSensitive(input)) return usageError("输入含链接、凭据、邮箱或长数字标识，已拒绝");
  if (clean(input.format) !== INPUT_FORMAT) return usageError(`输入 format 必须是 ${INPUT_FORMAT}`);

  const normalizedTransition = normalizeMachineTransition(input.machineTransition);
  if (!normalizedTransition.ok) return usageError(normalizedTransition.reason);
  const machineTransition = normalizedTransition.value;
  const inputKind = clean(input.inputKind) || "offline-fixture";
  const windows = Array.isArray(input.windows) ? input.windows.map(clean) : [];
  if (windows.length !== EXPECTED_WINDOWS) {
    return usageError("必须给出连续三个北京时间 10 分钟窗");
  }
  const windowMs = windows.map(parseBeijingMinute);
  if (windowMs.some((ms) => ms == null)) return usageError("时间窗必须是 YYYY-MM-DDTHH:mm+08:00");
  for (let i = 0; i < windowMs.length; i += 1) {
    if (windowMs[i] % TEN_MINUTES_MS !== 0) return usageError(`时间窗 ${windows[i]} 未对齐北京时间 10 分钟边界`);
    if (i > 0 && windowMs[i] !== windowMs[i - 1] + TEN_MINUTES_MS) {
      return usageError("三个时间窗必须连续，间隔恰好 10 分钟");
    }
  }

  const index = input.originalIndex;
  if (!isObj(index)) return usageError("缺少 originalIndex 五店机原件索引");
  if (clean(index.format) !== INDEX_FORMAT) return usageError(`originalIndex.format 必须是 ${INDEX_FORMAT}`);
  if (clean(index.machineTransitionId) !== machineTransition.transitionId) {
    return usageError("originalIndex.machineTransitionId 与经核切换记录不符");
  }
  const indexItems = Array.isArray(index.items) ? index.items : [];
  const receipts = Array.isArray(input.receipts) ? input.receipts : [];
  const liveSessions = Array.isArray(input.liveSessions) ? input.liveSessions : [];
  const reports = Array.isArray(input.reports) ? input.reports : [];
  const accountTotals = Array.isArray(input.accountTotals) ? input.accountTotals : [];

  const findings = [];
  const indexByHash = new Map();
  const indexByCell = new Map();
  for (const [i, item] of indexItems.entries()) {
    if (!isObj(item)) {
      findings.push(finding("index-invalid", `原件索引第 ${i + 1} 条不是对象`));
      continue;
    }
    const hash = clean(item.sha256).toLowerCase();
    const storeId = canonicalStoreId(item.storeId);
    const platform = clean(item.platform);
    const windowStart = clean(item.windowStart);
    if (!SHA256_RE.test(hash)) findings.push(finding("index-hash", `原件索引第 ${i + 1} 条哈希无效`));
    const itemSource = normalizeSourceKind(item.sourceKind);
    if (!itemSource) findings.push(finding("index-missing-source", `原件索引第 ${i + 1} 条来源缺失`));
    else if (itemSource === "unknown" || !KNOWN_SOURCE_KINDS.has(itemSource)) {
      findings.push(finding("index-unknown-source", `原件索引第 ${i + 1} 条来源未知`));
    }
    if (!storeId || storeId === "PARTYKING") findings.push(finding("index-store", `原件索引第 ${i + 1} 条店号无法落到六实体`));
    if (!routeByKey(storeId, platform)) findings.push(finding("index-route", `原件索引第 ${i + 1} 条不是现行十路`));
    const itemIssueMs = parseBeijingMinute(item.challengeIssuedAt);
    const itemCapturedMs = parseBeijingMinute(item.capturedAt);
    for (const bad of machineTimingFindings({
      transition: machineTransition,
      machineTransitionId: item.machineTransitionId,
      machineId: item.machineId,
      issuedAtMs: itemIssueMs,
      evidenceAtMs: itemCapturedMs,
      label: `原件索引第 ${i + 1} 条`,
    })) findings.push(finding(bad.code, bad.message));
    for (const [field, code] of [["authorizationId", "index-missing-authorization"], ["challengeId", "index-missing-challenge"], ["businessDay", "index-missing-business-day"]]) {
      if (!clean(item[field])) findings.push(finding(code, `原件索引第 ${i + 1} 条缺 ${field}`));
    }
    if (hash) {
      if (indexByHash.has(hash) && indexByHash.get(hash) !== item) {
        findings.push(finding("index-duplicate-hash", `原件哈希重复 ${hash}`));
      }
      indexByHash.set(hash, item);
    }
    if (storeId && platform && windowStart) {
      const key = cellKey(windowStart, storeId, platform);
      const list = indexByCell.get(key) ?? [];
      list.push(item);
      indexByCell.set(key, list);
    }
  }

  const receiptsByCell = new Map();
  const seenReceiptIds = new Map();
  for (const [i, receipt] of receipts.entries()) {
    if (!isObj(receipt)) {
      findings.push(finding("receipt-invalid", `回执第 ${i + 1} 条不是对象`));
      continue;
    }
    const storeRaw = clean(receipt.storeId);
    const storeId = canonicalStoreId(storeRaw);
    const platform = clean(receipt.platform);
    const windowStart = clean(receipt.windowStart);
    const id = clean(receipt.receiptId) || `${clean(receipt.taskId)}|${storeRaw}|${platform}|${windowStart}|${i}`;
    if (seenReceiptIds.has(id)) findings.push(finding("receipt-duplicate-id", `回执编号重复 ${id}`));
    seenReceiptIds.set(id, true);
    const key = cellKey(windowStart, storeId || storeRaw, platform);
    const list = receiptsByCell.get(key) ?? [];
    list.push({receipt, index: i, storeId, storeRaw});
    receiptsByCell.set(key, list);
  }

  const cells = [];
  const presentRoutes = new Set();
  for (const windowStart of windows) {
    const windowStartMs = parseBeijingMinute(windowStart);
    for (const route of TEN_ROUTES) {
      const key = cellKey(windowStart, route.storeId, route.platform);
      const matched = receiptsByCell.get(key) ?? [];
      const originals = indexByCell.get(key) ?? [];
      const cell = auditCell({
        windowStart,
        windowStartMs,
        route,
        matched,
        originals,
        indexByHash,
        inputKind,
        indexSourceKind: normalizeSourceKind(index.sourceKind),
        machineTransition,
      });
      cells.push(cell);
      if (cell.receiptCount > 0) presentRoutes.add(routeKey(route.storeId, route.platform));
      for (const item of cell.findings) findings.push(item);
    }
  }

  const challengeUse = new Map();
  for (const [i, receipt] of receipts.entries()) {
    if (!isObj(receipt)) continue;
    const challengeId = clean(receipt.challengeId);
    if (!challengeId) continue;
    const key = cellKey(clean(receipt.windowStart), canonicalStoreId(receipt.storeId) || clean(receipt.storeId), clean(receipt.platform));
    const prior = challengeUse.get(challengeId);
    if (prior && (prior.key !== key || canonicalMachineId(prior.machineId) !== canonicalMachineId(receipt.machineId))) {
      findings.push(finding("challenge-replay", `挑战号跨格/跨机重放：${challengeId}`, {firstCell: prior.key, cell: key}));
    } else if (!prior) {
      challengeUse.set(challengeId, {key, machineId: receipt.machineId, receiptIndex: i});
    }
  }

  for (const windowStart of windows) {
    const sharedRows = receipts
      .map((receipt, index) => ({receipt, index}))
      .filter(({receipt}) => isObj(receipt)
        && clean(receipt.windowStart) === windowStart
        && clean(receipt.platform) === "抖音来客"
        && ["S5", "S6"].includes(canonicalStoreId(receipt.storeId) || clean(receipt.storeId)));
    for (let a = 0; a < sharedRows.length; a += 1) {
      for (let b = a + 1; b < sharedRows.length; b += 1) {
        const left = sharedRows[a].receipt;
        const right = sharedRows[b].receipt;
        const leftStart = parseBeijingMinute(left.executionStartedAt);
        const leftEnd = parseBeijingMinute(left.checkedAt);
        const rightStart = parseBeijingMinute(right.executionStartedAt);
        const rightEnd = parseBeijingMinute(right.checkedAt);
        if ([leftStart, leftEnd, rightStart, rightEnd].every(Number.isFinite)
          && timeOverlaps(leftStart, leftEnd, rightStart, rightEnd)) {
          findings.push(finding("shared-login-overlap", `PARTYKING 共享登录执行时间重叠：${windowStart} S5/S6 必须串行`, {
            windowStart,
            leftIndex: sharedRows[a].index,
            rightIndex: sharedRows[b].index,
          }));
        }
      }
    }
  }

  for (const [sessionIndex, session] of liveSessions.entries()) {
    if (!isObj(session)) {
      findings.push(finding("live-session-invalid", `直播优先会话第 ${sessionIndex + 1} 条不是对象`));
      continue;
    }
    const state = clean(session.state).toLowerCase();
    if (["ended", "finished", "closed", "cancelled", "已结束"].includes(state)) continue;
    const machineId = canonicalMachineId(session.machineId);
    if (!machineSideById(machineTransition, machineId)) {
      findings.push(finding("live-session-machine", `直播优先会话第 ${sessionIndex + 1} 条机器身份不在经核切换两端`));
      continue;
    }
    const liveStart = parseBeijingMinute(session.startedAt);
    const liveEnd = parseBeijingMinute(session.endedAt);
    if (!Number.isFinite(liveStart) || !Number.isFinite(liveEnd) || liveEnd <= liveStart) {
      findings.push(finding("live-session-time", `直播优先会话第 ${sessionIndex + 1} 条时间窗无效`));
      continue;
    }
    for (const [receiptIndex, receipt] of receipts.entries()) {
      if (!isObj(receipt) || canonicalMachineId(receipt.machineId) !== machineId) continue;
      const execStart = parseBeijingMinute(receipt.executionStartedAt);
      const execEnd = parseBeijingMinute(receipt.checkedAt);
      if (Number.isFinite(execStart) && Number.isFinite(execEnd) && timeOverlaps(liveStart, liveEnd, execStart, execEnd)) {
        findings.push(finding("live-preemption", `直播优先会话 ${clean(session.sessionId) || sessionIndex + 1} 与经营采集时间重叠，经营采集不得抢占`, {
          machineId,
          receiptIndex,
          sessionIndex,
        }));
      }
    }
  }

  const unmatchedReceipts = [];
  for (const [key, list] of receiptsByCell.entries()) {
    const [windowStart, storeId, platform] = key.split("|");
    const knownWindow = windows.includes(windowStart);
    const knownRoute = !!routeByKey(storeId, platform);
    if (!knownWindow || !knownRoute) {
      for (const row of list) {
        unmatchedReceipts.push({
          receiptIndex: row.index,
          storeId: row.storeRaw,
          platform,
          windowStart,
          reason: !knownWindow ? "错时：回执时间窗不在本轮三窗" : "错店或非现行十路",
        });
        findings.push(finding(
          !knownWindow ? "wrong-time" : "wrong-store",
          `回执第 ${row.index + 1} 条${ !knownWindow ? "时间窗不在本轮三窗" : "店号/渠道无法归入现行十路"}`,
          {storeId: row.storeRaw, platform, windowStart},
        ));
      }
    }
  }

  const routeCount = presentRoutes.size;
  if (routeCount === 9) {
    const missing = TEN_ROUTES.filter((route) => !presentRoutes.has(routeKey(route.storeId, route.platform)))
      .map((route) => routeKey(route.storeId, route.platform));
    findings.push(finding("nine-routes", `十路漏一：仅见 9 路，缺 ${missing.join("、")}`));
  } else if (routeCount < 10) {
    findings.push(finding("missing-routes", `现行十路仅覆盖 ${routeCount} 路`));
  }

  const reportRows = reports.map((row, i) => ({
    index: i,
    kind: clean(row?.kind) || "report",
    storeId: clean(row?.storeId),
    businessDay: clean(row?.businessDay),
    collectedAt: clean(row?.collectedAt),
    tradeDay: clean(row?.tradeDay),
    sourceVersion: clean(row?.sourceVersion),
    listedSeparately: true,
    fillsWindowCell: false,
    note: "报表与十路三窗分列，不填补 30 格",
  }));
  const accountRows = accountTotals.map((row, i) => ({
    index: i,
    accountAlias: clean(row?.accountAlias),
    brand: clean(row?.brand),
    scope: clean(row?.scope) || "account-total",
    listedSeparately: true,
    attributedToStore: false,
    note: "账号合计不分摊到 S5/S6 或其他分店",
  }));

  for (const row of accountTotals) {
    if (!isObj(row)) continue;
    if (row.attributedStoreId || row.storeId) {
      findings.push(finding("account-total-split", "PARTYKING 或共用账号合计不得分摊到分店"));
    }
  }

  const completeCells = cells.filter((cell) => cell.complete).length;
  const failedCells = cells.filter((cell) => !cell.complete).length;
  const fieldOriginals = indexItems.filter((item) => normalizeSourceKind(item.sourceKind) === "five-store-field-original");
  const claimedField = inputKind === "field-index" || inputKind === "field";
  const hasValidFieldSource = claimedField
    && normalizeSourceKind(index.sourceKind) === "five-store-field-original"
    && fieldOriginals.length > 0
    && clean(index.machineTransitionId) === machineTransition.transitionId;

  let verdict = "failed";
  let cannotVerify = false;
  let simulationOnly = true;
  let reason = "";
  if (!claimedField) {
    verdict = failedCells === 0 && findings.filter((f) => f.code !== "simulation-only").length === 0
      ? "simulation"
      : "simulation-failed";
    simulationOnly = true;
    cannotVerify = true;
    reason = "离线夹具即使全齐也只能输出模拟，不得宣布业务验收";
    findings.push(finding("simulation-only", reason));
  } else if (!hasValidFieldSource) {
    verdict = "cannot-verify";
    cannotVerify = true;
    simulationOnly = false;
    reason = "缺有效现场来源，无法验证";
    findings.push(finding("cannot-verify", reason));
  } else if (failedCells === 0 && unmatchedReceipts.length === 0 && routeCount === 10 && completeCells === EXPECTED_CELLS) {
    verdict = "index-consistent";
    cannotVerify = false;
    simulationOnly = false;
    reason = "现场原件索引与 30 格回执一致；本工具未连五店机，仍不得宣布业务验收";
  } else {
    verdict = "failed";
    cannotVerify = false;
    simulationOnly = false;
    reason = "现场索引核验未通过";
  }

  const blocking = findings.filter((item) => item.code !== "simulation-only");
  const auditPassed = verdict === "simulation" || verdict === "index-consistent";
  const exitCode = auditPassed ? 0 : 1;

  return {
    ok: auditPassed,
    exitCode,
    schema: SCHEMA,
    tool: TOOL,
    inputKind,
    verdict,
    businessAccepted: false,
    fieldVerified: verdict === "index-consistent",
    simulationOnly,
    cannotVerify,
    reason,
    expected: {entities: 6, routes: 10, windows: 3, cells: 30},
    machineTransitionId: machineTransition.transitionId,
    machineTransitionEvidenceRef: machineTransition.evidenceRef,
    windows,
    coverage: {
      routesPresent: routeCount,
      cellsComplete: completeCells,
      cellsFailed: failedCells,
      receipts: receipts.length,
      originals: indexItems.length,
    },
    cells,
    unmatchedReceipts,
    reports: reportRows,
    accountTotals: accountRows,
    findings,
    blockingCount: blocking.length,
  };
}

function auditCell({windowStart, windowStartMs, route, matched, originals, indexByHash, inputKind, indexSourceKind, machineTransition}) {
  const findings = [];
  const key = cellKey(windowStart, route.storeId, route.platform);
  const cell = {
    key,
    windowStart,
    storeId: route.storeId,
    brand: route.brand,
    entity: route.entity,
    platform: route.platform,
    expectedMember: route.member,
    sharedLogin: route.sharedLogin,
    receiptCount: matched.length,
    originalCount: originals.length,
    member: null,
    sourceKind: null,
    taskId: null,
    machineId: null,
    machineTransitionId: null,
    businessDay: null,
    authorizationId: null,
    challengeId: null,
    originalGroupId: null,
    executionStartedAt: null,
    checkedAt: null,
    originalSha256: null,
    review: {reviewer: null, independent: false, status: null},
    live: null,
    ads: null,
    reviewStatus: null,
    complete: false,
    findings,
  };

  if (matched.length === 0) {
    findings.push(finding("missing-cell", `缺格 ${key}`, {cell: key}));
    return cell;
  }
  if (matched.length > 1) {
    findings.push(finding("duplicate-cell", `30 格重复：${key} 出现 ${matched.length} 条`, {cell: key, count: matched.length}));
  }
  if (originals.length === 0) {
    findings.push(finding("missing-original", `缺原件 ${key}`, {cell: key}));
  }
  if (originals.length > 1) {
    findings.push(finding("duplicate-original", `原件索引重复 ${key}`, {cell: key}));
  }

  const row = matched[0];
  const receipt = row.receipt;
  const member = clean(receipt.member);
  const sourceKind = normalizeSourceKind(receipt.sourceKind);
  const taskId = clean(receipt.taskId);
  const machineId = canonicalMachineId(receipt.machineId);
  const machineTransitionId = clean(receipt.machineTransitionId);
  const businessDay = clean(receipt.businessDay);
  const authorizationId = clean(receipt.authorizationId);
  const challengeId = clean(receipt.challengeId);
  const originalGroupId = clean(receipt.originalGroupId);
  const dispatchMessageId = clean(receipt.dispatchMessageId);
  const receiptMessageId = clean(receipt.receiptMessageId);
  const originalReadbackMessageId = clean(receipt.originalReadbackMessageId);
  const executionStartedAt = clean(receipt.executionStartedAt);
  const checkedAt = clean(receipt.checkedAt);
  const challengeIssuedAt = clean(receipt.challengeIssuedAt);
  const challengeExpiresAt = clean(receipt.challengeExpiresAt);
  const hash = clean(receipt.originalSha256).toLowerCase();
  const live = clean(receipt.live);
  const ads = clean(receipt.ads);
  const reviewStatus = clean(receipt.reviewStatus ?? receipt.review);
  const reviewer = clean(receipt.reviewer);
  const reviewIndependent = receipt.reviewIndependent === true;
  const reviewStatusFlag = normalizeReviewResult(
    receipt.independentReview ?? receipt.reviewStatusFlag ?? receipt.reviewResult,
  );
  cell.member = member;
  cell.sourceKind = sourceKind;
  cell.taskId = taskId;
  cell.machineId = machineId || null;
  cell.machineTransitionId = machineTransitionId || null;
  cell.businessDay = businessDay || null;
  cell.authorizationId = authorizationId || null;
  cell.challengeId = challengeId || null;
  cell.originalGroupId = originalGroupId || null;
  cell.executionStartedAt = executionStartedAt || null;
  cell.checkedAt = checkedAt;
  cell.originalSha256 = hash || null;
  cell.review = {reviewer, independent: reviewIndependent, status: reviewStatusFlag || null};
  cell.live = live;
  cell.ads = ads;
  cell.reviewStatus = reviewStatus;

  if (row.storeId !== route.storeId || row.storeRaw === "PARTYKING") {
    findings.push(finding("wrong-store", `错店：${key} 收到 ${row.storeRaw}`, {cell: key}));
  }
  if (clean(receipt.entity) && clean(receipt.entity) !== route.entity) {
    findings.push(finding("wrong-store", `错店：实体 ${receipt.entity} 不是 ${route.entity}`, {cell: key}));
  }
  if (!member) {
    findings.push(finding("missing-executor", `缺执行人：${key}`, {cell: key}));
  } else if (member !== route.member) {
    findings.push(finding("wrong-member", `成员不符：${key} 期望 ${route.member} 实为 ${member || "空"}`, {cell: key}));
  }

  if (!authorizationId) findings.push(finding("missing-authorization", `缺授权号：${key}`, {cell: key}));
  if (!challengeId) findings.push(finding("missing-challenge", `缺挑战号：${key}`, {cell: key}));
  if (!businessDay) {
    findings.push(finding("missing-business-day", `缺业务日：${key}`, {cell: key}));
  } else if (businessDay !== businessDayForWindow(windowStart)) {
    findings.push(finding("wrong-business-day", `业务日不符：${key} 期望 ${businessDayForWindow(windowStart)} 实为 ${businessDay}`, {cell: key}));
  }
  if (!originalGroupId) findings.push(finding("missing-original-group", `缺原派单群引用：${key}`, {cell: key}));
  if (!dispatchMessageId) findings.push(finding("missing-dispatch", `缺原群派单引用：${key}`, {cell: key}));
  if (!receiptMessageId) findings.push(finding("missing-receipt-message", `缺原群回执引用：${key}`, {cell: key}));
  if (!originalReadbackMessageId) findings.push(finding("missing-original-readback", `缺原群原件回读引用：${key}`, {cell: key}));
  if (dispatchMessageId && (dispatchMessageId === receiptMessageId || dispatchMessageId === originalReadbackMessageId || receiptMessageId === originalReadbackMessageId)) {
    findings.push(finding("original-chain", `原群派单/回执/原件回读引用不得互相复用：${key}`, {cell: key}));
  }

  const allowedTasks = expectedTaskIds(windowStart, route.storeId, route.platform);
  if (!allowedTasks.includes(taskId)) {
    findings.push(finding("wrong-task", `任务号不符：${key} 收到 ${taskId || "空"}`, {cell: key}));
  }
  const checkedMs = parseBeijingMinute(checkedAt);
  const startedMs = parseBeijingMinute(executionStartedAt);
  const issuedMs = parseBeijingMinute(challengeIssuedAt);
  const expiresMs = parseBeijingMinute(challengeExpiresAt);
  if (checkedMs == null) {
    findings.push(finding("bad-time", `检查时间格式不符：${key}`, {cell: key}));
  } else if (!inWindow(checkedMs, windowStartMs)) {
    findings.push(finding("late-or-wrong-time", `错时或迟到：${key} 检查时间 ${checkedAt} 不在本窗`, {cell: key}));
  }
  if (startedMs == null || issuedMs == null || expiresMs == null) {
    findings.push(finding("challenge-window", `挑战或执行时间缺失/格式不符：${key}`, {cell: key}));
  } else {
    if (!inWindow(startedMs, windowStartMs) || startedMs > checkedMs) {
      findings.push(finding("challenge-window", `执行开始时间不在本窗或晚于检查时间：${key}`, {cell: key}));
    }
    if (!inWindow(issuedMs, windowStartMs) || issuedMs > startedMs || expiresMs <= issuedMs || checkedMs >= expiresMs) {
      findings.push(finding("challenge-window", `一次性挑战时间窗不成立：${key}`, {cell: key}));
    }
  }
  if (clean(receipt.windowStart) !== windowStart) {
    findings.push(finding("wrong-time", `回执时间窗 ${receipt.windowStart} 与格 ${windowStart} 不一致`, {cell: key}));
  }

  for (const bad of machineTimingFindings({
    transition: machineTransition,
    machineTransitionId,
    machineId,
    issuedAtMs: issuedMs,
    evidenceAtMs: checkedMs,
    label: `回执 ${key}`,
  })) findings.push(finding(bad.code, `${bad.message}`, {cell: key}));

  if (receipt.forwarded === true || sourceKind === "forwarded") {
    findings.push(finding("forwarded", `转发件不得计入本人实操：${key}`, {cell: key}));
  }
  if (receipt.legacyJob === true || sourceKind === "legacy-job") {
    findings.push(finding("legacy-job", `旧作业伪归属：${key}`, {cell: key}));
  }
  if (clean(receipt.attributedFromTaskId) && clean(receipt.attributedFromTaskId) !== taskId) {
    findings.push(finding("legacy-job", `旧作业任务号 ${receipt.attributedFromTaskId} 被归到 ${taskId}`, {cell: key}));
  }
  const expectedReceiptSource = expectedDirectReceiptSource(inputKind);
  const expectedIndexSource = expectedOriginalSource(inputKind);
  if (!sourceKind) {
    findings.push(finding("missing-source", `来源缺失：${key}`, {cell: key}));
  } else if (sourceKind === "unknown" || !KNOWN_SOURCE_KINDS.has(sourceKind)) {
    findings.push(finding("unknown-source", `来源未知：${key} 收到 ${clean(receipt.sourceKind) || "空"}`, {cell: key}));
  } else if (sourceKind === "offline-fixture" && (inputKind === "field-index" || inputKind === "field")) {
    findings.push(finding("fixture-source", `现场核验不接受模拟来源：${key}`, {cell: key}));
  } else if (sourceKind !== expectedReceiptSource && sourceKind !== "forwarded" && sourceKind !== "legacy-job") {
    findings.push(finding("non-direct-source", `须为已知直接来源 ${expectedReceiptSource}：${key} 实为 ${sourceKind}`, {cell: key}));
  }
  if (indexSourceKind && indexSourceKind !== expectedIndexSource && (inputKind === "field-index" || inputKind === "field" || inputKind === "offline-fixture")) {
    if (indexSourceKind === "unknown") {
      findings.push(finding("unknown-source", `索引来源未知：${key}`, {cell: key}));
    }
  }

  if (!SHA256_RE.test(hash)) {
    findings.push(finding("bad-hash", `原件哈希无效：${key}`, {cell: key}));
  } else {
    const original = indexByHash.get(hash);
    if (!original) {
      findings.push(finding("hash-mismatch", `原件哈希未出现在五店机索引：${key}`, {cell: key}));
    } else {
      const originalStore = canonicalStoreId(original.storeId);
      const originalSource = normalizeSourceKind(original.sourceKind);
      if (originalStore !== route.storeId || clean(original.platform) !== route.platform || clean(original.windowStart) !== windowStart) {
        findings.push(finding("hash-mismatch", `原件哈希对应店/渠/窗与本格不符：${key}`, {cell: key}));
      }
      if (!originalSource) {
        findings.push(finding("missing-original-source", `匹配原件来源缺失：${key}`, {cell: key}));
      } else if (originalSource === "unknown" || !KNOWN_SOURCE_KINDS.has(originalSource)) {
        findings.push(finding("unknown-original-source", `匹配原件来源未知：${key}`, {cell: key}));
      } else if (originalSource !== expectedIndexSource) {
        findings.push(finding("original-source-mismatch", `匹配原件来源不是 ${expectedIndexSource}：${key} 实为 ${originalSource}`, {cell: key}));
      }
      if (clean(original.member) && clean(original.member) !== route.member) {
        findings.push(finding("original-mismatch", `匹配原件成员与本格不符：${key}`, {cell: key}));
      }
      if (clean(original.taskId) && !expectedTaskIds(windowStart, route.storeId, route.platform).includes(clean(original.taskId))) {
        findings.push(finding("original-mismatch", `匹配原件任务号与本格不符：${key}`, {cell: key}));
      }
      for (const field of ["authorizationId", "challengeId", "machineId", "machineTransitionId", "businessDay"]) {
        const originalValue = field === "machineId" ? canonicalMachineId(original[field]) : clean(original[field]);
        const receiptValue = field === "machineId" ? canonicalMachineId(receipt[field]) : clean(receipt[field]);
        if (originalValue !== receiptValue) {
          findings.push(finding("original-mismatch", `匹配原件 ${field} 与回执不符：${key}`, {cell: key}));
        }
      }
      if (clean(original.challengeIssuedAt) !== challengeIssuedAt || clean(original.challengeExpiresAt) !== challengeExpiresAt) {
        findings.push(finding("original-mismatch", `匹配原件挑战时间窗与回执不符：${key}`, {cell: key}));
      }
      const capturedMs = parseBeijingMinute(original.capturedAt);
      if (capturedMs == null || !inWindow(capturedMs, windowStartMs)) {
        findings.push(finding("late-or-wrong-time", `原件采集时间不在本窗：${key}`, {cell: key}));
      } else if (issuedMs != null && capturedMs <= issuedMs) {
        findings.push(finding("original-capture-order", `原件采集未严格晚于挑战签发：${key}`, {cell: key}));
      } else if (checkedMs != null && capturedMs > checkedMs) {
        findings.push(finding("original-capture-order", `原件采集晚于回执检查时间，执行时序不成立：${key}`, {cell: key}));
      } else if (expiresMs != null && capturedMs > expiresMs) {
        findings.push(finding("original-capture-expired", `原件采集晚于挑战有效期：${key}`, {cell: key}));
      }
    }
  }

  if (reviewer !== REVIEWER_SEAT || !reviewIndependent || reviewer === member) {
    findings.push(finding("review-not-independent", `独审未成立：${key} 须由 03 独立复核`, {cell: key}));
  }
  if (!reviewStatusFlag) {
    findings.push(finding("review-missing", `独审结论缺失：${key} 须明示 passed`, {cell: key}));
  } else if (reviewStatusFlag === "failed") {
    findings.push(finding("review-failed", `独审未通过：${key}`, {cell: key}));
  } else if (reviewStatusFlag !== "passed") {
    findings.push(finding("review-unknown", `独审结论未知：${key}`, {cell: key}));
  }

  if (!LIVE_STATES.includes(live)) findings.push(finding("bad-live", `开播状态无效：${key}`, {cell: key}));
  if (!ADS_STATES.includes(ads)) findings.push(finding("bad-ads", `投放状态无效：${key}`, {cell: key}));
  if (!REVIEW_STATES.includes(reviewStatus)) findings.push(finding("bad-review", `评价状态无效：${key}`, {cell: key}));
  if (route.platform === "美团经营宝" && live && live !== "不适用" && live !== "无法确认") {
    findings.push(finding("bad-live", `美团经营宝开播应为不适用或无法确认：${key}`, {cell: key}));
  }

  if (route.sharedLogin) {
    if (receipt.storeVerified !== true) {
      findings.push(finding("shared-login", `共享登录须重新验店：${key}`, {cell: key}));
    }
    if (receipt.usedAccountTotal === true || clean(receipt.storeId) === "PARTYKING") {
      findings.push(finding("shared-login", `共享登录不得使用 PARTYKING 账号合计：${key}`, {cell: key}));
    }
  }

  if (clean(receipt.receiptText)) {
    const parsed = parseReceiptText(receipt.receiptText);
    if (!parsed.ok) {
      findings.push(finding("receipt-text", `${parsed.reason}：${key}`, {cell: key}));
    } else {
      if (parsed.taskId !== taskId) findings.push(finding("receipt-text", `回执正文任务号与字段不一致：${key}`, {cell: key}));
      if (parsed.checkedAt !== checkedAt) findings.push(finding("receipt-text", `回执正文检查时间与字段不一致：${key}`, {cell: key}));
      const channel = parsed.channels.find((item) => item.platform === route.platform);
      if (!channel) findings.push(finding("receipt-text", `回执正文缺少渠道 ${route.platform}：${key}`, {cell: key}));
      else {
        if (channel.live !== live || channel.ads !== ads || channel.review !== reviewStatus) {
          findings.push(finding("receipt-text", `回执正文三态与字段不一致：${key}`, {cell: key}));
        }
      }
    }
  }

  cell.complete = findings.length === 0 && matched.length === 1 && originals.length >= 1;
  return cell;
}

export function renderTable(report) {
  const lines = [];
  lines.push(`PRISM1222-G05 十路三窗独立验收`);
  lines.push(`判定：${report.verdict}  业务验收：否  现场核验：${report.fieldVerified ? "索引一致" : "未通过/无法验证"}`);
  lines.push(`原因：${report.reason || "无"}`);
  lines.push(`覆盖：路 ${report.coverage?.routesPresent ?? 0}/10  格 ${report.coverage?.cellsComplete ?? 0}/30  回执 ${report.coverage?.receipts ?? 0}  原件 ${report.coverage?.originals ?? 0}`);
  lines.push("");
  lines.push("窗开始              店  渠道        成员 机器    开播     投放     评价         独审 哈希  结论");
  for (const cell of report.cells ?? []) {
    const hash = cell.originalSha256 ? cell.originalSha256.slice(0, 8) : "--------";
    const verdict = cell.complete ? "齐" : (cell.findings[0]?.code ?? "缺");
    lines.push(
      `${cell.windowStart}  ${cell.storeId}  ${pad(cell.platform, 10)}  ${pad(cell.member || "--", 2)}  ${pad(cell.machineId || "--", 6)}  ${pad(cell.live || "--", 6)}  ${pad(cell.ads || "--", 6)}  ${pad(cell.reviewStatus || "--", 10)}  ${cell.review?.independent ? "03" : "--"}  ${hash}  ${verdict}`,
    );
  }
  lines.push("");
  lines.push("报表（与十路分列，不填 30 格）");
  if (!(report.reports ?? []).length) lines.push("  （无）");
  for (const row of report.reports ?? []) {
    lines.push(`  ${row.kind} ${row.storeId || "-"} 业务日=${row.businessDay || "-"} 采集=${row.collectedAt || "-"} 交易日=${row.tradeDay || "-"} 版本=${row.sourceVersion || "-"}`);
  }
  lines.push("账号合计（不分摊到分店）");
  if (!(report.accountTotals ?? []).length) lines.push("  （无）");
  for (const row of report.accountTotals ?? []) {
    lines.push(`  ${row.accountAlias || "-"} ${row.brand || "-"} scope=${row.scope} 分摊=${row.attributedToStore ? "是" : "否"}`);
  }
  lines.push("");
  lines.push("发现");
  if (!(report.findings ?? []).length) lines.push("  （无）");
  for (const item of report.findings ?? []) {
    lines.push(`  [${item.code}] ${item.message}`);
  }
  return lines.join("\n");
}

function pad(text, width) {
  const value = String(text);
  return value.length >= width ? value : value + " ".repeat(width - value.length);
}

function readInput(path) {
  if (!path || path === "-") return JSON.parse(readFileSync(0, "utf8"));
  return JSON.parse(readFileSync(path, "utf8"));
}

function parseArgs(argv) {
  const out = {input: null, json: false, help: false};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--json") out.json = true;
    else if (arg === "--input" || arg === "-i") out.input = argv[++i];
    else if (!arg.startsWith("-") && !out.input) out.input = arg;
    else return {error: `未知参数 ${arg}`};
  }
  return out;
}

const HELP = `PRISM1222-G05 十路三窗独立只读验收

用法：
  node scripts/prism-ops-window-audit.mjs --input <bundle.json>
  node scripts/prism-ops-window-audit.mjs --input <bundle.json> --json

读取脱敏的五店机原件索引与原任务回执，核六实体十路连续三个北京时间 10 分钟窗共 30 格，并按经核切换记录区分原机 084 与 Lenovo。
输出可读表格和可审查 JSON。离线夹具只输出模拟。缺现场来源则无法验证。
退出码：0=夹具模拟齐或现场索引一致（仍非业务验收）；1=缺格/错店/错机/错时/重复/转发/旧作业/共享登录/直播抢占/无法验证；2=用法或输入错误。
本工具只读，不写文件，不连设备，不改 F02/F03/F07 或生产。
`;

export function runCli(argv = process.argv.slice(2), io = process) {
  const args = parseArgs(argv);
  if (args.help) {
    io.stdout.write(HELP);
    return 0;
  }
  if (args.error) {
    const report = usageError(args.error);
    io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 2;
  }
  if (!args.input) {
    const report = usageError("缺少 --input");
    io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 2;
  }
  let input;
  try {
    input = readInput(args.input);
  } catch (error) {
    const report = usageError(`无法读取输入：${error.message}`);
    io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 2;
  }
  const report = auditWindowBundle(input);
  report.table = renderTable(report);
  if (args.json) io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else io.stdout.write(`${report.table}\n\n${JSON.stringify(report, null, 2)}\n`);
  return report.exitCode;
}

const invokedDirectly = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  process.exitCode = runCli();
}
