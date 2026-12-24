#!/usr/bin/env node
// PRISM1222-G06 三端同步与安装包证据复核（只读 CLI）。
// 消费同提交的 macOS / Windows / iOS 安装包凭据摘要与各端脱敏事件。
// 不生成伪造证据，不连设备，不写文件，不改 F05/F06 或 night/ACCEPTANCE.md。
// 离线核对不能替代实机核验；仅模拟、自报成功、缺原件、错哈希、跨版、
// 重复冲突、时钟不可靠一律不得计通过。飞书入口不能替代原生 iOS。
//
// 用法:
//   node scripts/prism-cross-device-audit.mjs [input.json] [--input file]
//     [--originals-root DIR] [--now ISO|ms] [--compact]
// 退出码: 0 离线证据齐全（仍非实机通过）; 1 未通过; 2 用法或输入错误。

import {createHash} from "node:crypto";
import {existsSync, readFileSync, realpathSync, statSync} from "node:fs";
import {isAbsolute, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {
  expectedVersionForPlatform,
  readPlatformVersionContract,
  resolvePlatformVersionContract,
} from "./prism-release-lib.mjs";

export const SCHEMA = "prism-cross-device-audit-v1";
export const INPUT_SCHEMA = "prism-cross-device-audit-input-v1";
export const TOOL = "prism-cross-device-audit";
export const BASELINE_COMMIT = "960762fb1a909c3acc1384c2b4bdebc9242ea7d1";
export const ONLINE_SYNC_LIMIT_MS = 10_000;
export const DEFAULT_MAX_SKEW_MS = 2_000;

export const PACKAGE_PLATFORMS = Object.freeze(["macos", "windows", "ios"]);
export const RUN_PLATFORMS = Object.freeze(["macos", "windows", "iosNative", "feishu"]);
export const INSTALL_STEPS = Object.freeze(["coldStart", "upgrade", "restart", "rollback"]);
export const SYNC_SCENARIOS = Object.freeze([
  "online-sync-10s",
  "offline-recover",
  "claim-single-holder",
  "old-end-no-resurrect",
  "attachment-readback",
  "phone-pause",
  "mac-offline-windows-continue",
]);
export const REQUIRED_SYNC_ENDS = Object.freeze(["macos", "windows", "iosNative"]);

export const ITEM_CATALOG = Object.freeze([
  {id: "Mac-1", group: "package", platform: "macos", title: "Mac 安装包同提交、独立哈希、签名原件"},
  {id: "Win-1", group: "package", platform: "windows", title: "Windows 安装包同提交、独立哈希、签名原件"},
  {id: "iOS-1", group: "package", platform: "ios", title: "iOS 安装包同提交、独立哈希、签名原件"},
  {id: "Mac-2", group: "install", platform: "macos", step: "coldStart", title: "Mac 真机冷启"},
  {id: "Mac-3", group: "install", platform: "macos", step: "upgrade", title: "Mac 旧版升级"},
  {id: "Mac-6", group: "install", platform: "macos", step: "restart", title: "Mac 退出重启"},
  {id: "Mac-7", group: "install", platform: "macos", step: "rollback", title: "Mac 回退演练"},
  {id: "Win-2", group: "install", platform: "windows", step: "coldStart", title: "Windows 真机冷启"},
  {id: "Win-3", group: "install", platform: "windows", step: "upgrade", title: "Windows 旧版升级"},
  {id: "Win-6", group: "install", platform: "windows", step: "restart", title: "Windows 退出重启"},
  {id: "Win-7", group: "install", platform: "windows", step: "rollback", title: "Windows 回退演练"},
  {id: "iOS-2", group: "install", platform: "iosNative", step: "coldStart", title: "原生 iOS 真机冷启"},
  {id: "iOS-3", group: "install", platform: "iosNative", step: "upgrade", title: "原生 iOS 旧版升级"},
  {id: "iOS-6", group: "install", platform: "iosNative", step: "restart", title: "原生 iOS 退出重启"},
  {id: "iOS-7", group: "install", platform: "iosNative", step: "rollback", title: "原生 iOS 回退演练"},
  {id: "Feishu-1", group: "feishu", platform: "feishu", title: "飞书入口独立记账，不得替代原生 iOS"},
  {id: "T5-online-10s", group: "sync", scenario: "online-sync-10s", title: "在线同单 10 秒内可见"},
  {id: "T5-offline-recover", group: "sync", scenario: "offline-recover", title: "断网恢复无双写"},
  {id: "T5-claim-holder", group: "sync", scenario: "claim-single-holder", title: "抢单单持有者"},
  {id: "T5-no-resurrect", group: "sync", scenario: "old-end-no-resurrect", title: "撤销后旧端不能复活"},
  {id: "T5-phone-pause", group: "sync", scenario: "phone-pause", title: "手机暂停三端一致"},
  {id: "T6-mac-offline-win", group: "sync", scenario: "mac-offline-windows-continue", title: "Mac 离线后 Windows 续行"},
  {id: "T15-attachment", group: "sync", scenario: "attachment-readback", title: "附件回读哈希一致"},
]);

const SHA256_RE = /^[a-f0-9]{64}$/;
const COMMIT_RE = /^[a-f0-9]{40}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const SENSITIVE_KEY_RE = /^(password|passwd|secret|token|cookie|authorization|api[-_]?key|private[-_]?key|credential|session|refresh[-_]?token|access[-_]?token|authToken|syncPassphrase|serial|udid|imei|phone|mobile|email)$/i;
const SENSITIVE_VALUE_RE = /(?:密钥|密码|cookie|token|secret|api[-_ ]?key|bearer|password)\s*[:=： ]|sk-[a-z0-9_-]{12,}|(?:^|\D)1[3-9]\d{9}(?:\D|$)|[\w.+-]+@[\w.-]+\.[a-z]+|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const clean = (v) => (typeof v === "string" ? v.trim() : "");

function parseTimeMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Date.parse(value))) return Date.parse(value);
  return undefined;
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function resolveOriginalPath(originalPath, originalsRoot) {
  const p = clean(originalPath);
  if (!p) return "";
  if (isAbsolute(p)) return p;
  if (originalsRoot) return resolve(originalsRoot, p);
  return resolve(p);
}

function collectSensitiveHits(value, path, hits) {
  if (typeof value === "string") {
    if (SENSITIVE_VALUE_RE.test(value)) hits.push({path, reason: "sensitive-value"});
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => collectSensitiveHits(item, `${path}[${i}]`, hits));
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const next = path ? `${path}.${key}` : key;
    if (SENSITIVE_KEY_RE.test(key)) hits.push({path: next, reason: "sensitive-field"});
    collectSensitiveHits(child, next, hits);
  }
}

function publicText(value) {
  const s = clean(value);
  if (!s) return "";
  if (SENSITIVE_VALUE_RE.test(s) || s.length > 240) return "[redacted]";
  return s;
}

function itemResult(id, status, reasons, extra = {}) {
  return {id, status, reasons: [...new Set(reasons)], ...extra};
}

function missingOriginal(list, id, path, reason) {
  list.push({id, path: path || null, reason});
}

function inspectOriginal({id, originalRef, originalPath, expectedSha256, originalsRoot, missingOriginals, reasons}) {
  const ref = publicText(originalRef);
  if (!ref) {
    reasons.push("missing-original-ref");
    missingOriginal(missingOriginals, id, originalPath || null, "缺 originalRef");
    return {ok: false, sha256: null, path: null};
  }
  const resolved = resolveOriginalPath(originalPath, originalsRoot);
  if (!resolved) {
    reasons.push("missing-original-path");
    missingOriginal(missingOriginals, id, null, "缺 originalPath，无法核原件");
    return {ok: false, sha256: null, path: null, originalRef: ref};
  }
  if (!existsSync(resolved)) {
    reasons.push("missing-original-file");
    missingOriginal(missingOriginals, id, resolved, "原件文件不存在");
    return {ok: false, sha256: null, path: resolved, originalRef: ref};
  }
  const st = statSync(resolved);
  if (!st.isFile()) {
    reasons.push("original-not-file");
    missingOriginal(missingOriginals, id, resolved, "原件路径不是文件");
    return {ok: false, sha256: null, path: resolved, originalRef: ref};
  }
  const actual = sha256File(resolved);
  if (expectedSha256) {
    if (!SHA256_RE.test(expectedSha256)) {
      reasons.push("invalid-declared-hash");
      return {ok: false, sha256: actual, path: resolved, originalRef: ref};
    }
    if (actual !== expectedSha256) {
      reasons.push("hash-mismatch");
      return {ok: false, sha256: actual, path: resolved, originalRef: ref, declaredSha256: expectedSha256};
    }
  }
  return {ok: true, sha256: actual, path: resolved, originalRef: ref};
}

function clockState(input, reasons) {
  const clock = isRecord(input.clock) ? input.clock : {};
  const reliable = clock.reliable === true;
  const maxSkewMs = Number.isFinite(clock.maxSkewMs) ? clock.maxSkewMs : DEFAULT_MAX_SKEW_MS;
  if (!reliable) reasons.push("clock-unreliable");
  if (!(maxSkewMs >= 0) || maxSkewMs > 60_000) reasons.push("invalid-max-skew");
  const samples = Array.isArray(clock.samples) ? clock.samples : [];
  if (reliable && samples.length === 0) reasons.push("missing-clock-samples");
  for (const sample of samples) {
    if (!isRecord(sample) || !Number.isFinite(sample.skewMs)) {
      reasons.push("invalid-clock-sample");
      continue;
    }
    if (Math.abs(sample.skewMs) > maxSkewMs) reasons.push("clock-skew-exceeded");
  }
  return {reliable: reliable && !reasons.includes("clock-unreliable") && !reasons.includes("clock-skew-exceeded") && !reasons.includes("missing-clock-samples") && !reasons.includes("invalid-clock-sample") && !reasons.includes("invalid-max-skew"), maxSkewMs, samples: samples.length};
}

function sameCommit(value, expected) {
  return COMMIT_RE.test(clean(value)) && clean(value) === expected;
}

function packageByPlatform(packages, platform) {
  return packages.find((p) => p.platform === platform) ?? null;
}

function auditPackages(input, ctx) {
  const items = [];
  const packages = Array.isArray(input.packages) ? input.packages.filter(isRecord) : [];
  const hashes = new Map();
  for (const platform of PACKAGE_PLATFORMS) {
    const id = platform === "macos" ? "Mac-1" : platform === "windows" ? "Win-1" : "iOS-1";
    const reasons = [];
    const pkg = packageByPlatform(packages, platform);
    if (!pkg) {
      reasons.push("missing-package-summary");
      missingOriginal(ctx.missingOriginals, id, null, `${platform} 安装包凭据摘要缺失`);
      items.push(itemResult(id, "missing", reasons, {platform}));
      continue;
    }
    if (clean(pkg.platform) !== platform) reasons.push("platform-mismatch");
    if (!sameCommit(pkg.commit, ctx.commit)) reasons.push("cross-version");
    if (clean(pkg.inheritedFrom)) reasons.push("old-package-inheritance");
    if (pkg.inheritedFromCommit && !sameCommit(pkg.inheritedFromCommit, ctx.commit)) reasons.push("old-package-inheritance");
    const contract = ctx.versionContract;
    const expectedVersion = contract?.split
      ? clean(expectedVersionForPlatform(platform, contract))
      : clean(input.integrationVersion);
    const pkgVersion = clean(pkg.version);
    const observedVersion = clean(pkg.observedVersion || pkg.plistVersion);
    if (!pkgVersion) reasons.push("missing-version");
    else if (expectedVersion && pkgVersion !== expectedVersion) reasons.push("version-mismatch");
    if (contract?.split && !observedVersion) reasons.push("missing-observed-version");
    if (observedVersion && expectedVersion && observedVersion !== expectedVersion) reasons.push("observed-version-mismatch");
    if (pkgVersion && observedVersion && pkgVersion !== observedVersion) reasons.push("self-reported-version-mismatch");
    if (contract?.split && pkg.selfReportedVersionOnly === true) reasons.push("self-reported-version-only");
    const expectedTree = clean(input.integrationTree);
    const pkgTree = clean(pkg.tree);
    const anyTree = expectedTree || packages.some((item) => clean(item.tree));
    if (anyTree) {
      if (!pkgTree) reasons.push("missing-tree");
      else if (expectedTree && pkgTree !== expectedTree) reasons.push("tree-mismatch");
    }
    const expectedComponents = isRecord(input.componentHashes) ? input.componentHashes : null;
    const pkgComponents = isRecord(pkg.componentHashes) ? pkg.componentHashes : null;
    if (expectedComponents || pkgComponents) {
      if (!pkgComponents) reasons.push("missing-component-hashes");
      else {
        const names = new Set([...Object.keys(expectedComponents ?? {}), ...Object.keys(pkgComponents)]);
        for (const name of names) {
          const got = clean(pkgComponents[name]).toLowerCase();
          const want = clean(expectedComponents?.[name] ?? pkgComponents[name]).toLowerCase();
          if (!SHA256_RE.test(got)) reasons.push("invalid-component-hash");
          else if (expectedComponents && clean(expectedComponents[name]) && got !== clean(expectedComponents[name]).toLowerCase()) {
            reasons.push("component-hash-mismatch");
          } else if (want && got !== want && expectedComponents) {
            reasons.push("component-hash-mismatch");
          }
        }
      }
    }
    const previous = isRecord(input.previousPackages) ? input.previousPackages[platform] : null;
    const sha = clean(pkg.sha256).toLowerCase();
    if (previous && clean(previous.sha256).toLowerCase() && clean(previous.sha256).toLowerCase() === sha) {
      reasons.push("old-package-mix");
    }
    if (previous && clean(previous.commit) && sameCommit(pkg.commit, previous.commit) && clean(previous.sha256).toLowerCase() === sha) {
      reasons.push("old-package-mix");
    }
    if (!SHA256_RE.test(sha)) reasons.push("invalid-package-hash");
    else {
      const prev = hashes.get(sha);
      if (prev && prev !== platform) reasons.push("shared-hash-across-platforms");
      hashes.set(sha, platform);
    }
    const original = inspectOriginal({
      id, originalRef: pkg.originalRef, originalPath: pkg.originalPath, expectedSha256: sha,
      originalsRoot: ctx.originalsRoot, missingOriginals: ctx.missingOriginals, reasons,
    });
    const signature = isRecord(pkg.signature) ? pkg.signature : null;
    if (!signature) {
      reasons.push("missing-signature-evidence");
      missingOriginal(ctx.missingOriginals, `${id}.signature`, null, `${platform} 缺签名校验证据`);
    } else {
      if (signature.verified !== true) reasons.push("signature-not-verified");
      if (signature.unsigned === true || clean(signature.status) === "unsigned") reasons.push("unsigned-not-install-evidence");
      if (signature.selfReported === true) reasons.push("self-reported-success");
      if (clean(signature.lane) === "simulated" || signature.simulated === true) reasons.push("simulation-only");
      inspectOriginal({
        id: `${id}.signature`, originalRef: signature.originalRef, originalPath: signature.originalPath,
        expectedSha256: clean(signature.sha256).toLowerCase() || undefined,
        originalsRoot: ctx.originalsRoot, missingOriginals: ctx.missingOriginals, reasons,
      });
    }
    if (pkg.selfReported === true) reasons.push("self-reported-success");
    if (clean(pkg.lane) === "simulated" || pkg.simulated === true) reasons.push("simulation-only");
    const status = reasons.length ? (reasons.some((r) => r.startsWith("missing-")) ? "missing" : "fail") : "pass";
    items.push(itemResult(id, status, reasons, {
      platform, sha256: original.sha256, declaredSha256: sha || null, originalRef: publicText(pkg.originalRef),
      commit: publicText(pkg.commit), version: publicText(pkg.version), tree: publicText(pkg.tree) || null,
      signatureStatus: !signature ? "missing" : (signature.unsigned === true || clean(signature.status) === "unsigned" ? "unsigned" : (signature.verified === true ? "verified" : "unverified")),
    }));
  }
  const present = items.filter((item) => item.status !== "missing");
  const desktopVersions = new Set(present.filter((item) => item.platform === "macos" || item.platform === "windows").map((item) => item.version).filter(Boolean));
  const versions = new Set(present.map((item) => item.version).filter(Boolean));
  const trees = new Set(present.map((item) => item.tree).filter(Boolean));
  const split = ctx.versionContract?.split === true;
  if ((split ? desktopVersions.size > 1 : versions.size > 1) || trees.size > 1) {
    for (const item of present) {
      if (!split && versions.size > 1 && !item.reasons.includes("version-mismatch-across-platforms")) item.reasons.push("version-mismatch-across-platforms");
      if (split && desktopVersions.size > 1 && (item.platform === "macos" || item.platform === "windows") && !item.reasons.includes("desktop-version-mismatch")) {
        item.reasons.push("desktop-version-mismatch");
      }
      if (trees.size > 1 && !item.reasons.includes("tree-mismatch-across-platforms")) item.reasons.push("tree-mismatch-across-platforms");
      if (item.reasons.length) item.status = item.reasons.some((r) => r.startsWith("missing-")) ? "missing" : "fail";
    }
  }
  return items;
}

function findRun(runs, platform) {
  return runs.find((r) => clean(r.platform) === platform) ?? null;
}

function auditInstallRuns(input, ctx) {
  const items = [];
  const runs = Array.isArray(input.installRuns) ? input.installRuns.filter(isRecord) : [];
  const packages = Array.isArray(input.packages) ? input.packages.filter(isRecord) : [];
  const catalog = ITEM_CATALOG.filter((x) => x.group === "install");
  for (const spec of catalog) {
    const reasons = [];
    const run = findRun(runs, spec.platform);
    if (!run) {
      reasons.push("missing-install-run");
      missingOriginal(ctx.missingOriginals, spec.id, null, `${spec.platform} 缺安装运行原件`);
      items.push(itemResult(spec.id, "missing", reasons, {platform: spec.platform, step: spec.step}));
      continue;
    }
    if (run.realDevice !== true) reasons.push("not-real-device");
    if (run.simulator === true || clean(run.runtime) === "simulator" || clean(run.runtime) === "emulator") reasons.push("simulator-not-accepted");
    if (clean(run.lane) === "simulated" || run.simulated === true) reasons.push("simulation-only");
    if (run.selfReported === true) reasons.push("self-reported-success");
    if (!sameCommit(run.commit, ctx.commit)) reasons.push("cross-version");
    const pkgPlatform = spec.platform === "iosNative" ? "ios" : spec.platform;
    const pkg = packageByPlatform(packages, pkgPlatform);
    const runHash = clean(run.packageSha256).toLowerCase();
    if (!SHA256_RE.test(runHash)) reasons.push("invalid-package-hash");
    else if (pkg && clean(pkg.sha256).toLowerCase() !== runHash) reasons.push("package-hash-mismatch");
    const previous = isRecord(input.previousPackages) ? input.previousPackages[pkgPlatform] : null;
    if (previous && clean(previous.sha256).toLowerCase() && clean(previous.sha256).toLowerCase() === runHash) {
      reasons.push("old-package-mix");
    }
    if (run.oldProcess === true || run.devServer === true) reasons.push("not-installed-package-runtime");
    const step = isRecord(run[spec.step]) ? run[spec.step] : null;
    if (!step) {
      reasons.push("missing-install-step");
      missingOriginal(ctx.missingOriginals, spec.id, null, `${spec.platform}.${spec.step} 缺步骤原件`);
    } else {
      if (step.ok !== true) reasons.push("step-not-ok");
      if (step.selfReported === true) reasons.push("self-reported-success");
      if (clean(step.lane) === "simulated" || step.simulated === true) reasons.push("simulation-only");
      if (spec.step === "coldStart" && step.fromSystemEntry !== true) reasons.push("cold-start-not-from-system-entry");
      if (spec.step === "coldStart" && step.devServer === true) reasons.push("dev-server-dependency");
      inspectOriginal({
        id: spec.id, originalRef: step.originalRef, originalPath: step.originalPath,
        expectedSha256: clean(step.sha256).toLowerCase() || undefined,
        originalsRoot: ctx.originalsRoot, missingOriginals: ctx.missingOriginals, reasons,
      });
    }
    const status = reasons.length ? (reasons.some((r) => r.startsWith("missing-")) ? "missing" : "fail") : "pass";
    items.push(itemResult(spec.id, status, reasons, {
      platform: spec.platform, step: spec.step, deviceAlias: publicText(run.deviceAlias),
    }));
  }
  return items;
}

function auditFeishu(input, ctx) {
  const reasons = [];
  const runs = Array.isArray(input.installRuns) ? input.installRuns.filter(isRecord) : [];
  const feishu = findRun(runs, "feishu");
  const ios = findRun(runs, "iosNative");
  if (!feishu) {
    reasons.push("missing-feishu-run");
    missingOriginal(ctx.missingOriginals, "Feishu-1", null, "飞书入口运行原件缺失，且不得用它替代原生 iOS");
    return [itemResult("Feishu-1", "missing", reasons, {platform: "feishu"})];
  }
  if (feishu.substitutesNativeIos === true) reasons.push("feishu-cannot-replace-ios");
  if (ios && publicText(feishu.deviceAlias) && publicText(feishu.deviceAlias) === publicText(ios.deviceAlias) && feishu.realDevice !== true) {
    reasons.push("feishu-cannot-replace-ios");
  }
  if (clean(feishu.lane) === "simulated" || feishu.simulated === true) reasons.push("simulation-only");
  if (feishu.selfReported === true) reasons.push("self-reported-success");
  if (!sameCommit(feishu.commit, ctx.commit)) reasons.push("cross-version");
  inspectOriginal({
    id: "Feishu-1", originalRef: feishu.originalRef, originalPath: feishu.originalPath,
    expectedSha256: clean(feishu.sha256).toLowerCase() || undefined,
    originalsRoot: ctx.originalsRoot, missingOriginals: ctx.missingOriginals, reasons,
  });
  const status = reasons.length ? (reasons.some((r) => r.startsWith("missing-")) ? "missing" : "fail") : "recorded";
  return [itemResult("Feishu-1", status === "recorded" ? "pass" : status, reasons, {
    platform: "feishu", note: "飞书与原生 iOS 分列；本项通过不等于 iOS-2..7 通过",
  })];
}

function eventFingerprint(ev) {
  return JSON.stringify({
    eventId: clean(ev.eventId), scenario: clean(ev.scenario), taskId: clean(ev.taskId),
    generation: ev.generation, revoked: ev.revoked === true, device: clean(ev.device),
    receiptId: clean(ev.receiptId), correlationId: clean(ev.correlationId), handoffId: clean(ev.handoffId),
    atMs: ev.atMs, holderDevice: clean(ev.holderDevice),
    writers: Array.isArray(ev.writers) ? [...ev.writers].map(clean).sort() : [],
  });
}

function correlationToken(ev) {
  return clean(ev.correlationId) || clean(ev.receiptId);
}

function handoffToken(ev) {
  return clean(ev.handoffId) || clean(ev.correlationId) || clean(ev.receiptId);
}

function correlationKey(ev) {
  return `${clean(ev.taskId)}|${ev.generation}|${correlationToken(ev)}`;
}

function handoffKey(ev) {
  return `${clean(ev.taskId)}|${ev.generation}|${handoffToken(ev)}`;
}

function onlineDelayMs(ev) {
  if (!Number.isFinite(ev.serverReceivedAtMs) || !Number.isFinite(ev.visibleAtMs)) return null;
  return ev.visibleAtMs - ev.serverReceivedAtMs;
}

function qualifyEvent(ev, ctx, reasons) {
  if (!isRecord(ev)) {
    reasons.push("invalid-event");
    return false;
  }
  if (!ID_RE.test(clean(ev.eventId))) reasons.push("invalid-event-id");
  if (!ID_RE.test(clean(ev.taskId))) reasons.push("missing-task-id");
  if (!Number.isSafeInteger(ev.generation) || ev.generation < 0) reasons.push("missing-generation");
  if (typeof ev.revoked !== "boolean") reasons.push("missing-revocation-flag");
  if (!clean(ev.device)) reasons.push("missing-device");
  if (!ID_RE.test(clean(ev.receiptId))) reasons.push("missing-receipt");
  if (!Number.isFinite(ev.atMs) || ev.atMs <= 0) reasons.push("missing-event-time");
  if (!Number.isFinite(ev.clockSkewMs)) reasons.push("missing-clock-skew");
  else if (Math.abs(ev.clockSkewMs) > ctx.maxSkewMs) reasons.push("clock-skew-exceeded");
  if (!ctx.clockReliable) reasons.push("clock-unreliable");
  if (!sameCommit(ev.commit, ctx.commit)) reasons.push("cross-version");
  if (clean(ev.lane) !== "real") reasons.push("simulation-only");
  if (ev.selfReported === true) reasons.push("self-reported-success");
  if (ev.ok === true && ev.selfReported === true) reasons.push("self-reported-success");
  inspectOriginal({
    id: clean(ev.eventId) || "event", originalRef: ev.originalRef, originalPath: ev.originalPath,
    expectedSha256: clean(ev.sha256).toLowerCase() || undefined,
    originalsRoot: ctx.originalsRoot, missingOriginals: ctx.missingOriginals, reasons,
  });
  return reasons.length === 0;
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function eventOrderSequence(ev) {
  for (const key of ["serverSeq", "sequence", "eventSeq", "serverReceivedSeq"]) {
    if (finiteNumber(ev[key])) return ev[key];
  }
  return null;
}

function compareHandoffOrder(before, after) {
  const beforeSeq = eventOrderSequence(before);
  const afterSeq = eventOrderSequence(after);
  if (beforeSeq !== null && afterSeq !== null) {
    if (afterSeq > beforeSeq) return {state: "ordered", proof: "sequence"};
    if (afterSeq < beforeSeq) return {state: "out-of-order", proof: "sequence"};
    return {state: "unproven", proof: "sequence"};
  }
  const deltaMs = after.atMs - before.atMs;
  const uncertaintyMs = Math.abs(Number(before.clockSkewMs) || 0) + Math.abs(Number(after.clockSkewMs) || 0);
  if (deltaMs < -uncertaintyMs) return {state: "out-of-order", proof: "clock", deltaMs, uncertaintyMs};
  if (deltaMs <= uncertaintyMs) return {state: "unproven", proof: "clock", deltaMs, uncertaintyMs};
  return {state: "ordered", proof: "clock", deltaMs, uncertaintyMs};
}

function releaseLikeHandoffEvent(ev) {
  return ev.released === true || ev.offline === true || ev.holder === false;
}

function validateSameGenerationHolderSuccession(qualified, reasons) {
  const groups = new Map();
  for (const ev of qualified) {
    const key = `${clean(ev.taskId)}|${ev.generation}`;
    const list = groups.get(key) ?? [];
    list.push(ev);
    groups.set(key, list);
  }
  for (const events of groups.values()) {
    const holderEvents = events.filter((ev) => ev.holder === true);
    const holderDevices = new Set(holderEvents.map((ev) => clean(ev.device)).filter(Boolean));
    if (holderDevices.size <= 1) continue;
    let provenTransitions = 0;
    for (const target of holderEvents) {
      const previousDevices = new Set([...holderDevices].filter((device) => device !== clean(target.device)));
      if (!previousDevices.size) continue;
      const releasedBefore = events.some((candidate) =>
        previousDevices.has(clean(candidate.device))
          && handoffKey(candidate) === handoffKey(target)
          && releaseLikeHandoffEvent(candidate)
          && compareHandoffOrder(candidate, target).state === "ordered"
      );
      if (releasedBefore) provenTransitions += 1;
    }
    if (provenTransitions < holderDevices.size - 1) {
      reasons.push("same-generation-concurrent-holders");
    }
  }
}

function auditSync(input, ctx) {
  const items = [];
  const events = Array.isArray(input.events) ? input.events : [];
  const byId = new Map();
  const duplicateFails = [];
  events.forEach((ev, index) => {
    if (!isRecord(ev)) {
      duplicateFails.push({index, codes: ["invalid-event"]});
      return;
    }
    const id = clean(ev.eventId);
    if (!id) return;
    const fp = eventFingerprint(ev);
    const prev = byId.get(id);
    if (!prev) byId.set(id, {fp, ev, index});
    else if (prev.fp !== fp) duplicateFails.push({index, eventId: id, codes: ["duplicate-conflict"]});
    else duplicateFails.push({index, eventId: id, codes: ["duplicate-event"]});
  });

  const catalog = ITEM_CATALOG.filter((x) => x.group === "sync");
  for (const spec of catalog) {
    const reasons = [];
    const matched = events.filter((ev) => isRecord(ev) && clean(ev.scenario) === spec.scenario);
    if (!matched.length) {
      reasons.push("missing-scenario-events");
      missingOriginal(ctx.missingOriginals, spec.id, null, `${spec.scenario} 缺脱敏事件原件`);
      items.push(itemResult(spec.id, "missing", reasons, {scenario: spec.scenario}));
      continue;
    }
    const qualified = [];
    for (const ev of matched) {
      const local = [];
      qualifyEvent(ev, ctx, local);
      for (const dup of duplicateFails.filter((d) => d.eventId && d.eventId === clean(ev.eventId))) {
        local.push(...dup.codes);
      }
      if (local.length) reasons.push(...local);
      else qualified.push(ev);
    }
    if (!qualified.length) {
      const status = reasons.some((r) => r.startsWith("missing-")) ? "missing" : "fail";
      items.push(itemResult(spec.id, status, reasons, {scenario: spec.scenario, events: matched.length}));
      continue;
    }

    if (spec.scenario === "online-sync-10s") {
      const endsPresent = new Set(qualified.map((ev) => clean(ev.device)));
      for (const end of REQUIRED_SYNC_ENDS) {
        if (!endsPresent.has(end)) reasons.push(`missing-online-end:${end}`);
      }
      if (endsPresent.has("feishu") && !endsPresent.has("iosNative")) reasons.push("feishu-cannot-replace-ios");
      if ([...endsPresent].filter((d) => REQUIRED_SYNC_ENDS.includes(d)).length === 1) {
        reasons.push("single-device-online-sync");
      }
      for (const ev of qualified) {
        const delay = onlineDelayMs(ev);
        if (delay === null) reasons.push("missing-sync-timing");
        else if (delay < 0) reasons.push("negative-sync-delay");
        else if (delay > ONLINE_SYNC_LIMIT_MS) reasons.push("online-sync-over-10s");
        if (!correlationToken(ev)) reasons.push("missing-event-correlation");
      }
      const groups = new Map();
      for (const ev of qualified) {
        const key = correlationKey(ev);
        const list = groups.get(key) ?? [];
        list.push(ev);
        groups.set(key, list);
      }
      let coherent = false;
      for (const group of groups.values()) {
        const byEnd = new Map();
        for (const ev of group) {
          const device = clean(ev.device);
          if (REQUIRED_SYNC_ENDS.includes(device) && !byEnd.has(device)) byEnd.set(device, ev);
        }
        if (!REQUIRED_SYNC_ENDS.every((end) => byEnd.has(end))) continue;
        const trio = REQUIRED_SYNC_ENDS.map((end) => byEnd.get(end));
        const delays = trio.map(onlineDelayMs);
        if (delays.some((d) => d === null || d < 0 || d > ONLINE_SYNC_LIMIT_MS)) continue;
        const received = trio.map((ev) => ev.serverReceivedAtMs);
        const visible = trio.map((ev) => ev.visibleAtMs);
        if (Math.max(...visible) - Math.min(...received) > ONLINE_SYNC_LIMIT_MS) continue;
        coherent = true;
        break;
      }
      if (!coherent) {
        if (REQUIRED_SYNC_ENDS.every((end) => endsPresent.has(end))) reasons.push("uncorrelated-online-sync");
        else reasons.push("incomplete-three-end-online-sync");
      }
    }

    if (spec.scenario === "offline-recover") {
      for (const ev of qualified) {
        if (ev.recovered !== true) reasons.push("offline-not-recovered");
        if (ev.duplicateWrite === true) reasons.push("duplicate-write");
        const writers = Array.isArray(ev.writers) ? ev.writers.map(clean).filter(Boolean) : [];
        if (new Set(writers).size > 1) reasons.push("same-task-dual-write");
      }
    }

    if (spec.scenario === "claim-single-holder") {
      const holders = new Map();
      let hasExplicitHolderEvidence = false;
      for (const ev of qualified) {
        const key = `${clean(ev.taskId)}|${ev.generation}`;
        const explicitHolder = clean(ev.holderDevice);
        if (explicitHolder) hasExplicitHolderEvidence = true;
        if ((ev.claimed === true || ev.holder === true) && !explicitHolder) {
          reasons.push("missing-holder-evidence");
        }
        const holder = explicitHolder || clean(ev.device);
        const set = holders.get(key) ?? new Set();
        if (ev.claimed === true || ev.holder === true) set.add(holder);
        holders.set(key, set);
        const writers = Array.isArray(ev.writers) ? ev.writers.map(clean).filter(Boolean) : [];
        if (new Set(writers).size > 1) reasons.push("same-task-dual-write");
      }
      if (!hasExplicitHolderEvidence) reasons.push("missing-holder-evidence");
      for (const set of holders.values()) {
        if (set.size !== 1) reasons.push(set.size === 0 ? "missing-holder" : "same-task-dual-write");
      }
    }

    if (spec.scenario === "old-end-no-resurrect") {
      for (const ev of qualified) {
        if (ev.revoked !== true) reasons.push("revocation-not-observed");
        if (ev.resurrected === true || ev.replayedAfterRevoke === true) reasons.push("old-end-resurrected");
        if (Number.isSafeInteger(ev.generation) && Number.isSafeInteger(ev.priorGeneration) && ev.generation < ev.priorGeneration) {
          reasons.push("stale-generation");
        }
      }
    }

    if (spec.scenario === "attachment-readback") {
      for (const ev of qualified) {
        const a = clean(ev.attachmentSha256).toLowerCase();
        const b = clean(ev.readbackSha256).toLowerCase();
        if (!SHA256_RE.test(a) || !SHA256_RE.test(b)) reasons.push("missing-attachment-hash");
        else if (a !== b) reasons.push("attachment-hash-mismatch");
        if (ev.readbackOpened !== true) reasons.push("attachment-not-opened");
      }
    }

    if (spec.scenario === "phone-pause") {
      const devices = new Set(qualified.map((ev) => clean(ev.device)));
      const phone = [...devices].some((d) => d === "iosNative" || d === "feishu" || d === "phone");
      if (!phone) reasons.push("missing-phone-pause-source");
      for (const ev of qualified) {
        if (ev.paused !== true) reasons.push("pause-not-observed");
        if (clean(ev.device) === "feishu" && ev.countsAsNativeIos === true) reasons.push("feishu-cannot-replace-ios");
      }
      const nativePause = qualified.some((ev) => clean(ev.device) === "iosNative" && ev.paused === true);
      if (!nativePause) reasons.push("native-ios-pause-required");
    }

    if (spec.scenario === "mac-offline-windows-continue") {
      const macOffline = qualified.filter((ev) => clean(ev.device) === "macos" && ev.offline === true);
      const winContinue = qualified.filter((ev) => clean(ev.device) === "windows" && ev.continued === true && ev.holder === true);
      if (!macOffline.length) reasons.push("mac-offline-not-observed");
      if (!winContinue.length) reasons.push("windows-continue-not-observed");
      for (const ev of [...macOffline, ...winContinue]) {
        if (!handoffToken(ev)) reasons.push("missing-handoff-correlation");
      }
      const handoffGroups = new Map();
      for (const ev of qualified) {
        const key = handoffKey(ev);
        if (!key || key.includes("null") || key.includes("undefined")) continue;
        const list = handoffGroups.get(key) ?? [];
        list.push(ev);
        handoffGroups.set(key, list);
      }
      const pairedGroups = [];
      for (const [key, events] of handoffGroups.entries()) {
        const macs = events.filter((ev) => clean(ev.device) === "macos" && ev.offline === true);
        const wins = events.filter((ev) => clean(ev.device) === "windows" && ev.continued === true && ev.holder === true);
        if (macs.length && wins.length) pairedGroups.push({key, events, macs, wins});
      }
      if (macOffline.length && winContinue.length && pairedGroups.length === 0) reasons.push("unrelated-handoff-events");
      for (const group of pairedGroups) {
        for (const win of group.wins) {
          const states = group.macs.map((mac) => compareHandoffOrder(mac, win).state);
          if (!states.includes("ordered")) {
            reasons.push(states.includes("out-of-order") ? "handoff-out-of-order" : "handoff-order-unproven");
          }
        }
        const holders = new Set(group.events.filter((ev) => ev.holder === true).map((ev) => clean(ev.device)));
        if (holders.size > 1) reasons.push("same-task-dual-write");
        for (const mac of group.macs) {
          if (mac.holder === true) reasons.push("offline-mac-still-holder");
        }
        for (const win of group.wins) {
          if (clean(win.device) !== "windows" || win.holder !== true) reasons.push("windows-continue-not-observed");
        }
        const ios = group.events.find((ev) => clean(ev.device) === "iosNative");
        if (ios && ios.holder === true && group.wins.some((win) => win.holder === true)) reasons.push("same-task-dual-write");
      }
      if (pairedGroups.length === 0) {
        const holders = new Set(qualified.filter((ev) => ev.holder === true).map((ev) => clean(ev.device)));
        if (holders.size > 1) reasons.push("same-task-dual-write");
      }
      validateSameGenerationHolderSuccession(qualified, reasons);
    }

    const uniqueReasons = [...new Set(reasons)];
    const status = uniqueReasons.length ? (uniqueReasons.some((r) => r.startsWith("missing-")) ? "missing" : "fail") : "pass";
    items.push(itemResult(spec.id, status, uniqueReasons, {
      scenario: spec.scenario,
      taskIds: [...new Set(qualified.map((ev) => clean(ev.taskId)))],
      generations: [...new Set(qualified.map((ev) => ev.generation))],
    }));
  }
  return {items, duplicateFails};
}

export function auditCrossDevice(input, options = {}) {
  if (!isRecord(input)) throw new Error("输入必须是对象");
  const sensitiveHits = [];
  collectSensitiveHits(input, "", sensitiveHits);
  const originalsRoot = options.originalsRoot ? resolve(options.originalsRoot) : "";
  const now = options.now ?? parseTimeMs(input.now) ?? Date.now();
  if (!Number.isFinite(now)) throw new Error("审计基准时间无效");

  const missingOriginals = [];
  const gaps = [];
  const rejected = [];
  const commit = clean(input.integrationCommit).toLowerCase();
  if (!COMMIT_RE.test(commit)) gaps.push({code: "missing-integration-commit", message: "缺 40 位 integrationCommit"});

  if (sensitiveHits.length) {
    rejected.push({
      codes: ["sensitive-field-refused"],
      reasons: sensitiveHits.map((h) => `${h.reason}: ${h.path || "(root)"}`),
    });
  }

  const clockReasons = [];
  const clock = clockState(input, clockReasons);
  const sourceRoot = options.sourceRoot ? resolve(options.sourceRoot) : "";
  const liveContract = sourceRoot ? readPlatformVersionContract(sourceRoot) : null;
  const declaredPlatformVersions = isRecord(input.platformVersions) ? {
    desktop: input.platformVersions.desktop ?? input.platformVersions.macos ?? input.platformVersions.windows ?? null,
    mobileVersion: input.platformVersions.mobileVersion ?? input.platformVersions.ios ?? null,
    source: input.platformVersions.source ?? "declared-platform-versions",
  } : null;
  const declaredContract = resolvePlatformVersionContract({
    delivery: input.delivery ?? null,
    versionContract: input.versionContract ?? declaredPlatformVersions,
  });
  if (liveContract?.split && declaredContract.split) {
    if (declaredContract.desktop && liveContract.desktop && declaredContract.desktop !== liveContract.desktop) {
      gaps.push({code: "version-contract-mismatch", message: `申报桌面版本 ${declaredContract.desktop} != 源码契约 ${liveContract.desktop}`});
    }
    if (declaredContract.mobileVersion && liveContract.mobileVersion && declaredContract.mobileVersion !== liveContract.mobileVersion) {
      gaps.push({code: "version-contract-mismatch", message: `申报移动版本 ${declaredContract.mobileVersion} != 源码契约 ${liveContract.mobileVersion}`});
    }
  }
  const versionContract = liveContract?.split ? liveContract : declaredContract;
  const ctx = {
    commit: COMMIT_RE.test(commit) ? commit : "",
    originalsRoot,
    missingOriginals,
    clockReliable: clock.reliable,
    maxSkewMs: clock.maxSkewMs,
    versionContract,
  };

  const packageItems = auditPackages(input, ctx);
  const installItems = auditInstallRuns(input, ctx);
  const feishuItems = auditFeishu(input, ctx);
  const sync = auditSync(input, ctx);

  if (clockReasons.length) {
    gaps.push({code: "clock", message: "时钟不可靠或偏差超限，相关项不得计通过", reasons: [...new Set(clockReasons)]});
  }
  if (!Array.isArray(input.packages) || input.packages.length === 0) {
    gaps.push({code: "missing-packages", message: "缺三端安装包凭据摘要"});
  }
  if (!Array.isArray(input.events) || input.events.length === 0) {
    gaps.push({code: "missing-events", message: "缺各端脱敏事件"});
  }

  const items = [...packageItems, ...installItems, ...feishuItems, ...sync.items].map((item) => {
    const catalog = ITEM_CATALOG.find((c) => c.id === item.id);
    return {...item, title: catalog?.title ?? item.id};
  });

  const failed = items.filter((i) => i.status !== "pass");
  const ok = failed.length === 0 && rejected.length === 0 && gaps.length === 0
    && missingOriginals.length === 0 && clock.reliable && COMMIT_RE.test(commit) && sensitiveHits.length === 0;

  return {
    schema: SCHEMA,
    tool: TOOL,
    inputSchema: INPUT_SCHEMA,
    now,
    integrationCommit: COMMIT_RE.test(commit) ? commit : null,
    integrationVersion: publicText(input.integrationVersion) || null,
    versionContract: versionContract?.split ? {
      desktop: versionContract.desktop,
      mobileVersion: versionContract.mobileVersion,
      split: true,
      source: versionContract.source,
    } : { split: false, historicalUnified: true },
    ok,
    deviceVerified: false,
    offlineCannotReplaceDevice: true,
    verdict: ok ? "offline-evidence-complete-not-device-verified" : "not-passed",
    notice: "本 CLI 只做离线原件与事件复核，不能替代 Mac/Windows/原生 iOS 实机核验，也不得把飞书入口计为原生 iOS。",
    clock: {reliable: clock.reliable, maxSkewMs: clock.maxSkewMs, samples: clock.samples},
    counts: {
      items: items.length,
      passed: items.filter((i) => i.status === "pass").length,
      failed: items.filter((i) => i.status === "fail").length,
      missing: items.filter((i) => i.status === "missing").length,
      missingOriginals: missingOriginals.length,
      rejected: rejected.length,
      duplicateEvents: sync.duplicateFails.length,
    },
    missingOriginals,
    items,
    gaps,
    rejected,
    duplicates: sync.duplicateFails,
  };
}

export function parseCliArgs(argv) {
  const opts = {input: null, originalsRoot: null, sourceRoot: null, now: null, pretty: true};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return {...opts, help: true};
    if (arg === "--compact") { opts.pretty = false; continue; }
    if (arg === "--input" || arg === "--originals-root" || arg === "--source-root" || arg === "--now") {
      const value = argv[++i];
      if (value === undefined || value === "" || value.startsWith("--")) throw new Error(`${arg} 缺少参数值`);
      if (arg === "--input") opts.input = value;
      else if (arg === "--originals-root") opts.originalsRoot = value;
      else if (arg === "--source-root") opts.sourceRoot = value;
      else opts.now = value;
      continue;
    }
    if (arg.startsWith("--")) throw new Error(`未知参数：${arg}`);
    if (opts.input !== null) throw new Error(`只能指定一个输入文件：${arg}`);
    opts.input = arg;
  }
  return opts;
}

const HELP = `用法: prism-cross-device-audit.mjs [input.json] [--input file] [--originals-root DIR] [--source-root DIR] [--now ISO|ms] [--compact]
只读复核同提交 macOS/Windows/iOS 安装包凭据摘要与各端脱敏事件。
离线通过不等于实机通过。缺原件、错哈希、双写、旧包继承、伪响应、敏感字段均失败。
退出码: 0 离线证据齐全（仍非实机通过）; 1 未通过; 2 用法或输入错误。`;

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
    result = auditCrossDevice(data, {originalsRoot: opts.originalsRoot ?? undefined, sourceRoot: opts.sourceRoot ?? undefined, now});
  } catch (e) {
    stderr(`审计输入无效：${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  const rendered = JSON.stringify(result, null, opts.pretty ? 2 : 0) + "\n";
  if (SENSITIVE_VALUE_RE.test(rendered)) {
    stderr("拒绝导出：输出含敏感字段\n");
    return 1;
  }
  stdout(rendered);
  return result.ok ? 0 : 1;
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
  }
}
if (isDirectRun()) {
  process.exitCode = runCli(process.argv.slice(2));
}
