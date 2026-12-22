import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function readSource(path) {
  if (process.env.PRISM_GIT_REPO && process.env.PRISM_GIT_REF) {
    return execFileSync('git', ['-C', process.env.PRISM_GIT_REPO, 'show', `${process.env.PRISM_GIT_REF}:${path}`], { encoding: 'utf8' });
  }
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
}

test('positive: android resource sync emits Prism English label and 折光 Chinese label without building', () => {
  const root = mkdtempSync(join(tmpdir(), 'prism-h09-android-res-'));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'src-tauri/icons/android/values'), { recursive: true });
  mkdirSync(join(root, 'src-tauri/gen/android/app/src/main/res/values'), { recursive: true });
  writeFileSync(join(root, 'scripts/sync-android-resources.mjs'), readSource('scripts/sync-android-resources.mjs'));
  writeFileSync(join(root, 'src-tauri/tauri.conf.json'), JSON.stringify({ productName: '折光' }));
  writeFileSync(join(root, 'src-tauri/icons/android/values/ic_launcher_background.xml'), '<resources/>\n');
  writeFileSync(
    join(root, 'src-tauri/gen/android/app/src/main/res/values/strings.xml'),
    '<resources><string name="app_name">Diehao</string><string name="main_activity_title">Diehao</string></resources>\n',
  );
  const result = spawnSync(process.execPath, [join(root, 'scripts/sync-android-resources.mjs')], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const defaults = readFileSync(join(root, 'src-tauri/gen/android/app/src/main/res/values/strings.xml'), 'utf8');
  const zh = readFileSync(join(root, 'src-tauri/gen/android/app/src/main/res/values-zh/strings.xml'), 'utf8');
  assert.match(defaults, /<string name="app_name">"Prism"<\/string>/);
  assert.match(zh, /<string name="app_name">"折光"<\/string>/);
  assert.doesNotMatch(defaults, /Diehao/);
  assert.doesNotMatch(zh, /Diehao|叠号/);
});


test('negative: missing or legacy productName fails closed without rewriting Android labels', () => {
  for (const productName of ['', '叠号']) {
    const root = mkdtempSync(join(tmpdir(), 'prism-h09-android-res-negative-'));
    mkdirSync(join(root, 'scripts'), { recursive: true });
    mkdirSync(join(root, 'src-tauri/icons/android/values'), { recursive: true });
    mkdirSync(join(root, 'src-tauri/gen/android/app/src/main/res/values'), { recursive: true });
    writeFileSync(join(root, 'scripts/sync-android-resources.mjs'), readSource('scripts/sync-android-resources.mjs'));
    writeFileSync(join(root, 'src-tauri/tauri.conf.json'), JSON.stringify({ productName }));
    writeFileSync(join(root, 'src-tauri/icons/android/values/ic_launcher_background.xml'), '<resources/>\n');
    writeFileSync(join(root, 'src-tauri/gen/android/app/src/main/res/values/strings.xml'), '<resources><string name="app_name">Diehao</string></resources>\n');
    const result = spawnSync(process.execPath, [join(root, 'scripts/sync-android-resources.mjs')], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /productName must be the renamed non-empty/);
    assert.match(readFileSync(join(root, 'src-tauri/gen/android/app/src/main/res/values/strings.xml'), 'utf8'), /Diehao/);
  }
});
