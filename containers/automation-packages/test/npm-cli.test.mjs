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
const requireNpm = createRequire(join(root, 'build.mjs'));
const cli = join(requireNpm.resolve('npm/package.json'), '../bin/npm-cli.js');
const flags = [
  '--ignore-scripts',
  '--no-fund',
  '--allow-git=none',
  '--allow-file=none',
  '--allow-directory=none',
  '--allow-remote=none',
];

test('build.mjs resolves the pinned npm package to 11.21.3', () => {
  assert.equal(requireNpm('npm/package.json').version, '11.21.3');
});

test('npm 11.21.3 accepts the CLI flags and subcommands used by build.mjs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'npm-cli-smoke-'));
  try {
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'automation-build',
        version: '1.0.0',
        private: true,
        dependencies: { ms: '2.1.3' },
      }),
    );
    const env = {
      PATH: process.env.PATH,
      HOME: dir,
      npm_config_cache: join(dir, '.cache'),
      npm_config_update_notifier: 'false',
    };
    const run = (args) =>
      exec(process.execPath, [cli, ...args, ...flags, '--no-audit'], { cwd: dir, env });

    const lockOnly = await run(['install', '--package-lock-only']);
    assert.equal(lockOnly.stderr, '');
    assert.match(lockOnly.stdout, /up to date|added/i);

    const lock = JSON.parse(await readFile(join(dir, 'package-lock.json'), 'utf8'));
    assert.equal(lock.packages['node_modules/ms'].version, '2.1.3');

    await run(['ci']);
    const audit = await run(['audit', '--audit-level=high', '--omit=dev']);
    assert.equal(audit.stderr, '');

    const cfg = await exec(process.execPath, [cli, 'config', 'list', ...flags], {
      cwd: dir,
      env,
    });
    for (const line of [
      'allow-git = "none"',
      'allow-file = "none"',
      'allow-directory = "none"',
      'allow-remote = "none"',
      'ignore-scripts = true',
      'fund = false',
    ])
      assert.match(cfg.stdout, new RegExp(line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
