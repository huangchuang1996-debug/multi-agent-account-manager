import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (path) => readFileSync(join(here, "..", path), "utf8");

test("H04 生产调用链覆盖观察、调度、收尾，不再只有 setter 定义", () => {
  const devices = read("src/prism-devices.ts");
  const schedule = read("src/prism-ops-schedule.ts");
  const bridge = read("src/prism-h04-phone-integration.ts");
  assert.match(bridge, /setG07Observation\(/);
  assert.match(bridge, /setG07RetryTasks\(/);
  assert.match(bridge, /setG07RetryObservations\(/);
  assert.match(bridge, /planG07WrapUp\(/);
  assert.match(devices, /buildG07Observation/);
  assert.match(devices, /executeG07WrapUp/);
  assert.match(devices, /g07-observe/);
  assert.match(devices, /g07-stop-projection/);
  assert.match(devices, /g07-wrap-home/);
  assert.match(devices, /data-owner-unlocked05/);
  assert.match(schedule, /installG07RetrySnapshot/);
  assert.match(schedule, /tickPersistedG07Retries/);
  assert.match(schedule, /resolveG07ExecutorHost/);
  assert.match(schedule, /data-g07-import/);
});

test("H04 Rust 设备后端使用官方黑屏/只看参数，收尾先停本任务投映再 Home 并回读", () => {
  const rust = read("src-tauri/src/prism_devices.rs");
  assert.match(rust, /--turn-screen-off/);
  assert.match(rust, /--no-power-on/);
  assert.match(rust, /--no-control/);
  assert.match(rust, /g07-observe/);
  assert.match(rust, /g07-stop-projection/);
  assert.match(rust, /g07-wrap-home/);
  assert.match(rust, /KEYCODE_HOME/);
  assert.match(rust, /launcher/);
  const claimBranch = rust.indexOf('if action == "claim"');
  assert.notEqual(claimBranch, -1);
  const observedFacts = rust.indexOf("observed_claim_facts", claimBranch);
  const leaseClaim = rust.indexOf("claim_device_lease", claimBranch);
  assert.ok(observedFacts > claimBranch && leaseClaim > observedFacts, "05 后端领取必须先读真实连接/锁屏观测，不得硬编码 connected/locked");
  const wrap = rust.indexOf('"g07-wrap-home"');
  assert.notEqual(wrap, -1);
  const stop = rust.indexOf("stop_g07_projections", wrap);
  const home = rust.indexOf("KEYCODE_HOME", wrap);
  assert.ok(stop > wrap && home > stop, "后端收尾必须先撤本任务投映再执行 Home");
  for (const forbidden of [
    "--tcpip", "--record", "--tunnel-forward", "KEYCODE_WAKEUP", "KEYCODE_MENU", "swipe", "0.0.0.0",
  ]) {
    assert.equal(rust.includes(forbidden), false, `不得新增远控/录屏/绕锁能力：${forbidden}`);
  }
});

test("H04 F04 竞品链显式区分主动停控、锁屏和物理黑屏，仍保留 05→03→01/04 交接", () => {
  const mobile = read("src/prism-mobile-competitor.ts");
  const business = read("src/prism-business.ts");
  const panel = read("src/prism-competitor-panel.ts");
  assert.match(mobile, /physicalPanelOff/);
  assert.match(mobile, /stopControlRequested/);
  assert.match(mobile, /用户收回/);
  assert.match(mobile, /锁屏/);
  assert.match(business, /competitorTopicHandoff/);
  assert.match(panel, /01\/04/);
  assert.match(panel, /03/);
});

test("H04 显示器脚本仍只改 VIDEOIDLE，不睡眠、不鼠标抖动、不阻止息屏", () => {
  const ps1 = read("scripts/prism-g07-display-idle.ps1");
  assert.match(ps1, /VIDEOIDLE/);
  for (const forbidden of ["SetThreadExecutionState", "mouse_event", "STANDBYIDLE", "HIBERNATEIDLE"]) {
    assert.equal(ps1.includes(forbidden), false, forbidden);
  }
});
