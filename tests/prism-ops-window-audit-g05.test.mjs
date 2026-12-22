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
  INPUT_FORMAT,
  INDEX_FORMAT,
} from "../scripts/prism-ops-window-audit.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "scripts/prism-ops-window-audit.mjs");
const WINDOWS = ["2026-12-22T10:00+08:00", "2026-12-22T10:10+08:00", "2026-12-22T10:20+08:00"];

function slotOf(windowStart) {
  const ms = parseBeijingMinute(windowStart);
  const d = new Date(ms + 8 * 3600000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}

function hashFor(windowStart, storeId, platform) {
  return sha256Hex(`g05-original|${windowStart}|${storeId}|${platform}`);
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

function buildBundle(overrides = {}) {
  const inputKind = overrides.inputKind ?? "offline-fixture";
  const sourceKind = inputKind === "field-index" ? "five-store-field-original" : "offline-fixture";
  const receiptSource = inputKind === "field-index" ? "member-direct" : "offline-fixture";
  const items = [];
  const receipts = [];
  for (const windowStart of WINDOWS) {
    const startMs = parseBeijingMinute(windowStart);
    const checkedAt = formatBeijingMinute(startMs + 4 * 60_000);
    for (const route of TEN_ROUTES) {
      if (overrides.omitRoute && overrides.omitRoute === `${route.storeId}|${route.platform}`) continue;
      const sha256 = hashFor(windowStart, route.storeId, route.platform);
      const taskId = `OPS-${slotOf(windowStart)}-${route.storeId}`;
      const live = liveOf(route.platform);
      items.push({
        sha256,
        storeId: route.storeId,
        entity: route.entity,
        platform: route.platform,
        windowStart,
        capturedAt: checkedAt,
        sourceKind,
        member: route.member,
        taskId,
        deviceAlias: "五店机",
      });
      receipts.push({
        receiptId: `${taskId}|${route.platform}`,
        taskId,
        member: route.member,
        storeId: route.storeId,
        entity: route.entity,
        platform: route.platform,
        deviceAlias: "五店机",
        windowStart,
        checkedAt,
        sourceKind: receiptSource,
        originalSha256: sha256,
        forwarded: false,
        legacyJob: false,
        reviewer: "03",
        reviewIndependent: true,
        independentReview: "passed",
        live,
        ads: "无异常",
        reviewStatus: "无新增",
        storeVerified: route.sharedLogin ? true : undefined,
        receiptText: receiptText(taskId, checkedAt, route.platform, live, "无异常", "无新增"),
      });
    }
  }
  const bundle = {
    format: INPUT_FORMAT,
    inputKind,
    windows: [...WINDOWS],
    originalIndex: {
      format: INDEX_FORMAT,
      sourceKind,
      deviceAlias: "五店机",
      indexedAt: "2026-12-22T10:30+08:00",
      items,
    },
    receipts,
    reports: [
      {
        kind: "daily-report",
        storeId: "S1",
        businessDay: "2026-12-22",
        collectedAt: "2026-12-22T10:30+08:00",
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
  const dir = mkdtempSync(join(tmpdir(), "prism-g05-"));
  const file = join(dir, "input.json");
  writeFileSync(file, JSON.stringify(bundle));
  const result = spawnSync(process.execPath, [cli, "--input", file, "--json", ...extraArgs], {encoding: "utf8"});
  let report = null;
  try { report = JSON.parse(result.stdout); } catch { report = null; }
  return {result, report, file};
}

test("G05 样本格式文件存在且声明 30 格与分列规则", () => {
  const text = readFileSync(join(root, "tests/fixtures/prism1222-g05/FORMAT.md"), "utf8");
  assert.match(text, /prism-ops-window-audit-input\/v1/);
  assert.match(text, /30 条/);
  assert.match(text, /与十路分列/);
  assert.match(text, /PARTYKING 共用汇总不分摊/);
  assert.match(text, /businessAccepted=false/);
});

test("G05 三轮均齐的离线夹具只输出模拟，不得宣布业务验收", () => {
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
  assert.match(report.reason, /只能输出模拟/);
  assert.equal(report.reports.length, 1);
  assert.equal(report.reports[0].fillsWindowCell, false);
  assert.equal(report.accountTotals.length, 1);
  assert.equal(report.accountTotals[0].attributedToStore, false);
  const cliRun = runCli(bundle);
  assert.equal(cliRun.result.status, 0);
  assert.equal(cliRun.report.verdict, "simulation");
  assert.equal(cliRun.report.businessAccepted, false);
});

test("G05 九路漏一必须显式失败", () => {
  const bundle = buildBundle({omitRoute: "S6|抖音来客"});
  assert.equal(bundle.receipts.length, 27);
  const report = auditWindowBundle(bundle);
  assert.equal(report.coverage.routesPresent, 9);
  assert.equal(report.ok, false);
  assert.equal(report.exitCode, 1);
  assert.ok(report.findings.some((item) => item.code === "nine-routes" && /十路漏一/.test(item.message)));
  assert.equal(report.businessAccepted, false);
  const cliRun = runCli(bundle);
  assert.equal(cliRun.result.status, 1);
});

test("G05 三十条重复一条必须失败", () => {
  const bundle = buildBundle();
  bundle.receipts.push({...bundle.receipts[0], receiptId: "dup-1"});
  assert.equal(bundle.receipts.length, 31);
  const report = auditWindowBundle(bundle);
  assert.equal(report.ok, false);
  assert.ok(report.findings.some((item) => item.code === "duplicate-cell"));
  const cliRun = runCli(bundle);
  assert.equal(cliRun.result.status, 1);
});

test("G05 错店与迟到必须失败", () => {
  const wrongStore = buildBundle();
  wrongStore.receipts[0] = {
    ...wrongStore.receipts[0],
    storeId: "S2",
    entity: "奥特莱斯店",
    member: "07",
  };
  const storeReport = auditWindowBundle(wrongStore);
  assert.equal(storeReport.ok, false);
  assert.ok(storeReport.findings.some((item) => item.code === "wrong-store" || item.code === "missing-cell" || item.code === "wrong-member"));

  const late = buildBundle();
  late.receipts[0] = {...late.receipts[0], checkedAt: "2026-12-22T10:10+08:00"};
  const lateReport = auditWindowBundle(late);
  assert.equal(lateReport.ok, false);
  assert.ok(lateReport.findings.some((item) => item.code === "late-or-wrong-time"));
  const cliRun = runCli(late);
  assert.equal(cliRun.result.status, 1);
});

test("G05 共享登录未重新验店或使用账号合计必须失败", () => {
  const unverified = buildBundle();
  const s5 = unverified.receipts.find((row) => row.storeId === "S5");
  s5.storeVerified = false;
  const unverifiedReport = auditWindowBundle(unverified);
  assert.equal(unverifiedReport.ok, false);
  assert.ok(unverifiedReport.findings.some((item) => item.code === "shared-login"));

  const merged = buildBundle();
  const s6 = merged.receipts.find((row) => row.storeId === "S6" && row.windowStart === WINDOWS[0]);
  s6.storeId = "PARTYKING";
  s6.usedAccountTotal = true;
  merged.accountTotals[0].storeId = "S6";
  const mergedReport = auditWindowBundle(merged);
  assert.equal(mergedReport.ok, false);
  assert.ok(mergedReport.findings.some((item) => item.code === "shared-login" || item.code === "wrong-store" || item.code === "account-total-split"));
  assert.equal(mergedReport.accountTotals[0].listedSeparately, true);
});

test("G05 转发与旧作业伪归属不得计入本人实操", () => {
  const forwarded = buildBundle();
  forwarded.receipts[1].forwarded = true;
  forwarded.receipts[1].sourceKind = "forwarded";
  const forwardedReport = auditWindowBundle(forwarded);
  assert.equal(forwardedReport.ok, false);
  assert.ok(forwardedReport.findings.some((item) => item.code === "forwarded"));

  const legacy = buildBundle();
  legacy.receipts[2].legacyJob = true;
  legacy.receipts[2].sourceKind = "legacy-job";
  legacy.receipts[2].attributedFromTaskId = "OPS-20261221-2300-S1";
  const legacyReport = auditWindowBundle(legacy);
  assert.equal(legacyReport.ok, false);
  assert.ok(legacyReport.findings.some((item) => item.code === "legacy-job"));
});

test("G05 缺有效现场来源时明确无法验证", () => {
  const bundle = buildBundle({inputKind: "field-index"});
  bundle.originalIndex.sourceKind = "offline-fixture";
  bundle.originalIndex.items = bundle.originalIndex.items.map((item) => ({...item, sourceKind: "offline-fixture"}));
  const report = auditWindowBundle(bundle);
  assert.equal(report.verdict, "cannot-verify");
  assert.equal(report.cannotVerify, true);
  assert.match(report.reason, /无法验证/);
  assert.equal(report.businessAccepted, false);
  const cliRun = runCli(bundle);
  assert.equal(cliRun.result.status, 1);
});

test("G05 现场索引一致仍不得宣布业务验收", () => {
  const bundle = buildBundle({inputKind: "field-index"});
  const report = auditWindowBundle(bundle);
  assert.equal(report.coverage.cellsComplete, 30);
  assert.equal(report.verdict, "index-consistent");
  assert.equal(report.businessAccepted, false);
  assert.equal(report.fieldVerified, true);
  assert.match(report.reason, /不得宣布业务验收/);
});

test("G05 用法错误与敏感字段返回 2", () => {
  const missing = spawnSync(process.execPath, [cli, "--json"], {encoding: "utf8"});
  assert.equal(missing.status, 2);
  const sensitive = buildBundle();
  sensitive.receipts[0].note = "token=abcd";
  const report = auditWindowBundle(sensitive);
  assert.equal(report.exitCode, 2);
  const cliRun = runCli(sensitive);
  assert.equal(cliRun.result.status, 2);
});

test("G05 明示 passed 且已知直接来源匹配原件才算齐", () => {
  const fixture = buildBundle();
  const fixtureReport = auditWindowBundle(fixture);
  assert.equal(fixtureReport.coverage.cellsComplete, 30);
  assert.equal(fixtureReport.cells[0].review.status, "passed");
  assert.equal(fixtureReport.cells[0].sourceKind, "offline-fixture");

  const field = buildBundle({inputKind: "field-index"});
  const fieldReport = auditWindowBundle(field);
  assert.equal(fieldReport.coverage.cellsComplete, 30);
  assert.equal(fieldReport.cells[0].review.status, "passed");
  assert.equal(fieldReport.cells[0].sourceKind, "member-direct");
  assert.equal(fieldReport.verdict, "index-consistent");
  assert.equal(fieldReport.businessAccepted, false);
});

test("G05 03 且 independent true 仍须拒绝 failed/missing/unknown 独审", () => {
  const failed = buildBundle();
  failed.receipts[0].reviewer = "03";
  failed.receipts[0].reviewIndependent = true;
  failed.receipts[0].independentReview = "failed";
  const failedReport = auditWindowBundle(failed);
  assert.equal(failedReport.ok, false);
  assert.equal(failedReport.cells[0].complete, false);
  assert.equal(failedReport.cells[0].review.status, "failed");
  assert.ok(failedReport.findings.some((item) => item.code === "review-failed"));
  assert.equal(runCli(failed).result.status, 1);

  const missing = buildBundle();
  delete missing.receipts[0].independentReview;
  const missingReport = auditWindowBundle(missing);
  assert.equal(missingReport.ok, false);
  assert.ok(missingReport.findings.some((item) => item.code === "review-missing"));

  const unknown = buildBundle();
  unknown.receipts[0].independentReview = "pending";
  const unknownReport = auditWindowBundle(unknown);
  assert.equal(unknownReport.ok, false);
  assert.ok(unknownReport.findings.some((item) => item.code === "review-unknown"));
});

test("G05 未知、缺失或非直接来源即使哈希匹配也拒绝", () => {
  const unknown = buildBundle();
  unknown.receipts[0].sourceKind = "mystery-source";
  const unknownReport = auditWindowBundle(unknown);
  assert.equal(unknownReport.ok, false);
  assert.equal(unknownReport.cells[0].complete, false);
  assert.ok(unknownReport.findings.some((item) => item.code === "unknown-source"));
  assert.equal(runCli(unknown).result.status, 1);

  const missing = buildBundle();
  missing.receipts[0].sourceKind = "";
  const missingReport = auditWindowBundle(missing);
  assert.equal(missingReport.ok, false);
  assert.ok(missingReport.findings.some((item) => item.code === "missing-source"));

  const originalUnknown = buildBundle();
  originalUnknown.originalIndex.items[0].sourceKind = "mystery-original";
  const originalReport = auditWindowBundle(originalUnknown);
  assert.equal(originalReport.ok, false);
  assert.ok(originalReport.findings.some((item) => item.code === "unknown-original-source" || item.code === "index-unknown-source"));

  const fieldNonDirect = buildBundle({inputKind: "field-index"});
  fieldNonDirect.receipts[0].sourceKind = "five-store-field-original";
  const fieldReport = auditWindowBundle(fieldNonDirect);
  assert.equal(fieldReport.ok, false);
  assert.ok(fieldReport.findings.some((item) => item.code === "non-direct-source"));
});

test("G05 CLI 默认可读表格含 30 格与分列标题", () => {
  const bundle = buildBundle();
  const dir = mkdtempSync(join(tmpdir(), "prism-g05-table-"));
  const file = join(dir, "input.json");
  writeFileSync(file, JSON.stringify(bundle));
  const result = spawnSync(process.execPath, [cli, "--input", file], {encoding: "utf8"});
  assert.equal(result.status, 0);
  assert.match(result.stdout, /十路三窗独立验收/);
  assert.match(result.stdout, /报表（与十路分列/);
  assert.match(result.stdout, /账号合计（不分摊到分店）/);
  assert.match(result.stdout, /"verdict": "simulation"/);
  const cellLines = result.stdout.split("\n").filter((line) => /^2026-12-22T10:\d\d\+08:00\s+S[1-6]\s+/.test(line));
  assert.equal(cellLines.length, 30);
});
