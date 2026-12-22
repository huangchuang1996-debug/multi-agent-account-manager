import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function readSource(path) {
  if (process.env.PRISM_GIT_REPO && process.env.PRISM_GIT_REF) {
    return execFileSync('git', ['-C', process.env.PRISM_GIT_REPO, 'show', `${process.env.PRISM_GIT_REF}:${path}`], { encoding: 'utf8' });
  }
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
}

async function importSource(path) {
  const source = readSource(path);
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

async function loadContract() {
  const mod = await importSource('scripts/prism-h09-packaging-contract.mjs');
  const sources = Object.fromEntries(mod.REQUIRED_PATHS.map((path) => [path, readSource(path)]));
  return { ...mod, sources };
}

test('H09 packaging contract passes on the final candidate sources', async () => {
  const { validatePackagingContract, sources } = await loadContract();
  const result = validatePackagingContract(sources);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.ok(result.checks.length >= 35);
});

test('negative: legacy display name or changed bundle identifier fails closed', async () => {
  const { validatePackagingContract, sources } = await loadContract();
  const legacyName = { ...sources, 'src-tauri/tauri.conf.json': sources['src-tauri/tauri.conf.json'].replace('"productName": "折光"', '"productName": "叠号"') };
  const legacyResult = validatePackagingContract(legacyName);
  assert.equal(legacyResult.ok, false);
  assert.ok(legacyResult.errors.some((line) => line.includes('identity.productName')));

  const changedId = { ...sources, 'src-tauri/tauri.conf.json': sources['src-tauri/tauri.conf.json'].replace('"identifier": "com.ldjx.accountmanager"', '"identifier": "com.zheguang.prism"') };
  const idResult = validatePackagingContract(changedId);
  assert.equal(idResult.ok, false);
  assert.ok(idResult.errors.some((line) => line.includes('identity.bundleIdentifier.legacy-kept')));
});

test('negative: desktop overlay version removal and hardcoded iOS legacy name are rejected', async () => {
  const { validatePackagingContract, sources } = await loadContract();
  const desktop = JSON.parse(sources['src-tauri/tauri.desktop.conf.json']);
  delete desktop.version;
  const conflict = { ...sources, 'src-tauri/tauri.desktop.conf.json': `${JSON.stringify(desktop, null, 2)}\n` };
  const conflictResult = validatePackagingContract(conflict);
  assert.equal(conflictResult.ok, false);
  assert.ok(conflictResult.errors.some((line) => line.includes('version.desktop-overlay-preserved')));

  const hardcodedIos = { ...sources, 'scripts/build-ios-ipa.sh': sources['scripts/build-ios-ipa.sh'].replace('json.dumps(product_name', 'json.dumps("叠号"') };
  const iosResult = validatePackagingContract(hardcodedIos);
  assert.equal(iosResult.ok, false);
  assert.ok(iosResult.errors.some((line) => line.includes('ios.display-name.dynamic')));
});

test('negative: hardcoded old workflow lock or Diehao install dir cannot pass', async () => {
  const { validatePackagingContract, sources, INTEGRATION_COMMIT } = await loadContract();
  const workflow = { ...sources, '.github/workflows/r76-build-960762f.yml': `${sources['.github/workflows/r76-build-960762f.yml']}\n# ${INTEGRATION_COMMIT}\n` };
  const workflowResult = validatePackagingContract(workflow);
  assert.equal(workflowResult.ok, false);
  assert.ok(workflowResult.errors.some((line) => line.includes('workflow.no-hardcoded-integration-lock')));

  const noDesktopConfig = { ...sources, '.github/workflows/r76-build-960762f.yml': sources['.github/workflows/r76-build-960762f.yml'].replaceAll(' --config src-tauri/tauri.desktop.conf.json', '') };
  const noDesktopConfigResult = validatePackagingContract(noDesktopConfig);
  assert.equal(noDesktopConfigResult.ok, false);
  assert.ok(noDesktopConfigResult.errors.some((line) => line.includes('workflow.desktop-overlay-config-used')));

  const noFreshSingBox = { ...sources, 'scripts/fetch-sing-box.mjs': sources['scripts/fetch-sing-box.mjs'].replace('verifiedThisInvocation.add(target)', 'void target') };
  const noFreshSingBoxResult = validatePackagingContract(noFreshSingBox);
  assert.equal(noFreshSingBoxResult.ok, false);
  assert.ok(noFreshSingBoxResult.errors.some((line) => line.includes('singbox.fresh-verification-usable-for-universal')));

  const nsis = { ...sources, 'src-tauri/nsis/installer.nsi': sources['src-tauri/nsis/installer.nsi'].replace('!define INSTALLDIRNAME "Prism"', '!define INSTALLDIRNAME "Diehao"') };
  const nsisResult = validatePackagingContract(nsis);
  assert.equal(nsisResult.ok, false);
  assert.ok(nsisResult.errors.some((line) => line.includes('windows.install-dir-renamed')));

  const legacyTitle = { ...sources, 'src/i18n.ts': sources['src/i18n.ts'].replaceAll('折光 · AI Account Manager', '叠号 · AI Account Manager').replaceAll(': "折光";', ': "叠号";') };
  const titleResult = validatePackagingContract(legacyTitle);
  assert.equal(titleResult.ok, false);
  assert.ok(titleResult.errors.some((line) => line.includes('runtime.document-title')));
});

test('negative: removing silent legacy migration or making data preservation conditional cannot pass', async () => {
  const { validatePackagingContract, sources } = await loadContract();
  const noSilent = {
    ...sources,
    'src-tauri/nsis/installer.nsi': sources['src-tauri/nsis/installer.nsi'].replace('StrCpy $R1 "$R1 /UPDATE /S"', 'StrCpy $R1 "$R1 /UPDATE"'),
  };
  const noSilentResult = validatePackagingContract(noSilent);
  assert.equal(noSilentResult.ok, false);
  assert.ok(noSilentResult.errors.some((line) => line.includes('windows.silent-legacy-migration')));

  const conditionalUpdate = {
    ...sources,
    'src-tauri/nsis/installer.nsi': sources['src-tauri/nsis/installer.nsi'].replace(
      '      StrCpy $R1 "$R1 /UPDATE"\n      ${IfThen} $PassiveMode',
      '      ${IfThen} $UpdateMode = 1 ${|} StrCpy $R1 "$R1 /UPDATE" ${|} ; append /UPDATE\n      ${IfThen} $PassiveMode',
    ),
  };
  const conditionalResult = validatePackagingContract(conditionalUpdate);
  assert.equal(conditionalResult.ok, false);
  assert.ok(conditionalResult.errors.some((line) => line.includes('windows.legacy-migration-preserves-data')));
});
