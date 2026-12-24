import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACCEPTANCE_TOTAL,
  buildAcceptance187Map,
  listAcceptanceBoards,
  validateAcceptanceEvidenceDocument,
  validateAcceptancePlatformVersions,
} from '../scripts/prism-acceptance-187.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const markdown = readFileSync(join(ROOT, 'night/ACCEPTANCE.md'), 'utf8');
const map = buildAcceptance187Map(markdown);

test('C24 boards keep 187 denominator and separately list retired clouds, dual machine, paused login actions, untested', () => {
  assert.deepEqual(map.errors, []);
  assert.equal(map.totalItems, ACCEPTANCE_TOTAL);
  assert.equal(map.rows.length, 187);
  const boards = listAcceptanceBoards(map);
  assert.equal(boards.denominator, 187);
  assert.equal(boards.sevenCloudRetired.count, 84);
  assert.equal(boards.sevenCloudRetired.ids.every((row) => row.inDenominator && row.newTarget === false), true);
  assert.equal(boards.dualMachineReplacement.count, 10);
  assert.equal(boards.dualMachineReplacement.ids.every((row) => row.inDenominator === false), true);
  assert.deepEqual(boards.loginPaused.actions.map((row) => row.action), [
    '设备登录同步',
    '01三机登录与关 Mac 试点',
    '九席授权',
    '抖音登录',
    '飞书唤醒',
  ]);
  assert.equal(boards.loginPaused.ids.length, 0);
  assert.equal(boards.untestedVsRealDevicePass.untestedCount, 187);
  assert.equal(boards.untestedVsRealDevicePass.realDevicePassCount, 0);
  assert.equal(map.rows.some((row) => row.id.startsWith('DM-')), false);
});

test('Mac-5/Win-5/iOS-5 first readonly operations, sync and attachments stay in continue testing', () => {
  const boards = listAcceptanceBoards(map);
  const pausedIds = boards.loginPaused.ids.map((row) => row.id);
  const continueIds = boards.continueTesting.ids.map((row) => row.id);
  for (const id of ['Mac-5', 'Win-5', 'iOS-5', 'T5', 'T15', 'A05', 'T2']) {
    assert.equal(pausedIds.includes(id), false, `${id} must not be login-paused`);
    assert.equal(continueIds.includes(id), true, `${id} must stay in continue testing`);
  }
  const mac5 = map.rows.find((row) => row.id === 'Mac-5');
  assert.match(mac5.requirement, /只读单/);
  assert.match(mac5.requirement, /中文与附件/);
});

test('negative: 不复制登录态 reminders and 九席分发 are not classified as paused login', () => {
  const boards = listAcceptanceBoards(map);
  const pausedIds = new Set(boards.loginPaused.ids.map((row) => row.id));
  const continueIds = new Set(boards.continueTesting.ids.map((row) => row.id));
  const blockedIds = new Set(boards.loginPrerequisiteBlocked.ids.map((row) => row.id));
  assert.equal(pausedIds.has('W01-1'), false);
  assert.equal(continueIds.has('W01-1'), true);
  assert.equal(blockedIds.has('W01-1'), true);
  assert.equal(pausedIds.has('T2'), false);
  assert.equal(pausedIds.has('T15'), false);
  assert.equal([...pausedIds].some((id) => /^W\d{2}-/.test(id)), false);
  assert.equal(boards.loginPaused.actions.some((row) => row.action === '九席授权'), true);
  assert.equal(map.rows.find((row) => row.id === 'T2').scope, '九席分发');
});

test('missing login prerequisite is listed as an actual blocker without leaving the 187 denominator', () => {
  const rows = map.rows.map((row) => ({
    id: row.id,
    status: row.id === 'Mac-5' ? '受阻' : '未测',
    evidenceClass: 'none',
    machine: 'lab', operator: 'op',
    time: row.id === 'Mac-5' ? '2026-12-24T12:08:00+08:00' : '无',
    steps: '无', taskId: row.id, expected: 'x',
    actual: row.id === 'Mac-5' ? '安装版缺登录前提，只读单未发出' : '未执行',
    verdict: row.id === 'Mac-5' ? '受阻' : '未测',
    failureReason: row.id === 'Mac-5' ? '缺登录前提' : '无',
    attribution: row.id === 'Mac-5' ? 'authorization' : undefined,
    fixCommit: '无', retest: '无', independentReviewer: 'r',
    evidenceRefs: ['evidence://redacted'],
  }));
  const doc = {
    schema: 'prism-acceptance-evidence-v1', version: '0.9.0', commit: 'a'.repeat(40),
    artifact: { filename: 'candidate.dmg', sha256: 'b'.repeat(64) }, rows,
    summary: { passCount: 0 },
  };
  const result = validateAcceptanceEvidenceDocument(doc, map);
  assert.equal(result.ok, true);
  assert.equal(result.boards.loginPaused.ids.some((row) => row.id === 'Mac-5'), false);
  const mac5 = result.boards.loginPrerequisiteBlocked.ids.find((row) => row.id === 'Mac-5');
  assert.equal(mac5.blockedNow, true);
  assert.equal(result.boards.denominator, 187);
  assert.equal(result.coverageCount, 187);
});

test('acceptance platform versions follow desktop 4.0.0 and mobile 0.9.0 contract', () => {
  const contract = { desktop: '4.0.0', mobileVersion: '0.9.0', split: true, source: 'src-tauri/tauri.desktop.conf.json+base' };
  const ok = validateAcceptancePlatformVersions({
    platformPackages: [
      { platform: 'macos', version: '4.0.0', observedVersion: '4.0.0' },
      { platform: 'windows', version: '4.0.0', observedVersion: '4.0.0' },
      { platform: 'ios', version: '0.9.0', observedVersion: '0.9.0' },
    ],
  }, contract);
  assert.equal(ok.ok, true);

  const historical = validateAcceptancePlatformVersions({ version: '0.9.0' }, { split: false });
  assert.equal(historical.checked, false);

  const downgraded = validateAcceptancePlatformVersions({
    platformPackages: [
      { platform: 'macos', version: '0.9.0', observedVersion: '0.9.0' },
      { platform: 'windows', version: '4.0.0', observedVersion: '4.0.0' },
      { platform: 'ios', version: '0.9.0', observedVersion: '0.9.0' },
    ],
  }, contract);
  assert.equal(downgraded.ok, false);

  const drifted = validateAcceptancePlatformVersions({
    platformPackages: [
      { platform: 'macos', version: '4.0.0', observedVersion: '4.0.0' },
      { platform: 'windows', version: '4.0.0', observedVersion: '4.0.0' },
      { platform: 'ios', version: '4.0.0', observedVersion: '4.0.0' },
    ],
  }, contract);
  assert.equal(drifted.ok, false);

  const disagreed = validateAcceptancePlatformVersions({
    platformPackages: [
      { platform: 'macos', version: '4.0.0', observedVersion: '4.0.0' },
      { platform: 'windows', version: '4.0.1', observedVersion: '4.0.1' },
      { platform: 'ios', version: '0.9.0', observedVersion: '0.9.0' },
    ],
  }, contract);
  assert.equal(disagreed.ok, false);

  const selfReportedOnly = validateAcceptancePlatformVersions({
    platformPackages: [
      { platform: 'macos', version: '4.0.0' },
      { platform: 'windows', version: '4.0.0' },
      { platform: 'ios', version: '0.9.0' },
    ],
  }, contract);
  assert.equal(selfReportedOnly.ok, false);
});

test('offline or compile evidence never enters the real-device pass board', () => {
  const rows = map.rows.map((row) => ({
    id: row.id,
    status: row.id === 'A00' ? '通过' : '未测',
    evidenceClass: row.id === 'A00' ? 'offline-test' : 'none',
    machine: 'lab', operator: 'op', time: row.id === 'A00' ? '2026-12-24T12:00:00+08:00' : '无',
    steps: '无', taskId: row.id, expected: 'x', actual: 'y', verdict: row.id === 'A00' ? 'pass' : '未测',
    failureReason: '无', fixCommit: '无', retest: '无', independentReviewer: 'r',
    evidenceRefs: ['evidence://redacted'],
  }));
  const doc = {
    schema: 'prism-acceptance-evidence-v1', version: '0.9.0', commit: 'a'.repeat(40),
    artifact: { filename: 'candidate.dmg', sha256: 'b'.repeat(64) }, rows,
    summary: { passCount: 1 },
  };
  const result = validateAcceptanceEvidenceDocument(doc, map);
  assert.equal(result.ok, false);
  assert.equal(result.boards.untestedVsRealDevicePass.realDevicePassCount, 0);
  assert.deepEqual(result.boards.untestedVsRealDevicePass.offlineOrCompilePassAttempts, ['A00']);
});
