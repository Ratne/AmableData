import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { Env } from '../../src/env';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      protected ctx: unknown,
      protected env: unknown,
    ) {}
  },
  WorkerEntrypoint: class {},
}));
const { validateBundle } = vi.hoisted(() => ({
  validateBundle: vi.fn(async () => ({ output: true, requests: 0, logs: [] })),
}));
vi.mock('../../src/automation/javascript-runtime', () => ({
  runAutomationJavaScript: validateBundle,
}));
const { AutomationPackageBuilder } =
  await import('../../src/automation/javascript-policy/package-builder');

function setup() {
  const tenant = 't1',
    data = new Map<string, unknown>(),
    files = new Map<string, string>();
  const alarms: number[] = [];
  const storage = {
    get: async (key: string) => data.get(key),
    put: async (k: string, v: unknown) => {
      data.set(k, structuredClone(v));
    },
    delete: async (k: string) => data.delete(k),
    setAlarm: async (n: number) => {
      alarms.push(n);
    },
    deleteAlarm: async () => {
      alarms.length = 0;
    },
    transaction: async <T>(fn: (storage: unknown) => Promise<T>) => fn(storage),
  };
  const id = { equals: () => true };
  const source = 'module.exports = 42;';
  let childVersion = '1.0.0';
  const builds: string[] = [];
  let resolutions = 0;
  const integrity = 'sha512-' + 'A'.repeat(86) + '==';
  const entry = (name: string, version: string) => ({
    version,
    integrity,
    license: 'MIT',
    resolved: 'https://registry.npmjs.org/' + name + '/-/' + name + '-' + version + '.tgz',
  });
  const port = async (url: string, options?: { body: string }) => {
    if (url.endsWith('/health')) return Response.json({ ok: true });
    const { name, version, lockfile } = JSON.parse(options!.body);
    if (url.endsWith('/resolve')) {
      resolutions++;
      return Response.json({
        lockfile: JSON.stringify({
          name: 'automation-build',
          version: '1.0.0',
          lockfileVersion: 3,
          packages: {
            '': { name: 'automation-build', version: '1.0.0', dependencies: { [name]: version } },
            ['node_modules/' + name]: {
              ...entry(name, version),
              dependencies: { child: '^1.0.0' },
            },
            'node_modules/child': entry('child', childVersion),
          },
        }),
      });
    }
    if (typeof lockfile !== 'string')
      return Response.json({ error: 'dependency_source' }, { status: 422 });
    builds.push(lockfile);
    const packages = JSON.parse(lockfile).packages as Record<
      string,
      { version: string; integrity: string; license: string }
    >;
    const manifest = Object.entries(packages)
      .filter(([path]) => path !== '')
      .map(([path, { version, integrity, license }]) => ({ path, version, integrity, license }));
    return Response.json({ code: source, license: 'MIT', manifest });
  };
  const container = {
    running: false,
    start: vi.fn((_: unknown) => {
      container.running = true;
    }),
    destroy: vi.fn(async () => {
      container.running = false;
    }),
    interceptOutboundHttps: vi.fn(async () => {}),
    setInactivityTimeout: vi.fn(async () => {}),
    getTcpPort: () => ({ fetch: port }),
  };
  const result = vi.fn(async (_tenant: string, _message: unknown) => {});
  const env = {
    AUTOMATION_JS: {},
    AUTOMATION_PACKAGES: { idFromName: () => id },
    ENGINE: { idFromName: () => id, get: () => ({ runtimeBuildResult: result }) },
    FILES: {
      put: async (k: string, v: string) => {
        if (files.has(k)) return null;
        files.set(k, v);
        return {};
      },
      get: async (k: string) =>
        files.has(k) ? { text: async () => files.get(k), size: files.get(k)!.length } : null,
    },
  };
  const ctx = { id, storage, container, exports: { AutomationPackageRegistry: () => ({}) } };
  const newInstance = () =>
    new AutomationPackageBuilder(ctx as unknown as DurableObjectState, env as unknown as Env);
  return {
    newInstance,
    tenant,
    source,
    container,
    files,
    bucket: env.FILES,
    result,
    data,
    alarms,
    builds,
    resolved: () => resolutions,
    move: () => {
      childVersion = '1.1.0';
    },
  };
}
const job = { name: 'test-package', version: '1.0.0', jobId: 'job-1' };

it('serializes installation builds, stores artifacts and retries an interrupted result callback', async () => {
  const h = setup(),
    first = h.newInstance();
  await first.schedule(h.tenant, job);
  await first.schedule(h.tenant, job);
  await first.schedule(h.tenant, { ...job, jobId: 'other' });
  h.result.mockRejectedValueOnce(new Error('engine_unavailable'));
  await first.alarm();
  expect(h.container.start).toHaveBeenCalledWith(
    expect.objectContaining({ enableInternet: false }),
  );
  expect(h.container.interceptOutboundHttps).toHaveBeenCalledWith(
    'registry.npmjs.org',
    expect.anything(),
  );
  expect(h.container.running).toBe(false);
  expect(h.result).toHaveBeenCalledTimes(1);
  const receipt = h.result.mock.calls[0]![1] as {
    digest: string;
    bytes: number;
    error: string | null;
  };
  expect(receipt).toMatchObject({ ...job, license: 'MIT', error: null, bytes: h.source.length });
  expect(h.files.get('automation-js/t1/libraries/' + receipt.digest + '.js')).toBe(h.source);
  expect(validateBundle).toHaveBeenCalledWith(
    expect.anything(),
    h.tenant,
    expect.objectContaining({ libraries: { 'test-package': h.source } }),
  );
  await h.newInstance().alarm();
  expect(h.result).toHaveBeenCalledTimes(2);
  expect(h.result.mock.calls[1]).toEqual(h.result.mock.calls[0]);
  expect(h.container.start).toHaveBeenCalledTimes(1);
  await h.newInstance().alarm();
  expect(h.result.mock.calls.map(([, r]) => (r as { jobId: string }).jobId)).toEqual([
    'job-1',
    'job-1',
    'other',
  ]);
});

it('preserves the diagnostic for an incompatible bundle, without publishing any artifact', async () => {
  validateBundle.mockRejectedValueOnce(new Error('guest failure'));
  const h = setup(),
    obj = h.newInstance();
  await obj.schedule(h.tenant, job);
  await obj.alarm();
  expect(h.result).toHaveBeenCalledWith(h.tenant, {
    ...job,
    digest: null,
    license: null,
    bytes: null,
    error: 'package_incompatible',
  });
  expect([...h.files.keys()].filter((k) => !k.includes('/locks/'))).toEqual([]);
});

it('persists eight queued jobs in order, rejects the ninth and deduplicates replayed submissions', async () => {
  const h = setup(),
    runner = h.newInstance();
  for (let i = 0; i < 8; i++) await runner.schedule(h.tenant, { ...job, jobId: 'job-' + i });
  await runner.schedule(h.tenant, { ...job, jobId: 'job-6' });
  await expect(runner.schedule(h.tenant, { ...job, jobId: 'extra' })).rejects.toThrow(
    'package_builder_busy',
  );
  for (let i = 0; i < 8; i++) await h.newInstance().alarm();
  expect(h.result.mock.calls.map(([, r]) => (r as { jobId: string }).jobId)).toEqual(
    Array.from({ length: 8 }, (_, i) => 'job-' + i),
  );
  expect(h.data.size).toBe(0);
});

it('rebuilds the exact pinned transitive dependency across restarts and refuses tampered locks', async () => {
  const h = setup(),
    run = async (id: string) => {
      const instance = h.newInstance();
      await instance.schedule(h.tenant, { ...job, jobId: id });
      await instance.alarm();
    };
  await run('1');
  h.move();
  await run('2');
  expect(h.resolved()).toBe(1);
  expect(h.builds).toHaveLength(2);
  expect(h.builds[0]).toBe(h.builds[1]);
  const manifestKey = [...h.files.keys()].find((k) => k.endsWith('/test-package@1.0.0.json'))!;
  const manifest = JSON.parse(h.files.get(manifestKey)!);
  expect(manifest.lockfile_sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(h.files.get(manifest.lockfile_key)).toBe(h.builds[0]);
  h.files.set(manifest.lockfile_key, h.builds[0]!.replaceAll('1.0.0', '1.1.0'));
  await run('3');
  expect(h.builds).toHaveLength(2);
  expect(h.result.mock.calls.at(-1)?.[1]).toMatchObject({ error: 'package_artifact_conflict' });
});

it('uses the pinned winner when another resolver wins the conditional R2 write', async () => {
  const h = setup();
  const originalPut = h.bucket.put;
  const winner = '1.0.7';
  h.bucket.put = async (key, value) => {
    if (key.includes('/locks/pins/') && !h.files.has(key)) {
      const base = key.slice(0, key.indexOf('pins/'));
      const original = JSON.parse(h.files.get(base + value + '.json')!);
      original.packages['node_modules/child'].version = winner;
      original.packages['node_modules/child'].resolved =
        'https://registry.npmjs.org/child/-/child-' + winner + '.tgz';
      const text = JSON.stringify(original),
        digest = createHash('sha256').update(text).digest('hex');
      h.files.set(base + digest + '.json', text);
      h.files.set(key, digest);
    }
    return originalPut(key, value);
  };
  const b = h.newInstance();
  await b.schedule(h.tenant, job);
  await b.alarm();
  expect(h.result.mock.calls[0]?.[1]).toMatchObject({ error: null });
  expect(JSON.parse(h.builds[0]!).packages['node_modules/child'].version).toBe(winner);
});
