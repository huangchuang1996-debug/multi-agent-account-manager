import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, writeFileSync, mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";

const panel = readFileSync("src/prism-ops-schedule.ts", "utf8");
const schedule = readFileSync("src-tauri/src/session_manager/ops_schedule.rs", "utf8");

async function loadPurePanel() {
  const stripped = panel
    .replace(/^import[\s\S]*?from\s+"[^"]+";\n/gm, "")
    .replace(/export function bindOpsSchedule[\s\S]*$/, "");
  const dir = mkdtempSync(join(tmpdir(), "prism-d01-panel-"));
  const file = join(dir, "prism-ops-schedule-pure.ts");
  writeFileSync(file, stripped);
  return import(pathToFileURL(file).href);
}

test("D01 源码声明六实体十路、S5/S6 串行且生产按钮关闭", () => {
  assert.match(schedule, /TEN_ROUTE_COUNT: usize = 10/);
  assert.match(schedule, /SIX_ENTITY_COUNT: usize = 6/);
  assert.match(schedule, /LEGACY_NINE_ROUTES/);
  assert.match(schedule, /fn s5_s6_must_serialize/);
  assert.match(schedule, /fn audit_ten_route_coverage/);
  assert.match(schedule, /fn production_schedule_buttons_enabled\(\) -> bool \{\n  false\n\}/);
  assert.match(schedule, /shared_login: Some\("partyking"\)/);
  assert.match(panel, /PRODUCTION_SCHEDULE_BUTTONS_ENABLED=false/);
  assert.match(panel, /生产巡检按钮本阶段保持关闭/);
  assert.match(panel, /split\.disabled=true/);
  assert.doesNotMatch(panel, /finally\{button\.disabled=false;split\.disabled=false\}/);
});

test("D01 十路齐全且现行来源不报警", async () => {
  const m = await loadPurePanel();
  assert.equal(m.TEN_ROUTES.length, 10);
  assert.equal(new Set(m.TEN_ROUTES.map(r => r.entity)).size, 6);
  assert.equal(m.tenRouteInventoryOk(), true);
  assert.equal(m.s5s6MustSerialize(), true);
  assert.equal(m.productionScheduleButtonsEnabled(), false);
  const observed = m.TEN_ROUTES.map(r => [r.storeId, r.platform]);
  const audit = m.auditTenRouteCoverage(observed, "ops-ten-route");
  assert.equal(audit.present, 10);
  assert.deepEqual(audit.missing, []);
  assert.equal(audit.alarm, null);
});

test("D01 十路漏一必须显式报警", async () => {
  const m = await loadPurePanel();
  const observed = m.TEN_ROUTES.slice(0, 9).map(r => [r.storeId, r.platform]);
  const audit = m.auditTenRouteCoverage(observed, "prism-ops-schedule");
  assert.equal(audit.present, 9);
  assert.equal(audit.missing.length, 1);
  assert.match(audit.alarm, /十路漏一/);
  assert.match(audit.alarm, new RegExp(audit.missing[0].replace("|", "\\|")));
});

test("D01 旧九路调度来源不得冒充现行十路", async () => {
  const m = await loadPurePanel();
  assert.equal(m.LEGACY_NINE_ROUTES.length, 9);
  assert.equal(m.classifyScheduleSource("prism-advisor-schedule"), "legacy-nine");
  assert.equal(m.classifyScheduleSource("expectedChannels"), "legacy-nine");
  assert.equal(m.classifyScheduleSource("advisorRoutes"), "current-ten");
  const audit = m.auditTenRouteCoverage(m.LEGACY_NINE_ROUTES, "prism-advisor-schedule");
  assert.equal(audit.sourceKind, "legacy-nine");
  assert.match(audit.alarm, /旧调度来源/);
  assert.ok(audit.unexpected.some(row => row.startsWith("PARTYKING|")));
  assert.ok(audit.missing.includes("S5|抖音来客"));
  assert.ok(audit.missing.includes("S6|抖音来客"));
});

test("D01 状态未回 S6 时按九路漏一报警", async () => {
  const m = await loadPurePanel();
  const observed = m.observedRoutesFromStatus({
    coverage: "已回 5/6 店；未回：S6",
    coverageRisk: [],
  });
  const audit = m.auditTenRouteCoverage(observed, m.scheduleSourceFromStatus({
    coverage: "已回 5/6 店；未回：S6",
    summary: "六店巡检",
  }));
  assert.equal(audit.present, 9);
  assert.match(audit.alarm, /十路漏一/);
  assert.ok(audit.missing.includes("S6|抖音来客"));
});

test("D01 生产启用动作被拒绝", async () => {
  const m = await loadPurePanel();
  assert.equal(m.PRODUCTION_SCHEDULE_BUTTONS_ENABLED, false);
  assert.match(panel, /action!=="status" && !productionScheduleButtonsEnabled\(\)/);
  assert.match(panel, /生产巡检按钮保持关闭/);
});
