#!/usr/bin/env node
// Regression test for R76-QA-1012: immutable checkout verification must run
// before any evidence/artifacts filesystem writes. Uses isolated temporary Git
// fixtures containing only the exact integration .gitignore; no product source
// is copied and no build is started.

import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const integrationCommit = '960762fb1a909c3acc1384c2b4bdebc9242ea7d1';
const oldWorkflowCommit = '156d183b6567ca663f6a2211cd33c0ab3adf3adb';
const jobs = ['validate', 'macos-dmg', 'windows-nsis', 'ios-device'];
const evidenceFiles = {
  'validate': 'evidence/immutable-checkout-validation.txt',
  'macos-dmg': 'evidence/immutable-checkout-macos.txt',
  'windows-nsis': 'evidence/immutable-checkout-windows.txt',
  'ios-device': 'evidence/immutable-checkout-ios.txt',
};

function usage() {
  console.error('usage: node test-r76-checkout-order.mjs [workflow.yml] [--old old-workflow.yml]');
  console.error('run from a repository/object store containing the R76 branch history, or set R76_FIXTURE_GITIGNORE');
  process.exit(2);
}

const positional = [];
let oldWorkflowPath = process.env.R76_OLD_WORKFLOW_PATH ?? null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--old') {
    oldWorkflowPath = argv[i + 1] ?? null;
    i += 1;
  } else if (argv[i] === '--help' || argv[i] === '-h') {
    usage();
  } else {
    positional.push(argv[i]);
  }
}
const workflowPath = positional[0] ?? '.github/workflows/r76-build-960762f.yml';

function git(args, cwd, {allowFail = false} = {}) {
  const res = spawnSync('git', args, {cwd, encoding: 'utf8'});
  if (!allowFail && res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed rc=${res.status}: ${res.stderr}`);
  }
  return res;
}

function readGitObject(spec) {
  const res = git(['show', spec], process.cwd(), {allowFail: true});
  return res.status === 0 ? res.stdout : null;
}

function readIntegrationGitignore() {
  if (process.env.R76_FIXTURE_GITIGNORE) {
    return readFileSync(process.env.R76_FIXTURE_GITIGNORE, 'utf8');
  }
  const text = readGitObject(`${integrationCommit}:.gitignore`);
  if (text === null) {
    throw new Error(`cannot read ${integrationCommit}:.gitignore; run from the R76 object repository or set R76_FIXTURE_GITIGNORE`);
  }
  return text;
}

function readWorkflow() {
  return readFileSync(workflowPath, 'utf8');
}

function readOldWorkflow() {
  if (oldWorkflowPath) return readFileSync(oldWorkflowPath, 'utf8');
  const text = readGitObject(`${oldWorkflowCommit}:.github/workflows/r76-build-960762f.yml`);
  if (text === null) {
    throw new Error(`cannot read old workflow at ${oldWorkflowCommit}; pass --old <file>`);
  }
  return text;
}

function extractVerifyBlock(text, job) {
  const lines = text.split(/\r?\n/);
  const jobStart = lines.findIndex((line) => line === `  ${job}:`);
  if (jobStart < 0) throw new Error(`missing job ${job}`);
  let jobEnd = lines.length;
  for (let i = jobStart + 1; i < lines.length; i += 1) {
    if (/^  [A-Za-z0-9_-]+:\s*$/.test(lines[i])) {
      jobEnd = i;
      break;
    }
  }
  const stepIndex = lines.findIndex((line, index) => index > jobStart && index < jobEnd && line === '      - name: Verify immutable checkout');
  if (stepIndex < 0) throw new Error(`missing Verify immutable checkout in ${job}`);
  const runIndex = lines.findIndex((line, index) => index > stepIndex && index < jobEnd && line === '        run: |');
  if (runIndex < 0) throw new Error(`missing run block in ${job}`);
  const body = [];
  for (let i = runIndex + 1; i < jobEnd; i += 1) {
    const line = lines[i];
    if (line.startsWith('          ')) {
      body.push(line.slice(10));
    } else if (line.trim() === '') {
      break;
    } else {
      break;
    }
  }
  const script = body.join('\n') + '\n';
  if (!script.includes('git rev-parse HEAD') || !script.includes('git status --porcelain')) {
    throw new Error(`extracted block for ${job} is incomplete`);
  }
  return script;
}

function isWriteLine(line) {
  const t = line.trim();
  if (!t || t.startsWith('#')) return false;
  if (/^mkdir\s/.test(t)) return true;
  if (/^cp\s/.test(t)) return true;
  if (/^touch\s/.test(t)) return true;
  if (/\btee\s+(?:-a\s+)?evidence\//.test(t)) return true;
  if (/>\s*evidence\//.test(t)) return true;
  return false;
}

function analyzeOrder(script) {
  const lines = script.split(/\r?\n/);
  const findLine = (pred) => lines.findIndex((line) => pred(line.trim()));
  const headAssert = findLine((t) => t.startsWith('test ') && t.includes('EXPECTED_COMMIT') && (t.includes('git rev-parse HEAD') || t.includes('$head_sha')));
  const treeAssert = findLine((t) => t.startsWith('test ') && t.includes('EXPECTED_TREE') && (t.includes("git rev-parse 'HEAD^{tree}'") || t.includes('$tree_sha')));
  const statusAssert = findLine((t) => t === 'test -z "$status_before_write"' || t === 'test -z "$(git status --porcelain)"');
  const statusAssign = findLine((t) => t === 'status_before_write=$(git status --porcelain)');
  const firstWrite = findLine(isWriteLine);
  const errors = [];
  if (headAssert < 0) errors.push('missing HEAD assertion');
  if (treeAssert < 0) errors.push('missing tree assertion');
  if (statusAssert < 0) errors.push('missing clean status assertion');
  if (headAssert >= 0 && treeAssert >= 0 && statusAssert >= 0 && !(headAssert < treeAssert && treeAssert < statusAssert)) {
    errors.push('assertions are not ordered HEAD then tree then clean status');
  }
  if (lines[statusAssert]?.trim() === 'test -z "$status_before_write"') {
    if (statusAssign < 0) errors.push('missing status_before_write capture');
    if (statusAssign >= 0 && statusAssign > statusAssert) errors.push('status capture occurs after clean assertion');
  }
  if (statusAssert >= 0 && firstWrite >= 0 && firstWrite < statusAssert) {
    errors.push(`filesystem write before clean assertion at block line ${firstWrite + 1}: ${lines[firstWrite].trim()}`);
  }
  return {ok: errors.length === 0, errors, lines, headAssert, treeAssert, statusAssert, firstWrite};
}

function makeFixture(gitignore, {polluted = false} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'r76-checkout-fixture-'));
  git(['init', '-q'], dir);
  git(['config', 'user.name', 'R76 Fixture'], dir);
  git(['config', 'user.email', 'r76-fixture@example.invalid'], dir);
  writeFileSync(path.join(dir, '.gitignore'), gitignore);
  git(['add', '.gitignore'], dir);
  git(['commit', '-qm', 'blank gitignore fixture'], dir);
  if (polluted) writeFileSync(path.join(dir, 'pollution.txt'), 'untracked pollution\n');
  const head = git(['rev-parse', 'HEAD'], dir).stdout.trim();
  const tree = git(['rev-parse', 'HEAD^{tree}'], dir).stdout.trim();
  return {dir, head, tree};
}

function cleanupFixture(fixture) {
  if (process.env.R76_KEEP_FIXTURES === '1') {
    console.log(`fixture_kept=${fixture.dir}`);
  } else {
    rmSync(fixture.dir, {recursive: true, force: true});
  }
}

function runBlock(script, fixture, overrides = {}) {
  const env = {
    ...process.env,
    EXPECTED_COMMIT: fixture.head,
    EXPECTED_TREE: fixture.tree,
    ...overrides,
  };
  return spawnSync('bash', ['-s'], {
    input: script,
    cwd: fixture.dir,
    env,
    encoding: 'utf8',
  });
}

const results = [];
function check(name, ok, detail = '') {
  results.push({name, ok: Boolean(ok), detail});
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function main() {
  const workflowText = readWorkflow();
  const oldWorkflowText = readOldWorkflow();
  const gitignore = readIntegrationGitignore();
  const blocks = Object.fromEntries(jobs.map((job) => [job, extractVerifyBlock(workflowText, job)]));
  const oldBlocks = Object.fromEntries(jobs.map((job) => [job, extractVerifyBlock(oldWorkflowText, job)]));

  for (const job of jobs) {
    const analysis = analyzeOrder(blocks[job]);
    check(`static-order-${job}`, analysis.ok, analysis.errors.join('; '));
  }

  {
    const fixture = makeFixture(gitignore);
    try {
      const res = runBlock(oldBlocks.validate, fixture);
      const after = git(['status', '--porcelain'], fixture.dir).stdout;
      check(
        'fixture-old-validate-clean-fails-as-regression-proof',
        res.status !== 0 && after.includes('?? evidence/'),
        `rc=${res.status} after_status=${JSON.stringify(after.trim())}`,
      );
    } finally {
      cleanupFixture(fixture);
    }
  }

  for (const job of jobs) {
    const fixture = makeFixture(gitignore);
    try {
      const res = runBlock(blocks[job], fixture);
      const evidencePath = path.join(fixture.dir, evidenceFiles[job]);
      check(`fixture-new-${job}-clean-passes`, res.status === 0 && existsSync(evidencePath), `rc=${res.status} evidence=${existsSync(evidencePath)}`);
    } finally {
      cleanupFixture(fixture);
    }
  }

  for (const job of jobs) {
    const fixture = makeFixture(gitignore, {polluted: true});
    try {
      const res = runBlock(blocks[job], fixture);
      const evidencePath = path.join(fixture.dir, evidenceFiles[job]);
      check(`fixture-new-${job}-polluted-fails`, res.status !== 0 && !existsSync(evidencePath), `rc=${res.status} evidence_exists=${existsSync(evidencePath)}`);
    } finally {
      cleanupFixture(fixture);
    }
  }

  for (const [kind, overrides] of [
    ['wrong-head', {EXPECTED_COMMIT: '0000000000000000000000000000000000000000'}],
    ['wrong-tree', {EXPECTED_TREE: '0000000000000000000000000000000000000000'}],
  ]) {
    const fixture = makeFixture(gitignore);
    try {
      const res = runBlock(blocks.validate, fixture, overrides);
      const evidencePath = path.join(fixture.dir, evidenceFiles.validate);
      check(`fixture-new-validate-${kind}-fails`, res.status !== 0 && !existsSync(evidencePath), `rc=${res.status} evidence_exists=${existsSync(evidencePath)}`);
    } finally {
      cleanupFixture(fixture);
    }
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`CHECKOUT_ORDER_FIXTURES pass=${results.length - failed} fail=${failed} total=${results.length}`);
  if (failed) process.exit(1);
}

try {
  main();
} catch (error) {
  console.error(`CHECKOUT_ORDER_FIXTURES_ERROR ${error.stack || error}`);
  process.exit(2);
}
