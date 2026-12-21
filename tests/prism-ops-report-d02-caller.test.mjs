import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HISTORICAL_710_MISSING_SAMPLE,
  HISTORICAL_710_SAMPLE,
  consumeOpsReportStatus,
} from "../src/prism-ops-report-d02.ts";

test("D02 调用路径：prism_ops_report → status_json → consumeOpsReportStatus", () => {
  const rust = readFileSync(new URL("../src-tauri/src/session_manager/ops_report.rs", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../src/prism-ops-schedule.ts", import.meta.url), "utf8");
  assert.match(rust, /fn status_json/);
  assert.match(rust, /production_report_clock/);
  assert.match(rust, /consume_historical_ops_reports/);
  assert.match(rust, /"historicalConsume"/);
  assert.match(ui, /invoke<OpsStatus>\("prism_ops_report"/);
  assert.match(ui, /consumeOpsReportStatus\(r\)/);
});

test("D02 正例：报表消费方读到四分字段并识别 7/10 三项", () => {
  const consumed = consumeOpsReportStatus({
    eveningReport: {
      generatedAt: 1,
      businessDay: "2026-07-10",
      collectedAt: "2026-07-11T09:15+08:00",
      tradeDay: "2026-07-10",
      sourceVersion: "ops-evening-v1",
      missingStores: 1,
    },
    historicalRows: [HISTORICAL_710_SAMPLE],
  });
  assert.equal(consumed.clocks?.businessDay, "2026-07-10");
  assert.equal(consumed.clocks?.collectedAt, "2026-07-11T09:15+08:00");
  assert.equal(consumed.clocks?.tradeDay, "2026-07-10");
  assert.equal(consumed.clocks?.sourceVersion, "ops-evening-v1");
  assert.equal(consumed.historical[0].action, "ready");
  assert.equal(consumed.missingFilledZero, false);
});

test("D02 反例：缺报不填零，已交不重复回传", () => {
  const missing = consumeOpsReportStatus({ historicalRows: [HISTORICAL_710_MISSING_SAMPLE] });
  assert.equal(missing.historical[0].action, "hold");
  const dup = consumeOpsReportStatus({
    historicalRows: [HISTORICAL_710_SAMPLE],
    submittedKeys: ["苏杭汇|抖音来客|2026-07-10|hist-r76-v4"],
  });
  assert.equal(dup.historical[0].action, "skip_duplicate");
});
