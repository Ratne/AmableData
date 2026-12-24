import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { registry, validPackage, inspectLock } from './policy.mjs';

export { validPackage } from './policy.mjs';
const exec = promisify(execFile);
const cli = join(createRequire(import.meta.url).resolve('npm/package.json'), '../bin/npm-cli.js');
const maxLock = 512 * 1024;

/** The coordinator stores the lock from /resolve before it allows /build to run. */
export async function packageJob(name, version, lockfile) {
  if (!validPackage(name, version)) throw new Error('invalid_package');
  const root = process.env.BUILD_ROOT;
  if (!root) throw new Error('builder_unavailable');
  const dir = await mkdtemp(join(root, 'job-'));
  const signal = AbortSignal.timeout(105000);
  const npm = async (args) =>
    exec(
      process.execPath,
      [
        cli,
        ...args,
        '--ignore-scripts',
        '--no-fund',
        '--allow-git=none',
        '--allow-file=none',
        '--allow-directory=none',
        '--allow-remote=none',
        '--registry=' + registry,
      ],
      {
        cwd: dir,
        signal,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          npm_config_cache: join(dir, '.cache'),
          npm_config_fetch_retries: '0',
          npm_config_update_notifier: 'false',
          ...(process.env.NODE_EXTRA_CA_CERTS
            ? { NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS }
            : {}),
        },
      },
    );
  const lockPath = join(dir, 'package-lock.json');
  try {
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'automation-build',
        version: '1.0.0',
        private: true,
        dependencies: { [name]: version },
      }),
    );
    if (lockfile === undefined) {
      await npm(['install', '--package-lock-only', '--no-audit']);
      const resolved = await readFile(lockPath, 'utf8');
      if (Buffer.byteLength(resolved) > maxLock) throw new Error('dependency_limit');
      inspectLock(JSON.parse(resolved), name, version);
      return { lockfile: resolved };
    }
    if (typeof lockfile !== 'string' || !lockfile || Buffer.byteLength(lockfile) > maxLock)
      throw new Error('dependency_source');
    const manifest = inspectLock(JSON.parse(lockfile), name, version);
    await writeFile(lockPath, lockfile);
    await npm(['ci', '--no-audit']);
    try {
      await npm(['audit', '--audit-level=high', '--omit=dev']);
    } catch {
      throw new Error('package_audit_failed');
    }
    const result = await build({
      stdin: {
        contents: 'module.exports = require(' + JSON.stringify(name) + ')',
        resolveDir: dir,
        sourcefile: 'library.js',
      },
      bundle: true,
      platform: 'browser',
      format: 'cjs',
      target: 'es2020',
      minify: true,
      write: false,
      logLevel: 'silent',
      legalComments: 'inline',
    });
    const code = result.outputFiles[0].text;
    if (Buffer.byteLength(code) > 512 * 1024) throw new Error('package_too_large');
    return {
      code,
      manifest,
      license: manifest.find((p) => p.path === 'node_modules/' + name)?.license ?? 'UNKNOWN',
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
