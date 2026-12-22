import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildManifest, readSourceVersions, validateManifest } from '../scripts/prism-release-lib.mjs';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'prism-pre-'));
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

function goodManifest(overrides = {}) {
  return buildManifest({
    version: '1.2.3',
    commit: 'abc',
    identifier: 'com.ldjx.accountmanager',
    productName: '折光',
    buildInputs: {},
    artifacts: [
      { filename: 'a.app.tar.gz', platform: 'macos', kind: 'app-tar-gz', sha256: SHA_A, size: 10, path: null },
      { filename: 'b.exe', platform: 'windows', kind: 'nsis', sha256: SHA_B, size: 20, path: null },
    ],
    baseUrl: 'https://example.com/releases/download/v1.2.3',
    previousVersion: '1.2.2',
    generatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });
}

function sourceVersionsFor(root) {
  return readSourceVersions(root);
}

test('clean manifest passes with no errors', async () => {
  const root = fixture(SOURCE_FILES);
  const { versions } = await sourceVersionsFor(root);
  const r = validateManifest(goodManifest(), { root, sourceVersions: { versions } });
  assert.deepEqual(r.errors, []);
});



test('missing executable version source fails closed instead of becoming a warning', () => {
  const root = fixture({
    'package.json': SOURCE_FILES['package.json'],
    'src-tauri/Cargo.toml': SOURCE_FILES['src-tauri/Cargo.toml'],
  });
  const { versions } = sourceVersionsFor(root);
  const r = validateManifest(goodManifest(), { root, sourceVersions: { versions } });
  assert.ok(r.errors.some((e) => e.includes('source.version.sources-present')));
  assert.ok(r.errors.some((e) => e.includes('tauri.conf.json')));
});

test('legacy productName in a release manifest fails the 折光 identity gate', async () => {
  const root = fixture(SOURCE_FILES);
  const { versions } = await sourceVersionsFor(root);
  const m = goodManifest();
  m.app.productName = '叠号';
  const r = validateManifest(m, { root, sourceVersions: { versions } });
  assert.ok(r.errors.some((e) => e.includes('identity.productName')));
});

test('manifest version disagreeing with sources fails', async () => {
  const root = fixture(SOURCE_FILES);
  const { versions } = await sourceVersionsFor(root);
  const m = goodManifest();
  m.version = '9.9.9';
  m.app.version = '9.9.9';
  const r = validateManifest(m, { root, sourceVersions: { versions } });
  assert.ok(r.errors.some((e) => e.includes('source.version.match-manifest')));
});

test('bad platform asset fields fail the updater contract', () => {
  const m = goodManifest();
  m.platforms.windows.sha256 = 'not-hex';
  m.platforms.macos.size = 0;
  const r = validateManifest(m, {});
  assert.ok(r.errors.some((e) => e.includes('platform.windows.sha256')));
  assert.ok(r.errors.some((e) => e.includes('platform.macos.size')));
});

test('artifact checksum is re-hashed when path exists under root', () => {
  const payload = 'installer-bytes';
  const root = fixture({ 'dist/b.exe': payload });
  const sha = createHash('sha256').update(payload).digest('hex');
  const m = goodManifest({
    artifacts: [
      { filename: 'b.exe', platform: 'windows', kind: 'nsis', sha256: sha, size: payload.length, path: 'dist/b.exe' },
    ],
  });
  const ok = validateManifest(m, { root });
  assert.deepEqual(ok.errors.filter((e) => e.includes('artifact')), []);

  writeFileSync(join(root, 'dist/b.exe'), 'tampered');
  const bad = validateManifest(m, { root });
  assert.ok(bad.errors.some((e) => e.includes('artifact.sha256.b.exe')));
});

test('rollback ordering rejects a non-newer version', () => {
  const m = goodManifest({ previousVersion: '2.0.0' });
  const r = validateManifest(m, {});
  assert.ok(r.errors.some((e) => e.includes('rollback.ordering')));
});

test('missing previousVersion downgrades ordering to a warning', () => {
  const m = goodManifest({ previousVersion: null });
  m.rollback.previousVersion = null;
  const r = validateManifest(m, {});
  assert.deepEqual(r.errors.filter((e) => e.includes('rollback')), []);
  assert.ok(r.checks.find((c) => c.id === 'rollback.ordering').detail.includes('skipped'));
});

test('data-dir switch: keep requires the legacy identifier', () => {
  const renamed = goodManifest();
  renamed.identity.bundleIdentifier = 'com.zheguang.prism';
  renamed.identity.dataDir.directory = 'com.zheguang.prism';
  const r = validateManifest(renamed, {});
  assert.ok(r.errors.some((e) => e.includes('identity.dataDir.keep-consistent')));
});

test('data-dir switch: fresh allows a new identifier and warns about migration', () => {
  const m = goodManifest({ dataDirStrategy: 'fresh', identifier: 'com.zheguang.prism' });
  m.identity.dataDir.directory = 'com.zheguang.prism';
  const r = validateManifest(m, {});
  assert.deepEqual(r.errors.filter((e) => e.includes('identity.dataDir')), []);
});

test('unrecognized artifact never leaks into updater platforms', () => {
  const m = goodManifest({
    artifacts: [
      { filename: 'notes.txt', platform: null, kind: null, sha256: SHA_A, size: 1, path: null },
    ],
  });
  assert.equal(m.platforms.null, undefined);
  assert.equal(Object.keys(m.platforms).length, 0);
  assert.equal(m.extraArtifacts.length, 1);
});

test('executor authority snapshot: clean latest-generation holder passes manifest validation', () => {
  const generatedAt = '2026-01-01T00:00:00.000Z';
  const now = Date.parse(generatedAt);
  const m = goodManifest({
    generatedAt,
    executorAuthority: {
      input: {
        takeovers: [{
          storeId: 'store-fiction-a', platform: 'douyin-fiction', capability: 'collection',
          loginGroup: 'lg-fiction-a', executor: '03', primaryExecutor: '02', standbyExecutor: '03',
          generation: 2, leaseUntilMs: now + 900000, status: 'active', updatedAtMs: now,
          inFlightTask: '', submissionUnknown: false,
        }],
      },
    },
  });
  const r = validateManifest(m, {});
  assert.deepEqual(r.errors.filter((e) => e.includes('executor.authority')), []);
  assert.equal(r.checks.find((c) => c.id === 'executor.authority')?.ok, true);
});

test('executor authority snapshot: dual latest-generation holder fails deployment validation', () => {
  const generatedAt = '2026-01-01T00:00:00.000Z';
  const now = Date.parse(generatedAt);
  const base = {
    storeId: 'store-fiction-a', platform: 'douyin-fiction', capability: 'collection',
    loginGroup: 'lg-fiction-a', generation: 2, leaseUntilMs: now + 900000,
    status: 'active', updatedAtMs: now, inFlightTask: '', submissionUnknown: false,
  };
  const m = goodManifest({
    generatedAt,
    executorAuthority: {
      input: {
        takeovers: [
          { ...base, executor: '03', primaryExecutor: '02', standbyExecutor: '03' },
          { ...base, executor: '02', primaryExecutor: '02', standbyExecutor: '' },
        ],
      },
    },
  });
  const r = validateManifest(m, {});
  assert.ok(r.errors.some((e) => e.includes('executor.authority')));
  assert.equal(r.checks.find((c) => c.id === 'executor.authority')?.ok, false);
});

test('release precheck CLI consumes --executor-authority and exits nonzero on denied authority', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const root = fixture(SOURCE_FILES);
  const generatedAt = '2026-01-01T00:00:00.000Z';
  const now = Date.parse(generatedAt);
  const m = goodManifest({ generatedAt });
  const manifestPath = join(root, 'manifest.json');
  const authorityPath = join(root, 'authority.json');
  writeFileSync(manifestPath, JSON.stringify(m));
  const row = {
    storeId: 'store-fiction-a', platform: 'douyin-fiction', capability: 'collection',
    loginGroup: 'lg-fiction-a', executor: '03', primaryExecutor: '02', standbyExecutor: '03',
    generation: 2, leaseUntilMs: now + 900000, status: 'active', updatedAtMs: now,
    inFlightTask: '', submissionUnknown: false,
  };
  writeFileSync(authorityPath, JSON.stringify({ takeovers: [row] }));
  const cli = fileURLToPath(new URL('../scripts/prism-release-precheck.mjs', import.meta.url));
  const pass = spawnSync(process.execPath, [cli, '--root', root, '--manifest', manifestPath, '--executor-authority', authorityPath], { encoding: 'utf8' });
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.ok(pass.stdout.includes('executor.authority'));

  writeFileSync(authorityPath, JSON.stringify({ takeovers: [row, { ...row, executor: '02', primaryExecutor: '02', standbyExecutor: '' }] }));
  const fail = spawnSync(process.execPath, [cli, '--root', root, '--manifest', manifestPath, '--executor-authority', authorityPath], { encoding: 'utf8' });
  assert.equal(fail.status, 1, fail.stdout + fail.stderr);
  assert.ok(fail.stdout.includes('executor.authority'));
});


test('release precheck CLI fails closed when live desktop overlay split is missing from the manifest', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const root = fixture({
    ...SOURCE_FILES,
    'src-tauri/tauri.desktop.conf.json': JSON.stringify({ version: '4.0.0', bundle: {} }),
  });
  const manifestPath = join(root, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify(goodManifest()));
  const cli = fileURLToPath(new URL('../scripts/prism-release-precheck.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--root', root, '--manifest', manifestPath], { encoding: 'utf8' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /delivery\.version\.split/);
  assert.match(result.stdout, /4\.0\.0/);
});
