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
