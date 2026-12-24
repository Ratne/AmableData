import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const name = 'probe-wrapper',
  version = '1.0.0',
  child = 'probe-child';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function tarball(dir, identifier, release, contents, dependencies = {}) {
  const pkg = {
    name: identifier,
    version: release,
    main: 'index.js',
    license: identifier === name ? 'SEE LICENSE IN légende.txt' : 'MIT',
    dependencies,
  };
  const path = join(dir, identifier + '-' + release);
  await mkdir(path);
  await writeFile(join(path, 'package.json'), JSON.stringify(pkg));
  await writeFile(join(path, 'index.js'), contents);
  const [packed] = JSON.parse(
    execFileSync('npm', ['pack', '--ignore-scripts', '--offline', '--json'], {
      cwd: path,
      encoding: 'utf8',
    }),
  );
  const bytes = await readFile(join(path, packed.filename));
  const pathname = '/' + identifier + '/-/' + packed.filename;
  pkg.dist = {
    tarball: 'https://registry.npmjs.org' + pathname,
    integrity: packed.integrity,
    shasum: packed.shasum,
  };
  return { pkg, pathname, tar: bytes.toString('base64') };
}

async function insideContainer() {
  const items = JSON.parse(await readFile('/fixture/registry.json', 'utf8'));
  const requests = [];
  let latest = '1.0.0',
    allowMetadata = true;
  const server = createServer(
    {
      key: await readFile('/fixture/fixture.key'),
      cert: await readFile('/fixture/fixture.crt'),
    },
    (req, res) => {
      requests.push(req.method + ' ' + req.url);
      req.resume();
      const item = items.find((row) => row.pathname === req.url);
      if (req.method === 'GET' && item) {
        res.setHeader('content-type', 'application/octet-stream');
        res.end(Buffer.from(item.tar, 'base64'));
        return;
      }
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url === '/-/npm/v1/security/advisories/bulk') {
        res.end('{}');
        return;
      }
      const packageName = req.url.slice(1);
      const packages = items.filter(
        (row) =>
          row.pkg.name === packageName && (packageName !== child || row.pkg.version <= latest),
      );
      if (req.method !== 'GET' || !allowMetadata || !packages.length) {
        res.writeHead(404).end('{}');
        return;
      }
      res.end(
        JSON.stringify({
          name: packageName,
          'dist-tags': { latest: packageName === child ? latest : version },
          versions: Object.fromEntries(packages.map((row) => [row.pkg.version, row.pkg])),
        }),
      );
    },
  );
  await new Promise((resolve) => server.listen(443, '127.0.0.1', resolve));
  async function post(path, payload, splitUtf8 = false) {
    const raw = Buffer.from(JSON.stringify(payload));
    const boundary = raw.indexOf(Buffer.from('é')) + 1;
    async function* chunks() {
      assert.ok(boundary > 0);
      yield raw.subarray(0, boundary);
      await new Promise((resolve) => setTimeout(resolve, 30));
      yield raw.subarray(boundary);
    }
    const response = await fetch('http://127.0.0.1:8080' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: splitUtf8 ? chunks() : raw,
      ...(splitUtf8 ? { duplex: 'half' } : {}),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  }
  try {
    const initial = await post('/resolve', { name, version });
    const lock = JSON.parse(initial.lockfile);
    assert.equal(lock.packages['node_modules/' + child].version, '1.0.0');
    const first = await post('/build', { name, version, lockfile: initial.lockfile }, true);
    assert.equal(first.license, 'SEE LICENSE IN légende.txt');
    latest = '1.1.0';
    const moved = await post('/resolve', { name, version });
    assert.equal(JSON.parse(moved.lockfile).packages['node_modules/' + child].version, '1.1.0');
    allowMetadata = false;
    requests.length = 0;
    const second = await post('/build', { name, version, lockfile: initial.lockfile });
    assert.equal(second.code, first.code);
    assert.deepEqual(second.manifest, first.manifest);
    assert.equal(second.manifest.find((p) => p.path === 'node_modules/' + child).version, '1.0.0');
    assert.deepEqual(
      requests.sort(),
      [
        'GET /probe-wrapper/-/probe-wrapper-1.0.0.tgz',
        'GET /probe-child/-/probe-child-1.0.0.tgz',
        'POST /-/npm/v1/security/advisories/bulk',
      ].sort(),
    );
    console.log(
      JSON.stringify(
        {
          dependency: child,
          pinned: '1.0.0',
          registryLatest: latest,
          bytes: Buffer.byteLength(first.code),
          lockSha256: hash(initial.lockfile),
          bundleSha256: hash(first.code),
          requests,
        },
        null,
        2,
      ),
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function runImage() {
  const image = process.argv[2] ?? 'amable-automation-packages:local';
  execFileSync('docker', ['image', 'inspect', image], { stdio: 'ignore' });
  const scratch = process.env.TMPDIR ?? join(homedir(), '.cache/agent-tmp/CrmForMe');
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, 'npm-lock-proof-'));
  const fixture = join(dir, 'fixture');
  const container = 'amable-lock-test-' + randomUUID();
  let started = false;
  try {
    await mkdir(fixture, { mode: 0o755 });
    const items = await Promise.all([
      tarball(dir, name, version, "module.exports = require('probe-child');", {
        [child]: '^1.0.0',
      }),
      tarball(dir, child, '1.0.0', 'module.exports = (a,b) => a+b;'),
      tarball(dir, child, '1.1.0', 'module.exports = (a,b) => a+b+1;'),
    ]);
    await writeFile(join(fixture, 'registry.json'), JSON.stringify(items));
    await copyFile(fileURLToPath(import.meta.url), join(fixture, 'verify.mjs'));
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=fixture.test',
        '-addext',
        'subjectAltName=DNS:registry.npmjs.org',
        '-keyout',
        join(fixture, 'fixture.key'),
        '-out',
        join(fixture, 'fixture.crt'),
      ],
      { stdio: 'ignore' },
    );
    // Only the private fixture directory is mounted. The outer temp directory is owner-only.
    await chmod(join(fixture, 'fixture.key'), 0o644);
    execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '--detach',
        '--pull',
        'never',
        '--network',
        'none',
        '--name',
        container,
        '--add-host',
        'registry.npmjs.org:127.0.0.1',
        '--mount',
        'type=bind,source=' + fixture + ',target=/fixture,readonly',
        '--env',
        'NODE_EXTRA_CA_CERTS=/fixture/fixture.crt',
        image,
      ],
      { stdio: 'ignore' },
    );
    started = true;
    execFileSync('docker', ['exec', container, 'node', '/fixture/verify.mjs', '--inside'], {
      stdio: 'inherit',
    });
  } finally {
    try {
      if (started) execFileSync('docker', ['stop', '--time', '2', container], { stdio: 'ignore' });
    } finally {
      await rm(dir, { recursive: true });
    }
  }
}

if (process.argv[2] === '--inside') await insideContainer();
else await runImage();
