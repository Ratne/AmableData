import { test } from 'vitest';
import assert from 'node:assert/strict';
import { validPackage, inspectLock } from '../policy.mjs';

const version = '1.0.0',
  name = 'example';
const pkg = {
  version,
  integrity: 'sha512-' + 'a'.repeat(86) + '==',
  license: 'MIT',
  resolved: 'https://registry.npmjs.org/example/-/example-1.0.0.tgz',
};
const lock = (extra = {}) => ({
  name: 'automation-build',
  version: '1.0.0',
  lockfileVersion: 3,
  packages: {
    '': { name: 'automation-build', version: '1.0.0', dependencies: { [name]: version } },
    'node_modules/example': pkg,
    ...extra,
  },
});

test('accepts exact scoped registry versions only', () => {
  assert.equal(validPackage('@scope/example', '1.2.3-beta.1'), true);
  for (const [n, v] of [
    ['example', 'latest'],
    ['example', '^1.0.0'],
    ['../example', version],
    ['https://example.test/a', version],
    ['constructor', version],
    ['example', 'file:../path'],
  ])
    assert.equal(validPackage(n, v), false);
});
test('records versions, integrity and the declared license for every dependency', () => {
  assert.deepEqual(inspectLock(lock(), name, version), [
    { path: 'node_modules/example', version, integrity: pkg.integrity, license: 'MIT' },
  ]);
  assert.throws(() => inspectLock(lock(), name, '2.0.0'));
});
test('refuses transitive external sources, missing integrity and oversized dependency graphs', () => {
  for (const changes of [
    { resolved: 'https://example.test/x.tgz' },
    { link: true },
    { integrity: 'sha512-a' },
    { resolved: 'https://registry.npmjs.org/x.tgz?q=1' },
  ]) {
    assert.throws(() =>
      inspectLock(lock({ 'node_modules/child': { ...pkg, ...changes } }), name, version),
    );
  }
  assert.throws(() =>
    inspectLock(
      lock(
        Object.fromEntries(Array.from({ length: 128 }, (_, i) => ['node_modules/child' + i, pkg])),
      ),
      name,
      version,
    ),
  );
});

test('refuses another root project, changed direct dependencies and invalid nested package paths', () => {
  const a = lock();
  a.packages[''].dependencies = { example: version, other: '^1.0.0' };
  assert.throws(() => inspectLock(a, name, version));
  const b = lock();
  b.packages[''].name = 'other';
  assert.throws(() => inspectLock(b, name, version));
  for (const path of [
    'node_modules/../x',
    'node_modules/example/docs/extra',
    'node_modules/example/node_modules/unknown',
  ]) {
    assert.throws(() => inspectLock(lock({ [path]: pkg }), name, version));
  }
});
