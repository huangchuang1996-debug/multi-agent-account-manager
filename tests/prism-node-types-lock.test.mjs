import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

function readJson(path) {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
}

function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  assert.ok(match, `expected exact semver, got ${version}`);
  return match.slice(1).map(Number);
}

function satisfiesTilde(version, range) {
  if (!range.startsWith('~')) return version === range;
  const [major, minor, patch] = parseVersion(version);
  const [baseMajor, baseMinor, basePatch] = parseVersion(range.slice(1));
  return major === baseMajor && minor === baseMinor && patch >= basePatch;
}

test('@types/node is an exact devDependency and package-lock stays consistent', () => {
  const pkg = readJson('../package.json');
  const lock = readJson('../package-lock.json');
  const declared = pkg.devDependencies?.['@types/node'];
  assert.match(declared ?? '', /^\d+\.\d+\.\d+$/, '@types/node must be an exact fixed devDependency');
  assert.equal(lock.packages?.['']?.devDependencies?.['@types/node'], declared);

  const typesEntry = lock.packages?.['node_modules/@types/node'];
  assert.ok(typesEntry, 'package-lock must contain node_modules/@types/node');
  assert.equal(typesEntry.version, declared);
  assert.equal(typesEntry.dev, true);
  assert.equal(typesEntry.license, 'MIT');
  assert.match(typesEntry.resolved ?? '', new RegExp(`^https://registry\\.npmjs\\.org/@types/node/-/node-${declared.replaceAll('.', '\\.')}\\.tgz$`));
  assert.match(typesEntry.integrity ?? '', /^sha512-[A-Za-z0-9+/]+={0,2}$/);

  const undiciRange = typesEntry.dependencies?.['undici-types'];
  assert.match(undiciRange ?? '', /^~\d+\.\d+\.\d+$/);
  const undiciEntry = lock.packages?.['node_modules/undici-types'];
  assert.ok(undiciEntry, 'package-lock must contain node_modules/undici-types');
  assert.equal(undiciEntry.dev, true);
  assert.equal(undiciEntry.license, 'MIT');
  assert.equal(satisfiesTilde(undiciEntry.version, undiciRange), true);
  assert.match(undiciEntry.resolved ?? '', new RegExp(`^https://registry\\.npmjs\\.org/undici-types/-/undici-types-${undiciEntry.version.replaceAll('.', '\\.')}\\.tgz$`));
  assert.match(undiciEntry.integrity ?? '', /^sha512-[A-Za-z0-9+/]+={0,2}$/);
});
