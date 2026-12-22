import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, writeFileSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";
import {
  TEN_ROUTES,
  auditWindowBundle,
  sha256Hex,
  formatBeijingMinute,
  parseBeijingMinute,
} from "../scripts/prism-ops-window-audit.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "scripts/prism-ops-window-audit.mjs");
const INPUT_V2 = "prism-ops-window-audit-input/v2";
const INDEX_V2 = "prism-five-store-original-index/v2";
const WINDOWS = ["2026-12-22T17:50+08:00", "2026-12-22T18:00+08:00", "2026-12-22T18:10+08:00"];
const SWITCH_MS = parseBeijingMinute(WINDOWS[1]);
const DAY = "2026-12-22";

function machineTransition(overrides = {}) {
  return {
    schema: "ops-fivestore-machine-transition-v1",
    transitionId: "h02-audit-handoff",
    verificationStatus: "verified",
    effectiveAtMs: SWITCH_MS,
    verifiedAtMs: SWITCH_MS + 60_000,
    evidenceRef: "offline-audit-handoff#18:00",
    legacy: {machineId: "084", label: "原机084", hostDeviceIds: ["084"], hostDeviceNames: ["原机084"]},
    next: {machineId: "Lenovo", label: "Lenovo五店机", hostDeviceIds: ["Lenovo"], hostDeviceNames: ["Lenovo"]},
    ...overrides,
  };
}

function slotOf(windowStart) {
  const ms = parseBeijingMinute(windowStart);
  const d = new Date(ms + 8 * 3600000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}

function machineForWindow(windowStart) {
  return parseBeijingMinute(windowStart) < SWITCH_MS ? "084" : "Lenovo";
}

function machineLabel(machineId) {
  return machineId === "084" ? "原机084" : "Lenovo五店机";
}

function hashFor(windowStart, storeId, platform) {
  return sha256Hex(`h02-original|${windowStart}|${storeId}|${platform}`);
}

function liveOf(platform) {
  return platform === "美团经营宝" ? "不适用" : "未开播";
}

function receiptText(taskId, checkedAt, platform, live, ads, reviewStatus) {
  return [
    "02门店回执 V1",
    `任务号：${taskId}`,
    `检查时间：${checkedAt}`,
    `渠道：${platform}｜直播=${live}｜投放=${ads}｜负面=${reviewStatus}｜入口=可读｜平台更新=${checkedAt}｜缺因=`,
  ].join("\n");
}

function timesFor(windowStart, route) {
  const startMs = parseBeijingMinute(windowStart);
  const serialOffset = route.sharedLogin && route.storeId === "S6" ? 3 * 60_000 : 0;
  return {
    challengeIssuedAt: formatBeijingMinute(startMs),
    challengeExpiresAt: formatBeijingMinute(startMs + 10 * 60_000),
    executionStartedAt: formatBeijingMinute(startMs + 60_000 + serialOffset),
    checkedAt: formatBeijingMinute(startMs + 4 * 60_000 + serialOffset),
  };
}

function buildBundle(overrides = {}) {
  const inputKind = overrides.inputKind ?? "offline-fixture";
  const sourceKind = inputKind === "field-index" ? "five-store-field-original" : "offline-fixture";
  const receiptSource = inputKind === "field-index" ? "member-direct" : "offline-fixture";
  const items = [];
  const receipts = [];
  for (const windowStart of WINDOWS) {
    for (const route of TEN_ROUTES) {
      if (overrides.omitRoute && overrides.omitRoute === `${route.storeId}|${route.platform}`) continue;
      const sha256 = hashFor(windowStart, route.storeId, route.platform);
      const slot = slotOf(windowStart);
      const platformTag = route.platform === "抖音来客" ? "LAIKE" : "JYB";
      const taskId = `OPS-${slot}-${route.storeId}`;
      const authId = `AUTH-${slot}-${route.storeId}-${platformTag}`;
      const challengeId = `CH-${slot}-${route.storeId}-${platformTag}`;
      const machineId = machineForWindow(windowStart);
      const times = timesFor(windowStart, route);
      const live = liveOf(route.platform);
      const common = {
        storeId: route.storeId,
        entity: route.entity,
        platform: route.platform,
        windowStart,
        businessDay: DAY,
        machineId,
        machineLabel: machineLabel(machineId),
        machineTransitionId: "h02-audit-handoff",
        member: route.member,
        taskId,
        authorizationId: authId,
        challengeId,
        ...times,
      };
      items.push({
        ...common,
        sha256,
        capturedAt: times.checkedAt,
        sourceKind,
      });
      receipts.push({
        ...common,
        receiptId: `${taskId}|${route.platform}|${machineId}`,
        checkedAt: times.checkedAt,
        sourceKind: receiptSource,
        originalSha256: sha256,
        originalGroupId: "oc_ops_original",
        dispatchMessageId: `m-dispatch-${slot}-${route.storeId}-${platformTag}`,
        receiptMessageId: `m-receipt-${slot}-${route.storeId}-${platformTag}`,
        originalReadbackMessageId: `m-readback-${slot}-${route.storeId}-${platformTag}`,
        forwarded: false,
        legacyJob: false,
        reviewer: "03",
        reviewIndependent: true,
        independentReview: "passed",
        live,
        ads: "无异常",
        reviewStatus: "无新增",
        storeVerified: route.sharedLogin ? true : undefined,
        receiptText: receiptText(taskId, times.checkedAt, route.platform, live, "无异常", "无新增"),
      });
    }
  }
  const bundle = {
    format: INPUT_V2,
    inputKind,
    windows: [...WINDOWS],
    machineTransition: machineTransition(),
    originalIndex: {
      format: INDEX_V2,
      sourceKind,
      machineTransitionId: "h02-audit-handoff",
      indexedAt: "2026-12-22T18:30+08:00",
      items,
    },
    receipts,
    liveSessions: [],
    reports: [
      {
        kind: "daily-report",
        storeId: "S1",
        businessDay: DAY,
        collectedAt: "2026-12-22T18:30+08:00",
        tradeDay: "2026-12-21",
        sourceVersion: "ops-report-v1",
      },
    ],
    accountTotals: [
      {accountAlias: "partyking", brand: "PARTYKING", scope: "account-total"},
    ],
  };
  return Object.assign(bundle, overrides.bundle ?? {});
}

function runCli(bundle, extraArgs = []) {
  const dir = mkdtempSync(join(tmpdir(), "prism-h02-audit-"));
  const file = join(dir, "input.json");
  writeFileSync(file, JSON.stringify(bundle));
  const result = spawnSync(process.execPath, [cli, "--input", file, "--json", ...extraArgs], {encoding: "utf8"});
  let report = null;
  try { report = JSON.parse(result.stdout); } catch { report = null; }
  return {result, report, file};
}

function cellReceipt(bundle, windowIndex, storeId, platform = "抖音来客") {
  return bundle.receipts.find((row) => row.windowStart === WINDOWS[windowIndex] && row.storeId === storeId && row.platform === platform);
}
function cellOriginal(bundle, receipt) {
  return bundle.originalIndex.items.find((row) => row.windowStart === receipt.windowStart && row.storeId === receipt.storeId && row.platform === receipt.platform);
}

test("G05/H02 样本格式文件存在且声明 v2、30 格、机器分轨与分列规则", () => {
  const text = readFileSync(join(root, "tests/fixtures/prism1222-g05/FORMAT.md"), "utf8");
  assert.match(text, /prism-ops-window-audit-input\/v2/);
  assert.match(text, /30 条/);
  assert.match(text, /与十路分列/);
  assert.match(text, /PARTYKING 共用汇总不分摊/);
  assert.match(text, /machineTransition/);
  assert.match(text, /084/);
  assert.match(text, /Lenovo/);
  assert.match(text, /businessAccepted=false/);
});

test("H02 跨切换三窗均齐的离线夹具只输出模拟：首窗 084，生效时刻起 Lenovo", () => {
  const bundle = buildBundle();
  assert.equal(bundle.receipts.length, 30);
  const report = auditWindowBundle(bundle);
  assert.equal(report.cells.length, 30);
  assert.equal(report.coverage.cellsComplete, 30);
  assert.equal(report.coverage.routesPresent, 10);
  assert.equal(report.verdict, "simulation");
  assert.equal(report.businessAccepted, false);
  assert.equal(report.simulationOnly, true);
  assert.equal(report.fieldVerified, false);
  assert.equal(new Set(report.cells.filter((c) => c.windowStart === WINDOWS[0]).map((c) => c.machineId)).has("084"), true);
  assert.deepEqual([...new Set(report.cells.filter((c) => c.windowStart !== WINDOWS[0]).map((c) => c.machineId))], ["Lenovo"]);
  assert.equal(report.reports[0].fillsWindowCell, false);
  assert.equal(report.accountTotals[0].attributedToStore, false);
  const cliRun = runCli(bundle);
  assert.equal(cliRun.result.status, 0, cliRun.result.stderr);
  assert.equal(cliRun.report.verdict, "simulation");
  assert.equal(cliRun.report.businessAccepted, false);
});

test("H02 v1 输入不再能冒充当前验收，必须迁移到 v2", () => {
  const bundle = buildBundle();
  bundle.format = "prism-ops-window-audit-input/v1";
  const report = auditWindowBundle(bundle);
  assert.equal(report.exitCode, 2);
  assert.match(report.reason, /v2|format/);
});

test("H02 缺经核切换记录、未核验、同机或泛称身份都是输入错误", () => {
  for (const mutate of [
    (b) => { delete b.machineTransition; },
    (b) => { b.machineTransition.verificationStatus = "unverified"; },
    (b) => { b.machineTransition.verifiedAtMs = b.machineTransition.effectiveAtMs - 1; },
    (b) => { b.machineTransition.next.machineId = "084"; },
    (b) => { b.machineTransition.next.machineId = "windows"; },
    (b) => { b.machineTransition.legacy.hostDeviceIds = ["shared-win"]; b.machineTransition.next.hostDeviceIds = ["shared-win"]; },
    (b) => { b.machineTransition.evidenceRef = ""; },
  ]) {
    const bundle = buildBundle();
    mutate(bundle);
    const report = auditWindowBundle(bundle);
    assert.equal(report.exitCode, 2, report.reason);
    assert.match(report.reason, /切换|核验|泛称|相异|证据/);
  }
});

test("H02 机器身份逐格绑定切换侧：错机、泛称和切换号不符必须失败", () => {
  const wrongLegacy = buildBundle();
  const first = cellReceipt(wrongLegacy, 0, "S1");
  first.machineId = "Lenovo";
  cellOriginal(wrongLegacy, first).machineId = "Lenovo";
  const legacyReport = auditWindowBundle(wrongLegacy);
  assert.equal(legacyReport.ok, false);
  assert.ok(legacyReport.findings.some((item) => item.code === "machine-side" || item.code === "wrong-machine"));

  const wrongNext = buildBundle();
  const second = cellReceipt(wrongNext, 1, "S1");
  second.machineId = "084";
  cellOriginal(wrongNext, second).machineId = "084";
  const nextReport = auditWindowBundle(wrongNext);
  assert.equal(nextReport.ok, false);
  assert.ok(nextReport.findings.some((item) => item.code === "machine-side" || item.code === "wrong-machine"));

  const generic = buildBundle();
  const row = cellReceipt(generic, 1, "S1");
  row.machineId = "windows";
  cellOriginal(generic, row).machineId = "windows";
  const genericReport = auditWindowBundle(generic);
  assert.equal(genericReport.ok, false);
  assert.ok(genericReport.findings.some((item) => item.code === "machine-identity" || item.code === "wrong-machine"));

  const wrongTransition = buildBundle();
  const tr = cellReceipt(wrongTransition, 1, "S1");
  tr.machineTransitionId = "other-transition";
  const trReport = auditWindowBundle(wrongTransition);
  assert.equal(trReport.ok, false);
  assert.ok(trReport.findings.some((item) => item.code === "machine-transition"));
});

test("H02 授权、挑战、业务日、原群派单/回执/原件回读任一缺失都不得计格", () => {
  const required = [
    ["authorizationId", "missing-authorization"],
    ["challengeId", "missing-challenge"],
    ["businessDay", "missing-business-day"],
    ["originalGroupId", "missing-original-group"],
    ["dispatchMessageId", "missing-dispatch"],
    ["receiptMessageId", "missing-receipt-message"],
    ["originalReadbackMessageId", "missing-original-readback"],
  ];
  for (const [field, code] of required) {
    const bundle = buildBundle();
    delete cellReceipt(bundle, 0, "S1")[field];
    const report = auditWindowBundle(bundle);
    assert.equal(report.ok, false, field);
    assert.ok(report.findings.some((item) => item.code === code), `${field}: ${JSON.stringify(report.findings.filter((f)=>f.cell))}`);
  }
});

test("H02 回执与原件索引的授权号、挑战号、机器身份和原群引用必须一致", () => {
  for (const field of ["authorizationId", "challengeId", "machineId", "machineTransitionId"]) {
    const bundle = buildBundle();
    const receipt = cellReceipt(bundle, 0, "S1");
    cellOriginal(bundle, receipt)[field] = `${receipt[field]}-mismatch`;
    const report = auditWindowBundle(bundle);
    assert.equal(report.ok, false, field);
    assert.ok(report.findings.some((item) => item.code === "original-mismatch" || item.code === "hash-mismatch"), field);
  }
});

test("H02 授权/挑战/切换号按大小写精确一致，不得靠大小写变体绕过重放检查", () => {
  const bundle = buildBundle();
  const receipt = cellReceipt(bundle, 0, "S1");
  const original = cellOriginal(bundle, receipt);
  original.challengeId = receipt.challengeId.toLowerCase();
  const report = auditWindowBundle(bundle);
  assert.equal(report.ok, false);
  assert.ok(report.findings.some((item) => item.code === "original-mismatch"));
});

test("H02 挑战号不得跨窗/跨机重放；同一挑战只能在同一逻辑格内一致出现", () => {
  const bundle = buildBundle();
  const first = cellReceipt(bundle, 0, "S1");
  const second = cellReceipt(bundle, 1, "S1");
  second.challengeId = first.challengeId;
  cellOriginal(bundle, second).challengeId = first.challengeId;
  const report = auditWindowBundle(bundle);
  assert.equal(report.ok, false);
  assert.ok(report.findings.some((item) => item.code === "challenge-replay"));
});

test("H02 原件哈希不得跨窗重放；重复 receiptId 和切换前后双接单都失败", () => {
  const hashReplay = buildBundle();
  const first = cellReceipt(hashReplay, 0, "S1");
  const second = cellReceipt(hashReplay, 1, "S1");
  second.originalSha256 = first.originalSha256;
  cellOriginal(hashReplay, second).sha256 = first.originalSha256;
  const hashReport = auditWindowBundle(hashReplay);
  assert.equal(hashReport.ok, false);
  assert.ok(hashReport.findings.some((item) => item.code === "index-duplicate-hash" || item.code === "artifact-replay"));

  const duplicated = buildBundle();
  const base = duplicated.receipts[0];
  duplicated.receipts.push({...base, receiptId: "dup-h02-receipt"});
  const dupReport = auditWindowBundle(duplicated);
  assert.equal(dupReport.ok, false);
  assert.ok(dupReport.findings.some((item) => item.code === "duplicate-cell"));

  const crossMachine = buildBundle();
  const row = crossMachine.receipts[0];
  crossMachine.receipts.push({...row, receiptId: "cross-machine-double", machineId: "Lenovo"});
  const crossReport = auditWindowBundle(crossMachine);
  assert.equal(crossReport.ok, false);
  assert.ok(crossReport.findings.some((item) => item.code === "duplicate-cell" || item.code === "cross-machine-duplicate"));
});

test("H02 PARTYKING 共享登录串行执行可通过，时间重叠必须失败", () => {
  const good = buildBundle();
  const goodReport = auditWindowBundle(good);
  assert.equal(goodReport.findings.some((item) => item.code === "shared-login-overlap"), false);

  const overlap = buildBundle();
  const s5 = cellReceipt(overlap, 0, "S5");
  const s6 = cellReceipt(overlap, 0, "S6");
  s6.executionStartedAt = s5.executionStartedAt;
  s6.checkedAt = s5.checkedAt;
  const report = auditWindowBundle(overlap);
  assert.equal(report.ok, false);
  assert.ok(report.findings.some((item) => item.code === "shared-login-overlap"));
  assert.equal(runCli(overlap).result.status, 1);
});

test("H02 直播优先会话与经营执行时间重叠必须失败，不重叠不误判", () => {
  const bundle = buildBundle();
  const first = cellReceipt(bundle, 0, "S1");
  bundle.liveSessions.push({
    sessionId: "live-h02-1",
    machineId: "084",
    startedAt: first.executionStartedAt,
    endedAt: first.checkedAt,
    state: "active",
    priority: "live-special",
  });
  const report = auditWindowBundle(bundle);
  assert.equal(report.ok, false);
  assert.ok(report.findings.some((item) => item.code === "live-preemption"));

  const clear = buildBundle();
  clear.liveSessions.push({
    sessionId: "live-h02-outside",
    machineId: "084",
    startedAt: "2026-12-22T17:40+08:00",
    endedAt: "2026-12-22T17:49+08:00",
    state: "ended",
    priority: "live-special",
  });
  const clearReport = auditWindowBundle(clear);
  assert.equal(clearReport.findings.some((item) => item.code === "live-preemption"), false);
});

test("H02 缺执行人、错业务日、挑战时间窗外执行都必须失败", () => {
  const missingMember = buildBundle();
  delete cellReceipt(missingMember, 0, "S1").member;
  const memberReport = auditWindowBundle(missingMember);
  assert.equal(memberReport.ok, false);
  assert.ok(memberReport.findings.some((item) => item.code === "wrong-member" || item.code === "missing-executor"));

  const wrongDay = buildBundle();
  const row = cellReceipt(wrongDay, 0, "S1");
  row.businessDay = "2026-12-21";
  cellOriginal(wrongDay, row).businessDay = "2026-12-21";
  const dayReport = auditWindowBundle(wrongDay);
  assert.equal(dayReport.ok, false);
  assert.ok(dayReport.findings.some((item) => item.code === "wrong-business-day"));

  const expired = buildBundle();
  const ex = cellReceipt(expired, 0, "S1");
  ex.checkedAt = ex.challengeExpiresAt;
  const exReport = auditWindowBundle(expired);
  assert.equal(exReport.ok, false);
  assert.ok(exReport.findings.some((item) => item.code === "challenge-window" || item.code === "late-or-wrong-time"));
});

test("G05 九路漏一、重复格、错店、迟到仍按原十路规则失败", () => {
  const missing = buildBundle({omitRoute: "S6|抖音来客"});
  const missingReport = auditWindowBundle(missing);
  assert.equal(missingReport.coverage.routesPresent, 9);
  assert.equal(missingReport.ok, false);
  assert.ok(missingReport.findings.some((item) => item.code === "nine-routes"));

  const wrongStore = buildBundle();
  wrongStore.receipts[0] = {...wrongStore.receipts[0], storeId: "S2", entity: "奥特莱斯店", member: "07"};
  const storeReport = auditWindowBundle(wrongStore);
  assert.equal(storeReport.ok, false);
  assert.ok(storeReport.findings.some((item) => ["wrong-store", "missing-cell", "wrong-member"].includes(item.code)));

  const late = buildBundle();
  late.receipts[0] = {...late.receipts[0], checkedAt: WINDOWS[1]};
  const lateReport = auditWindowBundle(late);
  assert.equal(lateReport.ok, false);
  assert.ok(lateReport.findings.some((item) => item.code === "late-or-wrong-time"));
});

test("G05 共享登录验店/账号合计、转发、旧作业、来源和03独审规则不回退", () => {
  const unverified = buildBundle();
  cellReceipt(unverified, 0, "S5").storeVerified = false;
  assert.ok(auditWindowBundle(unverified).findings.some((item) => item.code === "shared-login"));

  const forwarded = buildBundle();
  forwarded.receipts[1].forwarded = true;
  forwarded.receipts[1].sourceKind = "forwarded";
  assert.ok(auditWindowBundle(forwarded).findings.some((item) => item.code === "forwarded"));

  const legacy = buildBundle();
  legacy.receipts[2].legacyJob = true;
  legacy.receipts[2].sourceKind = "legacy-job";
  legacy.receipts[2].attributedFromTaskId = "OPS-20261221-2300-S1";
  assert.ok(auditWindowBundle(legacy).findings.some((item) => item.code === "legacy-job"));

  const failedReview = buildBundle();
  failedReview.receipts[0].independentReview = "failed";
  assert.ok(auditWindowBundle(failedReview).findings.some((item) => item.code === "review-failed"));

  const unknownSource = buildBundle();
  unknownSource.receipts[0].sourceKind = "mystery-source";
  assert.ok(auditWindowBundle(unknownSource).findings.some((item) => item.code === "unknown-source"));
});

test("G05 缺有效现场来源明确无法验证；现场索引一致仍不得宣布业务验收", () => {
  const invalid = buildBundle({inputKind: "field-index"});
  invalid.originalIndex.sourceKind = "offline-fixture";
  invalid.originalIndex.items = invalid.originalIndex.items.map((item) => ({...item, sourceKind: "offline-fixture"}));
  const invalidReport = auditWindowBundle(invalid);
  assert.equal(invalidReport.verdict, "cannot-verify");
  assert.equal(invalidReport.cannotVerify, true);
  assert.equal(runCli(invalid).result.status, 1);

  const field = buildBundle({inputKind: "field-index"});
  const report = auditWindowBundle(field);
  assert.equal(report.coverage.cellsComplete, 30);
  assert.equal(report.verdict, "index-consistent");
  assert.equal(report.fieldVerified, true);
  assert.equal(report.businessAccepted, false);
  assert.match(report.reason, /不得宣布业务验收/);
});

test("G05 用法错误与敏感字段返回 2；CLI 表格含 30 格", () => {
  const missing = spawnSync(process.execPath, [cli, "--json"], {encoding: "utf8"});
  assert.equal(missing.status, 2);
  const sensitive = buildBundle();
  sensitive.receipts[0].note = "token=abcd";
  assert.equal(auditWindowBundle(sensitive).exitCode, 2);
  assert.equal(runCli(sensitive).result.status, 2);

  const bundle = buildBundle();
  const dir = mkdtempSync(join(tmpdir(), "prism-h02-table-"));
  const file = join(dir, "input.json");
  writeFileSync(file, JSON.stringify(bundle));
  const result = spawnSync(process.execPath, [cli, "--input", file], {encoding: "utf8"});
  assert.equal(result.status, 0);
  assert.match(result.stdout, /十路三窗独立验收/);
  assert.match(result.stdout, /报表（与十路分列/);
  assert.match(result.stdout, /账号合计（不分摊到分店）/);
  assert.match(result.stdout, /"verdict": "simulation"/);
  const cellLines = result.stdout.split("\n").filter((line) => /^2026-12-22T(?:17|18):\d\d\+08:00\s+S[1-6]\s+/.test(line));
  assert.equal(cellLines.length, 30);
});

test("H02 原件采集必须严格晚于挑战签发，且不得晚于回执检查时间", () => {
  for (const mutate of [
    (original) => { original.capturedAt = original.challengeIssuedAt; },
    (original) => {
      const start = parseBeijingMinute(original.windowStart);
      original.capturedAt = formatBeijingMinute(start + 5 * 60_000);
    },
  ]) {
    const bundle = buildBundle();
    const receipt = cellReceipt(bundle, 1, "S1", "抖音来客");
    const original = cellOriginal(bundle, receipt);
    mutate(original);
    const report = auditWindowBundle(bundle);
    assert.notEqual(report.verdict, "simulation");
    assert.ok(
      report.findings.some((item) => item.code === "original-capture-order"),
      JSON.stringify(report.findings.filter((item) => item.cell?.includes("S1") || item.message.includes("S1")).slice(0, 8)),
    );
  }
});
