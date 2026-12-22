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

const NOW = 1782200000000;
const SHA = 'c'.repeat(64);

function route(egress, offset = 0) {
  return {
    expectedEgress: egress,
    observedEgress: egress,
    evidenceId: `evidence-${egress}-${offset}`,
    observedAt: NOW - 30_000,
    managementIndependent: true,
  };
}

function node(nodeId, mode) {
  const domestic = mode === 'connected' ? '084' : 'local-direct';
  return {
    nodeId,
    management: { reachable: true, identity: `mgmt-${nodeId}`, independentFromBusiness: true },
    process: { appId: 'prism-desktop', processName: 'prism-desktop', running: true, pidEvidence: `pid-${nodeId}` },
    artifact: { version: '0.9.0', sha256: SHA, signatureState: 'signed-valid', installable: true, sourceRef: 'offline-artifact-evidence' },
    backup: { capable: true, restoreCapable: true, rollbackVersion: '0.8.9', rollbackSha256: SHA },
    inFlightWrites: 0,
    routes: {
      'merchant-domestic': route(domestic, 1),
      overseas: route('vultr', 2),
      muse: route('vultr', 3),
      prism: route('vultr', 4),
    },
  };
}

function inventory(mode, nodes = null) {
  return {
    schema: 'prism-dual-machine-readonly-v1',
    capturedAt: NOW - 10_000,
    mode,
    nodes: nodes ?? [node('lenovo', mode), node('084', mode)],
  };
}

async function loadChecker() {
  return importSource('scripts/prism-dual-machine-route-check.mjs');
}

test('positive: connected Lenovo+084 inventory passes offline readiness without claiming deployment', async () => {
  const { validateDualMachineInventory } = await loadChecker();
  const result = validateDualMachineInventory(inventory('connected'), { now: NOW });
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.equal(result.deployGate, 'passed-offline-readiness-only');
  assert.equal(result.deploymentClaimed, false);
  assert.equal(result.serverAvailability, 'unverified');
});

test('positive: separated mode allows per-machine domestic direct but keeps Muse/Prism/overseas on Vultr', async () => {
  const { validateDualMachineInventory } = await loadChecker();
  const result = validateDualMachineInventory(inventory('separated'), { now: NOW });
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
});

test('negative: connected domestic direct, wrong Vultr route, stale evidence and in-flight writes fail', async () => {
  const { validateDualMachineInventory } = await loadChecker();
  const bad = inventory('connected');
  bad.nodes[0].routes['merchant-domestic'] = { ...bad.nodes[0].routes['merchant-domestic'], expectedEgress: '084', observedEgress: 'local-direct', usedDirect: true };
  bad.nodes[1].routes.muse = { ...bad.nodes[1].routes.muse, observedEgress: 'unknown' };
  bad.nodes[1].routes.prism = { ...bad.nodes[1].routes.prism, observedAt: NOW - 10 * 60_000 };
  bad.nodes[0].inFlightWrites = 1;
  const result = validateDualMachineInventory(bad, { now: NOW });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes('direct domestic egress is forbidden')));
  assert.ok(result.errors.some((line) => line.includes('muse')));
  assert.ok(result.errors.some((line) => line.includes('stale')));
  assert.ok(result.errors.some((line) => line.includes('in-flight writes')));
});

test('negative: seven-cloud/training machines and whole-route mutation directives are excluded', async () => {
  const { validateDualMachineInventory } = await loadChecker();
  const withCloud = inventory('connected', [node('lenovo', 'connected'), node('084', 'connected'), node('01', 'connected')]);
  const result = validateDualMachineInventory(withCloud, { now: NOW });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes('explicitly excluded')));

  const mutated = inventory('connected');
  mutated.notes = 'do not run: netsh interface ip set address or route add default gateway';
  const mutationResult = validateDualMachineInventory(mutated, { now: NOW });
  assert.equal(mutationResult.ok, false);
  assert.ok(mutationResult.errors.some((line) => line.includes('whole-machine route mutation')));
});

test('rollback plan is the exact reverse of the approved apply order', async () => {
  const { buildDualMachineRollbackPlan, validateRollbackPlan } = await loadChecker();
  const plan = buildDualMachineRollbackPlan(['lenovo', '084']);
  assert.deepEqual(plan.rollbackOrder, ['084', 'lenovo']);
  assert.equal(validateRollbackPlan(plan, ['lenovo', '084']).ok, true);
  const wrong = { ...plan, rollbackOrder: ['lenovo', '084'] };
  const wrongResult = validateRollbackPlan(wrong, ['lenovo', '084']);
  assert.equal(wrongResult.ok, false);
  assert.ok(wrongResult.errors.some((line) => line.includes('exact reverse')));

  const wrongStages = { ...plan, stages: plan.stages.map((stage) => stage.action === 'verify-complete-route-matrix' ? { ...stage, action: 'resume-without-revalidation' } : stage) };
  const wrongStageResult = validateRollbackPlan(wrongStages, ['lenovo', '084']);
  assert.equal(wrongStageResult.ok, false);
  assert.ok(wrongStageResult.errors.some((line) => line.includes('rollback stages')));

  const claimed = { ...plan, deploymentClaimed: true };
  assert.equal(validateRollbackPlan(claimed, ['lenovo', '084']).ok, false);
  assert.ok(buildDualMachineRollbackPlan(['lenovo', '01']).errors.length > 0);
});

test('verification plan document matches checker topology and keeps the exclusion explicit', async () => {
  const { TRAFFIC_CLASSES, expectedEgress } = await loadChecker();
  const plan = JSON.parse(readSource('deploy/dual-machine/verification-plan.json'));
  assert.equal(plan.schema, 'prism-dual-machine-verification-plan-v1');
  assert.deepEqual(plan.scope.nodes, ['lenovo', '084']);
  assert.equal(JSON.stringify(plan.scope.excluded).includes('105'), true);
  assert.equal(JSON.stringify(plan.scope.excluded).includes('01/02/03/04/05/10/11'), true);
  assert.equal(plan.checks.length, 10);
  for (const trafficClass of TRAFFIC_CLASSES) {
    assert.equal(plan.trafficMatrix[trafficClass].connected, expectedEgress('connected', trafficClass));
    assert.equal(plan.trafficMatrix[trafficClass].separated, expectedEgress('separated', trafficClass));
  }
  assert.equal(plan.deploymentClaimed, false);
  assert.equal(plan.serverAvailability, 'unverified');
});
