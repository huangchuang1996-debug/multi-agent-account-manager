import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  buildManifest,
  classifyArtifact,
  cleanVersion,
  gitInfo,
  hashBuildInputs,
  isNewerVersion,
  parseVersion,
  pickPlatformAssets,
  readSourceVersions,
  readTauriIdentity,
} from '../scripts/prism-release-lib.mjs';

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'prism-rel-'));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
  }
  return root;
}

const BASE_FILES = {
  'package.json': JSON.stringify({ name: 'x', version: '1.2.3' }),
  'src-tauri/tauri.conf.json': JSON.stringify({
    productName: '折光',
    version: '1.2.3',
    identifier: 'com.ldjx.accountmanager',
  }),
  'src-tauri/Cargo.toml': '[package]\nname = "x"\nversion = "1.2.3"\nedition = "2021"\n',
};

test('readSourceVersions agrees across the three executable sources', () => {
  const { versions, errors } = readSourceVersions(fixture(BASE_FILES));
  assert.deepEqual(errors, []);
  assert.deepEqual(versions, {
    'package.json': '1.2.3',
    'tauri.conf.json': '1.2.3',
    'Cargo.toml': '1.2.3',
  });
});

test('readSourceVersions reports missing and mismatched sources', () => {
  const root = fixture({
    'package.json': JSON.stringify({ version: '1.0.0' }),
    'src-tauri/tauri.conf.json': JSON.stringify({ version: '2.0.0' }),
    // Cargo.toml intentionally absent
  });
  const { versions, errors } = readSourceVersions(root);
  assert.equal(versions['package.json'], '1.0.0');
  assert.equal(versions['tauri.conf.json'], '2.0.0');
  assert.equal(versions['Cargo.toml'], null);
  assert.ok(errors.some((e) => e.includes('Cargo.toml')));
});

test('version ordering mirrors updater.rs semantics', () => {
  assert.equal(isNewerVersion('0.9.0', '0.10.0'), true);
  assert.equal(isNewerVersion('0.10.0', '0.9.0'), false);
  assert.equal(isNewerVersion('v1.2.3', '1.2.4'), true);
  assert.equal(isNewerVersion('1.2', '1.2.0'), false);
  assert.equal(isNewerVersion('1.2.0', '1.2'), false);
  assert.equal(isNewerVersion('1.0.0-rc.1', '1.0.0'), true);
  assert.equal(isNewerVersion('1.0.0', '1.0.0-rc.1'), false);
  assert.equal(isNewerVersion('1.0.0+build', '1.0.0'), false);
  assert.deepEqual(parseVersion('v2.0.1-rc.1'), { nums: [2, 0, 1], isPrerelease: true });
  assert.equal(cleanVersion('V0.9.0'), '0.9.0');
});

test('classifyArtifact maps installers to updater platform keys', () => {
  assert.deepEqual(classifyArtifact('account-manager-macos-universal.app.tar.gz'), {
    platform: 'macos', kind: 'app-tar-gz',
  });
  assert.equal(classifyArtifact('account-manager-macos-universal.dmg').platform, 'macos');
  assert.equal(classifyArtifact('account-manager-windows-x64-setup.exe').platform, 'windows');
  assert.equal(classifyArtifact('app-release.apk').platform, 'android');
  assert.equal(classifyArtifact('app-ios-unsigned.ipa').platform, 'ios');
  assert.equal(classifyArtifact('random.zip'), null);
});

test('pickPlatformAssets prefers app.tar.gz over dmg for macos', () => {
  const { platforms, extras } = pickPlatformAssets([
    { filename: 'a.dmg', platform: 'macos', kind: 'dmg', sha256: 'x', size: 1, path: '/a.dmg' },
    { filename: 'a.app.tar.gz', platform: 'macos', kind: 'app-tar-gz', sha256: 'y', size: 2, path: '/a.tgz' },
    { filename: 'b.exe', platform: 'windows', kind: 'nsis', sha256: 'z', size: 3, path: '/b.exe' },
    { filename: 'notes.txt', platform: null, kind: null, sha256: 'w', size: 4, path: '/n' },
  ]);
  assert.equal(platforms.macos.filename, 'a.app.tar.gz');
  assert.equal(platforms.windows.filename, 'b.exe');
  assert.equal(platforms.null, undefined);
  assert.equal(extras.length, 2);
});

test('hashBuildInputs records sha256 and null for missing files', () => {
  const root = fixture(BASE_FILES);
  const inputs = hashBuildInputs(root, ['does-not-exist.txt']);
  assert.match(inputs['package.json'], /^[0-9a-f]{64}$/);
  assert.equal(inputs['src-tauri/Cargo.lock'], null);
  assert.equal(inputs['does-not-exist.txt'], null);
});

test('gitInfo degrades cleanly outside a repository', () => {
  const info = gitInfo(fixture(BASE_FILES));
  assert.equal(info.available, false);
  assert.equal(info.commit, null);
});

test('readTauriIdentity extracts productName and identifier', () => {
  const id = readTauriIdentity(fixture(BASE_FILES));
  assert.equal(id.productName, '折光');
  assert.equal(id.identifier, 'com.ldjx.accountmanager');
});

test('buildManifest emits updater-compatible top level plus provenance', () => {
  const m = buildManifest({
    version: '1.2.3',
    commit: 'abc123',
    branch: 'devin/h50-n-release',
    dirty: false,
    productName: '折光',
    identifier: 'com.ldjx.accountmanager',
    buildInputs: { 'package.json': 'f'.repeat(64) },
    artifacts: [
      { filename: 'a.app.tar.gz', platform: 'macos', kind: 'app-tar-gz', sha256: 'a'.repeat(64), size: 10, path: '/x/a.app.tar.gz' },
      { filename: 'b.exe', platform: 'windows', kind: 'nsis', sha256: 'b'.repeat(64), size: 20, path: '/x/b.exe' },
    ],
    baseUrl: 'https://example.com/releases/download/v1.2.3',
    previousVersion: '1.2.2',
    generatedAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(m.version, '1.2.3');
  assert.equal(m.platforms.macos.sha256, 'a'.repeat(64));
  assert.equal(m.platforms.macos.filename, 'a.app.tar.gz');
  assert.equal(m.platforms.windows.size, 20);
  assert.equal(m.source.commit, 'abc123');
  assert.equal(m.identity.appName, '折光');
  assert.equal(m.identity.dataDir.strategy, 'keep');
  assert.equal(m.identity.dataDir.directory, 'com.ldjx.accountmanager');
  assert.equal(m.rollback.previousVersion, '1.2.2');
  assert.equal(m.release_page_url, 'https://example.com/releases/tag/v1.2.3');
});

test('manifest CLI refuses on version-source mismatch', () => {
  const root = fixture({
    'package.json': JSON.stringify({ version: '1.0.0' }),
    'src-tauri/tauri.conf.json': JSON.stringify({ version: '9.9.9' }),
    'src-tauri/Cargo.toml': '[package]\nversion = "1.0.0"\n',
  });
  let stderr = '';
  try {
    execFileSync('node', [
      join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'prism-release-manifest.mjs'),
      '--root', root, '--no-scan', '--out', join(root, 'm.json'),
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    stderr = String(e.stderr ?? '');
  }
  assert.match(stderr, /version sources disagree/);
});
