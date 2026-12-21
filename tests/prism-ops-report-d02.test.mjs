import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HISTORICAL_710_MISSING_SAMPLE,
  HISTORICAL_710_SAMPLE,
  decideRetransmit,
  identifyThreeMetrics,
  parseHistoricalReportRow,
  parseMetric,
  stampFieldsDistinct,
  submitKey,
} from "../src/prism-ops-report-d02.ts";

test("D02 业务日、采集时间、交易日、来源版本分列保存", () => {
  const row = parseHistoricalReportRow(HISTORICAL_710_SAMPLE);
  assert.equal("error" in row, false);
  assert.equal(row.businessDay, "2026-07-10");
  assert.equal(row.collectedAt, "2026-07-11T09:15:00+08:00");
  assert.equal(row.tradeDay, "2026-07-10");
  assert.equal(row.sourceVersion, "hist-r76-v4");
  assert.equal(stampFieldsDistinct(row), true);
  assert.notEqual(row.businessDay, row.collectedAt);
});

test("D02 历史 7/10 报表样本识别三项", () => {
  const row = parseHistoricalReportRow(HISTORICAL_710_SAMPLE);
  assert.equal("error" in row, false);
  const identified = identifyThreeMetrics(row);
  assert.equal(identified.identified, true);
  assert.deepEqual(identified.items, ["exposure", "favorites", "reviews"]);
  assert.equal(row.exposure, 128);
  assert.equal(row.favorites, 6);
  assert.equal(row.reviews, 3);
});

test("D02 缺报不填零", () => {
  assert.equal(parseMetric(""), null);
  assert.equal(parseMetric("   "), null);
  assert.equal(parseMetric(null), null);
  const row = parseHistoricalReportRow(HISTORICAL_710_MISSING_SAMPLE);
  assert.equal("error" in row, false);
  assert.equal(row.missing, true);
  assert.equal(row.exposure, null);
  assert.equal(row.favorites, null);
  assert.equal(row.reviews, null);
  assert.notEqual(row.exposure, 0);
  const decision = decideRetransmit(row, new Set());
  assert.equal(decision.action, "hold");
});

test("D02 已交样本不重复回传", () => {
  const row = parseHistoricalReportRow(HISTORICAL_710_SAMPLE);
  assert.equal("error" in row, false);
  const first = decideRetransmit(row, new Set());
  assert.equal(first.action, "ready");
  const submitted = new Set([submitKey(row)]);
  const second = decideRetransmit(row, submitted);
  assert.equal(second.action, "skip_duplicate");
});

test("D02 混用采集时间与业务日必须拒绝", () => {
  const bad = parseHistoricalReportRow(
    "苏杭汇,抖音来客,2026-07-11T09:15:00+08:00,2026-07-11T09:15:00+08:00,2026-07-10,hist-r76-v4,128人,6,3",
  );
  assert.equal("error" in bad, true);
});

test("D02 真零保留，不得把未知改写成零", () => {
  assert.equal(parseMetric("0"), 0);
  assert.equal(parseMetric("0人"), 0);
  const row = parseHistoricalReportRow(
    "苏杭汇,抖音来客,2026-07-10,2026-07-11T09:15:00+08:00,2026-07-10,hist-r76-v4,0人,0,0",
  );
  assert.equal("error" in row, false);
  assert.equal(row.missing, false);
  assert.equal(row.exposure, 0);
});

test("D02 Rust 生产函数保留四分字段且缺报不填零", () => {
  const rust = readFileSync(new URL("../src-tauri/src/session_manager/ops_report.rs", import.meta.url), "utf8");
  for (const needle of [
    "pub struct OpsReportStamp",
    "business_day",
    "collected_at",
    "trade_day",
    "source_version",
    "parse_ops_report_metric",
    "parse_historical_ops_report_row",
    "decide_ops_report_retransmit",
    "HISTORICAL_710_SAMPLE",
  ]) {
    assert.equal(rust.includes(needle), true, needle);
  }
  assert.equal(rust.includes("Missing metrics stay None"), true);
});
