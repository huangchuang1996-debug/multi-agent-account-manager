import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

async function bundled(entry) {
  const out = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
  });
  return import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].contents).toString("base64"));
}
const {
  H04_PROJECTION_SCHEMA,
  H04_RETRY_SCHEMA,
  buildG07Observation,
  executeG07WrapUp,
  g07WrapRequestFromObservation,
  installG07RetrySnapshot,
  markG07RetryTaskStatus,
  tickPersistedG07Retries,
  upsertG07RetryObservation,
  readG07RetryStore,
  upsertG07RetryTask,
} = await bundled("src/prism-h04-phone-integration.ts");
const {
  claimHuaweiMate50RS,
  reclaimHuaweiCompetitorDevice,
} = await bundled("src/prism-mobile-competitor.ts");
import {
  evaluateG07CollectGate,
  retryKey,
  setG07RetryObservations,
  setG07RetryTasks,
} from "../src/prism-g07-collect-session.ts";

const NOW = Date.parse("2026-12-22T21:20:00+08:00");

function memoryStorage() {
  const rows = new Map();
  return {
    rows,
    getItem(key) { return rows.has(key) ? rows.get(key) : null; },
    setItem(key, value) { rows.set(key, String(value)); },
    removeItem(key) { rows.delete(key); },
  };
}

function projection(over = {}) {
  return {
    schema: H04_PROJECTION_SCHEMA,
    taskId: "task-h04",
    deviceId: "mate50-hash",
    g01DeviceIdHash: "g01-hash",
    controllerHost: "084",
    viewerHost: "Lenovo",
    phoneHost: "084",
    phoneHosts: ["084"],
    dualChannel: "authorized-intranet",
    singleController: true,
    viewerControl: false,
    panelOffMethod: "scrcpy-turn-screen-off",
    identityKnown: true,
    ownerUnlockedAttested: true,
    ownerAttestation: { seat: "05", method: "explicit-operator", at: NOW - 500 },
    controllerFrame: { host: "084", taskId: "task-h04", frameVersion: 8, at: NOW - 100, fake: false },
    viewerFrame: { host: "Lenovo", taskId: "task-h04", frameVersion: 8, at: NOW - 120, fake: false },
    ...over,
  };
}

function systemObservation(over = {}) {
  return {
    deviceId: "mate50-hash",
    connected: true,
    locked: false,
    displayOn: false,
    foregroundPackage: "com.dianping.v1",
    observedAtMs: NOW - 50,
    ...over,
  };
}

function g01Report(over = {}) {
  return {
    stop: false,
    stopReasons: [],
    f04Handover: { ready: true },
    screen: { locked: false, screenOff: true, distinguishedFromLock: true },
    foreground: { kind: "public", packageId: "com.dianping.v1" },
    devices: [{ idHash: "g01-hash", state: "device", transport: "usb" }],
    host: { userMatch: true },
    ...over,
  };
}

function retryTask(over = {}) {
  return {
    businessDay: "2026-12-22",
    storeId: "S1",
    platform: "大众点评",
    taskId: "task-h04",
    deviceId: "mate50-hash",
    timeZone: "Asia/Shanghai",
    dueAt: NOW,
    status: "scheduled",
    retryCount: 0,
    ...over,
  };
}

test("H04 区分物理面板灭、锁屏与主动停控：黑屏不收回，主动停控才失效", () => {
  const claim = claimHuaweiMate50RS(null, {
    deviceId: "mate50-hash",
    serial: "SER-MATE50",
    model: "HUAWEI Mate 50 RS",
    seat: "05",
    holder: "05",
    operatorSeat: "05",
    accessPath: "direct-usb",
    now: NOW,
    ttlMs: 30_000,
    connected: true,
    locked: false,
    physicalPanelOff: true,
  });
  assert.equal(claim.status, "granted");
  const lease = claim.lease;
  const held = reclaimHuaweiCompetitorDevice(lease, NOW + 1, {
    serial: "SER-MATE50",
    connected: true,
    locked: false,
    physicalPanelOff: true,
  });
  assert.equal(held.status, "held", "物理面板灭本身不得视作收回或锁屏");
  const stopped = reclaimHuaweiCompetitorDevice(lease, NOW + 2, {
    serial: "SER-MATE50",
    connected: true,
    locked: false,
    physicalPanelOff: true,
    stopControlRequested: true,
  });
  assert.equal(stopped.status, "invalid");
  assert.match(stopped.reason, /主动停控/);
  const legacy = reclaimHuaweiCompetitorDevice(lease, NOW + 3, {
    serial: "SER-MATE50",
    connected: true,
    locked: false,
    screenOffRequested: true,
  });
  assert.equal(legacy.status, "invalid", "旧字段继续按主动停控处理，避免兼容样本被洗成可控制");
});

test("H04 授权系统观测组合成 G07 闸门：双端新帧、黑屏、未锁、公开页才放行", () => {
  const built = buildG07Observation({
    now: NOW,
    taskId: "task-h04",
    system: systemObservation(),
    g01: g01Report(),
    projection: projection(),
    f04Claimed: true,
  });
  assert.deepEqual(built.problems, []);
  assert.equal(built.observation.panelOff, true);
  assert.equal(built.observation.locked, false);
  const gate = evaluateG07CollectGate(built.observation);
  assert.equal(gate.allowCollect, true, gate.reasons.join(","));
  assert.equal(gate.panelOffIsNotLock, true);
  assert.equal(gate.panelOffIsNotOffline, true);
});

test("H04 缺可信双端、双 scrcpy、伪造帧、锁屏和非公开前台全部 fail closed", () => {
  const staleSystem = buildG07Observation({
    now: NOW,
    taskId: "task-h04",
    system: systemObservation({ observedAtMs: NOW - 5_001 }),
    g01: g01Report(),
    projection: projection(),
    f04Claimed: true,
  });
  assert.match(staleSystem.problems.join("；"), /过期/);
  assert.equal(evaluateG07CollectGate(staleSystem.observation).allowCollect, false, "后端系统观测过期时不得由 G01 旧事实补足放行");
  const missingSystem = buildG07Observation({
    now: NOW,
    taskId: "task-h04",
    system: null,
    g01: g01Report(),
    projection: projection(),
    f04Claimed: true,
  });
  assert.equal(evaluateG07CollectGate(missingSystem.observation).allowCollect, false, "缺后端系统观测时不得由 G01 旧事实补足放行");

  for (const [name, patch] of Object.entries({
    noChannel: { dualChannel: "none" },
    twoScrcpy: { dualChannel: "two-scrcpy-instances" },
    fakeViewer: { viewerFrame: { host: "Lenovo", taskId: "task-h04", frameVersion: 8, at: NOW - 100, fake: true } },
    secondController: { singleController: false },
    viewerCanControl: { viewerControl: true },
  })) {
    const built = buildG07Observation({
      now: NOW,
      taskId: "task-h04",
      system: systemObservation(),
      g01: g01Report(),
      projection: projection(patch),
      f04Claimed: true,
    });
    const gate = evaluateG07CollectGate(built.observation);
    assert.equal(gate.allowCollect, false, name);
    assert.equal(gate.fakeSuccess, false);
  }
  const locked = buildG07Observation({
    now: NOW,
    taskId: "task-h04",
    system: systemObservation({ locked: true }),
    g01: g01Report({ screen: { locked: true, screenOff: true, distinguishedFromLock: true } }),
    projection: projection(),
    f04Claimed: true,
  });
  assert.ok(evaluateG07CollectGate(locked.observation).reasons.includes("locked"));
  const other = buildG07Observation({
    now: NOW,
    taskId: "task-h04",
    system: systemObservation({ foregroundPackage: "redacted-nonpublic" }),
    g01: g01Report({ foreground: { kind: "other", packageId: null }, f04Handover: { ready: false }, stop: true, stopReasons: ["foreground_other"] }),
    projection: projection(),
    f04Claimed: true,
  });
  const gate = evaluateG07CollectGate(other.observation);
  assert.ok(gate.reasons.includes("not_target_foreground") || gate.reasons.includes("g01_preflight_blocked"));
  const stopControl = buildG07Observation({
    now: NOW,
    taskId: "task-h04",
    system: systemObservation(),
    g01: g01Report(),
    projection: projection({ stopControlRequested: true }),
    f04Claimed: true,
  });
  assert.ok(evaluateG07CollectGate(stopControl.observation).reasons.includes("stop_control_requested"));
});

test("H04 持久补采：重启恢复、29:59 等待、30:00 仅 084 跑一次、 Lenovo 不执行", () => {
  const storage = memoryStorage();
  const key = "ledger-key";
  const task = retryTask();
  const rkey = retryKey(task);
  const firstObs = { now: NOW, connected: false, locked: false, displayOn: false, authorized: true, taskValid: true, executorId: "084" };
  const installed = installG07RetrySnapshot(storage, key, {
    schema: H04_RETRY_SCHEMA,
    tasks: [task],
    observations: { [rkey]: firstObs },
  }, NOW);
  assert.equal(installed.status, "accepted");
  const first = tickPersistedG07Retries(storage, key, "084", NOW);
  assert.equal(first.receipts[0].action, "schedule_retry");
  assert.equal(first.tasks[0].nextDueAt, NOW + 30 * 60 * 1000);

  setG07RetryTasks([]);
  setG07RetryObservations(null);
  const beforeDue = { ...firstObs, now: NOW + 30 * 60 * 1000 - 1, connected: true };
  upsertG07RetryObservation(storage, key, rkey, beforeDue, beforeDue.now);
  const early = tickPersistedG07Retries(storage, key, "084", NOW + 30 * 60 * 1000 - 1);
  assert.equal(early.receipts[0].action, "wait");
  assert.equal(early.tasks[0].status, "waiting_retry");

  const dueObs = { ...firstObs, now: NOW + 30 * 60 * 1000, connected: true };
  upsertG07RetryObservation(storage, key, rkey, dueObs, dueObs.now);
  const viewer = tickPersistedG07Retries(storage, key, "Lenovo", NOW + 30 * 60 * 1000);
  assert.equal(viewer.receipts[0].action, "skip");
  assert.equal(viewer.tasks[0].status, "waiting_retry", "Lenovo 只看不得吃掉补采");
  const controller = tickPersistedG07Retries(storage, key, "084", NOW + 30 * 60 * 1000);
  assert.equal(controller.receipts[0].action, "run_retry");
  assert.equal(controller.tasks[0].status, "running");
  // P0 契约对齐：补登执行器消费证据（executedAt）——未验态恢复由 P0 用例专测
  const claimed = readG07RetryStore(storage, key);
  upsertG07RetryTask(storage, key, { ...claimed.tasks[0], executedAt: NOW + 30 * 60 * 1000 }, NOW + 30 * 60 * 1000);
  const duplicate = tickPersistedG07Retries(storage, key, "084", NOW + 30 * 60 * 1000 + 1);
  assert.equal(duplicate.receipts[0].action, "skip");
  const completed = markG07RetryTaskStatus(storage, key, rkey, "completed", dueObs.now + 1);
  assert.equal(completed.status, "accepted");
  const afterDone = tickPersistedG07Retries(storage, key, "084", NOW + 30 * 60 * 1000 + 2);
  assert.equal(afterDone.receipts[0].action, "skip");
  assert.equal(afterDone.tasks[0].status, "completed");
});

test("H04 安全收尾先撤画面再 Home，回读桌面且不传桌面；失败不假成功", async () => {
  const safe = {
    outcome: "completed",
    stillOnAuthorizedPage: true,
    sameHost: true,
    locked: false,
    exclusive: true,
    connected: true,
    panelOff: true,
  };
  const calls = [];
  const ok = await executeG07WrapUp({
    request: safe,
    stopProjection: async () => { calls.push("stop-projection"); },
    homeAndReadback: async () => {
      calls.push("home");
      return { launcher: true, foregroundPackage: "com.huawei.android.launcher", panelOff: true, desktopTransmitted: false };
    },
    release: async () => { calls.push("release"); },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.home, true);
  assert.deepEqual(calls, ["stop-projection", "home", "release"]);

  const unsafeCalls = [];
  const locked = await executeG07WrapUp({
    request: { ...safe, locked: true },
    stopProjection: async () => { unsafeCalls.push("stop-projection"); },
    homeAndReadback: async () => { unsafeCalls.push("home"); return { launcher: true, panelOff: true }; },
  });
  assert.equal(locked.home, false);
  assert.deepEqual(unsafeCalls, ["stop-projection"], "锁屏只允许撤画面，禁止 Home 或唤醒");

  const badReadback = await executeG07WrapUp({
    request: safe,
    stopProjection: async () => {},
    homeAndReadback: async () => ({ launcher: false, foregroundPackage: "com.dianping.v1", panelOff: false, desktopTransmitted: false }),
  });
  assert.equal(badReadback.ok, false);
  assert.match(badReadback.reason, /桌面|面板|回读/);

  let homeAfterStopFailure = false;
  const stopFailed = await executeG07WrapUp({
    request: safe,
    stopProjection: async () => { throw Error("close failed"); },
    homeAndReadback: async () => { homeAfterStopFailure = true; return { launcher: true, panelOff: true }; },
  });
  assert.equal(stopFailed.ok, false);
  assert.equal(homeAfterStopFailure, false);
});

test("H04 收尾请求由真实 G07 观察派生，失效即撤画面停控", () => {
  const built = buildG07Observation({
    now: NOW,
    taskId: "task-h04",
    system: systemObservation(),
    g01: g01Report(),
    projection: projection(),
    f04Claimed: true,
  });
  const req = g07WrapRequestFromObservation(built.observation, "failed");
  assert.equal(req.connected, true);
  assert.equal(req.exclusive, true);
  assert.equal(req.stillOnAuthorizedPage, true);
  const revoked = g07WrapRequestFromObservation({ ...built.observation, userReclaimed: true }, "cancelled");
  assert.equal(revoked.userReclaimed, true);
});
