import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  iosPackagingPrecheck,
  retiredIosUnsignedPrecheck,
  windowsPackagingPrecheck,
} from '../scripts/prism-c24-g06-packaging-precheck.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WIN_SCRIPT = join(ROOT, 'scripts/build-windows-nsis.sh');
const IOS_IPA = join(ROOT, 'scripts/build-ios-ipa.sh');
const IOS_OLD = join(ROOT, 'scripts/build-ios-unsigned.sh');

function fakeWindowsTools() {
  const root = mkdtempSync(join(tmpdir(), 'prism-c24-g06-win-'));
  const shim = join(root, 'shim');
  const winres = join(root, 'winres');
  const tools = join(root, 'tools');
  mkdirSync(shim);
  mkdirSync(winres);
  mkdirSync(tools);
  writeFileSync(join(shim, 'link-xwin'), '#!/bin/sh\nexit 0\n');
  writeFileSync(join(winres, 'llvm-rc'), '#!/bin/sh\nexit 0\n');
  writeFileSync(join(tools, 'makensis'), '#!/bin/sh\necho fake-makensis\n');
  chmodSync(join(shim, 'link-xwin'), 0o755);
  chmodSync(join(winres, 'llvm-rc'), 0o755);
  chmodSync(join(tools, 'makensis'), 0o755);
  return { root, shim, winres, makensis: join(tools, 'makensis') };
}

test('retired iOS unsigned entry stays failed closed and points at the real IPA script', () => {
  const retired = retiredIosUnsignedPrecheck();
  assert.equal(retired.ok, false);
  assert.equal(retired.startedBuild, false);
  const run = spawnSync('bash', [IOS_OLD, '--precheck'], { encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /build-ios-ipa\.sh/);
});

test('windows precheck reports makensis ENOENT without starting a build', () => {
  const env = { ...process.env, PATH: '/usr/bin:/bin', PRISM_CROSS_SHIM: '/tmp/prism-c24-g06-missing-shim', PRISM_MAKENSIS: '', PRISM_WINRES_BIN: '' };
  const result = windowsPackagingPrecheck(env);
  assert.equal(result.ok, false);
  assert.equal(result.startedBuild, false);
  assert.ok(result.errors.includes('makensis-ENOENT') || result.errors.includes('cross-shim-missing'));
});

test('windows real entry --precheck injects makensis.exe and does not start vite/tauri', () => {
  const tools = fakeWindowsTools();
  const run = spawnSync('bash', [WIN_SCRIPT, '--precheck'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: '/usr/bin:/bin',
      PRISM_CROSS_SHIM: tools.shim,
      PRISM_WINRES_BIN: tools.winres,
      PRISM_MAKENSIS: tools.makensis,
    },
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /build not started/);
  assert.match(run.stdout, /path\.makensis\.exe=/);
  assert.doesNotMatch(run.stdout + run.stderr, /vite frontend build|tauri build/);
});

test('baseline-equivalent PATH without injection cannot see makensis.exe', () => {
  const tools = fakeWindowsTools();
  const probe = spawnSync('bash', ['-lc', 'command -v makensis.exe || true'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${tools.shim}:${tools.winres}:/usr/bin:/bin` },
  });
  assert.equal(probe.stdout.trim(), '');
});

test('iOS IPA --precheck never starts npm/cargo/xcodebuild build', () => {
  const run = spawnSync('bash', [IOS_IPA, '--precheck'], { encoding: 'utf8' });
  assert.equal(run.status === 0 || run.status === 1, true, run.stdout + run.stderr);
  assert.doesNotMatch(run.stdout + run.stderr, /npm run build|xcodebuild .*build|cargo /);
  if (run.status === 0) {
    assert.match(run.stdout, /build not started/);
    assert.match(run.stdout, /not installable or signed evidence/);
  } else {
    assert.match(run.stderr, /缺 go|缺 xcodegen|缺 xcodebuild|配置方式/);
  }
  const moduleResult = iosPackagingPrecheck();
  assert.equal(moduleResult.startedBuild, false);
  assert.equal(moduleResult.entry, 'scripts/build-ios-ipa.sh');
});
