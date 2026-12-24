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
} from '../scripts/prism-acceptance-187.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const markdown = readFileSync(join(ROOT, 'night/ACCEPTANCE.md'), 'utf8');
const map = buildAcceptance187Map(markdown);

test('C24 boards keep 187 denominator and separately list retired clouds, dual machine, login pause, untested', () => {
  assert.deepEqual(map.errors, []);
  assert.equal(map.totalItems, ACCEPTANCE_TOTAL);
  assert.equal(map.rows.length, 187);
  const boards = listAcceptanceBoards(map);
  assert.equal(boards.denominator, 187);
  assert.equal(boards.sevenCloudRetired.count, 84);
  assert.equal(boards.sevenCloudRetired.ids.every((row) => row.inDenominator && row.newTarget === false), true);
  assert.equal(boards.dualMachineReplacement.count, 10);
  assert.equal(boards.dualMachineReplacement.ids.every((row) => row.inDenominator === false), true);
  assert.ok(boards.loginPaused.ids.some((row) => row.id === 'Mac-5'));
  assert.ok(boards.loginPaused.ids.some((row) => row.id === 'Win-5'));
  assert.ok(boards.loginPaused.ids.some((row) => row.id === 'iOS-5'));
  assert.ok(boards.loginPaused.count >= 3);
  assert.equal(boards.untestedVsRealDevicePass.untestedCount, 187);
  assert.equal(boards.untestedVsRealDevicePass.realDevicePassCount, 0);
  assert.equal(map.rows.some((row) => row.id.startsWith('DM-')), false);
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
