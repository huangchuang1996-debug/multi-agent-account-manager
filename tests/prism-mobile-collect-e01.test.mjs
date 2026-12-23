import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {registerTsRuntime} from "./prism-f07-ts-runtime.mjs";
registerTsRuntime();
const {claimMobileDevice,
  reclaimMobileDevice,
  releaseMobileDevice,} = await import("../src/prism-mobile-collect.ts");

const base = {
  deviceId: "phone-a",
  serial: "SER-A",
  holder: "alice",
  now: 1_000,
  ttlMs: 5_000,
  connected: true,
  locked: false,
};

test("E01 双人争用仅一人得权", () => {
  const first = claimMobileDevice(null, base);
  assert.equal(first.status, "granted");
  const second = claimMobileDevice(first.lease, { ...base, holder: "bob", now: 1_100 });
  assert.equal(second.status, "rejected");
  assert.match(second.reason, /双人争用/);
  const again = claimMobileDevice(first.lease, { ...base, now: 1_200 });
  assert.equal(again.status, "granted");
  assert.equal(again.lease.holder, "alice");
});

test("E01 超时后领取失效", () => {
  const first = claimMobileDevice(null, base);
  const expired = reclaimMobileDevice(first.lease, 6_000, { serial: "SER-A", connected: true, locked: false });
  assert.equal(expired.status, "invalid");
  assert.match(expired.reason, /超时/);
  const reclaim = claimMobileDevice(expired.lease, { ...base, holder: "bob", now: 6_000 });
  assert.equal(reclaim.status, "granted");
  assert.equal(reclaim.lease.holder, "bob");
});

test("E01 拔线、锁屏、设备更换均失效", () => {
  const first = claimMobileDevice(null, base);
  assert.equal(reclaimMobileDevice(first.lease, 1_100, { serial: "SER-A", connected: false, locked: false }).status, "invalid");
  assert.equal(reclaimMobileDevice(first.lease, 1_100, { serial: "SER-A", connected: true, locked: true }).status, "invalid");
  assert.equal(reclaimMobileDevice(first.lease, 1_100, { serial: "SER-B", connected: true, locked: false }).status, "invalid");
});

test("E01 收回后他人可领，非持有人不能代收", () => {
  const first = claimMobileDevice(null, base);
  assert.equal(releaseMobileDevice(first.lease, "bob")?.holder, "alice");
  const released = releaseMobileDevice(first.lease, "alice");
  assert.equal(released, null);
  const next = claimMobileDevice(released, { ...base, holder: "bob", now: 1_300 });
  assert.equal(next.status, "granted");
});

test("E01 锁屏或拔线时拒绝新领取", () => {
  assert.equal(claimMobileDevice(null, { ...base, locked: true }).status, "rejected");
  assert.equal(claimMobileDevice(null, { ...base, connected: false }).status, "rejected");
});

test("E01 Rust 领取收回入口存在", () => {
  const rust = readFileSync(new URL("../src-tauri/src/prism_devices.rs", import.meta.url), "utf8");
  for (const needle of [
    "claim_device_lease",
    "reclaim_device_lease",
    "双人争用仅一人得权",
    "超时",
    "拔线",
    "锁屏",
    "设备更换",
  ]) {
    assert.equal(rust.includes(needle), true, needle);
  }
});
