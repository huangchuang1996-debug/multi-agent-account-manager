import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as audit from '../scripts/prism-cross-device-audit.mjs';

const COMMIT = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TREE = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const NOW = Date.parse('2026-12-24T12:00:00+08:00');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const COMP = { frontend: 'c'.repeat(64), native: 'd'.repeat(64) };

function writeOriginal(root, rel, body) {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  return { path: rel, sha256: sha256(body), originalRef: `orig:${rel}` };
}

function buildPositive(root) {
  const macPkg = writeOriginal(root, 'pkg/macos.bin', 'macos-package-v1');
  const winPkg = writeOriginal(root, 'pkg/windows.bin', 'windows-package-v1');
  const iosPkg = writeOriginal(root, 'pkg/ios.bin', 'ios-package-v1');
  const macSig = writeOriginal(root, 'sig/macos.txt', 'macos-signature-ok');
  const winSig = writeOriginal(root, 'sig/windows.txt', 'windows-signature-ok');
  const iosSig = writeOriginal(root, 'sig/ios.txt', 'ios-signature-ok');
  const steps = {};
  for (const platform of ['macos', 'windows', 'iosNative']) {
    for (const step of ['coldStart', 'upgrade', 'restart', 'rollback']) {
      steps[`${platform}.${step}`] = writeOriginal(root, `run/${platform}-${step}.txt`, `${platform}-${step}-ok`);
    }
  }
  const feishu = writeOriginal(root, 'run/feishu.txt', 'feishu-entry-ok');
  const eventFiles = {};
  for (const scenario of audit.SYNC_SCENARIOS) {
    eventFiles[scenario] = writeOriginal(root, `evt/${scenario}.txt`, `${scenario}-ok`);
  }
  const clockMac = writeOriginal(root, 'clock/macos.txt', 'clock-macos');
  const attachHash = sha256('attachment-bytes');
  const pkg = (platform, file, sig) => ({
    platform, commit: COMMIT, tree: TREE, version: platform === 'ios' ? '0.9.0' : '4.0.0',
    observedVersion: platform === 'ios' ? '0.9.0' : '4.0.0', sha256: file.sha256,
    originalRef: file.originalRef, originalPath: file.path, lane: 'real',
    componentHashes: { ...COMP },
    signature: { verified: true, method: platform === 'ios' ? 'ios-codesign' : 'codesign', originalRef: sig.originalRef, originalPath: sig.path, sha256: sig.sha256, lane: 'real' },
  });
  const run = (platform, packageSha256) => ({
    platform, commit: COMMIT, realDevice: true, simulator: false, lane: 'real',
    deviceAlias: `${platform}-lab`, packageSha256, oldProcess: false, devServer: false,
    coldStart: { ok: true, fromSystemEntry: true, devServer: false, originalRef: steps[`${platform}.coldStart`].originalRef, originalPath: steps[`${platform}.coldStart`].path, sha256: steps[`${platform}.coldStart`].sha256 },
    upgrade: { ok: true, originalRef: steps[`${platform}.upgrade`].originalRef, originalPath: steps[`${platform}.upgrade`].path, sha256: steps[`${platform}.upgrade`].sha256 },
    restart: { ok: true, originalRef: steps[`${platform}.restart`].originalRef, originalPath: steps[`${platform}.restart`].path, sha256: steps[`${platform}.restart`].sha256 },
    rollback: { ok: true, originalRef: steps[`${platform}.rollback`].originalRef, originalPath: steps[`${platform}.rollback`].path, sha256: steps[`${platform}.rollback`].sha256 },
  });
  const ev = (scenario, over) => ({
    eventId: over.eventId, scenario, taskId: over.taskId ?? 'task-sync-1', generation: over.generation ?? 3,
    revoked: over.revoked ?? false, device: over.device, receiptId: over.receiptId, atMs: over.atMs ?? NOW - 1000,
    clockSkewMs: 12, lane: 'real', selfReported: false, commit: COMMIT,
    originalRef: eventFiles[scenario].originalRef, originalPath: eventFiles[scenario].path, sha256: eventFiles[scenario].sha256,
    ...over,
  });
  return {
    schema: audit.INPUT_SCHEMA,
    integrationCommit: COMMIT,
    integrationTree: TREE,
    integrationVersion: '0.9.0',
    versionContract: { desktop: '4.0.0', mobileVersion: '0.9.0', source: 'src-tauri/tauri.desktop.conf.json+base' },
    componentHashes: { ...COMP },
    now: NOW,
    clock: { reliable: true, maxSkewMs: 2000, samples: [{ device: 'macos', skewMs: 12, originalRef: clockMac.originalRef }] },
    packages: [pkg('macos', macPkg, macSig), pkg('windows', winPkg, winSig), pkg('ios', iosPkg, iosSig)],
    installRuns: [
      run('macos', macPkg.sha256),
      run('windows', winPkg.sha256),
      run('iosNative', iosPkg.sha256),
      { platform: 'feishu', commit: COMMIT, realDevice: true, lane: 'real', deviceAlias: 'feishu-lab', originalRef: feishu.originalRef, originalPath: feishu.path, sha256: feishu.sha256, substitutesNativeIos: false },
    ],
    events: [
      ev('online-sync-10s', { eventId: 'evt-online-mac', device: 'macos', receiptId: 'rcpt-online-mac', correlationId: 'corr-online-1', serverReceivedAtMs: NOW - 4000, visibleAtMs: NOW - 1800 }),
      ev('online-sync-10s', { eventId: 'evt-online-win', device: 'windows', receiptId: 'rcpt-online-win', correlationId: 'corr-online-1', serverReceivedAtMs: NOW - 4000, visibleAtMs: NOW - 1500 }),
      ev('online-sync-10s', { eventId: 'evt-online-ios', device: 'iosNative', receiptId: 'rcpt-online-ios', correlationId: 'corr-online-1', serverReceivedAtMs: NOW - 4000, visibleAtMs: NOW - 1200 }),
      ev('offline-recover', { eventId: 'evt-off-1', device: 'windows', receiptId: 'rcpt-off-1', recovered: true, duplicateWrite: false, writers: ['windows'] }),
      ev('claim-single-holder', { eventId: 'evt-claim-mac', device: 'macos', receiptId: 'rcpt-claim-1', claimed: true, holderDevice: 'macos', writers: ['macos'] }),
      ev('claim-single-holder', { eventId: 'evt-claim-win', device: 'windows', receiptId: 'rcpt-claim-2', claimed: false, holderDevice: 'macos', writers: ['macos'] }),
      ev('old-end-no-resurrect', { eventId: 'evt-rev-1', device: 'macos', receiptId: 'rcpt-rev-1', revoked: true, resurrected: false, replayedAfterRevoke: false, generation: 4, priorGeneration: 3 }),
      ev('attachment-readback', { eventId: 'evt-att-1', device: 'macos', receiptId: 'rcpt-att-1', attachmentSha256: attachHash, readbackSha256: attachHash, readbackOpened: true }),
      ev('phone-pause', { eventId: 'evt-pause-ios', device: 'iosNative', receiptId: 'rcpt-pause-1', paused: true }),
      ev('phone-pause', { eventId: 'evt-pause-mac', device: 'macos', receiptId: 'rcpt-pause-2', paused: true }),
      ev('mac-offline-windows-continue', { eventId: 'evt-mac-off', device: 'macos', receiptId: 'rcpt-t6-1', handoffId: 'handoff-t6-1', correlationId: 'handoff-t6-1', offline: true, holder: false, atMs: NOW - 1100 }),
      ev('mac-offline-windows-continue', { eventId: 'evt-win-go', device: 'windows', receiptId: 'rcpt-t6-2', handoffId: 'handoff-t6-1', correlationId: 'handoff-t6-1', continued: true, holder: true, atMs: NOW - 1000 }),
    ],
  };
}

function withRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'prism-c24-g06-xd-'));
  try {
    return fn(root, buildPositive(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('positive: current desktop 4.0.0 and mobile 0.9.0 split stays offline-complete and not device-verified', () => {
  withRoot((root, input) => {
    const result = audit.auditCrossDevice(input, { originalsRoot: root, now: NOW });
    assert.equal(result.ok, true, JSON.stringify(result.items.filter((i) => i.status !== 'pass')));
    assert.equal(result.deviceVerified, false);
    assert.equal(result.versionContract.split, true);
    const mac = result.items.find((i) => i.id === 'Mac-1');
    const ios = result.items.find((i) => i.id === 'iOS-1');
    assert.equal(mac.signatureStatus, 'verified');
    assert.equal(mac.version, '4.0.0');
    assert.equal(ios.version, '0.9.0');
    assert.equal(mac.tree, TREE);
  });
});

test('historical unified 0.9.0 records remain compatible when no split contract is declared', () => {
  withRoot((root, input) => {
    delete input.versionContract;
    for (const pkg of input.packages) {
      pkg.version = '0.9.0';
      delete pkg.observedVersion;
    }
    const result = audit.auditCrossDevice(input, { originalsRoot: root, now: NOW });
    assert.equal(result.ok, true, JSON.stringify(result.items.filter((i) => i.status !== 'pass')));
    assert.equal(result.versionContract.split, false);
    assert.equal(result.deviceVerified, false);
  });
});

test('negative: desktop downgrade, desktop disagreement and mobile drift fail closed', () => {
  withRoot((root, input) => {
    input.packages[0].version = '0.9.0';
    input.packages[0].observedVersion = '0.9.0';
    const downgraded = audit.auditCrossDevice(input, { originalsRoot: root, now: NOW });
    assert.equal(downgraded.ok, false);
    assert.ok(downgraded.items.find((i) => i.id === 'Mac-1').reasons.includes('version-mismatch'));
  });
  withRoot((root, input) => {
    input.packages[1].version = '4.0.1';
    input.packages[1].observedVersion = '4.0.1';
    const disagreed = audit.auditCrossDevice(input, { originalsRoot: root, now: NOW });
    assert.equal(disagreed.ok, false);
    const win = disagreed.items.find((i) => i.id === 'Win-1');
    assert.ok(win.reasons.includes('version-mismatch') || win.reasons.includes('desktop-version-mismatch'));
  });
  withRoot((root, input) => {
    input.packages[2].version = '4.0.0';
    input.packages[2].observedVersion = '4.0.0';
    const drifted = audit.auditCrossDevice(input, { originalsRoot: root, now: NOW });
    assert.equal(drifted.ok, false);
    assert.ok(drifted.items.find((i) => i.id === 'iOS-1').reasons.includes('version-mismatch'));
  });
});

test('negative: self-reported split versions without observed/plist evidence fail closed', () => {
  withRoot((root, input) => {
    for (const pkg of input.packages) delete pkg.observedVersion;
    const result = audit.auditCrossDevice(input, { originalsRoot: root, now: NOW });
    assert.equal(result.ok, false);
    assert.ok(result.items.find((i) => i.id === 'Mac-1').reasons.includes('missing-observed-version'));
    assert.ok(result.items.find((i) => i.id === 'iOS-1').reasons.includes('missing-observed-version'));
  });
});

test('negative: missing signature evidence still fails closed on the current split', () => {
  withRoot((root, input) => {
    delete input.packages[2].signature;
    const result = audit.auditCrossDevice(input, { originalsRoot: root, now: NOW });
    assert.equal(result.ok, false);
    assert.ok(result.items.find((i) => i.id === 'iOS-1').reasons.includes('missing-signature-evidence'));
  });
});

test('negative: mixed old package hash, version drift, tree drift, unsigned iOS fail closed', () => {
  withRoot((root, input) => {
    input.previousPackages = { windows: { sha256: input.packages[1].sha256, commit: COMMIT } };
    input.packages[0].version = '0.8.0';
    input.packages[0].observedVersion = '0.8.0';
    input.packages[2].tree = 'cccccccccccccccccccccccccccccccccccccccc';
    input.packages[2].signature.unsigned = true;
    input.packages[2].signature.verified = false;
    input.packages[1].componentHashes.frontend = 'e'.repeat(64);
    const result = audit.auditCrossDevice(input, { originalsRoot: root, now: NOW });
    assert.equal(result.ok, false);
    assert.equal(result.deviceVerified, false);
    const win = result.items.find((i) => i.id === 'Win-1');
    const mac = result.items.find((i) => i.id === 'Mac-1');
    const ios = result.items.find((i) => i.id === 'iOS-1');
    assert.ok(win.reasons.includes('old-package-mix'));
    assert.ok(mac.reasons.includes('version-mismatch'));
    assert.ok(ios.reasons.includes('tree-mismatch') || ios.reasons.includes('tree-mismatch-across-platforms'));
    assert.ok(ios.reasons.includes('unsigned-not-install-evidence') || ios.reasons.includes('signature-not-verified'));
    assert.ok(win.reasons.includes('component-hash-mismatch'));
  });
});
