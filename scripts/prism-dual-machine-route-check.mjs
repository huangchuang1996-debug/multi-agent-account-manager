#!/usr/bin/env node
// prism-dual-machine-route-check.mjs — offline Lenovo+084 deployment/route
// readiness validator. It consumes a read-only JSON snapshot supplied by an
// authorized operator. It never probes a host, changes routes, deploys, or
// claims server availability.

import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DUAL_MACHINE_NODE_IDS = Object.freeze(['lenovo', '084']);
export const FORBIDDEN_NODE_IDS = Object.freeze(['105', 'training', '七云训练机', '01', '02', '03', '04', '05', '10', '11']);
export const TRAFFIC_CLASSES = Object.freeze(['merchant-domestic', 'overseas', 'muse', 'prism']);
export const ROUTE_MODES = Object.freeze(['connected', 'separated']);
export const DEFAULT_MAX_EVIDENCE_AGE_MS = 5 * 60_000;

const SHA256_RE = /^[0-9a-f]{64}$/i;
const ROUTE_MUTATION_RE = /(\bnetsh\b|\biptables\b|\bpfctl\b|\bip\s+route\b|\broute\s+(add|delete|change)\b|default[\s_-]?route|default[\s_-]?gateway|set[\s_-]?default[\s_-]?route|整机路由)/i;
const SECRET_RE = /(BEGIN [A-Z ]*PRIVATE KEY|password\s*=|passwd\s*=|token\s*=|secret\s*=|口令|密码|凭据)/i;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function collectStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      out.push(key);
      collectStrings(item, out);
    }
  }
  return out;
}

function hasRouteMutation(value) {
  return collectStrings(value).some((item) => ROUTE_MUTATION_RE.test(item));
}

function hasSecretLikeText(value) {
  return collectStrings(value).some((item) => SECRET_RE.test(item));
}

export function expectedEgress(mode, trafficClass) {
  if (!ROUTE_MODES.includes(mode)) return null;
  if (!TRAFFIC_CLASSES.includes(trafficClass)) return null;
  if (trafficClass === 'merchant-domestic') return mode === 'connected' ? '084' : 'local-direct';
  return 'vultr';
}

export function buildDualMachineRollbackPlan(applyOrder) {
  const errors = [];
  if (!Array.isArray(applyOrder) || applyOrder.length !== 2 || new Set(applyOrder).size !== 2 || !applyOrder.every((id) => DUAL_MACHINE_NODE_IDS.includes(id))) {
    errors.push('applyOrder must contain lenovo and 084 exactly once');
  }
  const rollbackOrder = errors.length ? [] : [...applyOrder].reverse();
  return {
    schema: 'prism-dual-machine-rollback-v1',
    offlineOnly: true,
    deploymentClaimed: false,
    serverAvailability: 'unverified',
    applyOrder: errors.length ? [] : [...applyOrder],
    rollbackOrder,
    stages: [
      { stage: 1, action: 'freeze-writes-and-expansion', mutates: false, requiredEvidence: '冻结边界、在途写清零、维护窗口和批准人' },
      { stage: 2, action: 'capture-current-state', mutates: false, requiredEvidence: '双机版本、进程、备份、路由矩阵和时间戳' },
      ...rollbackOrder.map((nodeId, index) => ({
        stage: index + 3,
        action: 'restore-node-reverse-apply-order',
        nodeId,
        mutates: true,
        requiredEvidence: '恢复制品版本、64位SHA-256、进程/PID、健康回读和本机四路路由证据',
      })),
      { stage: rollbackOrder.length + 3, action: 'verify-complete-route-matrix', mutates: false, requiredEvidence: 'merchant-domestic/overseas/muse/prism 四路全部重新回读，禁止沿用回滚前缓存' },
      { stage: rollbackOrder.length + 4, action: 'resume-or-stop', mutates: false, requiredEvidence: '全部通过才可解除冻结；任一失败保持停止扩面并保留独立管理通道' },
    ],
    errors,
  };
}

export function validateRollbackPlan(plan, applyOrder) {
  const errors = [];
  const expected = buildDualMachineRollbackPlan(applyOrder);
  if (expected.errors.length) return { ok: false, errors: expected.errors };
  if (plan?.schema !== 'prism-dual-machine-rollback-v1') errors.push('rollback schema mismatch');
  if (JSON.stringify(plan?.applyOrder) !== JSON.stringify(expected.applyOrder)) {
    errors.push(`applyOrder must match the approved order: expected ${expected.applyOrder.join(',')}`);
  }
  if (JSON.stringify(plan?.rollbackOrder) !== JSON.stringify(expected.rollbackOrder)) {
    errors.push(`rollbackOrder must be exact reverse of applyOrder: expected ${expected.rollbackOrder.join(',')}`);
  }
  if (plan?.deploymentClaimed !== false) errors.push('rollback plan must keep deploymentClaimed=false');
  if (plan?.serverAvailability !== 'unverified') errors.push('rollback plan must keep serverAvailability=unverified');
  const shape = (stages) => (Array.isArray(stages) ? stages.map((stage) => ({
    stage: stage?.stage,
    action: stage?.action,
    nodeId: stage?.nodeId ?? null,
    mutates: stage?.mutates,
  })) : null);
  if (JSON.stringify(shape(plan?.stages)) !== JSON.stringify(shape(expected.stages))) {
    errors.push('rollback stages must preserve freeze/capture, reverse node restore, route revalidation and resume-or-stop order');
  }
  return { ok: errors.length === 0, errors };
}

function validateArtifact(nodeId, artifact, errors) {
  if (!isObject(artifact)) {
    errors.push(`${nodeId}: artifact evidence missing`);
    return;
  }
  if (!nonempty(artifact.version)) errors.push(`${nodeId}: artifact.version missing`);
  if (!SHA256_RE.test(artifact.sha256 ?? '')) errors.push(`${nodeId}: artifact.sha256 missing or invalid`);
  if (artifact.signatureState !== 'signed-valid') errors.push(`${nodeId}: artifact signature is not signed-valid`);
  if (artifact.installable !== true) errors.push(`${nodeId}: artifact is not proven installable`);
  if (!nonempty(artifact.sourceRef)) errors.push(`${nodeId}: artifact.sourceRef missing`);
}

function validateRoute(nodeId, mode, trafficClass, route, now, maxEvidenceAgeMs, errors) {
  const expected = expectedEgress(mode, trafficClass);
  if (!isObject(route)) {
    errors.push(`${nodeId}.${trafficClass}: route evidence missing; expected ${expected}`);
    return;
  }
  if (route.expectedEgress !== expected) errors.push(`${nodeId}.${trafficClass}: expectedEgress must be ${expected}`);
  if (route.observedEgress !== expected) errors.push(`${nodeId}.${trafficClass}: observed ${route.observedEgress ?? 'missing'} != expected ${expected}`);
  if (mode === 'connected' && trafficClass === 'merchant-domestic' && (route.usedDirect === true || route.observedEgress === 'local-direct')) {
    errors.push(`${nodeId}.${trafficClass}: direct domestic egress is forbidden while Lenovo and 084 are connected`);
  }
  if (trafficClass !== 'merchant-domestic' && route.observedEgress === 'local-direct') {
    errors.push(`${nodeId}.${trafficClass}: overseas/Muse/Prism traffic must not use direct egress`);
  }
  if (!nonempty(route.evidenceId)) errors.push(`${nodeId}.${trafficClass}: evidenceId missing`);
  if (!Number.isFinite(route.observedAt)) {
    errors.push(`${nodeId}.${trafficClass}: observedAt missing`);
  } else {
    if (route.observedAt > now + 5000) errors.push(`${nodeId}.${trafficClass}: evidence timestamp is in the future`);
    if (now - route.observedAt > maxEvidenceAgeMs) errors.push(`${nodeId}.${trafficClass}: evidence is stale`);
  }
  if (route.managementIndependent !== true) errors.push(`${nodeId}.${trafficClass}: management independence not proven`);
}

export function validateDualMachineInventory(input, options = {}) {
  const now = options.now ?? Date.now();
  const maxEvidenceAgeMs = options.maxEvidenceAgeMs ?? DEFAULT_MAX_EVIDENCE_AGE_MS;
  const errors = [];
  const warnings = [];
  if (!isObject(input)) return { ok: false, errors: ['inventory must be an object'], warnings, deploymentClaimed: false, serverAvailability: 'unverified' };
  if (input.schema !== 'prism-dual-machine-readonly-v1') errors.push('schema must be prism-dual-machine-readonly-v1');
  if (!ROUTE_MODES.includes(input.mode)) errors.push(`mode must be one of ${ROUTE_MODES.join('/')}`);
  if (!Number.isFinite(input.capturedAt)) errors.push('capturedAt missing');
  else {
    if (input.capturedAt > now + 5000) errors.push('capturedAt is in the future');
    if (now - input.capturedAt > maxEvidenceAgeMs) errors.push('inventory is stale');
  }
  if (!Array.isArray(input.nodes)) {
    errors.push('nodes must be an array');
    return finish(errors, warnings);
  }
  const ids = input.nodes.map((node) => node?.nodeId);
  for (const id of ids) {
    if (FORBIDDEN_NODE_IDS.includes(String(id))) errors.push(`node ${id}: seven-cloud/training-machine target is explicitly excluded`);
    else if (!DUAL_MACHINE_NODE_IDS.includes(String(id))) errors.push(`node ${id ?? 'missing'}: unknown node outside Lenovo+084 scope`);
  }
  for (const required of DUAL_MACHINE_NODE_IDS) {
    if (!ids.includes(required)) errors.push(`${required}: required node missing`);
  }
  if (new Set(ids).size !== ids.length) errors.push('nodes contain duplicate nodeId');
  if (hasRouteMutation(input)) errors.push('inventory contains whole-machine route mutation directives; application-level evidence is required');
  if (hasSecretLikeText(input)) errors.push('inventory contains secret-like text; provide only non-secret references');

  for (const node of input.nodes ?? []) {
    if (!isObject(node) || !DUAL_MACHINE_NODE_IDS.includes(String(node.nodeId))) continue;
    const nodeId = String(node.nodeId);
    if (node.management?.reachable !== true) errors.push(`${nodeId}: independent management channel not reachable in supplied evidence`);
    if (node.management?.independentFromBusiness !== true) errors.push(`${nodeId}: management/business channel independence missing`);
    if (!nonempty(node.management?.identity)) errors.push(`${nodeId}: management identity evidence missing`);
    if (node.process?.running !== true) errors.push(`${nodeId}: target process is not proven running`);
    if (!nonempty(node.process?.appId) || !nonempty(node.process?.processName)) errors.push(`${nodeId}: process appId/processName missing`);
    if (!nonempty(node.process?.pidEvidence)) errors.push(`${nodeId}: independent PID evidence missing`);
    validateArtifact(nodeId, node.artifact, errors);
    if (node.backup?.capable !== true || node.backup?.restoreCapable !== true) errors.push(`${nodeId}: backup/restore capability missing`);
    if (!nonempty(node.backup?.rollbackVersion) || !SHA256_RE.test(node.backup?.rollbackSha256 ?? '')) errors.push(`${nodeId}: rollback version or SHA-256 missing`);
    if (node.inFlightWrites !== 0) errors.push(`${nodeId}: in-flight writes must be zero`);
    for (const trafficClass of TRAFFIC_CLASSES) {
      validateRoute(nodeId, input.mode, trafficClass, node.routes?.[trafficClass], now, maxEvidenceAgeMs, errors);
    }
  }
  return finish(errors, warnings);

  function finish(innerErrors, innerWarnings) {
    return {
      schema: 'prism-dual-machine-precheck-v1',
      offlineOnly: true,
      ok: innerErrors.length === 0,
      deployGate: innerErrors.length === 0 ? 'passed-offline-readiness-only' : 'blocked',
      deploymentClaimed: false,
      serverAvailability: 'unverified',
      errors: innerErrors,
      warnings: innerWarnings,
      topology: {
        nodes: DUAL_MACHINE_NODE_IDS,
        excluded: ['105 training machine', 'seven-cloud 01/02/03/04/05/10/11'],
        trafficExpectations: Object.fromEntries(TRAFFIC_CLASSES.map((trafficClass) => [trafficClass, {
          connected: expectedEgress('connected', trafficClass),
          separated: expectedEgress('separated', trafficClass),
        }])),
      },
    };
  }
}

function parseArgs(argv) {
  const opts = { inventory: null, now: null, rollbackPlan: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${arg} requires a value`);
      return argv[i];
    };
    if (arg === '--inventory') opts.inventory = resolve(next());
    else if (arg === '--now') opts.now = Number(next());
    else if (arg === '--rollback-plan') opts.rollbackPlan = next();
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: node scripts/prism-dual-machine-route-check.mjs --inventory FILE [--now MS] [--json]\n       node scripts/prism-dual-machine-route-check.mjs --rollback-plan lenovo,084 [--json]');
      process.exit(0);
    } else throw new Error(`unknown arg: ${arg}`);
  }
  if (!opts.inventory && !opts.rollbackPlan) throw new Error('either --inventory or --rollback-plan is required');
  return opts;
}

export function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  let payload;
  let code = 0;
  if (opts.rollbackPlan) {
    payload = buildDualMachineRollbackPlan(opts.rollbackPlan.split(',').map((part) => part.trim()).filter(Boolean));
    code = payload.errors.length ? 1 : 0;
  } else {
    const input = JSON.parse(readFileSync(opts.inventory, 'utf8'));
    payload = validateDualMachineInventory(input, { ...(Number.isFinite(opts.now) ? { now: opts.now } : {}) });
    code = payload.ok ? 0 : 1;
  }
  if (opts.json || opts.inventory) console.log(JSON.stringify(payload, null, 2));
  else for (const stage of payload.stages ?? []) console.log(`${stage.stage}. ${stage.action}${stage.nodeId ? ` ${stage.nodeId}` : ''} — ${stage.requiredEvidence}`);
  return code;
}

const invokedAsCli = process.argv[1] && import.meta.url.startsWith('file:') && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
if (invokedAsCli) {
  try {
    process.exit(main());
  } catch (error) {
    console.error(`DUAL_MACHINE_ROUTE_CHECK_ERROR ${error.stack || error}`);
    process.exit(2);
  }
}
