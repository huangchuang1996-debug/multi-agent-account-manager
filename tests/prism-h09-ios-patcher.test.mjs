import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function readSource(path) {
  if (process.env.PRISM_GIT_REPO && process.env.PRISM_GIT_REF) {
    return execFileSync('git', ['-C', process.env.PRISM_GIT_REPO, 'show', `${process.env.PRISM_GIT_REF}:${path}`], { encoding: 'utf8' });
  }
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
}

function extractPatcher() {
  const shell = readSource('scripts/build-ios-ipa.sh');
  const match = shell.match(/python3 - [^\n]+ <<'PY'\n([\s\S]*?)\nPY\n/);
  assert.ok(match, 'build-ios-ipa.sh must contain the audited python heredoc patcher');
  return match[1];
}

function fixtureProject() {
  // 0553 修正:xcodegen 原始生成真实形状——含 preBuildScripts 的 node 直调
  // xcode-script 行(0451 c526467a 实证模板形态)。缺此段的 fixture 不真实:
  // 真实模板必有 xcode-script,守卫注入以它为锚。
  return `name: multi-agent-account-manager
targets:
  multi-agent-account-manager_iOS:
    settings:
      base:
        PRODUCT_BUNDLE_IDENTIFIER: com.ldjx.accountmanager
        CFBundleShortVersionString: 0.0.0
        CFBundleVersion: 0.0.0
        CFBundleDisplayName: 叠号
        LSRequiresIPhoneOS: true
    dependencies:
      - sdk: WebKit.framework
    buildSettings:
      PRODUCT_NAME: 叠号
    preBuildScripts:
      - script: |
          node tauri ios xcode-script -v --platform "\${PLATFORM_DISPLAY_NAME:?}" --sdk-root "\${SDKROOT:?}"
        name: Build Rust Code
        basedOnDependencyAnalysis: false
`;
}

function runPatcher(projectText, config) {
  const dir = mkdtempSync(join(tmpdir(), 'prism-h09-ios-patcher-'));
  const patcher = join(dir, 'patcher.py');
  const project = join(dir, 'project.yml');
  const tauri = join(dir, 'tauri.conf.json');
  writeFileSync(patcher, extractPatcher());
  writeFileSync(project, projectText);
  writeFileSync(tauri, JSON.stringify(config));
  const result = spawnSync('python3', [patcher, project, tauri], { encoding: 'utf8' });
  return { result, output: readFileSync(project, 'utf8') };
}

test('positive: real embedded iOS patcher derives display name from 折光 productName without compiling', () => {
  const { result, output } = runPatcher(fixtureProject(), {
    productName: '折光',
    version: '0.9.0',
    identifier: 'com.ldjx.accountmanager',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(output, /PRODUCT_NAME: AccountManager/);
  assert.doesNotMatch(output, /PRODUCT_NAME: 叠号/);
  assert.match(output, /CFBundleDisplayName: "折光"/);
  assert.doesNotMatch(output, /CFBundleDisplayName: 叠号/);
  assert.match(output, /CFBundleShortVersionString: "0\.9\.0"/);
  assert.match(output, /CFBundleVersion: "0\.9\.0"/);
  assert.match(output, /PRODUCT_BUNDLE_IDENTIFIER: com\.ldjx\.accountmanager/);
  assert.match(output, /SKIP_TAURI_XCODE_SCRIPT/, "xcode-script SKIP 守卫必须注入——真实模板形态实证");
  assert.ok(output.includes('[ "${SKIP_TAURI_XCODE_SCRIPT:-0}" = "1" ] || node tauri ios xcode-script'), "node 直调形态守卫前缀正确");
});

test('positive: SKIP guard injection is idempotent — already-guarded template passes through', () => {
  const guarded = fixtureProject().replace(
    '          node tauri ios xcode-script',
    '          [ "\${SKIP_TAURI_XCODE_SCRIPT:-0}" = "1" ] || node tauri ios xcode-script',
  );
  const { result, output } = runPatcher(guarded, { productName: '折光', version: '0.9.0' });
  assert.equal(result.status, 0, `已含守卫必须幂等通过:${result.stderr}`);
  const occurrences = (output.match(/SKIP_TAURI_XCODE_SCRIPT/g) ?? []).length;
  assert.ok(occurrences >= 1 && occurrences <= 2, "守卫不得重复注入");
});

test('negative: template without any xcode-script line fails closed — 漂移显式中止不静默', () => {
  const drifted = fixtureProject().replace(/    preBuildScripts:[\s\S]*?basedOnDependencyAnalysis: false\n/, '');
  const { result } = runPatcher(drifted, { productName: '折光', version: '0.9.0' });
  assert.notEqual(result.status, 0, "模板漂移必须显式中止——c526467a 安全姿态固化");
  assert.match(result.stderr, /SKIP 守卫注入失败|模板漂移/);
});

test('positive: missing display-name line is inserted before LSRequiresIPhoneOS', () => {
  const withoutDisplay = fixtureProject().replace('        CFBundleDisplayName: 叠号\n', '');
  const { result, output } = runPatcher(withoutDisplay, { productName: '折光', version: '0.9.0' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(output, /CFBundleDisplayName: "折光"\n        LSRequiresIPhoneOS: true/);
});

test('negative: empty productName fails closed instead of falling back to legacy 叠号', () => {
  const { result, output } = runPatcher(fixtureProject(), { productName: '', version: '0.9.0' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /productName is empty/);
  assert.match(output, /CFBundleDisplayName: 叠号/);
});
