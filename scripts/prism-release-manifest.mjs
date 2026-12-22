#!/usr/bin/env node
// prism-release-manifest.mjs — build the offline release manifest (折光 line).
//
// Reads the executable version sources (package.json / tauri.conf.json /
// Cargo.toml), local git metadata, hashes the release build inputs, scans
// (or takes explicit) installer artifacts, and writes a JSON manifest that
// doubles as the updater latest.json payload plus provenance evidence.
//
// Offline only: no network, no signing, no identifier changes, no CI edits.
//
// Usage:
//   node scripts/prism-release-manifest.mjs [--root DIR] [--out FILE]
//     [--artifact RELPATH ...] [--scan DIR ...]
//     [--base-url URL] [--tag TAG] [--notes TEXT] [--pub-date ISO]
//     [--previous-version X | --previous-manifest FILE]
//     [--data-dir-strategy keep|copy-once|fresh]
//     [--extra-input RELPATH ...]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import {
  DEFAULT_BASE_URL_REPO,
  buildManifest,
  classifyArtifact,
  gitInfo,
  hashBuildInputs,
  pickPlatformAssets,
  readDeliveryVersion,
  readSourceVersions,
  readTauriIdentity,
  scanArtifacts,
  sha256File,
} from './prism-release-lib.mjs';
import { statSync } from 'node:fs';

function parseArgs(argv) {
  const opts = {
    root: process.cwd(),
    out: null,
    artifacts: [],
    scans: ['src-tauri/target/release/bundle'],
    extraInputs: [],
    baseUrl: null,
    tag: null,
    notes: '',
    pubDate: null,
    previousVersion: null,
    previousManifest: null,
    dataDirStrategy: 'keep',
    noScan: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${a} requires a value`);
      return argv[i];
    };
    switch (a) {
      case '--root': opts.root = resolve(next()); break;
      case '--out': opts.out = resolve(next()); break;
      case '--artifact': opts.artifacts.push(next()); break;
      case '--scan': opts.scans.push(next()); break;
      case '--no-scan': opts.noScan = true; break;
      case '--extra-input': opts.extraInputs.push(next()); break;
      case '--base-url': opts.baseUrl = next(); break;
      case '--tag': opts.tag = next(); break;
      case '--notes': opts.notes = next(); break;
      case '--pub-date': opts.pubDate = next(); break;
      case '--previous-version': opts.previousVersion = next(); break;
      case '--previous-manifest': opts.previousManifest = resolve(next()); break;
      case '--data-dir-strategy': opts.dataDirStrategy = next(); break;
      case '--help': case '-h':
        console.log('see header comment for usage');
        process.exit(0);
      default:
        throw new Error(`unknown arg: ${a}`);
    }
  }
  return opts;
}

function fail(msg) {
  console.error(`prism-release-manifest: ${msg}`);
  process.exit(1);
}

const opts = parseArgs(process.argv.slice(2));
const root = opts.root;

// 1. Executable version sources must agree — this is the whole point.
const { versions, errors: versionErrors } = readSourceVersions(root);
if (versionErrors.length) fail(`version sources unreadable:\n  ${versionErrors.join('\n  ')}`);
const distinct = [...new Set(Object.values(versions))];
if (distinct.length !== 1 || !distinct[0]) {
  fail(`version sources disagree: ${JSON.stringify(versions)}`);
}
const version = distinct[0];
const delivery = readDeliveryVersion(root, versions);

// 2. Identity + git provenance.
const identity = readTauriIdentity(root);
const vcs = gitInfo(root);

// 3. Build inputs.
const buildInputs = hashBuildInputs(root, opts.extraInputs);

// 4. Artifacts: explicit --artifact paths first, then directory scans.
const artifacts = [];
const seen = new Set();
const addArtifact = (absPath, forcedPlatform = null) => {
  const filename = basename(absPath);
  if (seen.has(filename)) return;
  const cls = forcedPlatform ? { platform: forcedPlatform, kind: null } : classifyArtifact(filename);
  seen.add(filename);
  artifacts.push({
    path: isAbsolute(absPath) ? absPath : join(root, absPath),
    filename,
    platform: cls?.platform ?? null,
    kind: cls?.kind ?? null,
    sha256: sha256File(absPath),
    size: statSync(absPath).size,
  });
};
for (const rel of opts.artifacts) {
  const equalsAt = rel.indexOf('=');
  const maybePlatform = equalsAt > 0 ? rel.slice(0, equalsAt) : null;
  const forcedPlatform = ['macos', 'windows', 'android', 'ios'].includes(maybePlatform) ? maybePlatform : null;
  const artifactRel = forcedPlatform ? rel.slice(equalsAt + 1) : rel;
  const abs = isAbsolute(artifactRel) ? artifactRel : join(root, artifactRel);
  if (!existsSync(abs)) fail(`artifact not found: ${artifactRel}`);
  addArtifact(abs, forcedPlatform);
}
if (!opts.noScan) {
  for (const scanned of scanArtifacts(root, opts.scans)) {
    if (!seen.has(scanned.filename)) {
      seen.add(scanned.filename);
      artifacts.push(scanned);
    }
  }
}

// 5. Rollback anchor.
let previousVersion = opts.previousVersion;
if (!previousVersion && opts.previousManifest) {
  try {
    const prev = JSON.parse(readFileSync(opts.previousManifest, 'utf8'));
    previousVersion = prev.version ?? prev.app?.version ?? null;
  } catch (e) {
    fail(`cannot read previous manifest ${opts.previousManifest}: ${e.message}`);
  }
}

// 6. Emit.
const tag = opts.tag ?? `v${version.replace(/^[vV]/, '')}`;
const baseUrl = opts.baseUrl ?? `${DEFAULT_BASE_URL_REPO}/${tag}`;
const manifest = buildManifest({
  version,
  commit: vcs.commit,
  branch: vcs.branch,
  dirty: vcs.dirty,
  productName: identity.productName,
  identifier: identity.identifier,
  buildInputs,
  artifacts,
  baseUrl,
  tag,
  notes: opts.notes,
  pubDate: opts.pubDate,
  previousVersion,
  dataDirStrategy: opts.dataDirStrategy,
  delivery,
});

const out = opts.out ?? join(root, 'prism-release-manifest.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`wrote ${out}`);
if (delivery.split) console.warn(`warn: ${delivery.configOverlay} overlay version ${delivery.overlayVersion} != base ${version}; desktop installers/updater use ${delivery.effectiveVersion}`);
console.log(`version=${version} commit=${vcs.commit ?? 'n/a'} artifacts=${artifacts.length} platforms=[${Object.keys(pickPlatformAssets(artifacts).platforms).join(',')}]`);
