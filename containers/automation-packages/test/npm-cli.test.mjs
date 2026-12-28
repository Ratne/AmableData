import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const flags = [
  '--ignore-scripts',
  '--no-fund',
  '--allow-git=none',
  '--allow-file=none',
  '--allow-directory=none',
  '--allow-remote=none',
];

function resolveNpmCli() {
  try {
    const requireNpm = createRequire(join(root, 'build.mjs'));
    return join(requireNpm.resolve('npm/package.json'), '../bin/npm-cli.js');
  } catch {
    return null;
  }
}

const cli = resolveNpmCli();

test('package.json and lockfile pin npm 11.21.3 with bundled semver 7.8.6', async () => {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies.npm, '11.21.3');

  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  assert.equal(lock.packages['']?.dependencies?.npm, '11.21.3');
  assert.equal(lock.packages['node_modules/npm']?.version, '11.21.3');
  assert.equal(lock.packages['node_modules/npm/node_modules/semver']?.version, '7.8.6');
  assert.equal(lock.packages['node_modules/npm/node_modules/semver']?.inBundle, true);
});

test.skipIf(!cli)(
  'bundled npm 11.21.3 accepts build.mjs CLI flags offline',
  async () => {
    const requireNpm = createRequire(join(root, 'build.mjs'));
    assert.equal(requireNpm('npm/package.json').version, '11.21.3');

    const dir = await mkdtemp(join(tmpdir(), 'npm-cli-smoke-'));
    try {
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
          name: 'automation-build',
          version: '1.0.0',
          private: true,
        }),
      );
      const env = {
        PATH: process.env.PATH,
        HOME: dir,
        npm_config_cache: join(dir, '.cache'),
        npm_config_update_notifier: 'false',
      };
      const run = (args) =>
        exec(process.execPath, [cli, ...args, ...flags, '--offline', '--no-audit'], {
          cwd: dir,
          env,
        });

      const cfg = await exec(process.execPath, [cli, 'config', 'list', ...flags], {
        cwd: dir,
        env,
      });
      assert.equal(cfg.stderr, '');
      for (const line of [
        'allow-git = "none"',
        'allow-file = "none"',
        'allow-directory = "none"',
        'allow-remote = "none"',
        'ignore-scripts = true',
        'fund = false',
      ])
        assert.match(cfg.stdout, new RegExp(line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

      const lockOnly = await run(['install', '--package-lock-only']);
      assert.equal(lockOnly.stderr, '');
      assert.match(lockOnly.stdout, /up to date|added/i);

      await run(['ci']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
