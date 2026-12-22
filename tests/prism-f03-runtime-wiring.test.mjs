import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {build} from "esbuild";

const opsReport = fs.readFileSync(new URL("../src-tauri/src/session_manager/ops_report.rs", import.meta.url), "utf8");
const opsUi = fs.readFileSync(new URL("../src/prism-ops-schedule.ts", import.meta.url), "utf8");
const cloudRunner = fs.readFileSync(new URL("../src/prism-cloud-runner.ts", import.meta.url), "utf8");

test("F03 实链接线：ops_report 状态输出必须携带三轮十路30格异常投影", () => {
  assert.match(opsReport, /fn\s+anomaly_grid_json\s*\(/, "ops_report 必须实现 anomaly_grid_json");
  assert.match(opsReport, /"anomalyGrid"|anomaly_grid_json\(&state,\s*now\)/, "status_json/ops_report 返回必须暴露 anomalyGrid");
  assert.match(opsReport, /OPS_TEN_ROUTE_COUNT|routeCount/, "投影必须按十路计数");
});

test("F03 实链接线：主聊模型派发执行无变化不调用、未决不重发", () => {
  assert.match(opsReport, /unchanged_no_model_call|事实摘要无变化/, "派发边界必须有无变化跳过闸");
  assert.match(opsReport, /queue_main_batch[\s\S]{0,700}open_task\(&batch\.status\)/, "queue_main_batch 必须拦截同类未决批次重发");
});

test("F03 实链接线：无变化闸门必须使用去时间戳事实指纹，不能被检查时间/任务号永远绕过", () => {
  assert.match(opsReport, /fn\s+receipt_fact_fingerprint\s*\(/, "ops_report 必须构造稳定事实指纹");
  assert.match(opsReport, /batch\.fact_fingerprint\s*==\s*fact_fingerprint/, "无变化比较必须使用 fact_fingerprint");
  assert.match(opsReport, /fact_fingerprint:\s*String/, "OpsMainBatch 必须持久化 fact_fingerprint");
  const sched = fs.readFileSync(new URL("../src-tauri/src/session_manager/ops_schedule.rs", import.meta.url), "utf8");
  assert.match(sched, /pub\s+fn\s+coverage_fingerprint\s*\(/, "ops_schedule 必须提供 coverage_fingerprint");
});

test("F03 面板接线：ops 调度面板消费 anomalyGrid，不把 30 格只留在隐藏状态", () => {
  assert.match(opsUi, /anomalyGrid/, "prism-ops-schedule 必须读取/展示 anomalyGrid 摘要");
});

test("F03 浏览器回归：云端只读 runner 的动作契约没有关闭/强退用户浏览器能力", () => {
  const actionType = cloudRunner.match(/export type CloudAction\s*=\s*([\s\S]*?);/);
  assert.ok(actionType, "CloudAction 类型必须存在");
  assert.doesNotMatch(actionType[1], /close|quit|kill|terminate|force/i);
  assert.match(cloudRunner, /user_takeover/);
  assert.match(cloudRunner, /identity_conflict/);
});

test("F03 浏览器回归：既有一店一环境/共登录复核路径保持可打包", async () => {
  const bundled = await build({stdin: {
    contents: 'export * from "./src/prism-cloud-runner"; export * from "./src/prism-cloud-guard";',
    resolveDir: process.cwd(),
  }, bundle: true, write: false, platform: "node", format: "esm"});
  assert.ok(bundled.outputFiles[0].contents.length > 1000);
});
