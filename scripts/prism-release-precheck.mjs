#!/usr/bin/env node
// prism-release-precheck.mjs — offline release precheck (折光 line).
//
// Validates a manifest produced by prism-release-manifest.mjs against the
// live source tree: version-source agreement, updater contract fields,
// artifact checksums (re-hashed locally), old-version compatibility and
// rollback ordering, plus the 折光 identity / data-dir migration switch.
//
// Offline only: reads local files, never the network, never re-signs,
// never rewrites identifiers, never touches CI.
//
// Usage:
//   node scripts/prism-release-precheck.mjs [--root DIR] [--manifest FILE]
//     [--previous-manifest FILE] [--executor-authority FILE] [--require-executor-fleet]
// Exit 0 = pass (warnings allowed), 1 = errors.

import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import {
  deliveryVersionOf,
  isNewerVersion,
  readDeliveryVersion,
  readSourceVersions,
  readTauriIdentity,
  validateManifest,
} from './prism-release-lib.mjs';

function parseArgs(argv) {
  const opts = { root: process.cwd(), manifest: 'prism-release-manifest.json', previousManifest: null, executorAuthority: null, requireExecutorFleet: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${a} requires a value`);
      return argv[i];
    };
    switch (a) {
      case '--root': opts.root = resolve(next()); break;
      case '--manifest': opts.manifest = resolve(next()); break;
      case '--previous-manifest': opts.previousManifest = resolve(next()); break;
      case '--executor-authority': opts.executorAuthority = resolve(next()); break;
      case '--require-executor-fleet': opts.requireExecutorFleet = true; break;
      case '--help': case '-h':
        console.log('see header comment for usage');
        process.exit(0);
      default:
        throw new Error(`unknown arg: ${a}`);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const manifestPath = isAbsolute(opts.manifest) ? opts.manifest : join(opts.root, opts.manifest);
if (!existsSync(manifestPath)) {
  console.error(`prism-release-precheck: manifest not found: ${manifestPath}`);
  process.exit(1);
}

let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
} catch (e) {
  console.error(`prism-release-precheck: manifest is not valid JSON: ${e.message}`);
  process.exit(1);
}

// Optional offline executor-authority input. This file is a local snapshot
// exported beforehand; the precheck itself never calls a cloud machine.
if (opts.executorAuthority) {
  try {
    const input = JSON.parse(readFileSync(opts.executorAuthority, 'utf8'));
    manifest = {
      ...manifest,
      executorAuthority: {
        requireFleet: opts.requireExecutorFleet,
        input,
      },
    };
  } catch (e) {
    console.error(`prism-release-precheck: executor authority input unreadable: ${e.message}`);
    process.exit(1);
  }
} else if (opts.requireExecutorFleet) {
  if (manifest?.executorAuthority && typeof manifest.executorAuthority === 'object') {
    manifest = {
      ...manifest,
      executorAuthority: { ...manifest.executorAuthority, requireFleet: true },
    };
  } else {
    console.error('prism-release-precheck: --require-executor-fleet requires --executor-authority or manifest.executorAuthority');
    process.exit(1);
  }
}

// Re-read live sources so the check compares manifest claims against the
// tree it would actually build from.
const { versions: sourceVersions, errors: sourceErrors } = readSourceVersions(opts.root);
const identity = readTauriIdentity(opts.root);

const result = validateManifest(manifest, { root: opts.root, sourceVersions: { versions: sourceVersions } });

// Extra live checks validateManifest cannot see: manifest identity must
// match the tree's current tauri.conf.json, and --previous-manifest gives a
// stronger rollback anchor than a bare version string.
const liveErrors = [];
const liveWarnings = [];
const mId = manifest?.identity?.bundleIdentifier ?? null;
if (identity.identifier && mId && identity.identifier !== mId) {
  liveErrors.push(`identity.bundleIdentifier: manifest ${mId} != tauri.conf.json ${identity.identifier}`);
}
if (opts.previousManifest) {
  try {
    const prev = JSON.parse(readFileSync(opts.previousManifest, 'utf8'));
    const prevVersion = deliveryVersionOf(prev);
    const curVersion = deliveryVersionOf(manifest);
    if (prevVersion && curVersion && isNewerVersion(curVersion, prevVersion)) {
      liveErrors.push(`rollback: manifest version ${curVersion} not newer than previous manifest ${prevVersion}`);
    } else if (prevVersion && curVersion) {
      liveWarnings.push(`rollback: previous manifest ${prevVersion} recorded`);
    }
  } catch (e) {
    liveWarnings.push(`previous-manifest unreadable: ${e.message}`);
  }
}

for (const s of sourceErrors) liveErrors.push(`source: ${s}`);

// Desktop builds merge tauri.desktop.conf.json. If the live tree has an
// intentional base/overlay split, the manifest must record that exact split;
// otherwise it is silently evidence for the wrong NSIS/updater version.
const liveDelivery = readDeliveryVersion(opts.root, sourceVersions);
if (liveDelivery.overlayError) {
  liveErrors.push(`delivery.overlay.readable: ${liveDelivery.configOverlay} is unreadable JSON: ${liveDelivery.overlayError}`);
}
if (liveDelivery.split && !manifest?.delivery?.split) {
  liveErrors.push(`delivery.version.split: ${liveDelivery.configOverlay} version ${liveDelivery.overlayVersion} != base ${liveDelivery.baseVersion}; desktop installers/updater use ${liveDelivery.effectiveVersion}`);
}
const manifestEffective = manifest?.delivery?.effectiveVersion ?? null;
if (manifestEffective && liveDelivery.effectiveVersion && manifestEffective !== liveDelivery.effectiveVersion) {
  liveErrors.push(`delivery.version.stale: manifest delivery version ${manifestEffective} != current source tree ${liveDelivery.effectiveVersion}`);
}

const errors = [...result.errors, ...liveErrors];
const warnings = [...result.warnings, ...liveWarnings];

console.log(`prism-release-precheck: ${manifestPath}`);
for (const c of result.checks) {
  const tag = c.ok ? 'ok  ' : c.level === 'warning' ? 'warn' : 'FAIL';
  console.log(`  ${tag} ${c.id} — ${c.detail}`);
}
for (const w of liveWarnings) console.log(`  warn ${w}`);
if (errors.length) {
  for (const e of errors) console.log(`  FAIL ${e}`);
  console.log(`precheck FAILED (${errors.length} error(s), ${warnings.length} warning(s))`);
  process.exit(1);
}
console.log(`precheck PASSED (${warnings.length} warning(s))`);
