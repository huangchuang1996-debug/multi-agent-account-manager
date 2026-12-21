#!/usr/bin/env node
// prism-executor-precheck.mjs — reusable offline deployment precheck for
// executor authority across 七云01/02/03/04/05/10/11 and the five-store machine.
//
// Reads local JSON only. It never touches devices, networks, credentials,
// processes or deployment state. Input may be either:
//   {"takeovers": [current authority rows]}
//   {"records": [current authority rows]}
//   {"snapshots": [{"endpoint":"03","atMs":...,"takeovers":[rows]}], "executors": [...]}
// Optional --claim JSON is one write claim or an array of claims; every claim is
// fenced against holder, latest generation, lease, handover and reconciliation.
//
// Usage:
//   node scripts/prism-executor-precheck.mjs --input authority.json
//     [--claim writes.json] [--now 1797868800000] [--require-fleet] [--json]
// Exit 0 = pass, 1 = blocked/errors, 2 = input/usage error.

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assessExecutorAuthority,
  evaluateExecutorWriteClaims,
} from './prism-executor-authority.mjs';

function parseArgs(argv) {
  const opts = {input: null, claim: null, now: null, requireFleet: false, json: false};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${arg} requires a value`);
      return argv[i];
    };
    switch (arg) {
      case '--input': opts.input = resolve(next()); break;
      case '--claim': opts.claim = resolve(next()); break;
      case '--now': opts.now = Number(next()); break;
      case '--require-fleet': opts.requireFleet = true; break;
      case '--json': opts.json = true; break;
      case '--help': case '-h':
        console.log('see header comment for usage');
        process.exit(0);
      default:
        throw new Error(`unknown arg: ${arg}`);
    }
  }
  if (!opts.input) throw new Error('--input is required');
  if (opts.now !== null && (!Number.isFinite(opts.now) || opts.now < 0)) throw new Error('--now must be a finite millisecond timestamp');
  return opts;
}

function readJson(path, label) {
  if (!existsSync(path)) throw new Error(`${label} not found: ${path}`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error.message}`);
  }
}

let opts;
try {
  opts = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(`prism-executor-precheck: ${error.message}`);
  process.exit(2);
}

let input;
try {
  input = readJson(opts.input, 'authority input');
} catch (error) {
  console.error(`prism-executor-precheck: ${error.message}`);
  process.exit(2);
}

const options = {requireFleet: opts.requireFleet};
if (opts.now !== null) options.now = opts.now;
const result = assessExecutorAuthority(input, options);
const errors = [...result.errors];
const warnings = [...result.warnings];
const writeClaims = [];

if (opts.claim) {
  let claims;
  try {
    claims = readJson(opts.claim, 'write claims');
  } catch (error) {
    console.error(`prism-executor-precheck: ${error.message}`);
    process.exit(2);
  }
  for (const evaluated of evaluateExecutorWriteClaims(input, claims, options)) {
    writeClaims.push(evaluated);
    if (!evaluated.granted) {
      errors.push({
        code: `write-claim-denied.${evaluated.reason}`,
        message: `${evaluated.label}: ${evaluated.detail || evaluated.reason}`,
      });
    }
  }
}

const ok = errors.length === 0;
const output = {
  schema: 'prism-executor-precheck-v1',
  ok,
  offlineOnly: true,
  input: opts.input,
  requireFleet: opts.requireFleet,
  errors,
  warnings,
  checks: result.checks,
  keys: result.keys,
  writeClaims,
  fleet: result.fleet,
  stats: result.stats,
};

if (opts.json) {
  console.log(JSON.stringify(output, null, 2));
} else {
  console.log(`prism-executor-precheck: ${opts.input}`);
  for (const check of result.checks) {
    console.log(`  ${check.ok ? 'ok  ' : 'FAIL'} ${check.id} — ${check.detail}`);
  }
  for (const claim of writeClaims) {
    console.log(`  ${claim.granted ? 'ok  ' : 'FAIL'} write.${claim.label} — ${claim.granted ? 'granted' : `${claim.reason}: ${claim.detail}`}`);
  }
  for (const warning of warnings) console.log(`  warn ${warning.code}: ${warning.message}`);
  for (const error of errors) console.log(`  FAIL ${error.code}: ${error.message}`);
  console.log(ok
    ? `executor precheck PASSED (${warnings.length} warning(s), ${result.stats.writableKeys}/${result.stats.keys} writable key(s))`
    : `executor precheck FAILED (${errors.length} error(s), ${warnings.length} warning(s))`);
}

process.exit(ok ? 0 : 1);
