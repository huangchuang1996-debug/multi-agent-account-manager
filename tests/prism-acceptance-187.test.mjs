import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function readSource(path) {
  if (process.env.PRISM_GIT_REPO && process.env.PRISM_GIT_REF) {
    return execFileSync('git', ['-C', process.env.PRISM_GIT_REPO, 'show', `${process.env.PRISM_GIT_REF}:${path}`], { encoding: 'utf8' });
  }
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
}

async function importSource(path) {
  const source = readSource(path);
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

async function loadAcceptance() {
  const mod = await importSource('scripts/prism-acceptance-187.mjs');
  const markdown = readSource('night/ACCEPTANCE.md');
  const map = mod.buildAcceptance187Map(markdown);
  return { ...mod, markdown, map };
}

test('187-row acceptance table parses into exact category counts and all rows stay 未测', async () => {
  const { map } = await loadAcceptance();
  assert.deepEqual(map.errors, []);
  assert.equal(map.totalItems, 187);
  assert.equal(map.rows.length, 187);
  assert.equal(new Set(map.rows.map((row) => row.id)).size, 187);
  assert.equal(map.rows.every((row) => row.status === '未测'), true);
  assert.deepEqual(map.categories, [
    { name: '原任务回归', count: 28, status: '未测' },
    { name: '三端安装包与安装', count: 21, status: '未测' },
    { name: '八机部署', count: 56, status: '未测' },
    { name: '云桌面窗口', count: 35, status: '未测' },
    { name: '五店十分钟业务窗', count: 30, status: '未测' },
    { name: '实机业务', count: 17, status: '未测' },
  ]);
});

test('every acceptance id has a concrete install operation and evidence expectations', async () => {
  const { map } = await loadAcceptance();
  assert.equal(map.rows.every((row) => typeof row.installOperation === 'string' && row.installOperation.length > 20), true);
  assert.equal(map.rows.every((row) => Array.isArray(row.evidenceExpectations) && row.evidenceExpectations.length > 0), true);
  assert.equal(map.rows.every((row) => typeof row.requirement === 'string' && row.requirement.length > 0), true);
  assert.equal(map.rows.every((row) => row.installOperation.includes(row.requirement) && row.evidenceExpectations[0].includes(row.requirement)), true);
  const macUpgrade = map.rows.find((row) => row.id === 'Mac-3');
  assert.match(macUpgrade.installOperation, /旧叠号包.*升级折光包/);
  assert.match(macUpgrade.evidenceExpectations.join('；'), /bundle id 保持 com\.ldjx\.accountmanager/);
  const rollback = map.rows.find((row) => row.id === 'N五店机-7');
  assert.match(rollback.installOperation, /逆序回退/);
  const business = map.rows.find((row) => row.id === 'S6-来客-3');
  assert.match(business.installOperation, /连续观察十分钟/);
});

test('checked-in install map matches the canonical ACCEPTANCE table row by row', async () => {
  const { map } = await loadAcceptance();
  const artifact = JSON.parse(readSource('night/acceptance-187-install-map.json'));
  assert.equal(artifact.schema, 'prism-acceptance-187-install-map-v1');
  assert.equal(artifact.totalItems, 187);
  assert.equal(artifact.passCount, 0);
  assert.equal(Object.keys(artifact.evidenceFieldMap).length, 14);
  assert.equal(artifact.evidenceFieldMap['编号'], 'id');
  assert.equal(artifact.evidenceFieldMap['独立复核人'], 'independentReviewer');
  assert.deepEqual(artifact.evidenceClasses, ['none', 'real-device', 'branch-delivery', 'offline-test', 'compile', 'simulation', 'static-audit']);
  const project = (row) => ({ id: row.id, category: row.category, order: row.order, installOperation: row.installOperation });
  assert.deepEqual(artifact.rows.map(project), map.rows.map(project));
});

test('negative: duplicate ids, invalid statuses and missing rows fail closed', async () => {
  const { buildAcceptance187Map, markdown } = await loadAcceptance();
  const duplicate = buildAcceptance187Map(markdown.replace('|A00|', '|A01|'));
  assert.ok(duplicate.errors.some((line) => line.includes('duplicate acceptance id')));

  const invalidStatus = buildAcceptance187Map(markdown.replace('|未测|', '|通过|'));
  assert.ok(invalidStatus.errors.some((line) => line.includes('invalid initial status')));

  const missing = buildAcceptance187Map(markdown.split(/\r?\n/).filter((line) => !line.startsWith('|T17|')).join('\n'));
  assert.ok(missing.errors.some((line) => line.includes('expected 187')));
});

function validEvidenceRow(id = 'A00') {
  return {
    id, status: '通过', evidenceClass: 'real-device', machine: 'Mac isolated', operator: 'operator-a',
    time: '2026-12-22T22:00:00+08:00', steps: 'installed package and reran positive/negative regression', taskId: id,
    expected: 'frozen inputs reproduce original assertions', actual: 'same assertions observed on installed package', verdict: 'pass',
    failureReason: '无', fixCommit: '无', retest: '无', independentReviewer: 'reviewer-b', evidenceRefs: [`evidence://redacted/${id}`],
  };
}

function fullEvidenceRows(map, mutate = null) {
  return map.rows.map((row) => {
    const evidence = validEvidenceRow(row.id);
    if (mutate) mutate(evidence, row);
    return evidence;
  });
}

function evidenceDoc(rows) {
  return {
    schema: 'prism-acceptance-evidence-v1', version: '0.9.0', commit: 'a'.repeat(40),
    artifact: { filename: 'candidate.dmg', sha256: 'b'.repeat(64) }, rows,
    summary: { passCount: rows.filter((row) => row.status === '通过').length },
  };
}

test('evidence gate accepts a complete 187-row real-device document without counting offline evidence as acceptance', async () => {
  const { validateAcceptanceEvidenceDocument, map } = await loadAcceptance();
  const rows = fullEvidenceRows(map);
  const result = validateAcceptanceEvidenceDocument(evidenceDoc(rows), map);
  assert.deepEqual(result.errors, []);
  assert.equal(result.passCount, 187);
  assert.equal(result.coverageCount, 187);
  assert.equal(result.complete, true);
  assert.equal(result.accepted, true);
});

test('negative: partial evidence coverage and empty not-applicable fields fail closed', async () => {
  const { validateAcceptanceEvidenceDocument, map } = await loadAcceptance();
  const partial = validateAcceptanceEvidenceDocument(evidenceDoc([validEvidenceRow()]), map);
  assert.equal(partial.ok, false);
  assert.equal(partial.complete, false);
  assert.equal(partial.missingCount, 186);
  assert.ok(partial.errors.some((line) => line.includes('missing evidence row')));

  const rows = fullEvidenceRows(map, (row) => {
    if (row.id === 'A00') row.fixCommit = '';
    if (row.id === 'A01') row.retest = '';
  });
  const result = validateAcceptanceEvidenceDocument(evidenceDoc(rows), map);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes('A00: required evidence field fixCommit missing or empty')));
  assert.ok(result.errors.some((line) => line.includes('A01: required evidence field retest missing or empty')));
});



test('evidence gate allows a complete all-untested template with time=无 but never accepts it as passed', async () => {
  const { validateAcceptanceEvidenceDocument, map } = await loadAcceptance();
  const rows = map.rows.map((row) => ({
    ...validEvidenceRow(row.id),
    status: '未测',
    evidenceClass: 'none',
    time: '无',
    steps: '无',
    actual: '未执行',
    verdict: '未测',
    evidenceRefs: ['evidence://redacted/not-run'],
  }));
  const result = validateAcceptanceEvidenceDocument(evidenceDoc(rows), map);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.equal(result.passCount, 0);
  assert.equal(result.complete, true);
  assert.equal(result.accepted, false);
});

test('negative: executed statuses cannot use 无 as time and malformed time fails closed', async () => {
  const { validateAcceptanceEvidenceDocument, map } = await loadAcceptance();
  const rows = fullEvidenceRows(map, (row) => {
    if (row.id === 'A00') row.time = '无';
    if (row.id === 'A01') row.time = 'not-a-date';
  });
  const result = validateAcceptanceEvidenceDocument(evidenceDoc(rows), map);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes('A00: time cannot be 无 once status is 通过')));
  assert.ok(result.errors.some((line) => line.includes('A01: time must be parseable ISO-8601 text')));
});

test('negative: compile/offline evidence cannot count as pass; failure needs attribution', async () => {
  const { validateAcceptanceEvidenceDocument, map } = await loadAcceptance();
  const compileRows = fullEvidenceRows(map, (row) => {
    if (row.id === 'A00') row.evidenceClass = 'compile';
  });
  const compileResult = validateAcceptanceEvidenceDocument(evidenceDoc(compileRows), map);
  assert.equal(compileResult.ok, false);
  assert.equal(compileResult.accepted, false);
  assert.ok(compileResult.errors.some((line) => line.includes('compile cannot count as 通过')));

  const failureRows = fullEvidenceRows(map, (row) => {
    if (row.id === 'A00') {
      row.status = '失败';
      row.failureReason = '无';
    }
  });
  const failureResult = validateAcceptanceEvidenceDocument(evidenceDoc(failureRows), map);
  assert.equal(failureResult.ok, false);
  assert.ok(failureResult.errors.some((line) => line.includes('failureReason required')));
  assert.ok(failureResult.errors.some((line) => line.includes('attribution must be')));

  const unknownRows = fullEvidenceRows(map);
  unknownRows[0] = { ...unknownRows[0], id: 'NOPE' };
  const unknown = validateAcceptanceEvidenceDocument(evidenceDoc(unknownRows), map);
  assert.equal(unknown.ok, false);
  assert.ok(unknown.errors.some((line) => line.includes('unknown acceptance id')));
  assert.ok(unknown.errors.some((line) => line.includes('A00: missing evidence row')));

  const incompleteRows = fullEvidenceRows(map, (row) => {
    if (row.id === 'A00') {
      row.status = '失败';
      row.failureReason = 'installer did not start';
      row.attribution = 'product-defect';
      delete row.machine;
      delete row.fixCommit;
    }
  });
  const incompleteResult = validateAcceptanceEvidenceDocument(evidenceDoc(incompleteRows), map);
  assert.equal(incompleteResult.ok, false);
  assert.ok(incompleteResult.errors.some((line) => line.includes('required evidence field machine missing or empty')));
  assert.ok(incompleteResult.errors.some((line) => line.includes('required evidence field fixCommit missing or empty')));

  const retestRows = fullEvidenceRows(map, (row) => {
    if (row.id === 'A00') {
      row.status = '待复验';
      row.fixCommit = '无';
    }
    if (row.id === 'A01') row.evidenceClass = 'unverified-claim';
  });
  const retestResult = validateAcceptanceEvidenceDocument(evidenceDoc(retestRows), map);
  assert.equal(retestResult.ok, false);
  assert.ok(retestResult.errors.some((line) => line.includes('fixCommit for 待复验 must be a full 40-hex commit SHA')));
  assert.ok(retestResult.errors.some((line) => line.includes('evidenceClass must be one of')));
});
