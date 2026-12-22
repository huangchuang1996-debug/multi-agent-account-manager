import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePreflight, redactId, PACKAGES } from "./prism-phone-preflight-oracle.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = join(here, "fixtures/prism1222-g01");
const ps1Path = join(here, "../scripts/prism-phone-preflight.ps1");

function load(name) {
  return JSON.parse(readFileSync(join(fixtureDir, name), "utf8"));
}

function withPrevHash(obs, serial = "FAKE-MATE50-SERIAL") {
  if (obs.previous) obs.previous.deviceIdHash = redactId(serial);
  return obs;
}

test("PS1 exists and stays default read-only", () => {
  const src = readFileSync(ps1Path, "utf8");
  assert.match(src, /PRISM1222-G01/);
  assert.match(src, /\[switch\]\$Recover/);
  assert.match(src, /D:\\Android\\Sdk\\platform-tools\\adb\.exe/);
  assert.match(src, /start-server/);
  assert.match(src, /not_established/);
  assert.match(src, /modifyF04MobileWiring = \$false/);
  assert.match(src, /next_session_lost_service/);
  assert.match(src, /port_foreign_owner/);
  assert.match(src, /lease_boot_changed/);
  assert.match(src, /user_mismatch/);
  assert.match(src, /foreground_unknown/);
  assert.match(src, /foreground_other/);
  assert.match(src, /lease_stale/);
  assert.match(src, /\$fgKind -eq 'public'/);
  assert.match(src, /\$explicitPublic/);
  assert.equal(src.includes("$fgKind -ne 'private'"), false);
  for (const banned of [
    "screencap",
    "kill-server",
    "Stop-Process",
    "taskkill",
    "schtasks",
    "Register-ScheduledTask",
    "netsh advfirewall",
    "& $adb get-state",
    "shell input",
    "shell screencap",
  ]) {
    assert.equal(src.includes(banned), false, `PS1 must not contain ${banned}`);
  }
  assert.equal(/\s-a\s/.test(src), false, "must not bind adb on all interfaces");
});

test("ready readonly: single USB device, four packages, login unknown, F04 handover", () => {
  const report = evaluatePreflight(load("ready-readonly.json"));
  assert.equal(report.stop, false);
  assert.equal(report.mode, "readonly");
  assert.equal(report.conclusion, "not_established");
  assert.equal(report.daemon.startedByThisRun, false);
  assert.equal(report.actionsTaken.length, 0);
  assert.equal(report.usb.huaweiVid12d1, true);
  assert.equal(report.devices.length, 1);
  assert.equal(report.devices[0].state, "device");
  assert.equal(report.devices[0].transport, "usb");
  assert.equal(JSON.stringify(report).includes("FAKE-MATE50-SERIAL"), false);
  assert.equal(report.packages.length, 4);
  for (const row of report.packages) {
    assert.equal(row.installed, true);
    assert.equal(row.login, "unknown");
    assert.equal(row.loginSeparatedFromInstall, true);
    assert.ok(row.launchComponent);
  }
  assert.equal(report.f04Handover.ready, true);
  assert.equal(report.f04Handover.modifyF04MobileWiring, false);
  assert.ok(report.f04Handover.steps.length >= 6);
  assert.equal(report.realDeviceVerified, false);
});

test("readonly daemon down never starts server", () => {
  const report = evaluatePreflight(load("readonly-daemon-down.json"));
  assert.equal(report.stop, true);
  assert.ok(report.stopReasons.includes("daemon_down"));
  assert.equal(report.recover.started, false);
  assert.equal(report.actionsTaken.includes("start_loopback_adb_server"), false);
  assert.ok(report.evidence.includes("readonly_did_not_start_daemon"));
  assert.equal(report.screen.locked, null);
  assert.equal(report.packages.every((p) => p.installed === false), true);
});

test("recover starts only loopback trusted current-user path in fixture", () => {
  const report = evaluatePreflight(load("recover-ok.json"));
  assert.equal(report.mode, "recover");
  assert.equal(report.recover.allowed, true);
  assert.equal(report.recover.started, true);
  assert.deepEqual(report.actionsTaken, ["start_loopback_adb_server"]);
  assert.ok(report.stopReasons.includes("daemon_down"));
  assert.equal(report.f04Handover.ready, false);
});

test("next SSH session lost 5037 is evidence, not a root-cause conclusion", () => {
  const report = evaluatePreflight(withPrevHash(load("next-session-lost-service.json")));
  assert.equal(report.sessionCompare.nextSessionLostService, true);
  assert.ok(report.evidence.includes("next_session_lost_service"));
  assert.equal(report.conclusion, "not_established");
  assert.equal(report.daemonNotRunningThenDevice.rootCause, "not_established");
  assert.equal(report.daemon.exitsWithParent, "supported_by_this_sample_not_conclusive");
  assert.equal(report.actionsTaken.length, 0);
});

test("foreign 5037 owner is not this program; recover refuses and does not kill", () => {
  const report = evaluatePreflight(load("foreign-5037.json"));
  assert.equal(report.stop, true);
  assert.ok(report.stopReasons.includes("port_foreign_owner"));
  assert.ok(report.stopReasons.includes("recover_refused"));
  assert.equal(report.recover.started, false);
  assert.equal(report.actionsTaken.includes("start_loopback_adb_server"), false);
  assert.equal(report.port5037.foreign, true);
});

test("disconnect invalidates previous lease and does not replay", () => {
  const report = evaluatePreflight(withPrevHash(load("disconnected.json")));
  assert.equal(report.stop, true);
  assert.ok(report.stopReasons.includes("disconnected"));
  assert.equal(report.sessionCompare.leaseValid, false);
  assert.equal(report.f04Handover.ready, false);
});

test("reboot invalidates old lease", () => {
  const report = evaluatePreflight(withPrevHash(load("reboot-lease-invalid.json")));
  assert.equal(report.stop, true);
  assert.ok(report.stopReasons.includes("lease_boot_changed"));
  assert.equal(report.sessionCompare.sameBoot, false);
  assert.equal(report.sessionCompare.leaseValid, false);
});

test("user mismatch stops; same user state is never assumed", () => {
  const report = evaluatePreflight(load("user-mismatch.json"));
  assert.equal(report.stop, true);
  assert.ok(report.stopReasons.includes("user_mismatch"));
  assert.equal(report.host.userMatch, false);
  assert.equal(report.f04Handover.ready, false);
});

test("unauthorized and offline and multi-device are distinct stops", () => {
  const unauthorized = evaluatePreflight(load("unauthorized.json"));
  assert.ok(unauthorized.stopReasons.includes("unauthorized"));
  assert.equal(unauthorized.devices[0].state, "unauthorized");

  const bundle = load("offline-multi-lock-private.json");
  const offline = evaluatePreflight(bundle.offline);
  assert.ok(offline.stopReasons.includes("offline"));
  const multi = evaluatePreflight(bundle.multi);
  assert.ok(multi.stopReasons.includes("multi_device"));
  assert.equal(JSON.stringify(multi).includes("FAKE-OTHER-SERIAL"), false);
});

test("lock, screen-off, private foreground, install vs login stay separate", () => {
  const bundle = load("offline-multi-lock-private.json");
  const locked = evaluatePreflight(bundle.locked);
  assert.ok(locked.stopReasons.includes("locked"));
  assert.equal(locked.screen.screenOff, true);
  assert.equal(locked.f04Handover.ready, false);

  const screenOff = evaluatePreflight(bundle.screenOffUnlocked);
  assert.equal(screenOff.screen.locked, false);
  assert.equal(screenOff.screen.screenOff, true);
  assert.equal(screenOff.stopReasons.includes("locked"), false);
  const byId = Object.fromEntries(screenOff.packages.map((p) => [p.packageId, p]));
  assert.equal(byId["com.dianping.v1"].installed, true);
  assert.equal(byId["com.dianping.v1"].login, "logged_out");
  assert.equal(byId["com.ss.android.ugc.aweme"].installed, false);
  assert.equal(byId["com.xingin.xhs"].login, "logged_in");
  assert.equal(byId["com.sankuai.meituan"].login, "unknown");

  const priv = evaluatePreflight(bundle.privateForeground);
  assert.ok(priv.stopReasons.includes("foreground_private"));
  assert.equal(priv.foreground.packageId, "redacted-nonpublic");
});

test("recover refuses non-5037 port and does not change it", () => {
  const report = evaluatePreflight(load("port-changed.json"));
  assert.ok(report.stopReasons.includes("port_changed"));
  assert.ok(report.stopReasons.includes("recover_refused"));
  assert.equal(report.recover.started, false);
});

test("unknown or other foreground is not F04 ready even if unlocked", () => {
  const unknown = evaluatePreflight(load("unknown-foreground-unlocked.json"));
  assert.equal(unknown.screen.locked, false);
  assert.equal(unknown.foreground.kind, "unknown");
  assert.equal(unknown.stop, true);
  assert.ok(unknown.stopReasons.includes("foreground_unknown"));
  assert.equal(unknown.f04Handover.ready, false);

  const kindOnly = evaluatePreflight(load("public-kind-without-package.json"));
  assert.equal(kindOnly.screen.locked, false);
  assert.notEqual(kindOnly.foreground.kind, "public");
  assert.equal(kindOnly.stop, true);
  assert.equal(kindOnly.f04Handover.ready, false);

  const other = evaluatePreflight(load("other-foreground.json"));
  assert.equal(other.screen.locked, false);
  assert.equal(other.foreground.kind, "other");
  assert.ok(other.stopReasons.includes("foreground_other"));
  assert.equal(other.f04Handover.ready, false);
});

test("stale lease is checked separately and blocks F04 ready", () => {
  const report = evaluatePreflight(load("stale-lease-otherwise-ready.json"));
  assert.equal(report.screen.locked, false);
  assert.equal(report.foreground.kind, "public");
  assert.equal(report.sessionCompare.leaseValid, false);
  assert.equal(report.sessionCompare.leaseStale, true);
  assert.ok(report.stopReasons.includes("lease_stale"));
  assert.ok(report.stopReasons.includes("lease_device_changed"));
  assert.equal(report.f04Handover.ready, false);
});

test("PowerShell fixture assertions cover the negative cases and match oracle gates", () => {
  const psTest = readFileSync(join(here, "prism-phone-preflight.test.ps1"), "utf8");
  for (const name of [
    "unknown-foreground-unlocked.json",
    "public-kind-without-package.json",
    "other-foreground.json",
    "stale-lease-otherwise-ready.json",
    "ready-readonly.json",
  ]) {
    assert.match(psTest, new RegExp(name.replace(".", "\\.")));
  }
  assert.match(psTest, /unknown foreground must not be F04 ready/);
  assert.match(psTest, /other foreground must not be F04 ready/);
  assert.match(psTest, /stale lease must not be F04 ready/);
  assert.match(psTest, /kind=public without package must not be F04 ready/);
  assert.equal(psTest.includes("adb devices"), false);
  assert.equal(psTest.includes("get-state"), false);

  const src = readFileSync(ps1Path, "utf8");
  const oracle = readFileSync(join(here, "prism-phone-preflight-oracle.mjs"), "utf8");
  for (const token of ["foreground_unknown", "foreground_other", "lease_stale", "explicitPublic"]) {
    assert.equal(src.includes(token) || src.includes("$" + token) || src.includes(token.replace("explicitPublic", "ExplicitPublic")), true, token);
    assert.equal(oracle.includes(token), true, `oracle ${token}`);
  }
});

test("package catalog is the four F04 platforms", () => {
  assert.deepEqual(PACKAGES.map((p) => p.id), [
    "com.dianping.v1",
    "com.sankuai.meituan",
    "com.ss.android.ugc.aweme",
    "com.xingin.xhs",
  ]);
});
