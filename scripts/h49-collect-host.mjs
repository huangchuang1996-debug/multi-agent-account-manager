import {AsyncLocalStorage} from "node:async_hooks";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {spawn, spawnSync} from "node:child_process";
import {fileURLToPath, pathToFileURL} from "node:url";

export const H49_COLLECT_HOST_CONFIG_SCHEMA = "h49-collect-host-config-v1";
export const H49_COLLECT_PLAN_SCHEMA = "h49-collect-plan-v1";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TERMINAL_RECEIPT_OK = new Set(["ok", "verified", "confirmed", "success"]);
const NON_DAILY_WINDOWS = new Set(["live", "livestream", "realtime", "hourly", "weekly", "monthly", "直播", "实时", "周报", "月报"]);
// F07：午班是合法的班内证据窗口，但天然不是全天日报完成态。
// 即便采集器退出 0 或 evidence.status 自称 ok，只要 windowKind 属于午班，
// 也只能按 midday-partial 留在待核/恢复路径，绝不能进经营事实确认。
const MIDDAY_WINDOWS = new Set(["midday", "noon", "midday-partial", "midday_partial", "午班", "午间", "午班partial", "午班 partial"]);
export function isMiddayWindowKind(value) {
  return MIDDAY_WINDOWS.has(cleanText(value).toLowerCase());
}
const FORMAL_METRICS_FALLBACK = ["people", "newSaves", "newReviews"];
let modulePromise;

function isRecord(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function cleanText(value, max = 240) {
  if (typeof value !== "string") return "";
  const text = value.trim();
  return text ? text.slice(0, max) : "";
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function sha256Text(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function problem(code, message, extra = {}) {
  return {code, message, ...extra};
}

function isAbs(value) {
  return typeof value === "string" && !!value.trim() && path.isAbsolute(value);
}

function fileExists(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function dirExists(file) {
  try {
    return fs.statSync(file).isDirectory();
  } catch {
    return false;
  }
}

function readJsonFileSync(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

async function readJsonFile(file) {
  return JSON.parse(await fsp.readFile(file, "utf8"));
}

function writeFileAtomicSync(file, content) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, file);
}

async function writeFileAtomic(file, content) {
  await fsp.mkdir(path.dirname(file), {recursive: true});
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, content, "utf8");
  await fsp.rename(tmp, file);
}

function deepClone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function simulationMarker(value, at = "$", seen = new Set(), keyHint = "") {
  if (typeof value === "string") {
    const compact = value.trim().toLowerCase();
    if (["simulated", "simulation", "preview", "rehearsal", "mock", "test-fixture"].includes(compact) || /模拟|演练/.test(value)) return at;
    const provenanceKey = ["sourcekind", "sourceversion", "mode", "status", "result", "transport"].includes(keyHint);
    if (provenanceKey && /(^|[^a-z])(simulated|simulation|preview|rehearsal|mock)([^a-z]|$)/i.test(value)) return at;
    return "";
  }
  if (!isRecord(value) && !Array.isArray(value)) return "";
  if (seen.has(value)) return "";
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = simulationMarker(value[i], `${at}[${i}]`, seen, keyHint);
      if (hit) return hit;
    }
    return "";
  }
  for (const [key, child] of Object.entries(value)) {
    const normalized = key.toLowerCase().replace(/[-_]/g, "");
    if (["simulated", "simulation", "rehearsal", "preview", "mock", "draftonly", "fictional", "testfixture"].includes(normalized) && child) {
      return `${at}.${key}`;
    }
    const hit = simulationMarker(child, `${at}.${key}`, seen, normalized);
    if (hit) return hit;
  }
  return "";
}

function spawnCapture(command, args, opts = {}) {
  const timeoutMs = Math.max(1, Number(opts.timeoutMs ?? 30_000));
  const maxBuffer = Math.max(1024, Number(opts.maxBuffer ?? 1024 * 1024));
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {stdio: ["ignore", "pipe", "pipe"], windowsHide: true});
    } catch (error) {
      resolve({rc: -1, stdout: "", stderr: "", spawnError: error, notExecuted: true, timedOut: false});
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let spawnError;
    const finish = (extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({stdout, stderr, timedOut, spawnError, ...extra});
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch {}
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < maxBuffer) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < maxBuffer) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      spawnError = error;
      finish({rc: -1, notExecuted: true});
    });
    child.on("close", (code) => {
      finish({rc: typeof code === "number" ? code : -1, notExecuted: false});
    });
  });
}

async function execStdout(command, args, timeoutMs = 20_000) {
  const r = await spawnCapture(command, args, {timeoutMs});
  if (r.spawnError) throw new Error(`exec_spawn:${String(r.spawnError.message ?? r.spawnError)}`);
  if (r.timedOut) throw new Error(`exec_timeout:${timeoutMs}ms`);
  if (r.rc !== 0) throw new Error(`exec_rc_${r.rc}`);
  return {stdout: r.stdout};
}

function substituteArgs(args, values) {
  return args.map((arg) => String(arg).replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (_, key) => {
    if (!(key in values)) throw new Error(`unresolved_arg_placeholder:${key}`);
    return String(values[key]);
  }));
}

function parseLastJson(stdout) {
  const trimmed = String(stdout ?? "").trim();
  if (!trimmed) return undefined;
  try { return JSON.parse(trimmed); } catch {}
  const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith("{")) continue;
    try { return JSON.parse(lines[i]); } catch {}
  }
  return undefined;
}

function receiptEnvelope(raw) {
  if (!isRecord(raw)) return undefined;
  if (isRecord(raw.receipt)) return raw.receipt;
  if (isRecord(raw.result)) return raw.result;
  return raw;
}

function normalizeMerchant(value) {
  return String(value ?? "").normalize("NFKC").replace(/\s+/g, "").trim().toUpperCase();
}

function sameMerchantLocal(a, b) {
  return normalizeMerchant(a) === normalizeMerchant(b);
}


function formalBatchReceipt(rawInput, job, opts = {}) {
  if (!isRecord(rawInput) || rawInput.schema !== "business-formal-batch-v1" || !Array.isArray(rawInput.records)) return undefined;
  const now = typeof opts.now === "function" ? opts.now() : Date.now();
  const problems = [];
  if (rawInput.authorized !== true) problems.push("batch.authorized");
  if (cleanText(rawInput.day) && cleanText(rawInput.day) !== job.businessDay) problems.push("batch.day_mismatch");
  const matches = rawInput.records.filter((row) => isRecord(row)
    && cleanText(row.store) === job.store
    && cleanText(row.platform) === job.platform
    && cleanText(row.day) === job.businessDay);
  if (!matches.length) problems.push("batch.route_missing");
  if (matches.length > 1) problems.push("batch.route_duplicate");
  const missing = Array.isArray(rawInput.missing) && rawInput.missing.some((row) => isRecord(row)
    && cleanText(row.store) === job.store
    && cleanText(row.platform) === job.platform);
  if (missing) problems.push("batch.route_marked_missing");
  if (problems.length) return {ok: false, problems};
  const row = matches[0];
  if (cleanText(row.series) !== "ops-daily") problems.push("record.series");
  if (cleanText(row.sourceKind) !== "collection") problems.push("record.sourceKind");
  const metrics = {
    people: row.people ?? null,
    newSaves: row.newSaves ?? null,
    newReviews: row.newReviews ?? null,
  };
  for (const [key, value] of Object.entries(metrics)) {
    if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || !Number.isInteger(value))) problems.push(`metrics.${key}.invalid`);
  }
  if (!Object.values(metrics).some((value) => value !== null)) problems.push("metrics.allNull");
  const capturedText = cleanText(row.captured);
  const parsedCaptured = capturedText ? Date.parse(capturedText) : NaN;
  const at = typeof row.at === "number" && Number.isFinite(row.at) ? row.at : undefined;
  const capturedAt = at ?? (Number.isFinite(parsedCaptured) ? parsedCaptured : undefined);
  if (capturedAt === undefined || capturedAt > now) problems.push("evidence.capturedAt");
  if (at !== undefined && Number.isFinite(parsedCaptured) && Math.abs(at - parsedCaptured) > 120_000) problems.push("evidence.capture_time_conflict");
  const evidenceRef = cleanText(row.evidenceRef);
  if (!evidenceRef) problems.push("evidenceRef.missing");
  const source = cleanText(row.source ?? rawInput.source);
  if (!source) problems.push("evidence.source");
  if (simulationMarker({source, sourceKind: row.sourceKind, evidenceRef})) problems.push("evidence.simulation_marker");
  if (problems.length) return {ok: false, problems};
  const evidenceId = cleanText(row.receiptId) || `formal-${sha256Text(stableStringify({job: job.orderId, evidenceRef})).slice(0, 24)}`;
  return {
    ok: true,
    receipt: {
      schema: "business-formal-batch-v1-record",
      status: "ok",
      completion: "complete",
      store: job.store,
      platform: job.platform,
      accountAlias: job.accountAlias,
      businessDay: job.businessDay,
      reportType: job.reportType,
      metricVersion: job.metricVersion,
      metrics,
      evidence: {
        evidenceId,
        capturedAt,
        storeName: job.store,
        expectedStoreName: job.store,
        businessDay: job.businessDay,
        sourceVersion: source,
        sourceKind: "collection",
        evidenceRef,
        captured: capturedText || undefined,
        paginationComplete: true,
        windowKind: "daily",
        ...(Object.values(metrics).some((value) => value === 0) ? {zeroEvidence: true, zeroEvidenceBasis: "explicit-zero-in-authorized-formal-batch"} : {}),
      },
      evidenceRef,
      readonly: true,
    },
  };
}

export function validateWindowsCollectReceipt(rawInput, job, opts = {}) {
  const problems = [];
  const now = typeof opts.now === "function" ? opts.now() : Date.now();
  const metricsKeys = Array.isArray(opts.metricKeys) && opts.metricKeys.length ? opts.metricKeys : FORMAL_METRICS_FALLBACK;
  const sameMerchant = typeof opts.sameMerchant === "function" ? opts.sameMerchant : sameMerchantLocal;
  const formal = formalBatchReceipt(rawInput, job, opts);
  if (formal) return formal;
  const marker = simulationMarker(rawInput);
  if (marker) problems.push(`simulation_or_preview_marker:${marker}`);
  const receipt = receiptEnvelope(rawInput);
  if (!receipt) return {ok: false, problems: ["receipt_missing"]};
  const status = cleanText(receipt.status ?? receipt.state ?? (receipt.ok === true ? "ok" : ""));
  // 顶层 partial 只在午班窗口中有意义；先保留判定，待 evidence.windowKind 证实后再决定是否拒绝。
  const partialShiftStatus = status === "partial";
  if (!TERMINAL_RECEIPT_OK.has(status) && !partialShiftStatus) problems.push(`status:${status || "missing"}`);
  if (receipt.readonly !== true && receipt.readOnly !== true) problems.push("readonly_attestation_missing");
  const store = cleanText(receipt.store ?? receipt.storeId);
  const platform = cleanText(receipt.platform ?? receipt.channel);
  const accountAlias = cleanText(receipt.accountAlias);
  const businessDay = cleanText(receipt.businessDay);
  const reportType = cleanText(receipt.reportType);
  const metricVersion = cleanText(receipt.metricVersion);
  if (store !== job.store) problems.push("store_mismatch");
  if (platform !== job.platform) problems.push("platform_mismatch");
  if (accountAlias !== job.accountAlias) problems.push("account_alias_mismatch");
  if (businessDay !== job.businessDay) problems.push("business_day_mismatch");
  if (reportType !== job.reportType) problems.push("report_type_mismatch");
  if (metricVersion !== job.metricVersion) problems.push("metric_version_mismatch");
  const metrics = isRecord(receipt.metrics) ? receipt.metrics : {};
  const keys = Object.keys(metrics);
  const extraMetrics = keys.filter((key) => !metricsKeys.includes(key));
  if (extraMetrics.length) problems.push(`metrics_extra:${extraMetrics.join(",")}`);
  for (const key of metricsKeys) {
    if (!(key in metrics)) problems.push(`metrics.${key}.missing`);
    const value = metrics[key];
    if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || !Number.isInteger(value))) {
      problems.push(`metrics.${key}.invalid`);
    }
  }
  if (!keys.some((key) => metrics[key] !== null)) problems.push("metrics.allNull");
  const evidence = isRecord(receipt.evidence) ? receipt.evidence : undefined;
  let middayWindow = false;
  if (!evidence) {
    problems.push("evidence_missing");
  } else {
    if (!cleanText(evidence.evidenceId)) problems.push("evidence.evidenceId");
    if (typeof evidence.capturedAt !== "number" || !Number.isFinite(evidence.capturedAt) || evidence.capturedAt > now) problems.push("evidence.capturedAt");
    if (!cleanText(evidence.storeName) || cleanText(evidence.storeName) !== cleanText(evidence.expectedStoreName)) problems.push("evidence.storeName");
    const expectedMerchant = job.merchant || job.store;
    if (cleanText(evidence.expectedStoreName) && !sameMerchant(cleanText(evidence.expectedStoreName), expectedMerchant)) problems.push("evidence.expectedStoreName.mismatch");
    if (cleanText(evidence.businessDay) !== job.businessDay) problems.push("evidence.businessDay");
    if (!cleanText(evidence.sourceUrl) && !cleanText(evidence.sourceVersion)) problems.push("evidence.source");
    const windowKind = cleanText(evidence.windowKind).toLowerCase();
    middayWindow = isMiddayWindowKind(windowKind);
    // 日报 final 的 partial 仍是不完整；午班 partial 则是班次事实，先保留为恢复证据。
    // 两类都必须分页完整；直播/实时/周报等永远不得冒充日报。
    if (evidence.paginationComplete === false || (!middayWindow && evidence.status === "partial")) problems.push("evidence.paginationIncomplete");
    if (partialShiftStatus && !middayWindow) problems.push(`status:${status}`);
    if (!windowKind) problems.push("evidence.windowKind.missing");
    else if (NON_DAILY_WINDOWS.has(windowKind)) problems.push(`evidence.windowKind.${windowKind}`);
    else if (!middayWindow && !["daily", "day", "日报", "日报窗口"].includes(windowKind)) problems.push(`evidence.windowKind.unknown:${windowKind}`);
    if (metricsKeys.some((key) => metrics[key] === 0) && evidence.zeroEvidence !== true) problems.push("metrics.zeroEvidence");
  }
  const evidenceRef = cleanText(receipt.evidenceRef ?? evidence?.evidenceRef);
  if (!evidenceRef) problems.push("evidenceRef.missing");
  if (problems.length) return {ok: false, problems};
  const normalized = {
    schema: cleanText(receipt.schema) || "h49-windows-collect-receipt-v1",
    status,
    completion: middayWindow ? "midday-partial" : "complete",
    store,
    platform,
    accountAlias,
    businessDay,
    reportType,
    metricVersion,
    metrics: Object.fromEntries(metricsKeys.map((key) => [key, metrics[key]])),
    evidence: {
      ...deepClone(evidence),
      evidenceId: cleanText(evidence.evidenceId),
      capturedAt: evidence.capturedAt,
      storeName: cleanText(evidence.storeName),
      expectedStoreName: cleanText(evidence.expectedStoreName),
      businessDay: cleanText(evidence.businessDay),
      evidenceRef,
    },
    evidenceRef,
    readonly: true,
  };
  return {ok: true, receipt: normalized};
}

async function loadHostModules() {
  if (modulePromise) return modulePromise;
  modulePromise = (async () => {
    const esbuild = await import("esbuild");
    const source = `
      export {runH49WorkOrder,makeH49ReadOnlyInvoke,createSealedFileLedger} from "./src/prism-h49-orchestrator";
      export {H49CollectController,collectRouteKey} from "./src/prism-h49-collect-controller";
      export {wireCollectScheduler} from "./src/prism-h49-collect-scheduler";
      export {createTrustedPendingReplayBuffer} from "./src/prism-knowledge-work-order-queue";
      export {createTrustedKnowledgeHost,resolveAuthorizedActorIdentity} from "./src/prism-knowledge-host";
      export {advisorRoutes,frozenAdvisorRoute} from "./src/prism-cloud-routes";
      export {sameMerchant} from "./src/prism-cloud-guard";
      export {BUSINESS_FORMAL_METRICS} from "./src/prism-business-formal";
    `;
    const result = await esbuild.build({
      stdin: {contents: source, resolveDir: REPO_ROOT, loader: "ts"},
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      logLevel: "silent",
    });
    const code = result.outputFiles[0].text;
    return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
  })();
  return modulePromise;
}

function resolveQueueKey(config) {
  const keyFile = cleanText(config.keyFile);
  const keyEnv = cleanText(config.keyEnv);
  if (config.key) throw new Error("inline_key_refused");
  if (!!keyFile === !!keyEnv) throw new Error("key_source_required_exactly_one");
  let key;
  if (keyFile) {
    if (!isAbs(keyFile)) throw new Error("keyFile_not_absolute");
    key = fs.readFileSync(keyFile, "utf8").trim();
  } else {
    key = String(process.env[keyEnv] ?? "").trim();
  }
  if (!key || /placeholder|change-me|dummy|example/i.test(key)) throw new Error("key_missing_or_placeholder");
  return key;
}

function deriveKey(master, purpose) {
  return crypto.createHash("sha256").update(`${master}|${purpose}`, "utf8").digest();
}

function finiteMb(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

// C05 内存探针契约：物理可用、提交余量、分页文件三分开。availableMb 只接受物理可用——
// 分页文件空闲不得充当放行依据；快照自相矛盾或缺物理字段一律拒收（探针异常=不放行）。
export function normalizeHostMemorySnapshot(raw, fallbackCapturedAtMs) {
  if (!isRecord(raw)) throw new Error("memory_snapshot_invalid");
  const physical = finiteMb(raw.physicalAvailableMb);
  const available = finiteMb(raw.availableMb);
  const commit = finiteMb(raw.commitHeadroomMb);
  const pageFileFreeMb = finiteMb(raw.pageFileFreeMb);
  if (physical === undefined && available === undefined) throw new Error("memory_physical_missing");
  if (commit === undefined) throw new Error("memory_commit_missing");
  if (physical === undefined && pageFileFreeMb !== undefined && available === pageFileFreeMb) {
    throw new Error("memory_pagefile_not_physical");
  }
  if (physical !== undefined && pageFileFreeMb !== undefined && available === pageFileFreeMb && physical < pageFileFreeMb) {
    throw new Error("memory_pagefile_not_physical");
  }
  if (physical !== undefined && available !== undefined && available > physical + 1) {
    throw new Error("memory_available_exceeds_physical");
  }
  const physicalAvailableMb = physical ?? available;
  const diskRaw = raw.diskFreeMb !== undefined ? raw.diskFreeMb : raw.systemDriveFreeMb;
  return {
    availableMb: physicalAvailableMb,
    physicalAvailableMb,
    commitHeadroomMb: commit,
    pageFileFreeMb,
    pageFileTotalMb: finiteMb(raw.pageFileTotalMb),
    pageFileUsedMb: finiteMb(raw.pageFileUsedMb),
    diskFreeMb: diskRaw === undefined || diskRaw === null ? undefined : finiteMb(diskRaw),
    capturedAtMs: Number.isFinite(Number(raw.capturedAtMs)) ? Number(raw.capturedAtMs) : fallbackCapturedAtMs,
  };
}

// 注入探针同样归一——测试/替代实现的注入内存探针不得绕过物理内存校验。
export function wrapHostMemoryProbe(probe, now) {
  return () => normalizeHostMemorySnapshot(probe(), now());
}

function makeMemoryProbe(config, now) {
  const memory = isRecord(config.memory) ? config.memory : {};
  if (isAbs(memory.snapshotFile)) {
    return () => {
      const st = fs.statSync(memory.snapshotFile);
      const raw = readJsonFileSync(memory.snapshotFile);
      return normalizeHostMemorySnapshot(raw, st.mtimeMs);
    };
  }
  if (isAbs(memory.command)) {
    const args = Array.isArray(memory.args) ? memory.args.map(String) : [];
    return () => {
      const r = spawnSync(memory.command, args, {encoding: "utf8", timeout: Math.max(1, Number(memory.timeoutMs ?? 3_000)), windowsHide: true});
      if (r.error) throw r.error;
      if (r.status !== 0) throw new Error(`memory_probe_rc_${r.status}`);
      const raw = parseLastJson(r.stdout);
      if (!isRecord(raw)) throw new Error("memory_probe_json_missing");
      return normalizeHostMemorySnapshot(raw, now());
    };
  }
  throw new Error("memory_probe_not_wired");
}

function makeInvokeBridge(config) {
  const invoke = isRecord(config.invoke) ? config.invoke : {};
  if (!isAbs(invoke.command)) throw new Error("invoke_bridge_not_wired");
  const template = Array.isArray(invoke.args) ? invoke.args.map(String) : ["{command}"];
  return async (cmd) => {
    const args = substituteArgs(template, {command: cmd});
    const r = await spawnCapture(invoke.command, args, {timeoutMs: Number(invoke.timeoutMs ?? 10_000)});
    if (r.spawnError) throw new Error(`invoke_spawn:${String(r.spawnError.message ?? r.spawnError)}`);
    if (r.timedOut) throw new Error("invoke_timeout");
    if (r.rc !== 0) throw new Error(`invoke_rc_${r.rc}`);
    const parsed = parseLastJson(r.stdout);
    if (parsed === undefined) throw new Error("invoke_json_missing");
    const marker = simulationMarker(parsed);
    if (marker) throw new Error(`invoke_simulation_marker:${marker}`);
    return parsed;
  };
}

function assertReadonlyCollectorConfig(collector) {
  if (!isRecord(collector)) throw new Error("collector_not_wired");
  if (collector.readonly !== true && collector.readOnly !== true) throw new Error("collector_readonly_not_declared");
  if (!isAbs(collector.command)) throw new Error("collector_command_missing");
  if (!fileExists(collector.command)) throw new Error("collector_command_missing");
  const args = Array.isArray(collector.args) ? collector.args.map(String) : [];
  const flag = cleanText(collector.readOnlyFlag ?? "--read-only");
  if (!flag || !args.includes(flag)) throw new Error("collector_readonly_flag_missing");
  const forbidden = new Set(["--publish", "--send", "--reply", "--comment", "--submit", "--pay", "--delete", "--post"]);
  const hit = args.find((arg) => forbidden.has(String(arg).toLowerCase()));
  if (hit) throw new Error(`collector_mutation_flag:${hit}`);
  return args;
}

function makeSubprocessCollector(config) {
  const collector = isRecord(config.collector) ? config.collector : {};
  return async (job) => {
    const argsTemplate = assertReadonlyCollectorConfig(collector);
    const values = {
      jobFile: job.jobFile,
      resultFile: job.resultFile,
      store: job.store,
      platform: job.platform,
      accountAlias: job.accountAlias,
      businessDay: job.businessDay,
      reportType: job.reportType,
      metricVersion: job.metricVersion,
      orderId: job.orderId,
    };
    let args;
    try {
      args = substituteArgs(argsTemplate, values);
    } catch (error) {
      return {rc: 2, error: String(error.message ?? error), notExecuted: true};
    }
    await writeFileAtomic(job.jobFile, `${JSON.stringify(job, null, 2)}\n`);
    const r = await spawnCapture(collector.command, args, {timeoutMs: Number(collector.timeoutMs ?? 120_000)});
    if (r.spawnError) return {rc: 2, error: `collector_spawn:${String(r.spawnError.message ?? r.spawnError)}`, notExecuted: true};
    if (r.timedOut) return {rc: 124, error: "collector_timeout", stdoutBytes: r.stdout.length, stderrBytes: r.stderr.length};
    const result = await readCollectorResult(job, r.stdout);
    // 非零退出也保留回执：退出 2 由宿主逐渠道核验，其余非零留作待只读核的工件。
    if (r.rc !== 0) return {rc: r.rc, error: `collector_rc_${r.rc}`, receipt: result.raw, transport: result.transport, stdoutBytes: r.stdout.length, stderrBytes: r.stderr.length};
    if (result.error) return {rc: 3, error: result.error};
    if (result.raw === undefined) return {rc: 3, error: "collector_result_missing", stdoutBytes: r.stdout.length, stderrBytes: r.stderr.length};
    return {rc: 0, receipt: result.raw, transport: result.transport, stdoutBytes: r.stdout.length, stderrBytes: r.stderr.length};
  };
}

async function readCollectorResult(job, stdout) {
  if (fileExists(job.resultFile)) {
    try {
      return {raw: await readJsonFile(job.resultFile), transport: "resultFile"};
    } catch (error) {
      return {error: `collector_result_unreadable:${String(error.message ?? error)}`};
    }
  }
  const raw = parseLastJson(stdout);
  if (raw === undefined) return {};
  try {
    await writeFileAtomic(job.resultFile, `${JSON.stringify(raw, null, 2)}\n`);
  } catch (error) {
    return {error: `collector_result_persist_failed:${String(error.message ?? error)}`};
  }
  return {raw, transport: "stdout"};
}

function loadDoneSet(file) {
  if (!fileExists(file)) return new Set();
  const raw = readJsonFileSync(file);
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.done) ? raw.done : null;
  if (!list || list.some((x) => typeof x !== "string")) throw new Error("done_state_unreadable");
  return new Set(list);
}

function saveDoneSet(file, done) {
  writeFileAtomicSync(file, `${JSON.stringify({schema: "h49-collect-done-v1", done: [...done].sort()}, null, 2)}\n`);
}

function loadFrozenRoutes(file) {
  const out = new Set();
  if (!file || !fileExists(file)) return out;
  const raw = readJsonFileSync(file);
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.routes) ? raw.routes : null;
  if (!list) throw new Error("frozen_routes_unreadable");
  for (const item of list) {
    if (typeof item === "string" && item.includes("|")) out.add(item);
    else if (isRecord(item) && cleanText(item.storeId) && cleanText(item.channel)) out.add(`${cleanText(item.storeId)}|${cleanText(item.channel)}`);
    else throw new Error("frozen_routes_unreadable");
  }
  return out;
}

function normalizePlan(plan, config, modules) {
  if (!isRecord(plan) || plan.schema !== H49_COLLECT_PLAN_SCHEMA) throw new Error("plan_schema_invalid");
  const businessDay = cleanText(plan.businessDay);
  if (!DAY_RE.test(businessDay)) throw new Error("plan_businessDay_invalid");
  const reportType = cleanText(plan.reportType);
  const metricVersion = cleanText(plan.metricVersion);
  if (!reportType || !metricVersion) throw new Error("plan_reportType_or_metricVersion_missing");
  const routeSet = new Set((modules.advisorRoutes ?? []).map(([store, platform]) => `${store}|${platform}`));
  const inputRoutes = Array.isArray(plan.routes) && plan.routes.length
    ? plan.routes
    : (Array.isArray(config.routes) && config.routes.length ? config.routes : (modules.advisorRoutes ?? []).map(([store, platform]) => ({store, platform})));
  const jobs = [];
  const seen = new Set();
  for (const [index, raw] of inputRoutes.entries()) {
    if (!isRecord(raw)) throw new Error(`route_${index}_invalid`);
    const store = cleanText(raw.store ?? raw.storeId);
    const platform = cleanText(raw.platform ?? raw.channel);
    if (!store || !platform) throw new Error(`route_${index}_store_platform_missing`);
    if (routeSet.size && !routeSet.has(`${store}|${platform}`)) throw new Error(`route_${index}_not_advisor_route:${store}|${platform}`);
    const accountAlias = cleanText(raw.accountAlias ?? config.accounts?.[`${store}|${platform}`]);
    if (!accountAlias) throw new Error(`route_${index}_accountAlias_missing:${store}|${platform}`);
    const fingerprint = sha256Text(stableStringify({store, platform, accountAlias, businessDay, reportType, metricVersion})).slice(0, 20);
    const orderId = cleanText(raw.orderId) || `h49c-${fingerprint}`;
    const key = `${store}|${platform}|${accountAlias}|${businessDay}`;
    if (seen.has(key) || seen.has(orderId)) throw new Error(`route_${index}_duplicate`);
    seen.add(key);
    seen.add(orderId);
    jobs.push({
      orderId,
      store,
      storeId: store,
      platform,
      channel: platform,
      accountAlias,
      merchant: cleanText(raw.merchant) || store,
      businessDay,
      reportType,
      metricVersion,
      businessFingerprint: fingerprint,
    });
  }
  if (!jobs.length) throw new Error("plan_routes_empty");
  return jobs;
}

function originalProbeFromSnapshot(snapshot, locator) {
  if (!isRecord(snapshot)) return {state: "unknown", reason: "snapshot_invalid"};
  if (snapshot.consistency === "missing" && snapshot.found === false) return {state: "missing", snapshot};
  if (snapshot.consistency === "stable" && snapshot.found === true) {
    const mismatch = [];
    if (snapshot.businessDay && snapshot.businessDay !== locator.businessDay) mismatch.push("businessDay");
    if (snapshot.store && snapshot.store !== locator.store) mismatch.push("store");
    if (snapshot.channel && snapshot.channel !== locator.platform) mismatch.push("channel");
    if (snapshot.reportType && snapshot.reportType !== locator.reportType) mismatch.push("reportType");
    if (snapshot.metricVersion && snapshot.metricVersion !== locator.metricVersion) mismatch.push("metricVersion");
    return {state: "present", snapshot, mismatch};
  }
  return {state: "unknown", reason: snapshot.consistency || "unverified", snapshot};
}

function summarizeResults(results, now) {
  const counts = {};
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const blocked = results.filter((r) => r.status === "blocked").length;
  return {
    schema: "h49-collect-host-report-v1",
    generatedAt: now(),
    status: blocked === 0 ? "ok" : blocked === results.length ? "blocked" : "partial",
    counts,
    results,
  };
}

function sanitizeOutcomeForOrchestrator(outcome) {
  if (outcome.status === "collected") return outcome;
  let detail;
  try { detail = outcome.output ? JSON.parse(outcome.output) : undefined; } catch { detail = outcome.output?.slice(0, 160); }
  return {
    ...outcome,
    output: JSON.stringify({
      status: "blocked",
      ok: false,
      reason: `collect_${outcome.status}`,
      detail,
    }),
  };
}

function compareMetrics(a, b, keys) {
  return stableStringify(Object.fromEntries(keys.map((key) => [key, a?.[key] ?? null]))) === stableStringify(Object.fromEntries(keys.map((key) => [key, b?.[key] ?? null])));
}

function canonicalReceipt(receipt) {
  return {
    store: receipt.store,
    platform: receipt.platform,
    accountAlias: receipt.accountAlias,
    businessDay: receipt.businessDay,
    reportType: receipt.reportType,
    metricVersion: receipt.metricVersion,
    metrics: receipt.metrics,
    evidence: receipt.evidence,
    evidenceRef: receipt.evidenceRef,
    readonly: receipt.readonly,
  };
}

async function verifyReceiptArtifact(validated, job, opts) {
  if (!validated?.artifactFile || !fileExists(validated.artifactFile)) return false;
  try {
    const raw = await readJsonFile(validated.artifactFile);
    const again = validateWindowsCollectReceipt(raw, job, opts);
    return again.ok && stableStringify(canonicalReceipt(again.receipt)) === stableStringify(canonicalReceipt(validated.receipt));
  } catch {
    return false;
  }
}

// 原 Windows 采集器退出 2=部分成功：只按本渠道记录逐项核验，通过才单渠道恢复。
const PARTIAL_EXIT_CODE = 2;
const RECHECK_SCHEMA = "h49-collect-recheck-v1";
const SLOTS_SCHEMA = "h49-collect-slots-v1";
// E 1802E 契约义务 4：控制器终态投影为 slot 持久态；调度器只准入 BROWSER_MEMORY_HELD+notExecuted。
const SLOT_PROJECTION = {
  resource_wait_timeout: {lastStatus: "BROWSER_MEMORY_HELD", notExecuted: true},
  capacity_busy: {lastStatus: "CAPACITY_BUSY", notExecuted: true},
  resource_failed: {lastStatus: "RESOURCE_FAILED", notExecuted: true},
  collected: {lastStatus: "collected", notExecuted: false},
  recovered_original: {lastStatus: "collected", notExecuted: false},
  needs_recheck: {lastStatus: "needs_recheck", notExecuted: false},
  source_missing: {lastStatus: "needs_recheck", notExecuted: false},
  source_isolated: {lastStatus: "source_isolated", notExecuted: false},
  route_frozen: {lastStatus: "route_frozen", notExecuted: false},
};

function loadKeyedState(file, schema) {
  if (!fileExists(file)) return new Map();
  const raw = readJsonFileSync(file);
  if (!isRecord(raw) || raw.schema !== schema || !isRecord(raw.items)) throw new Error(`${path.basename(file)}_unreadable`);
  return new Map(Object.entries(raw.items));
}

function saveKeyedState(file, schema, map) {
  const items = Object.fromEntries([...map].sort(([a], [b]) => a.localeCompare(b)));
  writeFileAtomicSync(file, `${JSON.stringify({schema, items}, null, 2)}\n`);
}

function collectBusinessKey(job) {
  return `collect|${job.orderId}`;
}

function jobDescriptor(job) {
  const {orderId, store, platform, accountAlias, merchant, businessDay, reportType, metricVersion, businessFingerprint} = job;
  return {orderId, store, storeId: store, platform, channel: platform, accountAlias, merchant, businessDay, reportType, metricVersion, businessFingerprint};
}

function locatorOfJob(job) {
  return {store: job.store, platform: job.platform, accountAlias: job.accountAlias, businessDay: job.businessDay, reportType: job.reportType, metricVersion: job.metricVersion};
}

function beijingDate(ms) {
  return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
}

function errorText(error) {
  return String(error?.message ?? error);
}

function receiptValidationOptions(modules, now) {
  return {now, metricKeys: modules.BUSINESS_FORMAL_METRICS ?? FORMAL_METRICS_FALLBACK, sameMerchant: modules.sameMerchant};
}

async function readArtifactForJob(file, job, opts) {
  if (!isAbs(file) || !fileExists(file)) return {ok: false, reason: "artifact_missing"};
  let raw;
  try {
    raw = await readJsonFile(file);
  } catch (error) {
    return {ok: false, reason: `artifact_unreadable:${errorText(error)}`};
  }
  const validation = validateWindowsCollectReceipt(raw, job, opts);
  if (validation.ok && validation.receipt.completion === "midday-partial") {
    return {ok: false, reason: "artifact_midday_partial_pending_final", incomplete: true, receipt: validation.receipt};
  }
  return validation.ok ? {ok: true, receipt: validation.receipt} : {ok: false, reason: `artifact_invalid:${validation.problems.join(",")}`};
}

// 未知回执先只读核：原件读回 → 待核账本 → 旧工件逐渠道核验；不执行采集器、不写任何状态。
async function inspectJob(knowledgeHost, ledger, job, opts) {
  const locator = locatorOfJob(job);
  let pre;
  try {
    if (typeof knowledgeHost.readBusinessFactOriginal !== "function") throw new Error("knowledge_readback_not_wired");
    pre = originalProbeFromSnapshot(await knowledgeHost.readBusinessFactOriginal(locator), locator);
  } catch (error) {
    return {verdict: "hold_unknown", reason: `original_unverified:${errorText(error)}`};
  }
  if (pre.state === "present") {
    return pre.mismatch?.length
      ? {verdict: "hold_unknown", reason: `original_mismatch:${pre.mismatch.join(",")}`, snapshot: pre.snapshot}
      : {verdict: "present", snapshot: pre.snapshot};
  }
  if (pre.state !== "missing") return {verdict: "hold_unknown", reason: `original_unverified:${pre.reason ?? "unknown"}`, snapshot: pre.snapshot};
  const pending = ledger.get(collectBusinessKey(job));
  if (!pending) return {verdict: "not_pending", snapshot: pre.snapshot};
  const artifact = await readArtifactForJob(pending.artifactFile, job, opts);
  if (artifact.ok) return {verdict: "recoverable_from_artifact", receipt: artifact.receipt, artifactFile: pending.artifactFile, snapshot: pre.snapshot};
  if (artifact.incomplete) {
    return {verdict: "verified_incomplete", reason: artifact.reason, artifactFile: pending.artifactFile, receipt: artifact.receipt, snapshot: pre.snapshot};
  }
  return {verdict: "verified_not_produced", reason: artifact.reason, snapshot: pre.snapshot};
}

async function makeKnowledgeHost(config, modules, masterKey, now, injections) {
  if (injections.knowledgeHost) return injections.knowledgeHost;
  const identityGrant = isRecord(injections.identityGrant) ? injections.identityGrant : readJsonFileSync(config.identity.grantFile);
  const resolution = modules.resolveAuthorizedActorIdentity(identityGrant, now());
  if (!resolution.ok) throw new Error(`identity_not_authorized:${resolution.reason}`);
  const kcfg = isRecord(config.knowledge) ? config.knowledge : {};
  const exec = injections.larkExec ?? ((bin, args) => execStdout(bin, args, Number(kcfg.timeoutMs ?? 30_000)));
  return modules.createTrustedKnowledgeHost({
    key: deriveKey(masterKey, "knowledge-replay-queue"),
    filePath: kcfg.pendingFile,
    now,
    exec,
    store: {
      profile: kcfg.profile,
      cliAs: resolution.cliAs,
      baseToken: kcfg.baseToken,
      hiveTableId: kcfg.hiveTableId,
      seatMemoryTableId: kcfg.seatMemoryTableId,
      identityVerifier: resolution.identity.verifier,
      ...(kcfg.bin ? {bin: kcfg.bin} : {}),
    },
  });
}

export async function createH49CollectHost(config, injections = {}) {
  const modules = injections.modules ?? await loadHostModules();
  const now = injections.now ?? Date.now;
  const sleep = injections.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const ctrlCfg = isRecord(config.controller) ? config.controller : {};
  const artifactDir = path.join(config.stateDir, "artifacts");
  const recheckFile = path.join(config.stateDir, "recheck.json");
  const slotsFile = path.join(config.stateDir, "slots.json");
  const ledger = loadKeyedState(recheckFile, RECHECK_SCHEMA);
  const slots = loadKeyedState(slotsFile, SLOTS_SCHEMA);
  await fsp.mkdir(artifactDir, {recursive: true});
  const doneFile = ctrlCfg.doneFile;
  const done = loadDoneSet(doneFile);
  const frozenRoutes = loadFrozenRoutes(ctrlCfg.frozenRoutesFile);
  for (const [store, platform] of modules.advisorRoutes ?? []) {
    try {
      if (modules.frozenAdvisorRoute?.(store, platform)) frozenRoutes.add(modules.collectRouteKey(store, platform));
    } catch {}
  }
  const waitTimeoutMs = Number(ctrlCfg.waitTimeoutMs ?? ctrlCfg.maxWaitMs ?? 120_000);
  const configuredMaxWaitMs = Number(ctrlCfg.maxWaitMs ?? 120_000);
  // F03: 浏览器容量等待硬封顶 300 秒。超出配置不得静默放宽，宿主装配 fail-closed。
  if (!Number.isFinite(waitTimeoutMs) || waitTimeoutMs <= 0 || waitTimeoutMs > 300_000) {
    throw new Error("controller_waitTimeoutMs_exceeds_300s_cap");
  }
  if (!Number.isFinite(configuredMaxWaitMs) || configuredMaxWaitMs <= 0 || configuredMaxWaitMs > 300_000) {
    throw new Error("controller_maxWaitMs_exceeds_300s_cap");
  }
  const memoryProbe = wrapHostMemoryProbe(injections.memoryProbe ?? makeMemoryProbe(config, now), now);
  const vopts = receiptValidationOptions(modules, now);
  const lastDetail = new Map();
  const saveLedger = () => saveKeyedState(recheckFile, RECHECK_SCHEMA, ledger);
  const saveSlots = () => saveKeyedState(slotsFile, SLOTS_SCHEMA, slots);
  const saveDone = () => {
    try { saveDoneSet(doneFile, done); } catch {}
  };

  function recordOutcome(job, outcome) {
    const projection = SLOT_PROJECTION[outcome.status];
    if (!projection) return;
    const key = collectBusinessKey(job);
    slots.set(key, {
      businessKey: key, storeId: job.store, channel: job.platform, module: "daily", businessDay: job.businessDay,
      lastStatus: projection.lastStatus, notExecuted: projection.notExecuted, rc: outcome.rc, at: now(), job: jobDescriptor(job),
    });
    if (projection.lastStatus === "needs_recheck") {
      const detail = lastDetail.get(key) ?? {};
      ledger.set(key, {...jobDescriptor(job), businessKey: key, rc: detail.rc ?? outcome.rc ?? -1, reason: detail.error ?? outcome.status, artifactFile: detail.artifactFile, at: now()});
      saveLedger();
    }
    if (projection.lastStatus === "collected" && done.has(key)) saveDone();
    saveSlots();
  }

  function markUnconfirmed(job, reason, artifactFile) {
    const key = collectBusinessKey(job);
    ledger.set(key, {...jobDescriptor(job), businessKey: key, rc: 0, reason, artifactFile, at: now()});
    const slot = slots.get(key) ?? {businessKey: key, storeId: job.store, channel: job.platform, module: "daily", businessDay: job.businessDay, job: jobDescriptor(job)};
    slots.set(key, {...slot, lastStatus: "needs_recheck", notExecuted: false, at: now()});
    saveLedger();
    saveSlots();
  }

  function markConfirmed(job) {
    const key = collectBusinessKey(job);
    done.add(key);
    saveDone();
    ledger.delete(key);
    const slot = slots.get(key) ?? {businessKey: key, storeId: job.store, channel: job.platform, module: "daily", businessDay: job.businessDay, job: jobDescriptor(job)};
    slots.set(key, {...slot, lastStatus: "collected", notExecuted: false, at: now()});
    saveLedger();
    saveSlots();
  }

  // 对上 E 87c5f66：控制器只经 wireCollectScheduler 构造一次，plan 与 recover 共用同一实例与阈值。
  const wired = modules.wireCollectScheduler({
    probe: memoryProbe,
    now,
    sleep,
    waitPollMs: Number(ctrlCfg.stepPollMs ?? 1_000),
    waitTimeoutMs,
    minRecoveryProbes: Number(ctrlCfg.minRecoveryProbes ?? 2),
    minStableMs: Number(ctrlCfg.minStableMs ?? 1_000),
    probeMaxAgeMs: Number(ctrlCfg.probeMaxAgeMs ?? 5_000),
    lockFile: ctrlCfg.lockFile,
    done,
    frozenRoutes,
    asOf: () => beijingDate(now()),
    // F03/D03/H03：40GiB 是磁盘/卷余量隔离门，绝不把 8GB 五店机内存折算进去。
    // 探针未报送磁盘字段、读数非有限或抛错时对历史补采 fail-closed 留队；十分钟增量不受此门拖住。
    freeDiskGib: () => {
      let snap;
      try { snap = memoryProbe(); } catch { return undefined; }
      return Number.isFinite(snap?.diskFreeMb) ? snap.diskFreeMb / 1024 : undefined;
    },
    persistOutcome: (outcome) => {
      const job = slots.get(outcome.businessKey)?.job;
      if (job) recordOutcome(job, outcome);
    },
    makeJob: (state) => {
      const job = slots.get(state.businessKey)?.job;
      return job ? {run: () => runGated(job), checkOriginal: () => originalForController(job)} : null;
    },
  });
  const controller = wired.controller;
  const masterKey = resolveQueueKey(config);
  const replayBuffer = injections.replayBuffer ?? await modules.createTrustedPendingReplayBuffer({
    key: masterKey,
    filePath: config.queue.pendingFile,
    now,
    ownerId: `h49-collect-host-${process.pid}`,
  });
  const sealedReceipts = injections.sealedReceipts ?? modules.createSealedFileLedger(path.join(config.stateDir, "sealed.jsonl"));
  const rawInvoke = injections.invoke ?? makeInvokeBridge(config);
  const scannedInvoke = async (cmd, args) => {
    const value = await rawInvoke(cmd, args);
    const marker = simulationMarker(value);
    if (marker) throw new Error(`invoke_simulation_marker:${marker}`);
    return value;
  };
  const invoke = modules.makeH49ReadOnlyInvoke(scannedInvoke);
  const knowledgeHost = await makeKnowledgeHost(config, modules, masterKey, now, injections);
  const identityGrant = injections.identityGrant !== undefined
    ? injections.identityGrant
    : readJsonFileSync(config.identity.grantFile);
  const collectorExecutor = injections.collectorExecutor ?? makeSubprocessCollector(config);
  const collectorAvailable = () => {
    if (injections.collectorExecutor) return {ok: true};
    try {
      assertReadonlyCollectorConfig(config.collector);
      return {ok: true};
    } catch (error) {
      return {ok: false, reason: errorText(error)};
    }
  };

  async function submitViaStep(job) {
    const start = now();
    const maxWaitMs = Math.min(configuredMaxWaitMs, 300_000);
    const pollMs = Number(ctrlCfg.stepPollMs ?? 1_000);
    for (;;) {
      const outcome = await controller.step(job);
      if (outcome.status !== "awaiting_stable") return outcome;
      if (now() - start >= maxWaitMs) {
        return {
          businessKey: job.businessKey,
          status: "resource_wait_timeout",
          waitedMs: now() - start,
          notExecuted: true,
          output: JSON.stringify({status: "blocked", reason: "awaiting_stable_timeout", probes: outcome.probes}),
        };
      }
      await sleep(Math.max(1, pollMs));
    }
  }

  function remember(key, detail) {
    lastDetail.set(key, detail);
    return detail;
  }

  async function runCollector(job) {
    const key = collectBusinessKey(job);
    const safeOrder = job.orderId.replace(/[^a-zA-Z0-9_.-]/g, "_");
    const stamp = `${Date.now().toString(36)}-${process.pid}`;
    const executionJob = {
      ...job,
      jobFile: path.join(artifactDir, `${safeOrder}-${stamp}.job.json`),
      resultFile: path.join(artifactDir, `${safeOrder}-${stamp}.result.json`),
      readonly: true,
    };
    const raw = await collectorExecutor(executionJob, {readonly: true, artifactDir});
    if (!isRecord(raw)) return remember(key, {rc: 3, error: "collector_executor_return_invalid"});
    const rc = Number.isFinite(raw.rc) ? raw.rc : 3;
    const hasReceipt = raw.receipt !== undefined && raw.notExecuted !== true;
    let artifactFile = fileExists(executionJob.resultFile) ? executionJob.resultFile : undefined;
    if (hasReceipt && !artifactFile) {
      try {
        await writeFileAtomic(executionJob.resultFile, `${JSON.stringify(raw.receipt, null, 2)}\n`);
        artifactFile = executionJob.resultFile;
      } catch (error) {
        return remember(key, {rc: 3, error: `collector_result_persist_failed:${errorText(error)}`});
      }
    }
    // 退出 2 且有回执才逐渠道核验；其余非零=结果未知，只留工件待下次只读核，不当场采信。
    if (rc !== 0 && !(rc === PARTIAL_EXIT_CODE && hasReceipt)) {
      return remember(key, {rc, error: cleanText(raw.error) || `collector_rc_${rc}`, notExecuted: raw.notExecuted === true, artifactFile});
    }
    if (!hasReceipt) return remember(key, {rc: 3, error: "collector_result_missing", artifactFile});
    const validation = validateWindowsCollectReceipt(raw.receipt, executionJob, vopts);
    if (!validation.ok) {
      const error = rc === 0 ? `collector_result_invalid:${validation.problems.join(",")}` : `collector_rc_${rc}:${validation.problems.join(",")}`;
      return remember(key, {rc: rc === 0 ? 3 : rc, error, problems: validation.problems, artifactFile});
    }
    validation.artifactFile = artifactFile;
    // F07：退出码 0 不等于完成。午班回执可以是有效班内证据，但不是全天日报事实；
    // 先落待核账本与工件，恢复路径核实后只允许补采/续跑，不得进入 ingestBusinessFactChecked。
    if (validation.receipt.completion === "midday-partial") {
      return remember(key, {
        rc: PARTIAL_EXIT_CODE,
        error: "midday_partial_pending_final",
        validation,
        artifactFile,
        transport: raw.transport || "resultFile",
        collectorRc: rc,
        partialExit: rc === PARTIAL_EXIT_CODE ? rc : undefined,
        middayPartial: true,
      });
    }
    return remember(key, {rc: 0, validation, artifactFile, transport: raw.transport || "resultFile", partialExit: rc === PARTIAL_EXIT_CODE ? rc : undefined});
  }

  // 调度器 rc0 后复核：读不清一律按缺席交控制器（转 source_missing 待核），不让 unknown 记 done。
  async function originalForController(job) {
    try {
      const locator = locatorOfJob(job);
      const snapshot = await knowledgeHost.readBusinessFactOriginal(locator);
      const probe = originalProbeFromSnapshot(snapshot, locator);
      if (probe.state === "present" && !probe.mismatch?.length) return {state: "present", businessDay: snapshot.businessDay, windowKind: "daily"};
    } catch {}
    return {state: "missing"};
  }

  function knowledgeEnricher(job, receiptRef, realKnowledge) {
    const metricKeys = modules.BUSINESS_FORMAL_METRICS ?? FORMAL_METRICS_FALLBACK;
    return {
      async ingestBusinessFactChecked(input, opts) {
        const receipt = receiptRef.current;
        if (!receipt) return {status: "rejected", reason: "collector_receipt_missing"};
        const mismatches = [];
        if (!compareMetrics(input?.metrics, receipt.metrics, metricKeys)) mismatches.push("metrics");
        const loc = input?.locator ?? {};
        if (loc.store !== job.store) mismatches.push("locator.store");
        if (loc.platform !== job.platform) mismatches.push("locator.platform");
        if (loc.accountAlias !== receipt.accountAlias) mismatches.push("locator.accountAlias");
        if (loc.businessDay !== receipt.businessDay) mismatches.push("locator.businessDay");
        if (loc.metricVersion !== receipt.metricVersion) mismatches.push("locator.metricVersion");
        if (mismatches.length) return {status: "rejected", reason: `collector_fact_mismatch:${mismatches.join(",")}`};
        const enriched = {
          ...input,
          locator: {
            store: job.store,
            platform: job.platform,
            accountAlias: receipt.accountAlias,
            businessDay: receipt.businessDay,
            reportType: receipt.reportType,
            metricVersion: receipt.metricVersion,
          },
          metrics: deepClone(receipt.metrics),
          evidence: deepClone(receipt.evidence),
        };
        return realKnowledge.ingestBusinessFactChecked(enriched, opts);
      },
    };
  }

  async function collectOne(job, {gated = false} = {}) {
    const key = collectBusinessKey(job);
    const locator = locatorOfJob(job);
    const base = {orderId: job.orderId, store: job.store, platform: job.platform, businessDay: job.businessDay};
    const inspected = await inspectJob(knowledgeHost, ledger, job, vopts);
    if (inspected.verdict === "present") {
      if (ledger.delete(key)) saveLedger();
      return {...base, status: "already_present", readback: inspected.snapshot};
    }
    if (inspected.verdict === "hold_unknown") return {...base, status: "blocked", reason: inspected.reason, readback: inspected.snapshot};
    const fromArtifact = inspected.verdict === "recoverable_from_artifact";
    if (inspected.verdict === "verified_not_produced" || inspected.verdict === "verified_incomplete") {
      // E 语义：证实未产出才清账重采。F07 午班 partial 不是未产出也不是完成：
      // 保留待核账本与工件证据，只解除控制器回查闸，让最终日报仍可经稳定门补采。
      if (inspected.verdict === "verified_not_produced") {
        ledger.delete(key);
        saveLedger();
      }
      controller.markRechecked(key);
    }
    if (!fromArtifact) {
      const available = collectorAvailable();
      if (!available.ok) return {...base, status: "blocked", reason: `collector_not_wired:${available.reason}`};
    }
    const identityResolution = modules.resolveAuthorizedActorIdentity(identityGrant, now());
    if (!identityResolution.ok) return {...base, status: "blocked", reason: `identity_not_authorized:${identityResolution.reason}`};

    const order = {
      orderId: job.orderId,
      storeId: job.store,
      platform: job.platform,
      capability: "collection",
      kind: "collect",
      payload: {
        metrics: {},
        accountAlias: job.accountAlias,
        businessDay: job.businessDay,
        metricVersion: job.metricVersion,
        businessFingerprint: job.businessFingerprint,
      },
    };
    const receiptRef = {current: undefined};
    const runState = {started: false, collectorStarted: false, detail: undefined, lastOutcome: undefined};
    const previewRunner = async (op) => {
      if (op !== "collect") return {rc: 2, evidence: {status: "failed", ok: false, reason: `unexpected_op:${op}`}, notExecuted: true};
      if (runState.started) return {rc: 2, evidence: {status: "failed", ok: false, reason: "collector_duplicate_invocation"}};
      runState.started = true;
      runState.collectorStarted = !fromArtifact;
      const executed = fromArtifact
        ? {rc: 0, validation: {receipt: inspected.receipt, artifactFile: inspected.artifactFile}, artifactFile: inspected.artifactFile, transport: "artifact-recheck"}
        : await runCollector(job);
      runState.detail = executed;
      if (executed.rc !== 0) {
        return {
          rc: executed.rc,
          evidence: {status: "failed", ok: false, reason: executed.error ?? "collector_failed"},
          notExecuted: executed.notExecuted === true,
        };
      }
      const receipt = executed.validation.receipt;
      receiptRef.current = receipt;
      order.payload.metrics = deepClone(receipt.metrics);
      order.payload.accountAlias = receipt.accountAlias;
      order.payload.businessDay = receipt.businessDay;
      order.payload.metricVersion = receipt.metricVersion;
      return {
        rc: 0,
        evidence: {
          status: "ok",
          ok: true,
          collector: fromArtifact ? "artifact-recheck" : "windows-authorized",
          evidenceRef: receipt.evidenceRef,
          evidenceId: receipt.evidence.evidenceId,
          businessDay: receipt.businessDay,
          sourceResult: "readback-validated",
        },
      };
    };
    const checkOriginal = async () => {
      const receipt = receiptRef.current;
      if (!receipt) return {state: "missing"};
      const verified = await verifyReceiptArtifact(runState.detail?.validation, job, vopts);
      return verified ? {state: "present", businessDay: receipt.businessDay, windowKind: receipt.evidence.windowKind} : {state: "missing"};
    };
    const direct = gated || fromArtifact;
    const controllerFacade = {
      submit: async (collectJob) => {
        if (direct) {
          // gated=已在外层 step 稳定门与锁内；fromArtifact=只回放已核工件、不启动采集器。均不得再进控制器管道（会自锁）。
          const r = await collectJob.run();
          const outcome = r.rc === 0
            ? {businessKey: collectJob.businessKey, status: "collected", rc: 0, output: r.output}
            : {businessKey: collectJob.businessKey, status: r.notExecuted ? "resource_failed" : "needs_recheck", rc: r.rc, output: r.output};
          runState.lastOutcome = outcome;
          return sanitizeOutcomeForOrchestrator(outcome);
        }
        const rawOutcome = await submitViaStep({...collectJob, businessDay: job.businessDay, checkOriginal});
        runState.lastOutcome = rawOutcome;
        recordOutcome(job, rawOutcome);
        return sanitizeOutcomeForOrchestrator(rawOutcome);
      },
    };
    let orchestration;
    try {
      orchestration = await modules.runH49WorkOrder(order, {
        invoke,
        previewRunner,
        replayBuffer,
        sealedReceipts,
        knowledge: knowledgeEnricher(job, receiptRef, knowledgeHost),
        collectController: controllerFacade,
        authorizedIdentity: async () => identityGrant,
        now,
      });
    } catch (error) {
      return {...base, status: "blocked", reason: `host_error:${errorText(error)}`, collectorStarted: runState.collectorStarted};
    }
    const collectedNow = runState.lastOutcome?.status === "collected";
    if (orchestration.status !== "queued_for_replay") {
      const failedStage = Object.entries(orchestration.stages ?? {}).find(([, stage]) => stage?.status === "blocked");
      if (collectedNow && !gated) markUnconfirmed(job, `post_collect:${failedStage?.[0] ?? "orchestration"}`, runState.detail?.artifactFile);
      const detailReason = runState.detail?.error;
      const rawStatus = runState.lastOutcome?.status;
      return {
        ...base,
        status: "blocked",
        reason: detailReason && /collector_result_invalid/.test(detailReason)
          ? detailReason
          : `${failedStage?.[0] ?? "orchestration"}:${failedStage?.[1]?.reason ?? "blocked"}${rawStatus ? `|collect:${rawStatus}` : ""}`,
        notExecuted: runState.lastOutcome?.notExecuted === true || runState.detail?.notExecuted === true || undefined,
        collectorStarted: runState.collectorStarted,
        orchestration: {stages: orchestration.stages, invokeLog: orchestration.invokeLog},
      };
    }
    let readback;
    try {
      readback = await knowledgeHost.readBusinessFactOriginal(locator);
    } catch (error) {
      if (!gated) markUnconfirmed(job, "final_readback_error", runState.detail?.artifactFile);
      return {...base, status: "blocked", reason: `final_readback_error:${errorText(error)}`, collectorStarted: runState.collectorStarted};
    }
    if (!(readback?.found === true && readback.consistency === "stable")) {
      if (!gated) markUnconfirmed(job, "final_readback_unconfirmed", runState.detail?.artifactFile);
      return {...base, status: "blocked", reason: `final_readback_unconfirmed:${readback?.consistency ?? "missing"}`, readback, collectorStarted: runState.collectorStarted};
    }
    if (!gated) markConfirmed(job);
    else if (ledger.delete(key)) saveLedger();
    return {
      ...base,
      status: "confirmed",
      evidenceRef: receiptRef.current?.evidenceRef,
      evidenceId: receiptRef.current?.evidence?.evidenceId,
      artifactFile: runState.detail?.artifactFile,
      ...(runState.detail?.partialExit !== undefined ? {recoveredFromExit: runState.detail.partialExit} : {}),
      ...(fromArtifact ? {recoveredFrom: "artifact-recheck"} : {}),
      collectorStarted: runState.collectorStarted,
      readback,
      orchestration: {stages: orchestration.stages, invokeLog: orchestration.invokeLog},
    };
  }

  // 调度器执行体：外层 step 已过稳定门并持锁，这里只跑一次编排；未启动采集器才标 notExecuted。
  async function runGated(job) {
    const r = await collectOne(job, {gated: true});
    const output = JSON.stringify({status: r.status, reason: r.reason});
    if (r.status === "confirmed" || r.status === "already_present") return {rc: 0, output};
    return {rc: 3, output, notExecuted: r.collectorStarted !== true};
  }

  const slotStates = () => [...slots.values()].map((s) => ({
    businessKey: s.businessKey, storeId: s.storeId, channel: s.channel, module: s.module,
    businessDay: s.businessDay, lastStatus: s.lastStatus, notExecuted: s.notExecuted,
  }));

  // H51E1 宿主侧解除通路：未知投影先只读核，再决定去向——不调采集器核验原件。
  //   present                 → 在证采信：记 done + slot 转 collected，清待核账本，不入调度。
  //   recoverable_from_artifact → 走 collectOne 工件回放（不启动采集器），结果如实入账。
  //   verified_not_produced/not_pending → 证实未产出：清账本、解除播种、重投影 HELD+notExecuted 入调度单路续跑。
  //   hold_unknown            → 查不清不盲重：原样留给调度器准入播种，step 硬停待核零运行。
  async function prepareRecovery() {
    const UNKNOWN_STATUSES = new Set(["needs_recheck", "NEEDS_RECHECK", "source_missing"]);
    const resolutions = [];
    for (const slot of [...slots.values()]) {
      if (!UNKNOWN_STATUSES.has(slot.lastStatus)) continue;
      const job = slot.job;
      const key = slot.businessKey;
      if (!job) {
        resolutions.push({businessKey: key, verdict: "hold_unknown", action: "slot_job_missing"});
        continue;
      }
      const inspected = await inspectJob(knowledgeHost, ledger, job, vopts);
      if (inspected.verdict === "present") {
        markConfirmed(job);
        resolutions.push({businessKey: key, verdict: "present", action: "adopted"});
        continue;
      }
      if (inspected.verdict === "recoverable_from_artifact") {
        const r = await collectOne(job);
        resolutions.push({businessKey: key, verdict: "recoverable_from_artifact", action: r.status === "confirmed" ? "artifact_recovered" : `blocked:${r.reason ?? "unknown"}`});
        continue;
      }
      if (inspected.verdict === "verified_not_produced" || inspected.verdict === "verified_incomplete" || inspected.verdict === "not_pending") {
        const incomplete = inspected.verdict === "verified_incomplete";
        if (!incomplete) {
          ledger.delete(key);
          saveLedger();
        }
        controller.markRechecked(key);
        slots.set(key, {...slot, lastStatus: "BROWSER_MEMORY_HELD", notExecuted: true, at: now()});
        saveSlots();
        resolutions.push({businessKey: key, verdict: inspected.verdict, action: incomplete ? "reprojected_held_partial_evidence_kept" : "reprojected_held"});
        continue;
      }
      resolutions.push({businessKey: key, verdict: inspected.verdict, action: "held_unknown", reason: inspected.reason});
    }
    return resolutions;
  }

  return {collectOne, controller, scheduler: wired.scheduler, slotStates, prepareRecovery, knowledgeHost, replayBuffer, sealedReceipts};
}

export async function runH49CollectPlan(config, plan, injections = {}) {
  const now = injections.now ?? Date.now;
  const modules = injections.modules ?? await loadHostModules();
  const jobs = normalizePlan(plan, config, modules);
  let host;
  try {
    host = await createH49CollectHost(config, {...injections, modules});
  } catch (error) {
    return summarizeResults(jobs.map((job) => ({
      orderId: job.orderId,
      store: job.store,
      platform: job.platform,
      businessDay: job.businessDay,
      status: "blocked",
      reason: `config_invalid:${errorText(error)}`,
      notExecuted: true,
    })), now);
  }
  const results = [];
  for (const job of jobs) {
    results.push(await host.collectOne(job));
  }
  return summarizeResults(results, now);
}

// 只读核验：逐渠道读原件+待核账本+旧工件，给出 present/recoverable_from_artifact/verified_not_produced/hold_unknown/not_pending。
export async function recheckH49CollectPlan(config, plan, injections = {}) {
  const now = injections.now ?? Date.now;
  const modules = injections.modules ?? await loadHostModules();
  const jobs = normalizePlan(plan, config, modules);
  const ledger = loadKeyedState(path.join(config.stateDir, "recheck.json"), RECHECK_SCHEMA);
  const knowledgeHost = injections.knowledgeHost ?? await makeKnowledgeHost(config, modules, resolveQueueKey(config), now, injections);
  const vopts = receiptValidationOptions(modules, now);
  const results = [];
  for (const job of jobs) {
    const r = await inspectJob(knowledgeHost, ledger, job, vopts);
    results.push({
      orderId: job.orderId, businessKey: collectBusinessKey(job), store: job.store, platform: job.platform, businessDay: job.businessDay,
      verdict: r.verdict, ...(r.reason ? {reason: r.reason} : {}), ...(r.artifactFile ? {artifactFile: r.artifactFile} : {}),
      ledgerEntry: ledger.has(collectBusinessKey(job)),
    });
  }
  return {
    ok: !results.some((r) => r.verdict === "hold_unknown"),
    command: "recheck",
    readOnly: true,
    executesCollector: false,
    checkedAt: now(),
    results,
  };
}

// E 1802E 调度器恢复入口：slot 投影经 scheduler.ingest 资格门，逐 tick step；控制器阈值与稳定门原样生效。
// C05 恢复入口合并重复唤醒：在途 recover 未完结时返回同一轮结果，不双驱动采集管道。
const recoverInflight = new Map();
const dirChains = new Map();
const recoverAls = new AsyncLocalStorage();

function normalizeStateDir(config) {
  const raw = typeof config?.stateDir === "string" ? config.stateDir.trim() : "";
  if (!raw) return "";
  return path.resolve(raw);
}

function executionIdentity(config, injections) {
  const raw = injections?.identityGrant ?? injections?.identity ?? config?.identity ?? config?.identitySubjectId ?? "";
  if (raw && typeof raw === "object") {
    return String(raw.subjectId ?? raw.grantFile ?? raw.id ?? "");
  }
  return raw == null ? "" : String(raw);
}

function contextKey(config, injections) {
  return `${normalizeStateDir(config)}\0${executionIdentity(config, injections)}`;
}

function withDirLock(dirKey, fn) {
  if (!dirKey) return Promise.resolve().then(fn);
  const prev = dirChains.get(dirKey) ?? Promise.resolve();
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const next = prev.then(() => held, () => held);
  dirChains.set(dirKey, next);
  return prev.then(fn, fn).finally(() => {
    release();
    if (dirChains.get(dirKey) === next) dirChains.delete(dirKey);
  });
}

export async function recoverH49CollectSlots(config, injections = {}) {
  const key = contextKey(config, injections);
  const dirKey = normalizeStateDir(config);
  const store = recoverAls.getStore();
  if (store?.key === key || (dirKey && store?.dirKey === dirKey)) {
    return {ok: false, status: "reentered", coalesced: true, reason: "recover-reentered"};
  }
  const existing = recoverInflight.get(key);
  if (existing) {
    const prior = await existing;
    return prior && typeof prior === "object" ? {...prior, coalesced: true} : prior;
  }
  let settle;
  const pending = new Promise((resolve, reject) => {
    settle = {resolve, reject};
  });
  recoverInflight.set(key, pending);
  recoverAls.run({key, dirKey}, () => withDirLock(dirKey, () => recoverH49CollectSlotsOnce(config, injections)))
    .then(settle.resolve, settle.reject)
    .finally(() => {
      if (recoverInflight.get(key) === pending) recoverInflight.delete(key);
    });
  return pending;
}

async function recoverH49CollectSlotsOnce(config, injections = {}) {
  const sleep = injections.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const modules = injections.modules ?? await loadHostModules();
  let host;
  try {
    host = await createH49CollectHost(config, {...injections, modules});
  } catch (error) {
    return {ok: false, command: "recover", status: "blocked", reason: `config_invalid:${errorText(error)}`, ticks: 0, denied: [], terminal: [], evicted: [], pending: [], recheck: []};
  }
  const ctrlCfg = isRecord(config.controller) ? config.controller : {};
  const maxTicks = Math.max(1, Number(ctrlCfg.recoverMaxTicks ?? 600));
  const pollMs = Math.max(1, Number(ctrlCfg.stepPollMs ?? 1_000));
  // H51E1：未知投影先只读核——present/artifact 场外解决，证实未产出转 HELD 入调度，查不清原样硬停。
  const recheck = await host.prepareRecovery();
  const denied = host.scheduler.ingest(host.slotStates());
  const terminal = [];
  const evicted = [];
  let ticks = 0;
  let pending = [];
  while (host.scheduler.pendingCount() > 0 && ticks < maxTicks) {
    const report = await host.scheduler.tick();
    ticks++;
    terminal.push(...report.terminal);
    evicted.push(...(report.evicted ?? []));
    pending = report.pendingKeys;
    if (host.scheduler.pendingCount() > 0) await sleep(pollMs);
  }
  const failed = terminal.filter((o) => o.status !== "collected" && o.status !== "recovered_original");
  return {
    ok: pending.length === 0 && failed.length === 0 && !recheck.some((r) => r.action === "held_unknown" || String(r.action).startsWith("blocked:")),
    command: "recover",
    status: pending.length ? "pending" : failed.length || recheck.some((r) => r.action === "held_unknown" || String(r.action).startsWith("blocked:")) ? "partial" : "ok",
    ticks,
    recheck,
    denied,
    terminal,
    evicted,
    pending,
  };
}

const DEFAULT_COLLECT_TASK = "H49CollectHost";
const BACKGROUND_BASIS = "蜂巢后台(prism-hive-daemon)只消费 decision/dispatch/delivery/review/reproposal 指令并回传，不含采集执行；进程存活或心跳新鲜都不构成采集承接证据";
const TASK_RESULT_CLASS = new Map([
  [0, "clean_exit"],
  [267009, "running"],
  [267011, "never_run"],
  [267014, "terminated"],
  [2147750687, "instance_already_running"],
  [3221225786, "controlled_exit"],
  [PARTIAL_EXIT_CODE, "blocked_or_partial"],
]);

// 计划任务 LastTaskResult 分类：有符号/无符号 NTSTATUS 归一；退出 2=阻断或部分成功（待只读核），不是崩溃。
export function classifyTaskExit(code) {
  if (code === null || code === undefined) return "never_run";
  if (!Number.isInteger(code)) return "invalid";
  const unsigned = code >>> 0;
  return TASK_RESULT_CLASS.get(unsigned) ?? (unsigned >= 0xC0000000 ? "crash" : "failed");
}

function taskNextStart(task) {
  if (!task) return "unknown";
  if (/^disabled$/i.test(cleanText(task.state))) return "disabled";
  if (!Array.isArray(task.triggers)) return "unknown";
  if (!task.triggers.length) return "manual_only";
  const names = task.triggers.map((x) => String(x));
  if (names.some((x) => /logon/i.test(x))) return "next_logon";
  if (names.some((x) => /boot/i.test(x))) return "next_boot";
  if (names.some((x) => /time|daily|weekly|monthly/i.test(x))) return "schedule";
  if (names.some((x) => /event/i.test(x))) return "event";
  return "unknown";
}

function taskSummary(task) {
  if (!task) return {taskName: null, taskState: null, lastExitCode: null, lastExitHex: null, exitClass: "unknown", nextStart: "unknown"};
  const code = Number.isInteger(task.lastExitCode) ? task.lastExitCode : null;
  return {
    taskName: cleanText(task.name) || null,
    taskState: cleanText(task.state) || null,
    lastExitCode: code,
    lastExitHex: code === null ? null : `0x${(code >>> 0).toString(16).toUpperCase().padStart(8, "0")}`,
    exitClass: classifyTaskExit(code),
    nextStart: taskNextStart(task),
  };
}

function assessLease(opsStatus, config, atMs) {
  if (!isRecord(opsStatus)) return {checked: false, invalid: []};
  const leases = Array.isArray(opsStatus.takeovers) ? opsStatus.takeovers.filter((t) => isRecord(t) && t.capability === "collection") : [];
  if (!leases.length) return {checked: true, records: 0, invalid: []};
  const routes = Array.isArray(config.routes) && config.routes.length
    ? config.routes.map((r) => ({store: cleanText(r.store ?? r.storeId), platform: cleanText(r.platform ?? r.channel)}))
    : leases.map((t) => ({store: cleanText(t.storeId), platform: cleanText(t.platform)}));
  const invalid = [];
  let earliestExpiryMs;
  for (const route of routes) {
    const lease = leases.find((t) => t.storeId === route.store && (!t.platform || t.platform === route.platform));
    const reason = !lease ? "missing"
      : lease.status !== "active" ? `status:${lease.status}`
      : !(lease.generation > 0) || !cleanText(lease.executor) ? "evidence_incomplete"
      : lease.submissionUnknown === true ? "submission_unknown"
      : typeof lease.leaseUntilMs === "number" && lease.leaseUntilMs <= atMs ? "expired" : "";
    if (reason) invalid.push({...route, reason});
    else if (typeof lease.leaseUntilMs === "number") earliestExpiryMs = Math.min(earliestExpiryMs ?? Infinity, lease.leaseUntilMs);
  }
  return {checked: true, records: leases.length, invalid, earliestExpiryMs};
}

// 部署健康离线判定：消费 N(37736e8) 的 prism-windows-deploy-status 只读快照，补“采集能否脱离桌面独立承接”。
// 只做纯函数判断：不读写目标机、不重启、不触发计划任务。
export function assessH49CollectHealth(record, options = {}) {
  const config = isRecord(options.config) ? options.config : {};
  const configRef = options.configPath || "<config.json>";
  const base = {command: "health", readOnly: true, offlineOnly: true, mutatesDevice: false};
  const problems = [];
  if (!isRecord(record) || record.schemaVersion !== 1 || record.kind !== "prism-windows-deploy-status") problems.push("schema");
  const capturedAtMs = Date.parse(isRecord(record) ? record.capturedAt ?? "" : "");
  if (!Number.isFinite(capturedAtMs)) problems.push("capturedAt");
  if (!Array.isArray(record?.tasks)) problems.push("tasks");
  if (!Array.isArray(record?.processes)) problems.push("processes");
  const probeCmd = "目标机只读复采：powershell -NoProfile -File deploy-status-probe.ps1 -DesktopTask <桌面任务名> -CollectTask <采集任务名> -DesktopProcess <进程名>（不重启、不手动触发计划任务）";
  if (problems.length) {
    const blockers = [problem("deploy_status_invalid", `部署状态快照不可采信：${problems.join(",")}`)];
    return {...base, ok: false, collectionPath: "blocked", independentTakeover: {possible: false, blockers}, blockers, warnings: [], nextReadOnlyChecks: [probeCmd]};
  }
  const tasks = record.tasks.filter(isRecord);
  const processes = record.processes.filter(isRecord);
  const byRole = (list, role) => list.filter((x) => x.role === role);
  const desktopTask = byRole(tasks, "desktop")[0];
  const desktopProcessRunning = byRole(processes, "desktop").some((p) => p.running === true);
  const desktop = {
    available: desktopProcessRunning && cleanText(desktopTask?.state) === "Running",
    ...taskSummary(desktopTask),
    processRunning: desktopProcessRunning,
    heartbeatCounted: false,
    basis: "process+task",
  };
  const background = {
    processRunning: byRole(processes, "background").some((p) => p.running === true),
    taskState: cleanText(byRole(tasks, "background")[0]?.state) || null,
    collectCapable: false,
    basis: BACKGROUND_BASIS,
  };
  const collectTaskName = cleanText(config.health?.collectTaskName) || DEFAULT_COLLECT_TASK;
  const collectTaskRaw = tasks.find((t) => cleanText(t.name).toLowerCase() === collectTaskName.toLowerCase());
  const collectTask = {name: collectTaskName, found: !!collectTaskRaw, ...taskSummary(collectTaskRaw)};
  const backing = cleanText(config.invoke?.backing);
  const bridge = {backing: backing || null, requiresDesktop: backing === "desktop-ipc" ? true : backing === "snapshot-export" ? false : null};
  const pending = Array.isArray(options.recheckPending) ? options.recheckPending : [];
  const lease = assessLease(options.opsStatus, config, capturedAtMs);
  const blockers = [];
  const warnings = [];
  if (!collectTaskRaw) blockers.push(problem("collect_task_missing", `未见采集宿主计划任务 ${collectTaskName}；后台没有可独立运行的采集入口`));
  else if (/^(disabled|missing)$/i.test(cleanText(collectTaskRaw.state))) blockers.push(problem("collect_task_disabled", `采集宿主任务状态 ${collectTaskRaw.state}`));
  else if (collectTask.exitClass === "crash") blockers.push(problem("collect_task_crashed", `采集宿主任务上次结果 ${collectTask.lastExitHex} 属崩溃类`));
  if (options.recheckError) blockers.push(problem("recheck_ledger_unreadable", `待核账本不可读：${options.recheckError}`));
  if (pending.length) blockers.push(problem("unknown_receipts_pending_readonly_recheck", `${pending.length} 个渠道回执未知，须先只读核再决定是否重采`, {keys: pending}));
  else if (["blocked_or_partial", "controlled_exit", "terminated", "failed"].includes(collectTask.exitClass)) {
    warnings.push(problem("collect_last_exit_not_clean", `采集任务上次结果 ${collectTask.lastExitCode}（${collectTask.exitClass}）；待核账本为空，按阻断或部分成功处理，不判崩溃、不触发回滚`));
  }
  if (bridge.requiresDesktop === null) blockers.push(problem("invoke_bridge_backing_undeclared", "invoke.backing 未声明 desktop-ipc 或 snapshot-export，无法判断只读桥接是否依赖桌面进程"));
  if (!lease.checked) blockers.push(problem("takeover_lease_unverified", "未提供 prism_ops_report 只读快照，采集接管租约未核"));
  else if (!lease.records) blockers.push(problem("no_collection_takeover_record", "快照中没有 capability=collection 的接管记录"));
  else if (lease.invalid.length) blockers.push(problem("takeover_lease_invalid", "部分渠道接管租约无效或已过期", {routes: lease.invalid}));
  const independentBlockers = [...blockers];
  if (bridge.requiresDesktop === true) {
    independentBlockers.push(problem("invoke_bridge_requires_desktop", desktop.available
      ? "只读桥接经桌面进程应答；桌面退出后采集会在接管/授权核验段阻断"
      : "桌面进程不在，只读桥接(prism_ops_report/get_manager_state)无人应答，采集在接管核验段即阻断"));
  }
  if (!desktop.available && lease.earliestExpiryMs !== undefined) {
    warnings.push(problem("lease_not_renewed_without_desktop", "接管租约由桌面后端 takeover_tick 续期；桌面不在时承接最多维持到最早租约到期", {expiresAtMs: lease.earliestExpiryMs}));
  }
  if (isRecord(record.heartbeat) && record.heartbeat.role === "desktop" && !desktop.available) {
    warnings.push(problem("heartbeat_not_counted", "桌面心跳不作为桌面可用或采集承接证据"));
  }
  const possible = independentBlockers.length === 0;
  const collectionPath = blockers.length ? "blocked" : desktop.available ? "desktop-backed" : possible ? "independent" : "blocked";
  const nextReadOnlyChecks = [];
  if (pending.length || ["blocked_or_partial", "controlled_exit", "terminated", "failed", "crash"].includes(collectTask.exitClass)) {
    nextReadOnlyChecks.push(`node scripts/h49-collect-host.mjs recheck --config ${configRef} --plan <plan.json>`);
  }
  nextReadOnlyChecks.push(`node scripts/h49-collect-host.mjs diagnose --config ${configRef}`);
  if (!lease.checked) nextReadOnlyChecks.push("主线导出 prism_ops_report status 只读快照，以 --ops-status 复核接管租约");
  if (!desktop.available) nextReadOnlyChecks.push(probeCmd);
  return {
    ...base,
    ok: collectionPath !== "blocked",
    capturedAt: record.capturedAt,
    collectionPath,
    desktop,
    background,
    collectTask,
    bridge,
    lease,
    recheck: {pending: pending.length, keys: pending},
    independentTakeover: {possible, blockers: independentBlockers},
    blockers,
    warnings,
    nextReadOnlyChecks,
  };
}

async function validateConfigForDiagnose(config, plan) {
  const problems = [];
  const warnings = [];
  let modules;
  try {
    modules = await loadHostModules();
  } catch (error) {
    problems.push(problem("module_load_failed", String(error.message ?? error)));
    modules = undefined;
  }
  if (!isRecord(config) || config.schema !== H49_COLLECT_HOST_CONFIG_SCHEMA) problems.push(problem("config_schema_invalid", "schema 必须为 h49-collect-host-config-v1"));
  if (!isAbs(config.stateDir)) problems.push(problem("stateDir_invalid", "stateDir 必须是绝对路径"));
  try {
    resolveQueueKey(config);
  } catch (error) {
    problems.push(problem("key_source_invalid", String(error.message ?? error)));
  }
  if (!isAbs(config.queue?.pendingFile)) problems.push(problem("queue_pendingFile_invalid", "queue.pendingFile 必须是绝对路径"));
  if (!isAbs(config.knowledge?.pendingFile)) problems.push(problem("knowledge_pendingFile_invalid", "knowledge.pendingFile 必须是绝对路径"));
  if (config.queue?.pendingFile && config.queue.pendingFile === config.knowledge?.pendingFile) problems.push(problem("pendingFile_shared", "执行事件与经营事实待回传队列不得共用同一文件"));
  for (const key of ["profile", "baseToken", "hiveTableId", "seatMemoryTableId"]) {
    if (!cleanText(config.knowledge?.[key])) problems.push(problem(`knowledge_${key}_missing`, `knowledge.${key} 缺失`));
  }
  try {
    assertReadonlyCollectorConfig(config.collector);
  } catch (error) {
    problems.push(problem("collector_not_wired", String(error.message ?? error)));
  }
  const memory = config.memory ?? {};
  if (isAbs(memory.snapshotFile)) {
    if (!fileExists(memory.snapshotFile)) problems.push(problem("memory_snapshot_missing", "memory.snapshotFile 不存在"));
  } else if (isAbs(memory.command)) {
    if (!fileExists(memory.command)) problems.push(problem("memory_probe_missing", "memory.command 不存在"));
  } else {
    problems.push(problem("memory_probe_not_wired", "必须配置真实 memory.snapshotFile 或 memory.command"));
  }
  if (!isAbs(config.invoke?.command) || !fileExists(config.invoke.command)) problems.push(problem("invoke_bridge_not_wired", "invoke.command 必须是存在的绝对路径"));
  if (!["desktop-ipc", "snapshot-export"].includes(cleanText(config.invoke?.backing))) problems.push(problem("invoke_backing_undeclared", "invoke.backing 必须声明 desktop-ipc 或 snapshot-export，health 据此判断桌面退出后能否独立承接"));
  if (!isAbs(config.identity?.grantFile) || !fileExists(config.identity.grantFile)) {
    problems.push(problem("identity_grant_missing", "identity.grantFile 必须是存在的绝对路径"));
  } else if (modules) {
    try {
      const grant = readJsonFileSync(config.identity.grantFile);
      const resolution = modules.resolveAuthorizedActorIdentity(grant, Date.now());
      if (!resolution.ok) problems.push(problem("identity_not_authorized", resolution.reason));
    } catch (error) {
      problems.push(problem("identity_grant_unreadable", String(error.message ?? error)));
    }
  }
  const ctrl = config.controller ?? {};
  if (!isAbs(ctrl.lockFile)) problems.push(problem("controller_lockFile_invalid", "controller.lockFile 必须是绝对路径"));
  if (!isAbs(ctrl.doneFile)) problems.push(problem("controller_doneFile_invalid", "controller.doneFile 必须是绝对路径"));
  if (!Number.isInteger(ctrl.minRecoveryProbes) || ctrl.minRecoveryProbes < 2) problems.push(problem("controller_minRecoveryProbes_low", "生产宿主 minRecoveryProbes 必须 >=2"));
  if (!(typeof ctrl.minStableMs === "number" && ctrl.minStableMs > 0)) problems.push(problem("controller_minStableMs_invalid", "生产宿主 minStableMs 必须 >0"));
  if (!(typeof ctrl.stepPollMs === "number" && ctrl.stepPollMs > 0)) problems.push(problem("controller_stepPollMs_invalid", "stepPollMs 必须 >0"));
  if (!(typeof ctrl.maxWaitMs === "number" && ctrl.maxWaitMs > 0)) problems.push(problem("controller_maxWaitMs_invalid", "maxWaitMs 必须 >0"));
  else if (ctrl.maxWaitMs > 300_000) problems.push(problem("controller_maxWaitMs_exceeds_cap", "浏览器容量等待最多 300 秒，maxWaitMs 不得超出"));
  if (ctrl.waitTimeoutMs !== undefined && (!(typeof ctrl.waitTimeoutMs === "number" && ctrl.waitTimeoutMs > 0) || ctrl.waitTimeoutMs > 300_000)) {
    problems.push(problem("controller_waitTimeoutMs_exceeds_cap", "浏览器容量等待最多 300 秒，waitTimeoutMs 必须为正且不得超出"));
  }
  if (!(typeof ctrl.probeMaxAgeMs === "number" && ctrl.probeMaxAgeMs > 0)) problems.push(problem("controller_probeMaxAgeMs_invalid", "probeMaxAgeMs 必须 >0"));
  if (modules && !plan) {
    const missing = (modules.advisorRoutes ?? [])
      .map(([store, platform]) => `${store}|${platform}`)
      .filter((key) => !cleanText(config.accounts?.[key]));
    if (missing.length) warnings.push(problem("default_route_accountAliases_incomplete", "未覆盖全部默认渠道账号别名；可由 collect plan 逐路提供", {routes: missing}));
  }
  if (plan && modules) {
    try { normalizePlan(plan, config, modules); } catch (error) { problems.push(problem("plan_invalid", String(error.message ?? error))); }
  }
  return {problems, warnings, modules};
}

export async function diagnoseH49CollectHost(config, options = {}) {
  const {problems, warnings} = await validateConfigForDiagnose(config, options.plan);
  return {
    ok: problems.length === 0,
    command: "diagnose",
    checkedAt: new Date().toISOString(),
    problems,
    warnings,
    checks: {
      executor: problems.some((p) => p.code === "collector_not_wired") ? "blocked" : "wired",
      memoryProbe: problems.some((p) => p.code.startsWith("memory")) ? "blocked" : "wired",
      invokeBridge: problems.some((p) => p.code === "invoke_bridge_not_wired") ? "blocked" : "wired",
      identity: problems.some((p) => p.code.startsWith("identity")) ? "blocked" : "wired",
      stabilityGate: problems.some((p) => p.code.startsWith("controller_")) ? "blocked" : "production",
      readbackStore: problems.some((p) => p.code.startsWith("knowledge")) ? "blocked" : "wired",
    },
    rollback: rollbackH49CollectHost(options.installDir ?? config.stateDir ?? ""),
  };
}

const MEMORY_PROBE_PS1 = `$ErrorActionPreference = "Stop"
$os = Get-CimInstance Win32_OperatingSystem
$mem = Get-CimInstance Win32_PerfRawData_PerfOS_Memory
$headroom = [math]::Floor(([double]$mem.CommitLimit - [double]$mem.CommittedBytes) / 1MB)
$physicalMb = [math]::Floor([double]$os.FreePhysicalMemory / 1024)
try {
  $systemDrive = [string]$env:SystemDrive
  $disk = Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='" + $systemDrive + "'") -ErrorAction Stop
  $diskFreeMb = [math]::Floor([double]$disk.FreeSpace / 1MB)
} catch {
  $diskFreeMb = $null
}
$pageTotalMb = [math]::Floor([double]$os.SizeStoredInPagingFiles / 1024)
$pageFreeMb = [math]::Floor([double]$os.FreeSpaceInPagingFiles / 1024)
[pscustomobject]@{
  physicalAvailableMb = $physicalMb
  availableMb = $physicalMb
  commitHeadroomMb = $headroom
  pageFileTotalMb = $pageTotalMb
  pageFileFreeMb = $pageFreeMb
  pageFileUsedMb = [math]::Max(0, $pageTotalMb - $pageFreeMb)
  diskFreeMb = $diskFreeMb
  capturedAtMs = [int64][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
} | ConvertTo-Json -Compress
`;

// 只读部署状态采集：产出 N(37736e8) 的 prism-windows-deploy-status v1 记录，附触发器类型供 health 判断下次启动条件。
// 仅 Get-ScheduledTask/Get-ScheduledTaskInfo/Get-Process/Test-Path；不启动、不停止、不改计划任务，不写文件（输出到 stdout）。
const DEPLOY_STATUS_PROBE_PS1 = `param(
  [string]$DesktopTask = "",
  [string]$BackgroundTask = "",
  [string]$CollectTask = "H49CollectHost",
  [string]$DesktopProcess = "",
  [string]$BackgroundProcess = "",
  [string]$DataDir = "",
  [string]$InstallDir = ""
)
$ErrorActionPreference = "Stop"
function Get-TaskRecord([string]$Name, [string]$Role) {
  if (-not $Name) { return $null }
  $task = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $task) { return [pscustomobject]@{ name = $Name; role = $Role; state = "Missing"; lastExitCode = $null; triggers = @() } }
  $info = Get-ScheduledTaskInfo -TaskName $task.TaskName -TaskPath $task.TaskPath
  $lastRun = $null
  if ($info.LastRunTime -and $info.LastRunTime.Year -gt 2000) { $lastRun = $info.LastRunTime.ToUniversalTime().ToString("o") }
  [pscustomobject]@{
    name = $Name
    role = $Role
    state = [string]$task.State
    lastExitCode = [int64]$info.LastTaskResult
    lastRunAt = $lastRun
    triggers = @($task.Triggers | ForEach-Object { $_.CimClass.CimClassName })
  }
}
function Get-ProcessRecord([string]$Name, [string]$Role) {
  if (-not $Name) { return $null }
  $procs = @(Get-Process -Name $Name -ErrorAction SilentlyContinue)
  [pscustomobject]@{ name = $Name; role = $Role; running = ($procs.Count -gt 0); count = $procs.Count }
}
function Get-DirRecord([string]$PathValue) {
  if (-not $PathValue) { return $null }
  [pscustomobject]@{ path = $PathValue; exists = (Test-Path -LiteralPath $PathValue) }
}
$tasks = @((Get-TaskRecord $DesktopTask "desktop"), (Get-TaskRecord $BackgroundTask "background"), (Get-TaskRecord $CollectTask "other")) | Where-Object { $_ }
$processes = @((Get-ProcessRecord $DesktopProcess "desktop"), (Get-ProcessRecord $BackgroundProcess "background")) | Where-Object { $_ }
$record = [ordered]@{
  schemaVersion = 1
  kind = "prism-windows-deploy-status"
  capturedAt = [DateTimeOffset]::UtcNow.ToString("o")
  readOnly = $true
  host = [ordered]@{ os = "windows" }
  tasks = @($tasks)
  processes = @($processes)
}
$dataDirRecord = Get-DirRecord $DataDir
if ($dataDirRecord) { $record.dataDir = $dataDirRecord }
$installDirRecord = Get-DirRecord $InstallDir
if ($installDirRecord) { $record.installDir = $installDirRecord }
$record | ConvertTo-Json -Depth 6
`;

export async function installH49CollectHost(dir, options = {}) {
  if (!isAbs(dir)) return {ok: false, command: "install", problems: [problem("install_dir_invalid", "安装目录必须是绝对路径")]};
  const configFile = path.join(dir, "h49-collect-host.config.json");
  const probeFile = path.join(dir, "memory-probe.ps1");
  const deployProbeFile = path.join(dir, "deploy-status-probe.ps1");
  if (!options.force && [configFile, probeFile, deployProbeFile].some(fileExists)) {
    return {ok: false, command: "install", problems: [problem("already_exists", "安装文件已存在；确认后使用 --force 覆盖", {files: [configFile, probeFile, deployProbeFile]})]};
  }
  await fsp.mkdir(path.join(dir, "state", "artifacts"), {recursive: true});
  await fsp.mkdir(path.join(dir, "secrets"), {recursive: true});
  const powerShell = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  const config = {
    schema: H49_COLLECT_HOST_CONFIG_SCHEMA,
    stateDir: path.join(dir, "state"),
    keyFile: path.join(dir, "secrets", "h49-host.key"),
    queue: {pendingFile: path.join(dir, "state", "execution-queue.json")},
    knowledge: {
      pendingFile: path.join(dir, "state", "knowledge-queue.json"),
      profile: "",
      cliAs: "user",
      baseToken: "",
      hiveTableId: "",
      seatMemoryTableId: "",
      bin: "lark-cli",
    },
    collector: {
      command: "",
      args: ["--read-only", "--job", "{jobFile}"],
      readOnlyFlag: "--read-only",
      readonly: true,
      timeoutMs: 120000,
    },
    memory: {
      command: powerShell,
      args: ["-NoProfile", "-NonInteractive", "-File", probeFile],
      timeoutMs: 5000,
    },
    invoke: {command: "", args: ["{command}"], timeoutMs: 10000, backing: ""},
    identity: {grantFile: path.join(dir, "identity-grant.json")},
    health: {collectTaskName: DEFAULT_COLLECT_TASK},
    controller: {
      lockFile: path.join(dir, "state", "collect.lock"),
      doneFile: path.join(dir, "state", "done.json"),
      frozenRoutesFile: path.join(dir, "state", "frozen-routes.json"),
      minRecoveryProbes: 3,
      minStableMs: 5000,
      stepPollMs: 1000,
      waitTimeoutMs: 10000,
      maxWaitMs: 300000,
      probeMaxAgeMs: 5000,
      recoverMaxTicks: 600,
    },
    accounts: {},
  };
  const queueConfigFile = path.join(dir, "h49-exec-queue.production.config.json");
  const queueConfig = {
    pendingFile: config.queue.pendingFile,
    keyFile: config.keyFile,
    isolated: false,
    allowTestFixture: false,
    authorizeMode: "authorization-file",
    authorizationFile: path.join(dir, "state", "flush-authorization.json"),
    identityGrantFile: config.identity.grantFile,
    knowledge: {
      profile: "",
      baseToken: "",
      hiveTableId: "",
      seatMemoryTableId: "",
      bin: "lark-cli",
    },
  };
  await writeFileAtomic(probeFile, MEMORY_PROBE_PS1);
  await writeFileAtomic(deployProbeFile, DEPLOY_STATUS_PROBE_PS1);
  await writeFileAtomic(configFile, `${JSON.stringify(config, null, 2)}\n`);
  await writeFileAtomic(queueConfigFile, `${JSON.stringify(queueConfig, null, 2)}\n`);
  return {
    ok: true,
    command: "install",
    dir,
    files: [configFile, probeFile, deployProbeFile, queueConfigFile],
    nextSteps: [
      "把现有授权 Windows 采集器绝对路径填入 collector.command，并确认其契约接受 --read-only --job <file>",
      "把主线只读 invoke bridge 绝对路径填入 invoke.command；bridge 只响应 prism_ops_report/get_manager_state；invoke.backing 如实填 desktop-ipc（经桌面进程应答）或 snapshot-export（读桌面外导出快照）",
      "填写 knowledge.profile/baseToken/hiveTableId/seatMemoryTableId；凭据只放 lark-cli profile，不写入本配置",
      "在 secrets/h49-host.key 放入本机加密队列密钥，并把 identity.grantFile 换成主线授权服务产出的 grant",
      "由主线授权服务按 execution-event 业务键生成 state/flush-authorization.json；生产 flush 只认精确业务键且核对事件内 grantId",
      "先运行 diagnose；全部 wired 后再用 collect --config <config> --plan <plan> 执行；HELD 缺项用 recover --config <config> 逐 tick 恢复",
      "目标机只读运行 deploy-status-probe.ps1 产出 deploy-status.json，再离线 health --deploy-status <json> --config <config> --ops-status <ops.json> 判定能否独立承接",
      "采集退出 2 或回执未知时先 recheck --config <config> --plan <plan> 只读核，不直接重采",
    ],
    rollback: rollbackH49CollectHost(dir),
  };
}

export function rollbackH49CollectHost(dir) {
  return {
    ok: true,
    command: "rollback",
    dir,
    mutatesFiles: false,
    steps: [
      {order: 1, action: "disable_scheduler", detail: "先停用/禁用任务计划或主线守护中的 h49-collect-host tick，阻止新采集启动"},
      {order: 2, action: "wait_active_lock", detail: "检查 state/collect.lock；如有持锁进程，等待只读采集退出，不把未知状态强杀当成功"},
      {order: 3, action: "preserve_pending", detail: "保留 execution-queue.json 与 knowledge-queue.json 待回传；由主线授权回放或人工核销，不得直接删除"},
      {order: 4, action: "disable_config", detail: "将 h49-collect-host.config.json 改名为 .disabled；宿主缺配置会 fail-closed"},
      {order: 5, action: "remove_after_drain", detail: "确认待回传清零、原件读回稳定且无锁后，才可备份并移除安装目录"},
    ],
  };
}

function parseCli(argv) {
  const [command, ...rest] = argv;
  const opts = {command};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--force") opts.force = true;
    else if (arg.startsWith("--")) {
      const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      opts[key] = rest[++i];
    }
  }
  return opts;
}

async function cliMain(argv) {
  const opts = parseCli(argv);
  try {
    if (opts.command === "install") {
      const out = await installH49CollectHost(opts.dir ? path.resolve(opts.dir) : "", {force: opts.force === true});
      process.stdout.write(`${JSON.stringify(out)}\n`);
      return out.ok ? 0 : 2;
    }
    if (opts.command === "rollback") {
      const out = rollbackH49CollectHost(opts.dir ? path.resolve(opts.dir) : "");
      process.stdout.write(`${JSON.stringify(out)}\n`);
      return 0;
    }
    if (opts.command === "diagnose") {
      if (!opts.config) throw new Error("missing --config");
      const config = await readJsonFile(opts.config);
      const plan = opts.plan ? await readJsonFile(opts.plan) : undefined;
      const out = await diagnoseH49CollectHost(config, {plan, installDir: opts.dir});
      process.stdout.write(`${JSON.stringify(out)}\n`);
      return out.ok ? 0 : 2;
    }
    if (opts.command === "recheck") {
      if (!opts.config || !opts.plan) throw new Error("missing --config or --plan");
      const out = await recheckH49CollectPlan(await readJsonFile(opts.config), await readJsonFile(opts.plan));
      process.stdout.write(`${JSON.stringify(out)}\n`);
      return out.ok ? 0 : 2;
    }
    if (opts.command === "recover") {
      if (!opts.config) throw new Error("missing --config");
      const out = await recoverH49CollectSlots(await readJsonFile(opts.config));
      process.stdout.write(`${JSON.stringify(out)}\n`);
      return out.ok ? 0 : 2;
    }
    if (opts.command === "health") {
      if (!opts.deployStatus) throw new Error("missing --deploy-status");
      const record = await readJsonFile(opts.deployStatus);
      const config = opts.config ? await readJsonFile(opts.config) : undefined;
      const opsStatus = opts.opsStatus ? await readJsonFile(opts.opsStatus) : undefined;
      let recheckPending = [];
      let recheckError;
      if (config && isAbs(config.stateDir)) {
        try {
          recheckPending = [...loadKeyedState(path.join(config.stateDir, "recheck.json"), RECHECK_SCHEMA).keys()];
        } catch (error) {
          recheckError = errorText(error);
        }
      }
      const out = assessH49CollectHealth(record, {config, opsStatus, recheckPending, recheckError, configPath: opts.config});
      process.stdout.write(`${JSON.stringify(out)}\n`);
      return out.collectionPath === "blocked" ? 2 : 0;
    }
    if (opts.command === "collect") {
      if (!opts.config || !opts.plan) throw new Error("missing --config or --plan");
      const config = await readJsonFile(opts.config);
      const plan = await readJsonFile(opts.plan);
      const out = await runH49CollectPlan(config, plan);
      process.stdout.write(`${JSON.stringify(out)}\n`);
      return out.status === "ok" ? 0 : 2;
    }
    process.stdout.write(`${JSON.stringify({ok: true, commands: ["install --dir <abs> [--force]", "diagnose --config <file> [--plan <file>]", "collect --config <file> --plan <file>", "recheck --config <file> --plan <file>", "recover --config <file>", "health --deploy-status <file> [--config <file>] [--ops-status <file>]", "rollback --dir <abs>"]})}\n`);
    return opts.command ? 2 : 0;
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ok: false, error: String(error.message ?? error)})}\n`);
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  cliMain(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
