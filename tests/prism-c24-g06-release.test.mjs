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
