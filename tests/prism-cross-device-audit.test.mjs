import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import * as audit from "../scripts/prism-cross-device-audit.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "scripts", "prism-cross-device-audit.mjs");
const COMMIT = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const NOW = Date.parse("2026-12-22T15:00:00+08:00");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function writeOriginal(root, rel, body) {
  const path = join(root, rel);
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, body);
  return {path: rel, sha256: sha256(body), originalRef: `orig:${rel}`};
}

function buildPositive(root) {
  const macPkg = writeOriginal(root, "pkg/macos.bin", "macos-package-v1");
  const winPkg = writeOriginal(root, "pkg/windows.bin", "windows-package-v1");
  const iosPkg = writeOriginal(root, "pkg/ios.bin", "ios-package-v1");
  const macSig = writeOriginal(root, "sig/macos.txt", "macos-signature-ok");
  const winSig = writeOriginal(root, "sig/windows.txt", "windows-signature-ok");
  const iosSig = writeOriginal(root, "sig/ios.txt", "ios-signature-ok");
  const steps = {};
  for (const platform of ["macos", "windows", "iosNative"]) {
    for (const step of ["coldStart", "upgrade", "restart", "rollback"]) {
      steps[`${platform}.${step}`] = writeOriginal(root, `run/${platform}-${step}.txt`, `${platform}-${step}-ok`);
    }
  }
  const feishu = writeOriginal(root, "run/feishu.txt", "feishu-entry-ok");
  const eventFiles = {};
  for (const scenario of audit.SYNC_SCENARIOS) {
    eventFiles[scenario] = writeOriginal(root, `evt/${scenario}.txt`, `${scenario}-ok`);
  }
  const clockMac = writeOriginal(root, "clock/macos.txt", "clock-macos");
  const attachHash = sha256("attachment-bytes");

  const pkg = (platform, file, sig) => ({
    platform, commit: COMMIT, version: "0.9.0", sha256: file.sha256,
    originalRef: file.originalRef, originalPath: file.path, lane: "real",
    signature: {verified: true, method: platform === "ios" ? "ios-codesign" : "codesign", originalRef: sig.originalRef, originalPath: sig.path, sha256: sig.sha256, lane: "real"},
  });
  const run = (platform, packageSha256) => ({
    platform, commit: COMMIT, realDevice: true, simulator: false, lane: "real",
    deviceAlias: `${platform}-lab`, packageSha256, oldProcess: false, devServer: false,
    coldStart: {ok: true, fromSystemEntry: true, devServer: false, originalRef: steps[`${platform}.coldStart`].originalRef, originalPath: steps[`${platform}.coldStart`].path, sha256: steps[`${platform}.coldStart`].sha256},
    upgrade: {ok: true, originalRef: steps[`${platform}.upgrade`].originalRef, originalPath: steps[`${platform}.upgrade`].path, sha256: steps[`${platform}.upgrade`].sha256},
    restart: {ok: true, originalRef: steps[`${platform}.restart`].originalRef, originalPath: steps[`${platform}.restart`].path, sha256: steps[`${platform}.restart`].sha256},
    rollback: {ok: true, originalRef: steps[`${platform}.rollback`].originalRef, originalPath: steps[`${platform}.rollback`].path, sha256: steps[`${platform}.rollback`].sha256},
  });
  const ev = (scenario, over) => ({
    eventId: over.eventId, scenario, taskId: over.taskId ?? "task-sync-1", generation: over.generation ?? 3,
    revoked: over.revoked ?? false, device: over.device, receiptId: over.receiptId, atMs: over.atMs ?? NOW - 1000,
    clockSkewMs: 12, lane: "real", selfReported: false, commit: COMMIT,
    originalRef: eventFiles[scenario].originalRef, originalPath: eventFiles[scenario].path, sha256: eventFiles[scenario].sha256,
    ...over,
  });

  return {
    schema: audit.INPUT_SCHEMA,
    integrationCommit: COMMIT,
    integrationVersion: "0.9.0",
    now: NOW,
    clock: {reliable: true, maxSkewMs: 2000, samples: [{device: "macos", skewMs: 12, originalRef: clockMac.originalRef}]},
    packages: [pkg("macos", macPkg, macSig), pkg("windows", winPkg, winSig), pkg("ios", iosPkg, iosSig)],
    installRuns: [
      run("macos", macPkg.sha256),
      run("windows", winPkg.sha256),
      run("iosNative", iosPkg.sha256),
      {platform: "feishu", commit: COMMIT, realDevice: true, lane: "real", deviceAlias: "feishu-lab", originalRef: feishu.originalRef, originalPath: feishu.path, sha256: feishu.sha256, substitutesNativeIos: false},
    ],
    events: [
      ev("online-sync-10s", {eventId: "evt-online-mac", device: "macos", receiptId: "rcpt-online-mac", correlationId: "corr-online-1", serverReceivedAtMs: NOW - 4000, visibleAtMs: NOW - 1800}),
      ev("online-sync-10s", {eventId: "evt-online-win", device: "windows", receiptId: "rcpt-online-win", correlationId: "corr-online-1", serverReceivedAtMs: NOW - 4000, visibleAtMs: NOW - 1500}),
      ev("online-sync-10s", {eventId: "evt-online-ios", device: "iosNative", receiptId: "rcpt-online-ios", correlationId: "corr-online-1", serverReceivedAtMs: NOW - 4000, visibleAtMs: NOW - 1200}),
      ev("offline-recover", {eventId: "evt-off-1", device: "windows", receiptId: "rcpt-off-1", recovered: true, duplicateWrite: false, writers: ["windows"]}),
      ev("claim-single-holder", {eventId: "evt-claim-mac", device: "macos", receiptId: "rcpt-claim-1", claimed: true, holderDevice: "macos", writers: ["macos"]}),
      ev("claim-single-holder", {eventId: "evt-claim-win", device: "windows", receiptId: "rcpt-claim-2", claimed: false, holderDevice: "macos", writers: ["macos"]}),
      ev("old-end-no-resurrect", {eventId: "evt-rev-1", device: "macos", receiptId: "rcpt-rev-1", revoked: true, resurrected: false, replayedAfterRevoke: false, generation: 4, priorGeneration: 3}),
      ev("attachment-readback", {eventId: "evt-att-1", device: "macos", receiptId: "rcpt-att-1", attachmentSha256: attachHash, readbackSha256: attachHash, readbackOpened: true}),
      ev("phone-pause", {eventId: "evt-pause-ios", device: "iosNative", receiptId: "rcpt-pause-1", paused: true}),
      ev("phone-pause", {eventId: "evt-pause-mac", device: "macos", receiptId: "rcpt-pause-2", paused: true}),
      ev("mac-offline-windows-continue", {eventId: "evt-mac-off", device: "macos", receiptId: "rcpt-t6-1", handoffId: "handoff-t6-1", correlationId: "handoff-t6-1", offline: true, holder: false, atMs: NOW - 1100}),
      ev("mac-offline-windows-continue", {eventId: "evt-win-go", device: "windows", receiptId: "rcpt-t6-2", handoffId: "handoff-t6-1", correlationId: "handoff-t6-1", continued: true, holder: true, atMs: NOW - 1000}),
    ],
  };
}

function withRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), "prism-g06-"));
  try {
    return fn(root, buildPositive(root));
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

const cli = (args, input) => spawnSync(process.execPath, [SCRIPT, ...args], {
  input: input === undefined ? undefined : (typeof input === "string" ? input : JSON.stringify(input)),
  encoding: "utf8",
});

test("正例：三端同任务同代次同回执关联且离线续行同一交接，仍明确未做实机核验", () => {
  withRoot((root, input) => {
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, true, JSON.stringify(result.items.filter((i) => i.status !== "pass"), null, 2) + JSON.stringify(result.missingOriginals) + JSON.stringify(result.gaps) + JSON.stringify(result.rejected));
    assert.equal(result.deviceVerified, false);
    assert.equal(result.offlineCannotReplaceDevice, true);
    assert.equal(result.verdict, "offline-evidence-complete-not-device-verified");
    assert.equal(result.counts.passed, audit.ITEM_CATALOG.length);
    assert.equal(result.missingOriginals.length, 0);
    const hashes = input.packages.map((p) => p.sha256);
    assert.equal(new Set(hashes).size, 3);
    const online = input.events.filter((e) => e.scenario === "online-sync-10s");
    assert.deepEqual(online.map((e) => e.device).sort(), ["iosNative", "macos", "windows"]);
    assert.equal(new Set(online.map((e) => e.taskId)).size, 1);
    assert.equal(new Set(online.map((e) => e.generation)).size, 1);
    assert.equal(new Set(online.map((e) => e.correlationId)).size, 1);
    const handoff = input.events.filter((e) => e.scenario === "mac-offline-windows-continue");
    assert.equal(new Set(handoff.map((e) => e.handoffId)).size, 1);
    assert.equal(new Set(handoff.map((e) => `${e.taskId}|${e.generation}`)).size, 1);
  });
});

test("正例：CLI 可读文件并返回 0；脚本可执行且带 shebang", () => {
  withRoot((root, input) => {
    const mode = statSync(SCRIPT).mode;
    assert.ok((mode & 0o111) !== 0, "脚本必须可执行");
    assert.match(readFileSync(SCRIPT, "utf8").split("\n")[0], /^#!\/usr\/bin\/env node/);
    const file = join(root, "input.json");
    writeFileSync(file, JSON.stringify(input));
    const res = cli(["--originals-root", root, "--now", String(NOW), file]);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const out = JSON.parse(res.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.deviceVerified, false);
  });
});

test("反例：错哈希不得通过", () => {
  withRoot((root, input) => {
    input.packages[0].sha256 = "0".repeat(64);
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    const mac = result.items.find((i) => i.id === "Mac-1");
    assert.equal(mac.status, "fail");
    assert.ok(mac.reasons.includes("hash-mismatch"));
  });
});

test("反例：同任务双写不得通过", () => {
  withRoot((root, input) => {
    input.events = input.events.map((ev) => ev.scenario === "claim-single-holder"
      ? {...ev, claimed: true, holderDevice: ev.device, writers: ["macos", "windows"]}
      : ev);
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    const claim = result.items.find((i) => i.id === "T5-claim-holder");
    assert.equal(claim.status, "fail");
    assert.ok(claim.reasons.includes("same-task-dual-write"));
  });
});

test("反例：旧包继承与跨平台共用哈希不得通过", () => {
  withRoot((root, input) => {
    input.packages[1].sha256 = input.packages[0].sha256;
    input.packages[1].originalPath = input.packages[0].originalPath;
    input.packages[1].originalRef = input.packages[0].originalRef;
    input.packages[1].inheritedFrom = "macos";
    input.packages[1].commit = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    const win = result.items.find((i) => i.id === "Win-1");
    assert.equal(win.status, "fail");
    assert.ok(win.reasons.includes("old-package-inheritance"));
    assert.ok(win.reasons.includes("cross-version") || win.reasons.includes("shared-hash-across-platforms"));
  });
});

test("反例：伪响应、自报成功、仅模拟不得通过", () => {
  withRoot((root, input) => {
    input.events = input.events.map((ev) => ev.scenario === "online-sync-10s"
      ? {...ev, selfReported: true, lane: "simulated", originalRef: "", originalPath: ""}
      : ev);
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    const online = result.items.find((i) => i.id === "T5-online-10s");
    assert.notEqual(online.status, "pass");
    assert.ok(online.reasons.includes("self-reported-success"));
    assert.ok(online.reasons.includes("simulation-only"));
    assert.ok(result.missingOriginals.length > 0);
  });
});

test("反例：缺原件输出明确清单，空输入不得假装通过", () => {
  const result = audit.auditCrossDevice({integrationCommit: COMMIT, packages: [], events: []}, {now: NOW});
  assert.equal(result.ok, false);
  assert.equal(result.deviceVerified, false);
  assert.ok(result.missingOriginals.length >= 3);
  assert.ok(result.items.every((i) => i.status !== "pass"));
  assert.ok(result.gaps.some((g) => g.code === "missing-packages"));
});

test("反例：飞书不能替代原生 iOS；模拟器不能替代真机", () => {
  withRoot((root, input) => {
    input.installRuns = input.installRuns.filter((r) => r.platform !== "iosNative");
    input.installRuns.find((r) => r.platform === "feishu").substitutesNativeIos = true;
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    assert.equal(result.items.find((i) => i.id === "iOS-2").status, "missing");
    assert.ok(result.items.find((i) => i.id === "Feishu-1").reasons.includes("feishu-cannot-replace-ios"));
  });
  withRoot((root, input) => {
    input.installRuns.find((r) => r.platform === "iosNative").simulator = true;
    input.installRuns.find((r) => r.platform === "iosNative").realDevice = false;
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    assert.ok(result.items.find((i) => i.id === "iOS-2").reasons.includes("simulator-not-accepted"));
  });
});

test("反例：时钟不可靠或超过 10 秒不得计通过", () => {
  withRoot((root, input) => {
    input.clock.reliable = false;
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    assert.ok(result.items.find((i) => i.id === "T5-online-10s").reasons.includes("clock-unreliable"));
  });
  withRoot((root, input) => {
    const ev = input.events.find((e) => e.scenario === "online-sync-10s" && e.device === "windows");
    ev.visibleAtMs = ev.serverReceivedAtMs + 10_001;
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    assert.ok(result.items.find((i) => i.id === "T5-online-10s").reasons.includes("online-sync-over-10s"));
  });
});

test("反例：拒绝导出敏感字段，输出不得带回秘密", () => {
  withRoot((root, input) => {
    input.packages[0].authToken = "secret-token-value-do-not-export";
    input.note = "password=super-secret";
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    assert.ok(result.rejected.some((r) => r.codes.includes("sensitive-field-refused")));
    const rendered = JSON.stringify(result);
    assert.equal(rendered.includes("secret-token-value-do-not-export"), false);
    assert.equal(rendered.includes("super-secret"), false);
    const file = join(root, "sensitive.json");
    writeFileSync(file, JSON.stringify(input));
    const res = cli(["--originals-root", root, file]);
    assert.equal(res.status, 1);
    assert.equal(res.stdout.includes("secret-token-value-do-not-export"), false);
    assert.equal(res.stdout.includes("super-secret"), false);
  });
});

test("反例：旧端复活、附件哈希不一致、Mac 离线后双持有均失败", () => {
  withRoot((root, input) => {
    input.events.find((e) => e.scenario === "old-end-no-resurrect").resurrected = true;
    let result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    assert.ok(result.items.find((i) => i.id === "T5-no-resurrect").reasons.includes("old-end-resurrected"));
  });
  withRoot((root, input) => {
    input.events.find((e) => e.scenario === "attachment-readback").readbackSha256 = "1".repeat(64);
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    assert.ok(result.items.find((i) => i.id === "T15-attachment").reasons.includes("attachment-hash-mismatch"));
  });
  withRoot((root, input) => {
    input.events.find((e) => e.eventId === "evt-mac-off").holder = true;
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    const t6 = result.items.find((i) => i.id === "T6-mac-offline-win");
    assert.ok(t6.reasons.includes("same-task-dual-write") || t6.reasons.includes("offline-mac-still-holder"));
  });
});

test("反例：Windows 单端在线同步不得通过", () => {
  withRoot((root, input) => {
    input.events = input.events.filter((e) => e.scenario !== "online-sync-10s" || e.device === "windows");
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    const online = result.items.find((i) => i.id === "T5-online-10s");
    assert.notEqual(online.status, "pass");
    assert.ok(online.reasons.includes("single-device-online-sync"));
    assert.ok(online.reasons.includes("incomplete-three-end-online-sync"));
    assert.ok(online.reasons.includes("missing-online-end:macos"));
    assert.ok(online.reasons.includes("missing-online-end:iosNative"));
  });
});

test("反例：三端在线同步任务或回执不一致不得拼成通过", () => {
  withRoot((root, input) => {
    input.events = input.events.map((e) => {
      if (e.eventId === "evt-online-win") return {...e, taskId: "task-other", correlationId: "corr-other"};
      return e;
    });
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    const online = result.items.find((i) => i.id === "T5-online-10s");
    assert.equal(online.status, "fail");
    assert.ok(online.reasons.includes("uncorrelated-online-sync"));
  });
  withRoot((root, input) => {
    input.events = input.events.map((e) => e.eventId === "evt-online-ios" ? {...e, generation: 9} : e);
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    assert.ok(result.items.find((i) => i.id === "T5-online-10s").reasons.includes("uncorrelated-online-sync"));
  });
});

test("反例：Mac 离线与 Windows 续行不得跨任务或跨交接拼合", () => {
  withRoot((root, input) => {
    input.events = input.events.map((e) => e.eventId === "evt-win-go"
      ? {...e, taskId: "task-other", handoffId: "handoff-other", correlationId: "handoff-other"}
      : e);
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    const t6 = result.items.find((i) => i.id === "T6-mac-offline-win");
    assert.equal(t6.status, "fail");
    assert.ok(t6.reasons.includes("unrelated-handoff-events"));
  });
  withRoot((root, input) => {
    input.events = input.events.map((e) => e.eventId === "evt-win-go" ? {...e, generation: 8, handoffId: "handoff-t6-1"} : e);
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    assert.ok(result.items.find((i) => i.id === "T6-mac-offline-win").reasons.includes("unrelated-handoff-events"));
  });
});

test("CLI 错误路径：非法 JSON、未知参数、缺失文件返回 2；--help 返回 0", () => {
  assert.equal(cli([], "{bad json").status, 2);
  assert.equal(cli(["--unknown"], {packages: []}).status, 2);
  assert.equal(cli(["/tmp/prism-g06-does-not-exist.json"]).status, 2);
  const help = cli(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /离线通过不等于实机通过/);
});

test("H05 反例：Mac 离线后 Windows 续行倒序不得通过", () => {
  withRoot((root, input) => {
    const mac = input.events.find((e) => e.eventId === "evt-mac-off");
    const win = input.events.find((e) => e.eventId === "evt-win-go");
    mac.atMs = NOW - 1000;
    win.atMs = NOW - 2000;
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    const t6 = result.items.find((i) => i.id === "T6-mac-offline-win");
    assert.equal(t6.status, "fail");
    assert.ok(t6.reasons.includes("handoff-out-of-order"), JSON.stringify(t6.reasons));
  });
});

test("H05 时钟偏差边界：交接间隔等于偏差上界不算有序，超过才可证", () => {
  withRoot((root, input) => {
    const mac = input.events.find((e) => e.eventId === "evt-mac-off");
    const win = input.events.find((e) => e.eventId === "evt-win-go");
    mac.clockSkewMs = 100;
    win.clockSkewMs = -100;
    mac.atMs = NOW - 1000;
    win.atMs = NOW - 800;
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    const t6 = result.items.find((i) => i.id === "T6-mac-offline-win");
    assert.ok(t6.reasons.includes("handoff-order-unproven"), JSON.stringify(t6.reasons));
  });
  withRoot((root, input) => {
    const mac = input.events.find((e) => e.eventId === "evt-mac-off");
    const win = input.events.find((e) => e.eventId === "evt-win-go");
    mac.clockSkewMs = 100;
    win.clockSkewMs = -100;
    mac.atMs = NOW - 1000;
    win.atMs = NOW - 799;
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    const t6 = result.items.find((i) => i.id === "T6-mac-offline-win");
    assert.equal(t6.status, "pass", JSON.stringify(t6.reasons));
  });
});

test("H05 反例：同代次第二交接缺前持有者释放证据按并发持有失败", () => {
  withRoot((root, input) => {
    const win = input.events.find((e) => e.eventId === "evt-win-go");
    input.events.push({
      ...win,
      eventId: "evt-ios-go-second-handoff",
      device: "iosNative",
      receiptId: "rcpt-t6-second",
      handoffId: "handoff-t6-2",
      correlationId: "handoff-t6-2",
      atMs: win.atMs + 100,
    });
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    const t6 = result.items.find((i) => i.id === "T6-mac-offline-win");
    assert.ok(t6.reasons.includes("same-generation-concurrent-holders"), JSON.stringify(t6.reasons));
  });
});

test("H05 正例：同代次第二交接有前持有者释放且顺序可证时不误判并发", () => {
  withRoot((root, input) => {
    const win = input.events.find((e) => e.eventId === "evt-win-go");
    input.events.push({
      ...win,
      eventId: "evt-win-release-second-handoff",
      receiptId: "rcpt-t6-release",
      handoffId: "handoff-t6-2",
      correlationId: "handoff-t6-2",
      continued: false,
      holder: false,
      released: true,
      atMs: win.atMs + 50,
    });
    input.events.push({
      ...win,
      eventId: "evt-ios-go-second-handoff",
      device: "iosNative",
      receiptId: "rcpt-t6-second",
      handoffId: "handoff-t6-2",
      correlationId: "handoff-t6-2",
      atMs: win.atMs + 100,
    });
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    const t6 = result.items.find((i) => i.id === "T6-mac-offline-win");
    assert.equal(t6.status, "pass", JSON.stringify(t6.reasons));
  });
});

test("H05 反例：缺有效持有证据或重复回调证据不得计通过", () => {
  withRoot((root, input) => {
    input.events = input.events.map((ev) => ev.scenario === "claim-single-holder" ? {...ev, holderDevice: ""} : ev);
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    const claim = result.items.find((i) => i.id === "T5-claim-holder");
    assert.ok(claim.reasons.includes("missing-holder-evidence"), JSON.stringify(claim.reasons));
  });
  withRoot((root, input) => {
    const dup = input.events.find((e) => e.eventId === "evt-online-mac");
    input.events.push({...dup});
    const result = audit.auditCrossDevice(input, {originalsRoot: root, now: NOW});
    assert.equal(result.ok, false);
    assert.ok(result.duplicates.some((d) => d.codes.includes("duplicate-event")));
    const online = result.items.find((i) => i.id === "T5-online-10s");
    assert.ok(online.reasons.includes("duplicate-event"), JSON.stringify(online.reasons));
  });
});
