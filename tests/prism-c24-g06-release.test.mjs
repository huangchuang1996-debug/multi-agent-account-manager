import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildManifest, readSourceVersions, validateManifest } from '../scripts/prism-release-lib.mjs';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);
const COMMIT = 'd'.repeat(40);
const TREE = 'e'.repeat(40);

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'prism-c24-g06-rel-'));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
  }
  return root;
}

const SOURCE_FILES = {
  'package.json': JSON.stringify({ version: '1.2.3' }),
  'src-tauri/tauri.conf.json': JSON.stringify({
    productName: '折光', version: '1.2.3', identifier: 'com.ldjx.accountmanager',
  }),
  'src-tauri/Cargo.toml': '[package]\nversion = "1.2.3"\n',
};

const SPLIT_SOURCE_FILES = {
  'package.json': JSON.stringify({ version: '0.9.0' }),
  'src-tauri/tauri.conf.json': JSON.stringify({
    productName: '折光', version: '0.9.0', identifier: 'com.ldjx.accountmanager',
  }),
  'src-tauri/tauri.desktop.conf.json': JSON.stringify({ version: '4.0.0' }),
  'src-tauri/Cargo.toml': '[package]\nversion = "0.9.0"\n',
};

function threeEndManifest(overrides = {}) {
  const manifest = buildManifest({
    version: '1.2.3',
    commit: COMMIT,
    identifier: 'com.ldjx.accountmanager',
    productName: '折光',
    buildInputs: {},
    artifacts: [
      { filename: 'a.app.tar.gz', platform: 'macos', kind: 'app-tar-gz', sha256: SHA_A, size: 10, path: null, commit: COMMIT, tree: TREE, version: '1.2.3', componentHashes: { frontend: SHA_C } },
      { filename: 'b.exe', platform: 'windows', kind: 'nsis', sha256: SHA_B, size: 20, path: null, commit: COMMIT, tree: TREE, version: '1.2.3', componentHashes: { frontend: SHA_C } },
      { filename: 'c.ipa', platform: 'ios', kind: 'ipa', sha256: SHA_C, size: 30, path: null, commit: COMMIT, tree: TREE, version: '1.2.3', componentHashes: { frontend: SHA_C } },
    ],
    previousVersion: '1.2.2',
    generatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });
  manifest.artifacts = manifest.artifacts.map((artifact, index) => ({
    ...artifact,
    commit: COMMIT,
    tree: TREE,
    version: '1.2.3',
    componentHashes: { frontend: SHA_C },
    ...(overrides.artifactPatch?.[index] ?? {}),
  }));
  return manifest;
}

test('three-end same commit/tree/version/component hashes pass offline precheck fields', () => {
  const root = fixture(SOURCE_FILES);
  const { versions } = readSourceVersions(root);
  const result = validateManifest(threeEndManifest(), { root, sourceVersions: { versions } });
  assert.equal(result.errors.some((e) => e.includes('same-source') || e.includes('component') || e.includes('old-package-mix')), false, result.errors.join('\n'));
});

test('current split desktop 4.0.0 and mobile 0.9.0 pass when source contract agrees', () => {
  const root = fixture(SPLIT_SOURCE_FILES);
  const { versions } = readSourceVersions(root);
  const manifest = threeEndManifest();
  manifest.version = '0.9.0';
  manifest.app = { ...(manifest.app ?? {}), version: '0.9.0', productName: '折光' };
  manifest.artifacts = manifest.artifacts.map((artifact) => ({
    ...artifact,
    version: artifact.platform === 'ios' ? '0.9.0' : '4.0.0',
    observedVersion: artifact.platform === 'ios' ? '0.9.0' : '4.0.0',
  }));
  const result = validateManifest(manifest, { root, sourceVersions: { versions } });
  assert.equal(result.errors.some((e) => e.includes('platform.version') || e.includes('platform.observedVersion') || e.includes('same-source.version')), false, result.errors.join('\n'));
});

test('negative: split self-reported versions without observed/plist evidence fail closed', () => {
  const root = fixture(SPLIT_SOURCE_FILES);
  const { versions } = readSourceVersions(root);
  const manifest = threeEndManifest();
  manifest.version = '0.9.0';
  manifest.app = { ...(manifest.app ?? {}), version: '0.9.0', productName: '折光' };
  manifest.artifacts = manifest.artifacts.map((artifact) => ({
    ...artifact,
    version: artifact.platform === 'ios' ? '0.9.0' : '4.0.0',
  }));
  const result = validateManifest(manifest, { root, sourceVersions: { versions } });
  assert.ok(result.errors.some((e) => e.includes('missing observed/plist version')));
});

test('negative: desktop downgrade, desktop disagreement and mobile drift fail closed', () => {
  const root = fixture(SPLIT_SOURCE_FILES);
  const { versions } = readSourceVersions(root);
  const downgraded = threeEndManifest();
  downgraded.artifacts = downgraded.artifacts.map((artifact) => ({
    ...artifact,
    version: artifact.platform === 'macos' ? '0.9.0' : artifact.platform === 'ios' ? '0.9.0' : '4.0.0',
  }));
  const down = validateManifest(downgraded, { root, sourceVersions: { versions } });
  assert.ok(down.errors.some((e) => e.includes('macos') && e.includes('contract')));

  const disagreed = threeEndManifest();
  disagreed.artifacts = disagreed.artifacts.map((artifact) => ({
    ...artifact,
    version: artifact.platform === 'windows' ? '4.0.1' : artifact.platform === 'ios' ? '0.9.0' : '4.0.0',
  }));
  const desk = validateManifest(disagreed, { root, sourceVersions: { versions } });
  assert.ok(desk.errors.some((e) => e.includes('desktop versions disagree') || e.includes('windows')));

  const drifted = threeEndManifest();
  drifted.artifacts = drifted.artifacts.map((artifact) => ({
    ...artifact,
    version: artifact.platform === 'ios' ? '4.0.0' : '4.0.0',
  }));
  const mobile = validateManifest(drifted, { root, sourceVersions: { versions } });
  assert.ok(mobile.errors.some((e) => e.includes('ios') && e.includes('contract')));
});

test('negative: mixed old package, version drift and unsigned status fail closed', () => {
  const root = fixture(SOURCE_FILES);
  const { versions } = readSourceVersions(root);
  const manifest = threeEndManifest({
    artifactPatch: [
      { version: '1.2.2' },
      { previousSha256: SHA_B, sha256: SHA_B },
      { signature: { unsigned: true, verified: false, status: 'unsigned' } },
    ],
  });
  const result = validateManifest(manifest, { root, sourceVersions: { versions } });
  assert.ok(result.errors.some((e) => e.includes('same-source.version') || e.includes('artifact version')));
  assert.ok(result.errors.some((e) => e.includes('old-package-mix')));
  assert.ok(result.errors.some((e) => e.includes('unsigned/unverified')));
});
