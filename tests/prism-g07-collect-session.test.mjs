import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  distinguishPanelAndLock,
  evaluateG07CollectGate,
  planG07DisplayIdle,
  planG07DisplayIdleRollback,
  planG07DisplayOffAfterIdle,
  planG07MirrorStart,
  planG07MissingConnectionRetry,
  planG07RestoreControl,
  planG07SessionStart,
  planG07SessionStop,
  planG07WrapUp,
  restoreG07RetryLedger,
  serializeG07RetryLedger,
  tickG07PhoneRetries,
  G07_RETRY_MS,
} from "../src/prism-g07-collect-session.ts";

const here = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse("2026-12-22T10:00:00+08:00");

function readyObs(over = {}) {
  return {
    now: NOW,
    taskId: "task-g07",
    holder: "05",
    controllerHost: "084",
    viewerHost: "Lenovo",
    phoneHost: "084",
    phoneHosts: ["084"],
    connected: true,
    locked: false,
    panelOff: true,
    panelOffMethod: "scrcpy-turn-screen-off",
    unlockedByOwner: true,
    identityKnown: true,
    foregroundPackage: "com.dianping.v1",
    pageKind: "public",
    lastAcceptedFrame: 3,
    controllerFrame: { host: "084", taskId: "task-g07", frameVersion: 4, at: NOW - 200 },
    viewerFrame: { host: "Lenovo", taskId: "task-g07", frameVersion: 4, at: NOW - 180 },
    dualChannel: "authorized-intranet",
    g01Ready: true,
    f04Claimed: true,
    ...over,
  };
}

function baseTask(over = {}) {
  return {
    businessDay: "2026-12-22",
    storeId: "S1",
    platform: "大众点评",
    taskId: "task-g07",
    deviceId: "mate50-hash",
    timeZone: "Asia/Shanghai",
    dueAt: NOW,
    status: "scheduled",
    retryCount: 0,
    ...over,
  };
}

test("panel off while unlocked is not lock and not offline", () => {
  const d = distinguishPanelAndLock({ locked: false, panelOff: true, connected: true });
  assert.equal(d.panelOffIsNotLock, true);
  assert.equal(d.panelOffIsNotOffline, true);
  assert.equal(d.screenOffRequestedStopsCollect, false);
  const gate = evaluateG07CollectGate(readyObs());
  assert.equal(gate.allowCollect, true);
  assert.equal(gate.transmit, true);
});

test("bright rebound, lock, stale frame, foreground leave, private, dual loss stop", () => {
  assert.ok(evaluateG07CollectGate(readyObs({ panelOff: false, panelOffMethod: "scrcpy-turn-screen-off" })).reasons.includes("panel_rebound"));
  assert.ok(evaluateG07CollectGate(readyObs({ locked: true })).reasons.includes("locked"));
  assert.ok(evaluateG07CollectGate(readyObs({
    controllerFrame: { host: "084", taskId: "task-g07", frameVersion: 3, at: NOW - 100 },
    viewerFrame: { host: "Lenovo", taskId: "task-g07", frameVersion: 3, at: NOW - 100 },
  })).reasons.includes("stale_frame"));
  assert.ok(evaluateG07CollectGate(readyObs({ foregroundPackage: "com.huawei.android.launcher", pageKind: "unknown" })).reasons.includes("not_target_foreground"));
  assert.ok(evaluateG07CollectGate(readyObs({ pageKind: "private", foregroundPackage: "com.tencent.mm" })).reasons.includes("private_content"));
  assert.ok(evaluateG07CollectGate(readyObs({ viewerFrame: undefined })).reasons.includes("dual_end_lost") || evaluateG07CollectGate(readyObs({ viewerFrame: undefined })).reasons.includes("no_trusted_dual_projection"));
  assert.equal(evaluateG07CollectGate(readyObs({ locked: true })).allowCollect, false);
});

test("fake black panel, two scrcpy instances, second controller, unknown screen fail closed", () => {
  assert.ok(evaluateG07CollectGate(readyObs({ panelOffMethod: "black-overlay" })).reasons.includes("fake_panel_off"));
  assert.ok(evaluateG07CollectGate(readyObs({ panelOffMethod: "brightness-min" })).reasons.includes("fake_panel_off"));
  assert.ok(evaluateG07CollectGate(readyObs({ dualChannel: "two-scrcpy-instances" })).reasons.includes("no_trusted_dual_projection"));
  assert.ok(evaluateG07CollectGate(readyObs({ holder: "02" })).reasons.includes("second_controller"));
  assert.ok(evaluateG07CollectGate(readyObs({ locked: null, panelOff: null })).reasons.includes("screen_unknown"));
  assert.equal(evaluateG07CollectGate(readyObs({ dualChannel: "none" })).fakeSuccess, false);
});

test("Mate50 mirror is gated; other models are not", () => {
  assert.equal(planG07MirrorStart("Pixel", null).allow, true);
  assert.equal(planG07MirrorStart("Mate 50 RS", null).allow, false);
  assert.equal(planG07MirrorStart("Mate 50 RS", readyObs()).allow, true);
});

test("wrap-up homes only when safe; otherwise records reason and never late-homes", () => {
  const ok = planG07WrapUp({
    outcome: "partial", stillOnAuthorizedPage: true, sameHost: true, locked: false,
    exclusive: true, connected: true, panelOff: true,
  });
  assert.equal(ok.home, true);
  assert.equal(ok.transmitDesktop, false);
  assert.equal(ok.keepPanelOff, true);
  assert.equal(ok.killApp, false);
  const revoked = planG07WrapUp({
    outcome: "cancelled", stillOnAuthorizedPage: true, sameHost: true, locked: false,
    exclusive: true, connected: true, panelOff: true, userReclaimed: true,
  });
  assert.equal(revoked.home, false);
  const late = planG07WrapUp({
    outcome: "failed", stillOnAuthorizedPage: true, sameHost: true, locked: false,
    exclusive: true, connected: true, panelOff: true, reconnectedLate: true,
  });
  assert.equal(late.home, false);
  assert.match(late.reason, /迟到/);
  const locked = planG07WrapUp({
    outcome: "completed", stillOnAuthorizedPage: true, sameHost: true, locked: true,
    exclusive: true, connected: true, panelOff: true,
  });
  assert.equal(locked.home, false);
});

test("missing connection retry: 29:59 wait, 30:00 run, no early run, one retry only", () => {
  const miss = planG07MissingConnectionRetry(baseTask(), {
    now: NOW, connected: false, locked: false, authorized: true, taskValid: true, executorId: "084",
  }, NOW);
  assert.equal(miss.action, "schedule_retry");
  assert.equal(miss.task.nextDueAt, NOW + G07_RETRY_MS);
  assert.equal(miss.task.businessDay, "2026-12-22");

  const early = planG07MissingConnectionRetry(miss.task, {
    now: NOW + G07_RETRY_MS - 1000, connected: true, locked: false, displayOn: false, authorized: true, taskValid: true, executorId: "084",
  }, NOW + G07_RETRY_MS - 1000);
  assert.equal(early.action, "wait");

  const due = planG07MissingConnectionRetry(miss.task, {
    now: NOW + G07_RETRY_MS, connected: true, locked: false, displayOn: false, authorized: true, taskValid: true, executorId: "084",
  }, NOW + G07_RETRY_MS);
  assert.equal(due.action, "run_retry");
  assert.equal(due.task.retryCount, 1);

  const stillOffline = planG07MissingConnectionRetry(miss.task, {
    now: NOW + G07_RETRY_MS, connected: false, locked: false, authorized: true, taskValid: true, executorId: "084",
  }, NOW + G07_RETRY_MS);
  assert.equal(stillOffline.action, "pending_access");
  assert.equal(stillOffline.task.status, "pending_access");
  assert.equal(stillOffline.task.nextDueAt, miss.task.nextDueAt);

  const again = planG07MissingConnectionRetry({ ...due.task, status: "waiting_retry", retryCount: 1 }, {
    now: NOW + G07_RETRY_MS + 1, connected: false, locked: false, authorized: true, taskValid: true, executorId: "084",
  }, NOW + G07_RETRY_MS + 1);
  assert.equal(again.action, "pending_access");
});

test("retry skips revoke, lock is not disconnect, dual executor does not double run", () => {
  const waiting = planG07MissingConnectionRetry(baseTask(), {
    now: NOW, connected: false, locked: false, authorized: true, taskValid: true, executorId: "084",
  }, NOW).task;
  assert.equal(planG07MissingConnectionRetry({ ...waiting, status: "revoked" }, {
    now: NOW + G07_RETRY_MS, connected: true, locked: false, displayOn: false, authorized: true, taskValid: true, executorId: "084",
  }, NOW + G07_RETRY_MS).action, "skip");
  assert.equal(planG07MissingConnectionRetry(baseTask(), {
    now: NOW, connected: true, locked: true, authorized: true, taskValid: true, executorId: "084",
  }, NOW).action, "blocked_locked");
  const claimed = planG07MissingConnectionRetry({ ...waiting, executorId: "Lenovo" }, {
    now: NOW + G07_RETRY_MS, connected: true, locked: false, displayOn: false, authorized: true, taskValid: true, executorId: "084",
  }, NOW + G07_RETRY_MS);
  assert.equal(claimed.action, "skip");
});

test("cross-day keeps original business day; restart uses persisted nextDueAt", () => {
  const miss = planG07MissingConnectionRetry(baseTask({ businessDay: "2026-12-22", dueAt: Date.parse("2026-12-22T23:50:00+08:00") }), {
    now: Date.parse("2026-12-22T23:50:00+08:00"), connected: false, locked: false, authorized: true, taskValid: true, executorId: "084",
  }, Date.parse("2026-12-22T23:50:00+08:00"));
  assert.equal(miss.task.businessDay, "2026-12-22");
  const afterMidnight = planG07MissingConnectionRetry(miss.task, {
    now: Date.parse("2026-12-23T00:20:00+08:00"), connected: true, locked: false, displayOn: false, authorized: true, taskValid: true, executorId: "084",
  }, Date.parse("2026-12-23T00:20:00+08:00"));
  assert.equal(afterMidnight.action, "run_retry");
  assert.equal(afterMidnight.task.businessDay, "2026-12-22");
});

test("tick merge does not busy-wait or rerun the full batch", () => {
  const task = baseTask();
  const key = [task.businessDay, task.storeId, task.platform, task.taskId, task.deviceId, task.timeZone].join("|");
  const once = tickG07PhoneRetries([task], { [key]: { now: NOW, connected: false, locked: false, authorized: true, taskValid: true, executorId: "084" } }, "084", NOW);
  const twice = tickG07PhoneRetries(once.tasks, { [key]: { now: NOW + 1000, connected: false, locked: false, authorized: true, taskValid: true, executorId: "Lenovo" } }, "Lenovo", NOW + 1000);
  assert.equal(once.busyWait, false);
  assert.equal(twice.fullBatchRerun, false);
  assert.equal(twice.tasks[0].nextDueAt, once.tasks[0].nextDueAt);
});

test("display idle 600s AC/DC, policy refuse, live priority, idempotent", () => {
  assert.equal(planG07DisplayIdle({ acTimeoutSec: 300, dcTimeoutSec: 120, sleepSec: 0, hibernateSec: 0 }).apply, true);
  assert.equal(planG07DisplayIdle({ acTimeoutSec: 600, dcTimeoutSec: 600, sleepSec: 0, hibernateSec: 0 }).idempotent, true);
  assert.equal(planG07DisplayIdle({ acTimeoutSec: 300, dcTimeoutSec: 300, sleepSec: 0, hibernateSec: 0, groupPolicyBlocks: true }).apply, false);
  assert.equal(planG07DisplayIdle({ acTimeoutSec: 300, dcTimeoutSec: 300, sleepSec: 0, hibernateSec: 0, liveTaskAlive: true }).apply, false);
  assert.equal(planG07DisplayIdle({ acTimeoutSec: 300, dcTimeoutSec: 300, sleepSec: 0, hibernateSec: 0 }).changeSleep, false);
  assert.equal(planG07DisplayIdle({ acTimeoutSec: 300, dcTimeoutSec: 300, sleepSec: 0, hibernateSec: 0 }).mouseJitter, false);
});

test("real call sites are wired and F04 conflict is explicit", () => {
  const devices = readFileSync(join(here, "../src/prism-devices.ts"), "utf8");
  const schedule = readFileSync(join(here, "../src/prism-ops-schedule.ts"), "utf8");
  const session = readFileSync(join(here, "../src/prism-g07-collect-session.ts"), "utf8");
  const h04Bridge = readFileSync(join(here, "../src/prism-h04-phone-integration.ts"), "utf8");
  assert.match(devices, /planG07MirrorStart/);
  assert.match(schedule, /summarizeG07Retries/);
  assert.match(schedule, /tickPersistedG07Retries/);
  assert.match(h04Bridge, /tickStoredG07RetriesIfObserved/);
  assert.match(session, /F04 claimHuaweiMate50RS/);
  assert.match(session, /--turn-screen-off/);
  const ps1 = readFileSync(join(here, "../scripts/prism-g07-display-idle.ps1"), "utf8");
  assert.match(ps1, /VIDEOIDLE/);
  assert.match(ps1, /effectiveMatch/);
  assert.equal(ps1.includes("SetThreadExecutionState"), false);
  assert.equal(ps1.includes("mouse_event"), false);
});

test("owner unlock missing, second start, stop twice, restore control", () => {
  assert.ok(evaluateG07CollectGate(readyObs({ unlockedByOwner: false })).reasons.includes("owner_unlock_missing"));
  const first = planG07SessionStart(null, readyObs());
  assert.equal(first.allow, true);
  const second = planG07SessionStart(first.session, readyObs());
  assert.equal(second.allow, false);
  assert.equal(second.reason, "session_already_started");
  const stop1 = planG07SessionStop(first.session);
  const stop2 = planG07SessionStop(stop1.session);
  assert.equal(stop1.transmit, false);
  assert.equal(stop2.idempotent, true);
  assert.equal(planG07RestoreControl(stop1.session, readyObs()).allow, false);
  const live = planG07SessionStart(null, readyObs());
  assert.equal(planG07RestoreControl(live.session, readyObs()).allow, true);
  assert.equal(planG07RestoreControl(live.session, readyObs({ userReclaimed: true })).allow, false);
});

test("wrap-up covers completed failed cancelled; collect-end retry skips finished work", () => {
  for (const outcome of ["completed", "failed", "cancelled"]) {
    const plan = planG07WrapUp({
      outcome, stillOnAuthorizedPage: true, sameHost: true, locked: false,
      exclusive: true, connected: true, panelOff: true,
    });
    assert.equal(plan.home, true);
    assert.equal(plan.stopTransmitFirst, true);
    assert.equal(plan.transmitDesktop, false);
  }
  assert.equal(planG07MissingConnectionRetry(baseTask({ status: "completed" }), {
    now: NOW, connected: true, locked: false, displayOn: false, authorized: true, taskValid: true, executorId: "084",
  }).action, "skip");
  assert.equal(planG07MissingConnectionRetry(baseTask({ status: "paused" }), {
    now: NOW, connected: true, locked: false, displayOn: false, authorized: true, taskValid: true, executorId: "084",
  }).action, "skip");
  assert.equal(planG07MissingConnectionRetry(baseTask({ status: "superseded" }), {
    now: NOW, connected: true, locked: false, displayOn: false, authorized: true, taskValid: true, executorId: "084",
  }).action, "skip");
});

test("restart restores persisted nextDueAt; dual trigger at 30:00 runs once", () => {
  const miss = planG07MissingConnectionRetry(baseTask(), {
    now: NOW, connected: false, locked: false, authorized: true, taskValid: true, executorId: "084",
  }, NOW);
  const restored = restoreG07RetryLedger(serializeG07RetryLedger([miss.task]));
  assert.equal(restored[0].nextDueAt, NOW + G07_RETRY_MS);
  assert.equal(restored[0].businessDay, "2026-12-22");
  const key = [miss.task.businessDay, miss.task.storeId, miss.task.platform, miss.task.taskId, miss.task.deviceId, miss.task.timeZone].join("|");
  const dueObs = { now: NOW + G07_RETRY_MS, connected: true, locked: false, displayOn: false, authorized: true, taskValid: true, executorId: "084" };
  const first = tickG07PhoneRetries(restored, { [key]: dueObs }, "084", NOW + G07_RETRY_MS);
  assert.equal(first.receipts[0].action, "run_retry");
  // P0 契约对齐：run_retry 领取后由执行器消费并持久化 executedAt——
  // 纯规划层测试显式补登消费证据，未验态的 verify_running 恢复路径由 P0 用例专测
  const consumed = first.tasks.map((t) => ({ ...t, executedAt: NOW + G07_RETRY_MS }));
  const secondHost = tickG07PhoneRetries(consumed, { [key]: { ...dueObs, executorId: "Lenovo" } }, "Lenovo", NOW + G07_RETRY_MS);
  assert.equal(secondHost.receipts[0].action, "skip");
  const secondSame = tickG07PhoneRetries(consumed, { [key]: dueObs }, "084", NOW + G07_RETRY_MS);
  assert.equal(secondSame.receipts[0].action, "skip");
});

test("display idle 599 stays on, 600 may off on AC and DC; rollback restores backup only", () => {
  assert.equal(planG07DisplayOffAfterIdle({ idleSec: 599, acTimeoutSec: 600, dcTimeoutSec: 600 }).displayOff, false);
  assert.equal(planG07DisplayOffAfterIdle({ idleSec: 600, acTimeoutSec: 600, dcTimeoutSec: 600 }).displayOff, true);
  assert.equal(planG07DisplayOffAfterIdle({ idleSec: 600, acTimeoutSec: 600, dcTimeoutSec: 600, onBattery: true }).displayOff, true);
  assert.equal(planG07DisplayOffAfterIdle({ idleSec: 600, acTimeoutSec: 600, dcTimeoutSec: 600, liveTaskAlive: true }).displayOff, false);
  const rolled = planG07DisplayIdleRollback({ scheme: "scheme-1", acTimeoutSec: 300, dcTimeoutSec: 120 });
  assert.equal(rolled.apply, true);
  assert.equal(rolled.acTimeoutSec, 300);
  assert.equal(rolled.dcTimeoutSec, 120);
  assert.equal(rolled.changeSleep, false);
  assert.equal(planG07DisplayIdleRollback(null).apply, false);
});
