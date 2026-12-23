import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {registerTsRuntime} from "./prism-f07-ts-runtime.mjs";
registerTsRuntime();
const {claimMobileDevice,
  mobileCollectSequenceWithLease,
  reclaimMobileDevice,} = await import("../src/prism-mobile-collect.ts");

const boot = { status: "ok" };
const attach = { status: "ok" };
const steps = [
  { type: "act", at: 2, action: "open" },
  { type: "receipt", at: 3, evidenceRef: "ev-1" },
];

test("E01 调用路径：prism_devices claim → lease；mobileCollectSequenceWithLease → reclaimMobileDevice", () => {
  const rust = readFileSync(new URL("../src-tauri/src/prism_devices.rs", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../src/prism-devices.ts", import.meta.url), "utf8");
  const collect = readFileSync(new URL("../src/prism-mobile-collect.ts", import.meta.url), "utf8");
  assert.match(rust, /"claim" \| "release" \| "reclaim"/);
  assert.match(rust, /claim_device_lease/);
  assert.match(rust, /local_with_holder/);
  assert.match(ui, /inspect\("claim"/);
  assert.match(collect, /reclaimMobileDevice\(lease, now, observed\)/);
});

test("E01 正例：持有效租约才能走采集四段", () => {
  const claimed = claimMobileDevice(null, {
    deviceId: "phone-a", serial: "SER-A", holder: "alice", now: 1000, ttlMs: 5000, connected: true, locked: false,
  });
  assert.equal(claimed.status, "granted");
  const seq = mobileCollectSequenceWithLease(claimed.lease, 1100, { serial: "SER-A", connected: true, locked: false }, [boot, attach], ...steps);
  assert.equal(seq.status, "ok");
});

test("E01 反例：争用、超时、拔线、锁屏、换机均不得继续采集", () => {
  const claimed = claimMobileDevice(null, {
    deviceId: "phone-a", serial: "SER-A", holder: "alice", now: 1000, ttlMs: 5000, connected: true, locked: false,
  });
  const contended = claimMobileDevice(claimed.lease, {
    deviceId: "phone-a", serial: "SER-A", holder: "bob", now: 1100, ttlMs: 5000, connected: true, locked: false,
  });
  assert.equal(contended.status, "rejected");
  for (const observed of [
    { serial: "SER-A", connected: true, locked: false, now: 7000 },
    { serial: "SER-A", connected: false, locked: false, now: 1100 },
    { serial: "SER-A", connected: true, locked: true, now: 1100 },
    { serial: "SER-B", connected: true, locked: false, now: 1100 },
  ]) {
    const seq = mobileCollectSequenceWithLease(claimed.lease, observed.now, observed, [boot, attach], ...steps);
    assert.equal(seq.status, "rejected");
    assert.equal(reclaimMobileDevice(claimed.lease, observed.now, observed).status, "invalid");
  }
});
