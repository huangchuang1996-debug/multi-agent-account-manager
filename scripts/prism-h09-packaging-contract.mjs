#!/usr/bin/env node
// prism-h09-packaging-contract.mjs — offline packaging/identity contract gate.
//
// This validator is deliberately local-only. It can read either a checkout or
// immutable Git objects; it never compiles, signs, installs, publishes, or
// touches a device. Passing means the packaging chain is internally consistent,
// not that a real installer exists or is installable.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPECTED_PRODUCT_NAME = '折光';
export const LEGACY_PRODUCT_NAME = '叠号';
export const LEGACY_ENGLISH_NAME = 'Diehao';
export const EXPECTED_ENGLISH_NAME = 'Prism';
export const LEGACY_BUNDLE_IDENTIFIER = 'com.ldjx.accountmanager';
export const INTEGRATION_COMMIT = '960762fb1a909c3acc1384c2b4bdebc9242ea7d1';
export const INTEGRATION_TREE = '9ccfb02ed6d3b2de978e8acfbe5e9d7350d35bea';

export const REQUIRED_PATHS = Object.freeze([
  'package.json',
  'package-lock.json',
  'src-tauri/Cargo.toml',
  'src-tauri/tauri.conf.json',
  'src-tauri/tauri.desktop.conf.json',
  'src-tauri/Info.macos.plist',
  'src-tauri/Info.ios.plist',
  'src-tauri/nsis/installer.nsi',
  'src-tauri/src/lib.rs',
  'src-tauri/src/session_manager/mod.rs',
  'src-tauri/src/platform.rs',
  'src/i18n.ts',
  'scripts/build-ios-ipa.sh',
  'scripts/fetch-sing-box.mjs',
  'scripts/sync-android-resources.mjs',
  '.github/workflows/r76-build-960762f.yml',
]);

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function cargoVersion(text) {
  const match = String(text ?? '').match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m);
  return match ? match[1] : null;
}

function countOccurrences(text, needle) {
  if (!text || !needle) return 0;
  return text.split(needle).length - 1;
}

export function validatePackagingContract(sources) {
  const checks = [];
  const errors = [];
  const warnings = [];
  const check = (id, ok, detail = '', level = 'error') => {
    const row = { id, ok: Boolean(ok), detail, level };
    checks.push(row);
    if (!row.ok) {
      const line = detail ? `${id}: ${detail}` : id;
      (level === 'warning' ? warnings : errors).push(line);
    }
  };
  const text = (path) => (typeof sources?.[path] === 'string' ? sources[path] : null);
  const presenceChecked = new Set();
  const requireText = (path) => {
    const value = text(path);
    if (!presenceChecked.has(path)) {
      presenceChecked.add(path);
      check(`source.present.${path}`, value != null, value == null ? 'missing required source' : 'present');
    }
    return value ?? '';
  };

  for (const path of REQUIRED_PATHS) requireText(path);

  const packageJson = parseJson(text('package.json'));
  const packageLock = parseJson(text('package-lock.json'));
  const tauri = parseJson(text('src-tauri/tauri.conf.json'));
  const desktop = parseJson(text('src-tauri/tauri.desktop.conf.json'));
  const cargo = requireText('src-tauri/Cargo.toml');

  check('identity.productName', tauri?.productName === EXPECTED_PRODUCT_NAME,
    `productName=${tauri?.productName ?? 'missing'}, expected ${EXPECTED_PRODUCT_NAME}`);
  check('identity.bundleIdentifier.legacy-kept', tauri?.identifier === LEGACY_BUNDLE_IDENTIFIER,
    `identifier=${tauri?.identifier ?? 'missing'}, expected ${LEGACY_BUNDLE_IDENTIFIER}`);
  check('identity.legacyProductName.not-displayed', tauri?.productName !== LEGACY_PRODUCT_NAME,
    'new package must not use the legacy display name');

  const versions = [packageJson?.version, tauri?.version, cargoVersion(cargo)];
  check('version.three-sources-agree', versions.every(Boolean) && versions.every((v) => v === versions[0]),
    `package=${versions[0] ?? 'missing'} tauri=${versions[1] ?? 'missing'} cargo=${versions[2] ?? 'missing'}`);
  check('version.desktop-overlay-preserved', desktop?.version === '4.0.0',
    `tauri.desktop.conf.json version=${desktop?.version ?? 'missing'}; the intentional desktop delivery overlay must stay 4.0.0 so NSIS/updater do not regress to base ${versions[0] ?? 'missing'}`);
  check('version.desktop-overlay-above-base', desktop?.version === '4.0.0' && versions.every(Boolean) && versions[0] === '0.9.0',
    `base/mobile source version=${versions[0] ?? 'missing'} with desktop delivery overlay=${desktop?.version ?? 'missing'}; keep the documented split explicit rather than silently deleting it`);
  check('version.package-lock-agrees', packageLock?.version === packageJson?.version && packageLock?.packages?.['']?.version === packageJson?.version,
    `lock version=${packageLock?.version ?? 'missing'} root=${packageLock?.packages?.['']?.version ?? 'missing'} package=${packageJson?.version ?? 'missing'}`);
  check('typefix.node-types-lock', packageLock?.packages?.['']?.devDependencies?.['@types/node'] === '22.20.8' && packageLock?.packages?.['node_modules/@types/node']?.version === '22.20.8',
    '@types/node must stay pinned at 22.20.8 in both lock root and resolved package entries');

  const plist = requireText('src-tauri/Info.macos.plist');
  check('macos.plist.bundle-name', /<key>CFBundleName<\/key>\s*<string>折光<\/string>/.test(plist),
    'CFBundleName must be 折光');
  check('macos.plist.display-name', /<key>CFBundleDisplayName<\/key>\s*<string>折光<\/string>/.test(plist),
    'CFBundleDisplayName must be 折光');
  check('macos.plist.zh-development-region', plist.includes('<string>zh-Hans</string>'),
    'zh-Hans localization metadata must be present');

  const iosPlist = requireText('src-tauri/Info.ios.plist');
  check('ios.plist.no-legacy-name', !iosPlist.includes(LEGACY_PRODUCT_NAME) && !iosPlist.includes(LEGACY_ENGLISH_NAME),
    'iOS plist overlay must not reintroduce the legacy display name');
  check('ios.plist.file-sharing-preserving-compat', iosPlist.includes('<key>LSSupportsOpeningDocumentsInPlace</key>') && iosPlist.includes('<key>UIFileSharingEnabled</key>'),
    'existing iOS document/file-sharing compatibility keys must remain present');

  const sessionManager = requireText('src-tauri/src/session_manager/mod.rs');
  check('app-title.renamed', sessionManager.includes('pub const APP_TITLE: &str = "折光";'),
    'APP_TITLE must be 折光');
  check('app-title.legacy-not-central', !sessionManager.includes('pub const APP_TITLE: &str = "叠号";'),
    'legacy APP_TITLE must be absent');

  const lib = requireText('src-tauri/src/lib.rs');
  for (const [id, needles] of [
    ['macos.menu.about-renamed', ['("About 折光", "关于折光")']],
    ['macos.menu.hide-renamed', ['("Hide 折光", "隐藏折光")']],
    ['macos.menu.quit-renamed', ['("Quit 折光", "退出折光")']],
    ['tray.initial-quit-renamed', ['"退出折光"']],
    ['tray.initial-tooltip-renamed', ['.tooltip("折光 · AI 助手账号切换器")']],
    ['tray.language-quit-renamed', ['"Quit 折光"']],
  ]) {
    check(id, needles.every((needle) => lib.includes(needle)), `required marker: ${needles.join(' + ')}`);
  }
  for (const legacy of ['("About 叠号", "关于叠号")', '("Hide 叠号", "隐藏叠号")', '("Quit 叠号", "退出叠号")', '"退出叠号"', '"Quit 叠号"', '.tooltip("叠号 · AI 助手账号切换器")']) {
    check(`menu.legacy-absent.${legacy.slice(0, 18)}`, !lib.includes(legacy), `legacy tray/menu label must be absent: ${legacy}`);
  }

  const i18n = requireText('src/i18n.ts');
  check('runtime.document-title-renamed', i18n.includes('document.title = language === "en" ? "折光 · AI Account Manager" : "折光";') && i18n.includes('document.title = next === "en" ? "折光 · AI Account Manager" : "折光";'),
    'web document title must match the renamed window/app identity');
  check('runtime.document-title-legacy-absent', !i18n.includes('document.title = language === "en" ? "叠号 · AI Account Manager" : "叠号";') && !i18n.includes('document.title = next === "en" ? "叠号 · AI Account Manager" : "叠号";'),
    'legacy document title must be absent from i18n');

  const platform = requireText('src-tauri/src/platform.rs');
  check('macos.relay-app-renamed', platform.includes('join("折光.app")'), 'Cue relay app path must use the new display name');
  check('macos.relay-bundle-name-renamed', platform.includes('&["-replace", "CFBundleName", "-string", "折光"]'), 'relay CFBundleName must be 折光');
  check('macos.relay-display-name-renamed', platform.includes('&["-replace", "CFBundleDisplayName", "-string", "折光"]'), 'relay CFBundleDisplayName must be 折光');
  check('macos.relay-legacy-cleaned', platform.includes('relay_dir.join("叠号.app")') && platform.includes('RELAY_MARKER: &str = "v5"'),
    'legacy relay app inside cue-relay must be unregistered/removed and marker advanced');
  check('macos.relay-legacy-not-wrong-root-path', !platform.includes('["DiehaoRelay.app", "CueLoginRelay.app", "叠号.app"]'),
    'legacy 叠号.app lived under cue-relay, not at the app-data root; the migration must not check only the wrong root path');
  check('macos.relay-identifier-compatible', platform.includes('com.ldjx.accountmanager.cue-relay'),
    'relay helper identifier must remain in the legacy bundle-id namespace');

  const ios = requireText('scripts/build-ios-ipa.sh');
  check('ios.productName.dynamic', ios.includes('product_name') && ios.includes('tauri.conf.json'),
    'iOS packaging must read productName from tauri.conf.json');
  check('ios.display-name.dynamic', ios.includes('CFBundleDisplayName') && ios.includes('json.dumps(product_name'),
    'CFBundleDisplayName must be generated from product_name');
  check('ios.no-hardcoded-legacy-display', !ios.includes('CFBundleDisplayName: 叠号'),
    'legacy display name must be absent from the iOS patcher');
  check('ios.no-hardcoded-legacy-product', !ios.includes('PRODUCT_NAME: 叠号'),
    'hardcoded legacy PRODUCT_NAME replacement must be absent');
  check('ios.technical-target-stable', ios.includes('AccountManager'),
    'ASCII Xcode PRODUCT_NAME compatibility target must remain stable');
  check('ios.cargo-build-locked', ios.includes('cargo build --locked --manifest-path src-tauri/Cargo.toml'),
    'iOS device compile must use the checked-in Cargo.lock instead of mutating dependency resolution');
  check('ios.signing-disabled-explicitly', countOccurrences(ios, 'CODE_SIGNING_ALLOWED=NO') === 1 && countOccurrences(ios, 'CODE_SIGNING_REQUIRED=NO') === 1,
    `counts allowed=${countOccurrences(ios, 'CODE_SIGNING_ALLOWED=NO')} required=${countOccurrences(ios, 'CODE_SIGNING_REQUIRED=NO')}`);
  check('ios.code-signature-stripped', ios.includes('rm -rf "$PAYLOAD_DIR/$APP_BASENAME/_CodeSignature"'),
    'unsigned compile artifact must strip _CodeSignature exactly as audited');
  check('ios.unsigned-not-installable-noted', /unsigned|未签名|不可安装|不能计为可安装/i.test(ios),
    'script must label output as unsigned compile evidence, not installable acceptance');

  const singBox = requireText('scripts/fetch-sing-box.mjs');
  check('singbox.archive-hash-required', singBox.includes('refusing to fetch') && singBox.includes('Unverified sidecar binaries are never packaged'),
    'sing-box fetcher must fail closed when an archive SHA-256 is unavailable');
  check('singbox.fresh-verification-usable-for-universal', singBox.includes('verifiedThisInvocation.add(target)') && singBox.includes('verifiedThisInvocation.has("x86_64-apple-darwin")'),
    'a freshly archive-verified x86_64 slice must be usable for the universal sidecar in the same invocation');
  check('singbox.partial-universal-fails-closed', singBox.includes('universal macOS slices were requested but not both hash-verified'),
    'partial or unverified universal sidecar assembly must fail closed');

  const android = requireText('scripts/sync-android-resources.mjs');
  check('android.zh-label-dynamic', android.includes('productName.trim()') && !android.includes('productName ||'),
    'Android Chinese label must come from a non-empty renamed productName, not a fallback');
  check('android.english-label-renamed', android.includes('const enAppLabel = "Prism";'),
    'Android English display label should be Prism');
  check('android.english-legacy-absent', !android.includes('const enAppLabel = "Diehao";'),
    'Android English display label must not use Diehao');

  const nsis = requireText('src-tauri/nsis/installer.nsi');
  check('windows.product-name-templated', nsis.includes('!define PRODUCTNAME "{{product_name}}"'),
    'NSIS product name must continue to come from Tauri config');
  check('windows.install-dir-renamed', nsis.includes('!define INSTALLDIRNAME "Prism"') && !nsis.includes('!define INSTALLDIRNAME "Diehao"'),
    'fresh install directory must use the ASCII-safe Prism brand rather than hardcoded legacy Diehao');
  check('windows.legacy-name-defined', nsis.includes('!define LEGACYPRODUCTNAME "叠号"'),
    'legacy product name constant must be defined');
  check('windows.legacy-uninstall-key', nsis.includes('!define LEGACYUNINSTKEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${LEGACYPRODUCTNAME}"'),
    'legacy uninstall registry key must be defined');
  check('windows.legacy-install-location-restored', nsis.includes('ReadRegStr $4 SHCTX "${LEGACYMANUPRODUCTKEY}" ""') && nsis.includes('ReadRegStr $4 SHCTX "${LEGACYUNINSTKEY}" "InstallLocation"'),
    'upgrade must restore the legacy install location before writing');
  check('windows.legacy-uninstall-forced', /StrCpy \$LegacyMode 1[\s\S]*?Goto reinst_uninstall/.test(nsis) || nsis.includes('${If} $LegacyMode = 1\n    Goto reinst_uninstall'),
    'legacy installation must be uninstalled rather than left as a duplicate');
  const legacyUninstallBranch = nsis.match(/\$\{ElseIf\} \$LegacyMode = 1\n\s+ReadRegStr \$4([\s\S]*?)\n    \$\{Else\}/)?.[1] ?? '';
  check('windows.legacy-migration-preserves-data', legacyUninstallBranch.includes('StrCpy $R1 "$R1 /UPDATE"') && !legacyUninstallBranch.includes('${IfThen} $UpdateMode = 1 ${|} StrCpy $R1 "$R1 /UPDATE" ${|}'),
    'legacy migration must always use /UPDATE so bundle-id data is not offered for deletion');
  check('windows.silent-legacy-migration', nsis.includes('Function MaybeUninstallLegacyNsisSilent') && nsis.includes('StrCpy $R1 "$R1 /UPDATE /S"') && nsis.includes('Call MaybeUninstallLegacyNsisSilent'),
    'true silent installs must also remove the legacy NSIS entry without prompting');
  check('windows.bundle-id-data-preserved', nsis.includes('RmDir /r "$APPDATA\\${BUNDLEID}"') && nsis.includes('RmDir /r "$LOCALAPPDATA\\${BUNDLEID}"'),
    'uninstall data deletion must remain keyed by the unchanged bundle identifier');

  const workflow = requireText('.github/workflows/r76-build-960762f.yml');
  check('workflow.manual-only', /^  workflow_dispatch:/m.test(workflow) && !/^  push:/m.test(workflow) && !/^  pull_request/m.test(workflow) && !/^  schedule:/m.test(workflow),
    'workflow must remain manual-only');
  check('workflow.commit-and-tree-inputs', /^\s+commit:\s*$/m.test(workflow) && /^\s+tree:\s*$/m.test(workflow),
    'candidate commit and tree must both be explicit inputs');
  check('workflow.no-hardcoded-integration-lock', !workflow.includes(INTEGRATION_COMMIT) && !workflow.includes(INTEGRATION_TREE),
    'workflow must not hardcode the old integration commit/tree');
  check('workflow.sha-format-gates', workflow.includes('^[0-9a-f]{40}$') && workflow.includes('INPUT_TREE'),
    'full lowercase 40-hex commit/tree format gates must be present');
  check('workflow.authorization-gate', workflow.includes('AUTHORIZED-NO-EXTRA-COST') && workflow.includes('authorization_confirmation'),
    'one-time no-extra-cost authorization gate must be present');
  check('workflow.no-secrets-or-release', !/secrets\./.test(workflow) && !/gh\s+release|softprops\/action-gh-release|npm\s+publish|cargo\s+publish/i.test(workflow),
    'workflow must not use secrets or publish releases/packages');
  check('workflow.no-deploy', !/wrangler\s+deploy|\bscp\b|\bssh\b|rsync\s/i.test(workflow),
    'workflow must not deploy');
  check('workflow.immutable-checkout-verified', countOccurrences(workflow, 'EXPECTED_COMMIT: ${{ needs.preflight.outputs.commit }}') === 4 && countOccurrences(workflow, 'EXPECTED_TREE: ${{ needs.preflight.outputs.tree }}') === 4,
    `env count commit=${countOccurrences(workflow, 'EXPECTED_COMMIT: ${{ needs.preflight.outputs.commit }}')} tree=${countOccurrences(workflow, 'EXPECTED_TREE: ${{ needs.preflight.outputs.tree }}')}`);
  const desktopBuildLines = [...workflow.matchAll(/npm run tauri -- build[^\n]*/g)].map((match) => match[0]);
  check('workflow.desktop-overlay-config-used', desktopBuildLines.length === 2 && desktopBuildLines.every((line) => line.includes('--config src-tauri/tauri.desktop.conf.json') && line.includes('--ci -- --locked')),
    `desktop tauri build lines=${desktopBuildLines.length}; both must use the desktop overlay and locked cargo flags`);
  check('workflow.sing-box-sidecars-hash-gated', workflow.includes('node scripts/fetch-sing-box.mjs --targets aarch64-apple-darwin,x86_64-apple-darwin') && workflow.includes('node scripts/fetch-sing-box.mjs --targets x86_64-pc-windows-msvc') && workflow.includes('vars.SING_BOX_SHA256_X86_64_PC_WINDOWS_MSVC'),
    'desktop builds must fetch sing-box sidecars through the hash-pinned offline-audited fetcher before packaging');
  check('workflow.artifact-delivery-version-gated', workflow.includes('evidence/macos-delivery-version.txt') && workflow.includes('evidence/windows-delivery-version.txt') && countOccurrences(workflow, 'delivery_version_mismatch') === 2,
    'macOS/Windows artifact filenames must be checked against the desktop overlay delivery version after packaging');
  check('workflow.unsigned-not-installable-evidence', workflow.includes('unsigned_or_unnotarized_cannot_count_as_installable') && workflow.includes('unsigned_cannot_count_as_installable') && workflow.includes('unsigned_ipa_cannot_count_as_installable_requires_authorized_external_signing'),
    'unsigned artifacts must be explicitly excluded from installable acceptance');

  return { ok: errors.length === 0, errors, warnings, checks };
}

function collectFromRoot(root) {
  const sources = {};
  for (const path of REQUIRED_PATHS) {
    const abs = join(root, path);
    if (existsSync(abs)) sources[path] = readFileSync(abs, 'utf8');
  }
  return sources;
}

function collectFromGit(repo, ref) {
  const sources = {};
  for (const path of REQUIRED_PATHS) {
    const result = execFileSync('git', ['-C', repo, 'show', `${ref}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    sources[path] = result;
  }
  return sources;
}

function parseArgs(argv) {
  const opts = { root: process.cwd(), gitRepo: null, gitRef: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${arg} requires a value`);
      return argv[i];
    };
    if (arg === '--root') opts.root = resolve(next());
    else if (arg === '--git-repo') opts.gitRepo = resolve(next());
    else if (arg === '--git-ref') opts.gitRef = next();
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: node scripts/prism-h09-packaging-contract.mjs [--root DIR | --git-repo REPO --git-ref REF] [--json]');
      process.exit(0);
    } else throw new Error(`unknown arg: ${arg}`);
  }
  if (opts.gitRepo && !opts.gitRef) throw new Error('--git-repo requires --git-ref');
  return opts;
}

export function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const sources = opts.gitRepo ? collectFromGit(opts.gitRepo, opts.gitRef) : collectFromRoot(opts.root);
  const result = validatePackagingContract(sources);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const row of result.checks) console.log(`${row.ok ? 'PASS' : row.level === 'warning' ? 'WARN' : 'FAIL'} ${row.id}${row.detail ? ` — ${row.detail}` : ''}`);
    console.log(`PACKAGING_CONTRACT pass=${result.checks.filter((row) => row.ok).length} fail=${result.errors.length} warnings=${result.warnings.length}`);
  }
  return result.ok ? 0 : 1;
}

const invokedAsCli = process.argv[1] && import.meta.url.startsWith('file:') && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
if (invokedAsCli) {
  try {
    process.exit(main());
  } catch (error) {
    console.error(`PACKAGING_CONTRACT_ERROR ${error.stack || error}`);
    process.exit(2);
  }
}
