// prism-release-lib.mjs — shared offline helpers for the Prism (折光) release line.
//
// Scope: local, offline only. These helpers never touch the network, never
// re-sign bundles, never rewrite identifiers, and never modify CI config.
// The manifest they emit is evidence: which source version, which commit,
// which build inputs, and which artifact checksums a build was cut from.
//
// The updater contract mirrored here lives in src-tauri/src/updater.rs
// (latest.json shape: platforms keyed by macos/windows/android/ios, each
// asset carrying url/sha256/filename/size). Version ordering mirrors
// is_newer_version()/parse_version() in the same file.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { assessExecutorAuthority } from './prism-executor-authority.mjs';

// Version sources that must agree before a release manifest is trustworthy.
export const VERSION_SOURCES = [
  { id: 'package.json', file: 'package.json', kind: 'json', pointer: ['version'] },
  { id: 'tauri.conf.json', file: 'src-tauri/tauri.conf.json', kind: 'json', pointer: ['version'] },
  { id: 'Cargo.toml', file: 'src-tauri/Cargo.toml', kind: 'toml-package-version' },
];

// Release-relevant build inputs hashed into the manifest. Missing files are
// recorded as null rather than failing, so partial checkouts stay usable.
export const BUILD_INPUTS = [
  'package.json',
  'package-lock.json',
  'vite.config.ts',
  'tsconfig.json',
  'src-tauri/Cargo.toml',
  'src-tauri/Cargo.lock',
  'src-tauri/tauri.conf.json',
  'src-tauri/tauri.desktop.conf.json',
  'src-tauri/build.rs',
  'src-tauri/nsis/installer.nsi',
  'src-tauri/Info.macos.plist',
];

// Identity block: the independent 折光 (Prism) name plus the data-directory
// migration switch. The app resolves its data dir from the Tauri identifier
// (see resolve_default_app_data_dir in src-tauri/src/lib.rs), so renaming the
// identifier without a plan orphans the old directory. `strategy` is the
// explicit switch:
//   keep          — identifier/data dir unchanged; old data stays in place.
//   copy-once     — new identifier, one-time copy of the legacy dir (needs
//                   app-side support; flagged by precheck until it lands).
//   fresh         — new identifier, start empty; legacy dir left untouched.
export const IDENTITY = {
  appName: '折光',
  productNameField: 'productName',
  legacyProductName: '叠号',
  legacyBundleIdentifier: 'com.ldjx.accountmanager',
};

export const DATA_DIR_STRATEGIES = ['keep', 'copy-once', 'fresh'];

export const DEFAULT_BASE_URL_REPO =
  'https://github.com/huangchuang1996-debug/multi-agent-account-manager/releases/download';

export function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function readJson(root, rel) {
  return JSON.parse(readFileSync(join(root, rel), 'utf8'));
}

function cargoPackageVersion(text) {
  const m = text.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m);
  return m ? m[1] : null;
}

// Returns { versions: {id: version|null}, errors: [] } — never throws on
// unreadable files; missing/invalid sources surface as errors instead.
export function readSourceVersions(root) {
  const versions = {};
  const errors = [];
  for (const src of VERSION_SOURCES) {
    const abs = join(root, src.file);
    if (!existsSync(abs)) {
      versions[src.id] = null;
      errors.push(`${src.id}: missing ${src.file}`);
      continue;
    }
    try {
      let v = null;
      if (src.kind === 'json') {
        const doc = readJson(root, src.file);
        v = src.pointer.reduce((o, k) => (o == null ? o : o[k]), doc) ?? null;
      } else {
        v = cargoPackageVersion(readFileSync(abs, 'utf8'));
      }
      versions[src.id] = typeof v === 'string' && v.trim() ? v.trim() : null;
      if (versions[src.id] == null) errors.push(`${src.id}: no version field in ${src.file}`);
    } catch (e) {
      versions[src.id] = null;
      errors.push(`${src.id}: unreadable ${src.file} (${e.message})`);
    }
  }
  return { versions, errors };
}

export const DESKTOP_CONFIG_OVERLAY = 'src-tauri/tauri.desktop.conf.json';

// Desktop builds merge tauri.desktop.conf.json. When that overlay carries a
// version, it is the version seen by NSIS, macOS package metadata and the
// desktop updater; the base package/tauri/Cargo version remains the shared
// source/mobile line. Keep the split explicit and fail closed instead of
// silently shipping an updater manifest for the wrong version.
export function deliveryVersionOf(manifest) {
  return manifest?.delivery?.effectiveVersion ?? manifest?.version ?? manifest?.app?.version ?? null;
}

// Independent platform-version contract. Desktop installers follow the
// tauri.desktop.conf.json overlay; iOS/mobile stays on the base source line.
// Callers must not treat a package's self-reported version as the contract.
export function resolvePlatformVersionContract({ delivery = null, sourceVersions = null, versionContract = null } = {}) {
  const declared = versionContract && typeof versionContract === 'object' ? versionContract : null;
  const desktop = declared?.desktop
    ?? delivery?.overlayVersion
    ?? delivery?.desktop
    ?? null;
  const mobileVersion = declared?.mobileVersion
    ?? declared?.mobile
    ?? delivery?.baseVersion
    ?? delivery?.mobileVersion
    ?? delivery?.mobile
    ?? sourceVersions?.['tauri.conf.json']
    ?? sourceVersions?.['package.json']
    ?? null;
  const source = declared?.source
    ?? (delivery?.configOverlay || delivery?.overlayVersion ? DESKTOP_CONFIG_OVERLAY : null);
  const split = Boolean(desktop && mobileVersion && desktop !== mobileVersion);
  return {
    desktop: desktop || null,
    mobileVersion: mobileVersion || null,
    split,
    source: source || null,
    historicalUnified: !split,
  };
}

export function expectedVersionForPlatform(platform, contract) {
  if (!contract) return null;
  const mobileVersion = contract.mobileVersion ?? contract.mobile ?? null;
  if (platform === 'ios' || platform === 'iosNative') return mobileVersion;
  if (platform === 'macos' || platform === 'windows') {
    return contract.split ? (contract.desktop ?? null) : (contract.desktop ?? mobileVersion ?? null);
  }
  return null;
}

export function readPlatformVersionContract(root, sourceVersions = null) {
  const versions = sourceVersions?.versions ?? sourceVersions;
  const delivery = readDeliveryVersion(root, versions);
  return resolvePlatformVersionContract({ delivery, sourceVersions: versions });
}

export function readDeliveryVersion(root, sourceVersions = null) {
  const base = sourceVersions ?? readSourceVersions(root).versions;
  const baseVersion = base['tauri.conf.json'] ?? null;
  let overlayVersion = null;
  let overlayProductName = null;
  let overlayIdentifier = null;
  let overlayError = null;
  const abs = join(root, DESKTOP_CONFIG_OVERLAY);
  const overlayExists = existsSync(abs);
  if (overlayExists) {
    try {
      const overlay = JSON.parse(readFileSync(abs, 'utf8'));
      if (typeof overlay.version === 'string' && overlay.version.trim()) overlayVersion = overlay.version.trim();
      if (typeof overlay.productName === 'string') overlayProductName = overlay.productName;
      if (typeof overlay.identifier === 'string') overlayIdentifier = overlay.identifier;
    } catch (error) {
      overlayError = error.message;
    }
  }
  return {
    configOverlay: overlayExists ? DESKTOP_CONFIG_OVERLAY : null,
    baseVersion,
    overlayVersion,
    overlayProductName,
    overlayIdentifier,
    overlayError,
    effectiveVersion: overlayVersion ?? baseVersion,
    split: Boolean(overlayVersion && baseVersion && overlayVersion !== baseVersion),
  };
}

// Tauri NSIS/DMG artifact names embed the effective delivery version as
// `<product>_<version>_<target>...`; use it only as a consistency check.
export function versionFromArtifactName(filename) {
  const match = String(filename ?? '').match(/_v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)_/);
  return match ? match[1] : null;
}

export function readTauriIdentity(root) {
  try {
    const conf = readJson(root, 'src-tauri/tauri.conf.json');
    return {
      productName: typeof conf.productName === 'string' ? conf.productName : null,
      identifier: typeof conf.identifier === 'string' ? conf.identifier : null,
      bundleIdentifier: typeof conf.identifier === 'string' ? conf.identifier : null,
    };
  } catch {
    return { productName: null, identifier: null, bundleIdentifier: null };
  }
}

// Local git metadata only (rev-parse/status). Offline-safe; any failure
// degrades to nulls instead of throwing so precheck can still run on
// exported source trees without a .git dir.
export function gitInfo(root) {
  const run = (args) => {
    try {
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).trim();
    } catch {
      return null;
    }
  };
  const commit = run(['rev-parse', 'HEAD']);
  if (!commit) return { available: false, commit: null, branch: null, dirty: null };
  const status = run(['status', '--porcelain']);
  return {
    available: true,
    commit,
    branch: run(['rev-parse', '--abbrev-ref', 'HEAD']),
    dirty: status == null ? null : status.length > 0,
  };
}

// Mirrors parse_version()/is_newer_version() in src-tauri/src/updater.rs:
// strip leading v/V, drop +build, '-' suffix marks a prerelease, missing
// numeric segments count as 0, and a prerelease never beats a release.
export function cleanVersion(raw) {
  return String(raw ?? '').trim().replace(/^[vV]/, '');
}

export function parseVersion(raw) {
  const noPrefix = cleanVersion(raw);
  const noBuild = noPrefix.split('+')[0] ?? noPrefix;
  const dash = noBuild.indexOf('-');
  const core = dash === -1 ? noBuild : noBuild.slice(0, dash);
  const isPrerelease = dash !== -1 && noBuild.slice(dash + 1).trim().length > 0;
  const nums = core.split('.').map((seg) => {
    const n = Number.parseInt(seg.trim(), 10);
    return Number.isFinite(n) ? n : 0;
  });
  return { nums, isPrerelease };
}

export function isNewerVersion(current, latest) {
  const c = parseVersion(current);
  const l = parseVersion(latest);
  const maxLen = Math.max(c.nums.length, l.nums.length);
  for (let i = 0; i < maxLen; i += 1) {
    const cv = c.nums[i] ?? 0;
    const lv = l.nums[i] ?? 0;
    if (lv !== cv) return lv > cv;
  }
  return c.isPrerelease && !l.isPrerelease;
}

// Recognized installer artifact patterns → updater platform keys. Anything
// unmatched is still checksummed under `artifacts` but not exposed as a
// platform asset, so a stray file can't masquerade as a release target.
const ARTIFACT_PLATFORM_RULES = [
  { re: /macos.*\.app\.tar\.gz$|universal.*\.app\.tar\.gz$/i, platform: 'macos', kind: 'app-tar-gz' },
  { re: /macos.*\.dmg$|universal.*\.dmg$/i, platform: 'macos', kind: 'dmg' },
  { re: /windows.*(-setup)?\.exe$|nsis.*\.exe$/i, platform: 'windows', kind: 'nsis' },
  { re: /android.*\.apk$|\.apk$/i, platform: 'android', kind: 'apk' },
  { re: /ios.*\.ipa$|\.ipa$/i, platform: 'ios', kind: 'ipa' },
];

export function classifyArtifact(filename) {
  for (const rule of ARTIFACT_PLATFORM_RULES) {
    if (rule.re.test(filename)) return { platform: rule.platform, kind: rule.kind };
  }
  return null;
}

// Hash the defined build inputs; returns { path: sha256|null }.
export function hashBuildInputs(root, extra = []) {
  const out = {};
  for (const rel of [...BUILD_INPUTS, ...extra]) {
    const abs = join(root, rel);
    out[rel] = existsSync(abs) ? sha256File(abs) : null;
  }
  return out;
}

function walkFiles(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') walkFiles(abs, out);
    } else if (entry.isFile()) {
      out.push(abs);
    }
  }
  return out;
}

// Scan directories for installer artifacts. Returns
// [{ path, filename, platform, kind, sha256, size }] sorted by path;
// unrecognized files are ignored (still covered by explicit --artifact).
export function scanArtifacts(root, dirs = ['src-tauri/target/release/bundle']) {
  const found = new Map();
  for (const rel of dirs) {
    const abs = join(root, rel);
    if (!existsSync(abs)) continue;
    for (const file of walkFiles(abs)) {
      const filename = basename(file);
      const cls = classifyArtifact(filename);
      if (!cls || found.has(filename)) continue;
      found.set(filename, {
        path: file,
        filename,
        platform: cls.platform,
        kind: cls.kind,
        sha256: sha256File(file),
        size: statSync(file).size,
      });
    }
  }
  return [...found.values()].sort((a, b) => a.filename.localeCompare(b.filename));
}

// Pick the platform asset updater.rs would consume: for macOS prefer the
// .app.tar.gz over the .dmg when both exist (matches release.yml latest.json).
export function pickPlatformAssets(artifacts) {
  const platforms = {};
  const extras = [];
  for (const a of artifacts) {
    if (a.platform == null) {
      extras.push(a);
      continue;
    }
    if (a.platform === 'macos' && a.kind === 'dmg') {
      extras.push(a);
      continue;
    }
    if (!platforms[a.platform]) platforms[a.platform] = a;
    else extras.push(a);
  }
  return { platforms, extras };
}

// Build the release manifest. Pure function over already-collected inputs so
// tests can exercise it without touching the filesystem or git.
//
// opts: {
//   version, commit, branch, dirty, productName, identifier,
//   buildInputs: {path: sha256|null}, artifacts: [{path,filename,platform,kind,sha256,size}],
//   baseUrl, tag, notes, pubDate, previousVersion, dataDirStrategy,
//   extraInputs: [paths already hashed into buildInputs],
//   executorAuthority: optional offline executor-authority snapshot/wrapper
//     ({requireFleet,input}) embedded for cloud-machine deployment precheck
// }
export function buildManifest(opts) {
  const {
    version,
    commit = null,
    branch = null,
    dirty = null,
    productName = null,
    identifier = null,
    buildInputs = {},
    artifacts = [],
    baseUrl = '',
    tag = null,
    notes = '',
    pubDate = null,
    previousVersion = null,
    dataDirStrategy = 'keep',
    generatedAt = null,
    executorAuthority = undefined,
    delivery = null,
  } = opts;

  const releaseTag = tag ?? `v${cleanVersion(version)}`;
  const { platforms, extras } = pickPlatformAssets(artifacts);
  const platformAssets = {};
  for (const [platform, a] of Object.entries(platforms)) {
    platformAssets[platform] = {
      url: baseUrl ? `${baseUrl.replace(/\/+$/, '')}/${a.filename}` : '',
      sha256: a.sha256,
      filename: a.filename,
      size: a.size,
    };
  }

  return {
    manifestVersion: 1,
    // Top-level fields mirror latest.json so the manifest doubles as the
    // updater payload; provenance fields below are ignored by the updater.
    version,
    notes,
    pub_date: pubDate,
    release_page_url: baseUrl
      ? `${baseUrl.replace(/\/download(\/.*)?$/, '')}/tag/${releaseTag}`
      : '',
    generatedAt: generatedAt ?? new Date().toISOString(),
    app: {
      name: IDENTITY.appName,
      legacyProductName: IDENTITY.legacyProductName,
      productName,
      version,
    },
    identity: {
      appName: IDENTITY.appName,
      bundleIdentifier: identifier,
      legacyBundleIdentifier: IDENTITY.legacyBundleIdentifier,
      dataDir: {
        strategy: dataDirStrategy,
        // The Rust side keys app_data_dir off the bundle identifier; the
        // directory name equals the identifier in use.
        directory: identifier ?? IDENTITY.legacyBundleIdentifier,
        legacyDirectory: IDENTITY.legacyBundleIdentifier,
      },
    },
    source: {
      version,
      commit,
      branch,
      dirty,
    },
    buildInputs,
    delivery,
    checksums: Object.fromEntries(artifacts.map((a) => [a.filename, a.sha256])),
    tag: releaseTag,
    pubDate,
    platforms: platformAssets,
    extraArtifacts: extras.map((a) => ({
      filename: a.filename,
      platform: a.platform,
      kind: a.kind,
      sha256: a.sha256,
      size: a.size,
      path: a.path,
    })),
    artifacts: artifacts.map((a) => ({
      filename: a.filename,
      platform: a.platform ?? null,
      kind: a.kind ?? null,
      versionFromName: versionFromArtifactName(a.filename),
      sha256: a.sha256,
      size: a.size,
      path: a.path,
    })),
    ...(executorAuthority === undefined ? {} : { executorAuthority }),
    rollback: {
      previousVersion,
      // Rollback = reinstall the previous published artifact; the updater
      // only ever offers newer versions, so downgrade is a manual reinstall
      // of the prior release assets recorded here.
      procedure: 'reinstall-previous-release',
      note: 'Updater never downgrades; rollback reinstalls the previous tag assets listed in previousVersion.',
    },
  };
}

// Offline validation. Returns { errors: [], warnings: [], checks: [{id,ok,detail}] }.
// Never performs network I/O; file re-hashing only happens for paths that
// exist under root.
export function validateManifest(manifest, { root = null, sourceVersions = null } = {}) {
  const errors = [];
  const warnings = [];
  const checks = [];
  const check = (id, ok, detail, level = 'error') => {
    checks.push({ id, ok, detail, level });
    if (!ok) (level === 'warning' ? warnings : errors).push(`${id}: ${detail}`);
  };

  // 1. Manifest shape + version sanity.
  check('manifest.version', typeof manifest?.version === 'string' && manifest.version.length > 0,
    'top-level version present');
  const version = manifest?.version ?? manifest?.app?.version;
  check('manifest.app.version', typeof version === 'string' && version.length > 0,
    'app.version present');

  // 2. Source-version agreement (when sources were re-read).
  if (sourceVersions) {
    const missingSources = VERSION_SOURCES.map((src) => src.id).filter((id) => typeof sourceVersions.versions?.[id] !== 'string' || sourceVersions.versions[id].length === 0);
    check('source.version.sources-present', missingSources.length === 0,
      missingSources.length === 0 ? 'all executable version sources present' : `missing/unreadable executable version sources: ${missingSources.join(', ')}`);
    const vals = Object.values(sourceVersions.versions ?? {});
    const present = vals.filter((v) => typeof v === 'string' && v.length > 0);
    const agree = present.length > 0 && present.every((v) => v === present[0]);
    check('source.version.agree', agree,
      agree ? 'all version sources agree' : `version sources disagree: ${JSON.stringify(sourceVersions.versions)}`);
    if (agree && version && present[0] !== version) {
      check('source.version.match-manifest', false,
        `manifest ${version} != source ${present[0]}`);
    } else if (agree) {
      check('source.version.match-manifest', true, `manifest ${version} == source ${present[0]}`);
    }
  }

  // 3. Updater contract: every platform asset needs url/sha256/filename/size.
  const platforms = manifest?.platforms ?? {};
  const platformNames = Object.keys(platforms);
  check('platforms.present', ['macos', 'windows'].every((p) => platformNames.includes(p)),
    ['macos', 'windows'].every((p) => platformNames.includes(p))
      ? 'macos+windows assets present'
      : `platforms missing macos/windows: have [${platformNames.join(', ')}]`, 'warning');
  for (const [name, asset] of Object.entries(platforms)) {
    const shaOk = typeof asset?.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(asset.sha256);
    check(`platform.${name}.sha256`, shaOk, shaOk ? `${name} sha256 ok` : `${name} sha256 not 64-hex`);
    const sizeOk = Number.isInteger(asset?.size) && asset.size > 0;
    check(`platform.${name}.size`, sizeOk, sizeOk ? `${name} size ok` : `${name} size missing`);
    const fnOk = typeof asset?.filename === 'string' && asset.filename.length > 0;
    check(`platform.${name}.filename`, fnOk, fnOk ? `${name} filename ok` : `${name} filename missing`);
    if (!asset?.url) {
      check(`platform.${name}.url`, false, `${name} url empty (placeholder manifest)`, 'warning');
    } else if (!/^https:\/\//.test(asset.url)) {
      check(`platform.${name}.url`, false, `${name} url not https: ${asset.url}`);
    }
  }

  // 4. Artifact checksums: re-hash files under root when paths are known.
  const artifacts = manifest?.artifacts ?? [];
  if (root) {
    for (const a of artifacts) {
      if (!a?.path) continue;
      const abs = isAbsolute(a.path) ? a.path : join(root, a.path);
      if (!existsSync(abs)) {
        check(`artifact.exists.${a.filename}`, false, `missing ${a.path}`, 'warning');
        continue;
      }
      const digest = sha256File(abs);
      check(`artifact.sha256.${a.filename}`, digest === a.sha256,
        digest === a.sha256 ? `sha256 ok for ${a.filename}` : `checksum mismatch for ${a.filename}`);
      const size = statSync(abs).size;
      if (Number.isInteger(a.size)) {
        check(`artifact.size.${a.filename}`, size === a.size,
          size === a.size ? `size ok for ${a.filename}` : `size mismatch for ${a.filename}: ${size} != ${a.size}`);
      }
    }
  }

  // 4b. Desktop delivery versioning. A version embedded in an installer
  // filename must match the overlay-effective delivery version. If base and
  // desktop versions intentionally differ, fail closed: one latest.json cannot
  // honestly represent both until the release schema becomes platform-aware.
  const effectiveDeliveryVersion = deliveryVersionOf(manifest);
  for (const artifact of artifacts) {
    const named = artifact?.versionFromName ?? versionFromArtifactName(artifact?.filename ?? '');
    if (named && effectiveDeliveryVersion) {
      check(`artifact.version.${artifact.filename}`, named === cleanVersion(effectiveDeliveryVersion),
        named === cleanVersion(effectiveDeliveryVersion)
          ? `installer filename version ${named} == delivery version`
          : `installer filename version ${named} != delivery version ${effectiveDeliveryVersion}`);
    }
  }
  if (manifest?.delivery?.overlayError) {
    check('delivery.overlay.readable', false,
      `desktop overlay unreadable: ${manifest.delivery.overlayError}`);
  }
  if (manifest?.delivery?.split) {
    check('delivery.version.split', false,
      `desktop overlay ${manifest.delivery.configOverlay} version ${manifest.delivery.overlayVersion} != base ${manifest.delivery.baseVersion}; installers/updater use ${manifest.delivery.effectiveVersion}, so this manifest cannot be treated as a single-version desktop release`);
  }

  // 5. Old-version compatibility + rollback ordering.
  const prev = manifest?.rollback?.previousVersion ?? manifest?.previousVersion ?? null;
  const orderingVersion = effectiveDeliveryVersion;
  if (prev && orderingVersion) {
    check('rollback.ordering', !isNewerVersion(orderingVersion, prev),
      !isNewerVersion(orderingVersion, prev)
        ? `version ${orderingVersion} >= previous ${prev}`
        : `new version ${orderingVersion} is older than previous ${prev}`);
  } else {
    warnings.push('rollback: no previousVersion recorded; ordering unverified');
    checks.push({ id: 'rollback.ordering', ok: true, detail: 'skipped (no previousVersion)', level: 'warning' });
  }

  // 6. 折光 identity + data-dir migration switch.
  const id = manifest?.identity;
  check('identity.appName', id?.appName === IDENTITY.appName,
    id?.appName === IDENTITY.appName ? `appName=${IDENTITY.appName}` : `identity.appName ${id?.appName} != ${IDENTITY.appName}`);
  const manifestProductName = manifest?.app?.productName ?? null;
  check('identity.productName', manifestProductName === IDENTITY.appName,
    manifestProductName === IDENTITY.appName
      ? `productName=${IDENTITY.appName}`
      : `app.productName ${manifestProductName} != ${IDENTITY.appName}; legacy or missing product names cannot ship as this release line`);
  const strategy = id?.dataDir?.strategy;
  check('identity.dataDir.strategy', DATA_DIR_STRATEGIES.includes(strategy),
    DATA_DIR_STRATEGIES.includes(strategy) ? `strategy=${strategy}` : `dataDir.strategy ${strategy} not in ${DATA_DIR_STRATEGIES.join('/')}`);
  const currentId = id?.bundleIdentifier ?? null;
  const legacyId = id?.legacyBundleIdentifier ?? IDENTITY.legacyBundleIdentifier;
  const dir = id?.dataDir?.directory ?? null;
  if (strategy === 'keep') {
    check('identity.dataDir.keep-consistent',
      currentId === legacyId && dir === legacyId,
      `strategy=keep requires identifier ${legacyId}; got bundle=${currentId} dir=${dir}`);
  } else {
    // A rename without an app-side migration path would orphan old data.
    check('identity.dataDir.rename-plan', currentId && currentId !== legacyId,
      `strategy=${strategy} but bundleIdentifier unchanged (${currentId})`, 'warning');
    check('identity.dataDir.legacy-preserved', dir !== legacyId || strategy === 'fresh',
      `strategy=${strategy} but dataDir.directory still points at legacy dir`, 'warning');
  }

  // 7. Optional executor-authority deployment gate. The input is an offline
  // current-state snapshot (or snapshots collected from endpoints), never a
  // live device call. When present it must prove one writable latest-generation
  // holder per key; when absent release precheck remains artifact-only.
  const ea = manifest?.executorAuthority;
  if (ea !== undefined) {
    const input = ea && typeof ea === 'object' && !Array.isArray(ea) && (ea.input || ea.snapshot)
      ? (ea.input ?? ea.snapshot)
      : ea;
    const requireFleet = !!(ea && typeof ea === 'object' && !Array.isArray(ea) && ea.requireFleet === true);
    const generatedMs = Date.parse(manifest?.generatedAt ?? '');
    const authority = assessExecutorAuthority(input, {
      requireFleet,
      ...(Number.isFinite(generatedMs) ? { now: generatedMs } : {}),
    });
    const firstProblems = authority.errors.slice(0, 3).map((e) => `${e.code}=${e.message}`).join('；');
    check('executor.authority', authority.ok,
      authority.ok
        ? `single latest-generation holder proven for ${authority.stats.writableKeys}/${authority.stats.keys} key(s)`
        : firstProblems || 'executor authority rejected');
    for (const warning of authority.warnings) {
      warnings.push(`executor.authority.${warning.code}: ${warning.message}`);
    }
  }

  // 8. Three-end same-source identity. Only enforced when artifacts declare
  // commit/tree/version/componentHashes/signature, so existing macos+windows
  // manifests without those fields keep their original contract.
  const threeEnd = artifacts.filter((a) => ['macos', 'windows', 'ios'].includes(a?.platform));
  const declaredCommits = [...new Set(threeEnd.map((a) => a?.commit).filter((v) => typeof v === 'string' && v.length > 0))];
  const declaredTrees = [...new Set(threeEnd.map((a) => a?.tree).filter((v) => typeof v === 'string' && v.length > 0))];
  const declaredVersions = [...new Set(threeEnd.map((a) => a?.version).filter((v) => typeof v === 'string' && v.length > 0))];
  if (declaredCommits.length > 1) {
    check('artifact.same-source.commit', false, `three-end commits disagree: ${declaredCommits.join(', ')}`);
  } else if (declaredCommits.length === 1) {
    const manifestCommit = manifest?.commit ?? null;
    check('artifact.same-source.commit', !manifestCommit || declaredCommits[0] === manifestCommit,
      !manifestCommit || declaredCommits[0] === manifestCommit
        ? `three-end commit ${declaredCommits[0]}`
        : `artifact commit ${declaredCommits[0]} != manifest ${manifestCommit}`);
  }
  if (declaredTrees.length > 1) {
    check('artifact.same-source.tree', false, `three-end trees disagree: ${declaredTrees.join(', ')}`);
  } else if (declaredTrees.length === 1) {
    check('artifact.same-source.tree', true, `three-end tree ${declaredTrees[0]}`);
  }
  const liveDelivery = root ? readDeliveryVersion(root, sourceVersions?.versions ?? sourceVersions) : (manifest?.delivery ?? null);
  const versionContract = resolvePlatformVersionContract({
    delivery: liveDelivery,
    sourceVersions: sourceVersions?.versions ?? sourceVersions,
    versionContract: manifest?.versionContract ?? null,
  });
  if (versionContract.split) {
    const desktopVersions = [...new Set(threeEnd.filter((a) => a?.platform === 'macos' || a?.platform === 'windows').map((a) => a?.version).filter((v) => typeof v === 'string' && v.length > 0))];
    if (desktopVersions.length > 1) {
      check('artifact.platform.version.desktop-agree', false, `desktop versions disagree: ${desktopVersions.join(', ')}`);
    } else if (desktopVersions.length === 1) {
      check('artifact.platform.version.desktop-agree', true, `desktop versions ${desktopVersions[0]}`);
    }
    for (const artifact of threeEnd) {
      const expected = expectedVersionForPlatform(artifact?.platform, versionContract);
      const declared = typeof artifact?.version === 'string' ? artifact.version : '';
      const observed = typeof artifact?.observedVersion === 'string' ? artifact.observedVersion : '';
      check(`artifact.platform.version.${artifact.platform}`, Boolean(declared) && Boolean(expected) && declared === expected,
        !declared
          ? `${artifact.platform} missing declared version`
          : declared === expected
            ? `${artifact.platform} version ${declared} matches ${artifact.platform === 'ios' ? 'mobile' : 'desktop'} contract ${expected}`
            : `${artifact.platform} version ${declared} != contract ${expected ?? 'missing'}`);
      check(`artifact.platform.observedVersion.${artifact.platform}`, Boolean(observed) && Boolean(expected) && observed === expected,
        !observed
          ? `${artifact.platform} missing observed/plist version; self-reported version is not enough`
          : observed === expected
            ? `${artifact.platform} observed version ${observed} matches contract`
            : `${artifact.platform} observed version ${observed} != contract ${expected ?? 'missing'}`);
      if (declared && observed && declared !== observed) {
        check(`artifact.platform.version.self-report.${artifact.platform}`, false,
          `${artifact.platform} self-reported version ${declared} != observed ${observed}`);
      }
    }
  } else if (declaredVersions.length > 1) {
    check('artifact.same-source.version', false, `three-end versions disagree: ${declaredVersions.join(', ')}`);
  } else if (declaredVersions.length === 1 && version) {
    check('artifact.same-source.version', declaredVersions[0] === version,
      declaredVersions[0] === version
        ? `three-end version ${declaredVersions[0]}`
        : `artifact version ${declaredVersions[0]} != manifest ${version}`);
  }
  const componentMaps = threeEnd.map((a) => a?.componentHashes).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
  if (componentMaps.length) {
    const names = [...new Set(componentMaps.flatMap((m) => Object.keys(m)))];
    for (const name of names) {
      const hashes = [...new Set(componentMaps.map((m) => m[name]).filter((v) => typeof v === 'string' && v.length > 0))];
      const bad = hashes.some((h) => !/^[0-9a-f]{64}$/i.test(h));
      check(`artifact.component.${name}`, !bad && hashes.length === 1,
        bad ? `component ${name} hash is not 64-hex` : hashes.length === 1 ? `component ${name} hash agrees` : `component ${name} hashes disagree`);
    }
  }
  for (const artifact of threeEnd) {
    const sig = artifact?.signature;
    if (sig && typeof sig === 'object') {
      const unsigned = sig.unsigned === true || sig.status === 'unsigned' || sig.verified === false;
      check(`artifact.signature.${artifact.filename ?? artifact.platform}`, !unsigned,
        unsigned
          ? `${artifact.platform} signature status is unsigned/unverified; compile evidence cannot ship as signed install evidence`
          : `${artifact.platform} signature verified`);
    }
    const prevSha = manifest?.previousArtifacts?.[artifact.platform]?.sha256 ?? artifact?.previousSha256;
    if (prevSha && artifact?.sha256 && prevSha === artifact.sha256) {
      check(`artifact.old-package-mix.${artifact.platform}`, false,
        `${artifact.platform} current sha256 equals previous package; old packages cannot be mixed into this release`);
    }
  }

  return { errors, warnings, checks };
}
