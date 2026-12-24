import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bindC24DualEndObservation } from "../src/prism-c24-g01-dual-observe.ts";
import { buildG07Observation, H04_PROJECTION_SCHEMA } from "../src/prism-h04-phone-integration.ts";
import { evaluateG07CollectGate } from "../src/prism-g07-collect-session.ts";

const here = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse("2026-12-24T11:53:32+08:00");

function projection(over = {}) {
  return {
    schema: H04_PROJECTION_SCHEMA,
    taskId: "task-c24",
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
    controllerFrame: { host: "084", taskId: "task-c24", frameVersion: 8, at: NOW - 100, fake: false },
    viewerFrame: { host: "Lenovo", taskId: "task-c24", frameVersion: 8, at: NOW - 120, fake: false },
    ...over,
  };
}

function g01() {
  return {
    stop: false,
    f04Handover: { ready: true },
    devices: [{ state: "device", idHash: "g01-hash" }],
    screen: { locked: false, screenOff: true },
    foreground: { kind: "public", packageId: "com.dianping.v1" },
  };
}

function system(over = {}) {
  return {
    deviceId: "mate50-hash",
    connected: true,
    locked: false,
    displayOn: false,
    foregroundPackage: "com.dianping.v1",
    observedAtMs: NOW - 200,
    ...over,
  };
}

test("view_only_running None binds dual-end only through formal observation and current task", () => {
  const backend = { deviceId: "mate50-hash", running: true, controlRunning: true, viewOnlyRunning: null, viewerControl: false };
  const bound = bindC24DualEndObservation({
    now: NOW, taskId: "task-c24", deviceId: "mate50-hash", backend, formal: projection(),
  });
  assert.equal(bound.viewOnlyUnknown, true);
  assert.equal(bound.dualEndBound, true);
  assert.equal(bound.taskBound, true);
  const built = buildG07Observation({
    now: NOW, taskId: "task-c24", system: system(), g01: g01(), projection: projection(), f04Claimed: true, backendProjection: backend,
  });
  const gate = evaluateG07CollectGate(built.observation);
  assert.equal(gate.allowCollect, true, gate.reasons.join(","));
  assert.equal(built.observation.viewOnlyRunning, null);
});

test("missing formal source stays blocked even if 084 controller is running", () => {
  const backend = { deviceId: "mate50-hash", running: true, controlRunning: true, viewOnlyRunning: null };
  const bound = bindC24DualEndObservation({
    now: NOW, taskId: "task-c24", deviceId: "mate50-hash", backend, formal: null,
  });
  assert.equal(bound.dualEndBound, false);
  assert.match(bound.reasons.join("；"), /正式授权观察源/);
  const built = buildG07Observation({
    now: NOW, taskId: "task-c24", system: system(), g01: g01(), projection: null, f04Claimed: true, backendProjection: backend,
  });
  assert.equal(evaluateG07CollectGate(built.observation).allowCollect, false);
});

test("task mismatch, stale viewer frame, fabricated view-only boolean fail closed", () => {
  const backend = { deviceId: "mate50-hash", viewOnlyRunning: null };
  assert.equal(bindC24DualEndObservation({
    now: NOW, taskId: "task-other", deviceId: "mate50-hash", backend, formal: projection(),
  }).dualEndBound, false);
  assert.equal(bindC24DualEndObservation({
    now: NOW, taskId: "task-c24", deviceId: "mate50-hash", backend,
    formal: projection({ viewerFrame: { host: "Lenovo", taskId: "task-c24", frameVersion: 8, at: NOW - 6_000, fake: false } }),
  }).dualEndBound, false);
  const fabricated = bindC24DualEndObservation({
    now: NOW, taskId: "task-c24", deviceId: "mate50-hash",
    backend: { deviceId: "mate50-hash", viewOnlyRunning: false },
    formal: projection(),
  });
  assert.equal(fabricated.fabricatedViewOnly, true);
  assert.equal(fabricated.dualEndBound, false);
  const built = buildG07Observation({
    now: NOW, taskId: "task-c24", system: system(), g01: g01(), projection: projection(), f04Claimed: true,
    backendProjection: { deviceId: "mate50-hash", viewOnlyRunning: true },
  });
  assert.ok(evaluateG07CollectGate(built.observation).reasons.includes("view_only_fabricated"));
});

test("unlocked public panel-off still required; lock and private page stop", () => {
  const backend = { deviceId: "mate50-hash", viewOnlyRunning: null };
  const locked = buildG07Observation({
    now: NOW, taskId: "task-c24", system: system({ locked: true }),
    g01: { ...g01(), screen: { locked: true, screenOff: true } },
    projection: projection(), f04Claimed: true, backendProjection: backend,
  });
  assert.equal(evaluateG07CollectGate(locked.observation).allowCollect, false);
  assert.ok(evaluateG07CollectGate(locked.observation).reasons.includes("locked"));
  const other = buildG07Observation({
    now: NOW, taskId: "task-c24", system: system({ foregroundPackage: "com.huawei.android.launcher" }), g01: g01(), projection: projection(), f04Claimed: true, backendProjection: backend,
  });
  assert.equal(evaluateG07CollectGate(other.observation).allowCollect, false);
  const unclaimed = buildG07Observation({
    now: NOW, taskId: "task-c24", system: system(), g01: g01(), projection: projection(), f04Claimed: false, backendProjection: backend,
  });
  assert.ok(evaluateG07CollectGate(unclaimed.observation).reasons.includes("f04_claim_missing"));
});

test("production wiring reads viewOnlyRunning, keeps rust None, and live display idle yields", () => {
  const devices = readFileSync(join(here, "../src/prism-devices.ts"), "utf8");
  const rust = readFileSync(join(here, "../src-tauri/src/prism_devices.rs"), "utf8");
  const h04 = readFileSync(join(here, "../src/prism-h04-phone-integration.ts"), "utf8");
  const ps1 = readFileSync(join(here, "../scripts/prism-g07-display-idle.ps1"), "utf8");
  assert.match(devices, /bindC24DualEndObservation/);
  assert.match(devices, /backendProjection: g07BackendProjection/);
  assert.match(devices, /viewOnlyRunning === true \|\| status\.g07Projection\?\.viewOnlyRunning === false/);
  assert.match(devices, /g07-observe/);
  assert.match(h04, /bindC24DualEndObservation/);
  assert.match(rust, /view_only_running: None/);
  assert.doesNotMatch(rust, /view_only_running: (false|true)/);
  assert.match(ps1, /LiveTaskAlive/);
  assert.match(ps1, /ManualOverride/);
  assert.match(ps1, /Rollback/);
  assert.equal(ps1.includes("SetThreadExecutionState"), false);
});
