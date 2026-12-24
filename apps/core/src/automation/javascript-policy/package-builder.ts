import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import { libraryRefSchema, libraryVersionSchema } from '@amable/api-types';
import { sha256Hex } from '@amable/auth';
import { z } from 'zod';
import { inspectLock } from '../../../../../containers/automation-packages/policy.mjs';
import type { Env } from '../../env';
import { runAutomationJavaScript } from '../javascript-runtime';
import { boundedBytes, REGISTRY_HOST, registryRequest } from './package-registry';

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const jobSchema = libraryRefSchema.extend({ jobId: idSchema });
type PackageJob = z.infer<typeof jobSchema>;
type Receipt = PackageJob & {
  digest: string | null;
  bytes: number | null;
  license: string | null;
  error: string | null;
};
interface Stored {
  tenantId: string;
  job: PackageJob;
  attempts: number;
  receipt?: Receipt;
  deliveries?: number;
}
const fileSchema = z.strictObject({
  path: z.string().min(1).max(2048),
  version: libraryVersionSchema,
  integrity: z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/),
  license: z.string().min(1).max(200),
});
const buildSchema = z.strictObject({
  code: z
    .string()
    .min(1)
    .max(512 * 1024),
  manifest: z.array(fileSchema).min(1).max(128),
  license: z.string().min(1).max(200),
});
const buildErrors = [
  'invalid_package',
  'dependency_limit',
  'dependency_source',
  'package_audit_failed',
  'package_too_large',
  'package_build_failed',
  'package_incompatible',
  'package_builder_unavailable',
  'package_artifact_conflict',
];
const storedKey = 'job';

export class AutomationPackageRegistry extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Promise<Response> {
    return registryRequest(request);
  }
}

/** Content-addressed source and pinned package manifest. Retries may encounter either file. */
async function putImmutable(
  bucket: R2Bucket,
  key: string,
  data: string,
  contentType: string,
): Promise<void> {
  const digest = await sha256Hex(data);
  const object = await bucket.put(key, data, {
    sha256: digest,
    onlyIf: { etagDoesNotMatch: '*' },
    httpMetadata: { contentType },
  });
  if (object) return;
  const previous = await bucket.get(key);
  if (
    !previous ||
    previous.size !== new TextEncoder().encode(data).length ||
    (await sha256Hex(await previous.text())) !== digest
  ) {
    throw new Error('package_artifact_conflict');
  }
}

const lockLimit = 512 * 1024;
type PackageRef = Pick<PackageJob, 'name' | 'version'>;

async function postContainer(
  container: Container,
  path: '/resolve' | '/build',
  payload: PackageRef & { lockfile?: string },
): Promise<unknown> {
  const response = await container.getTcpPort(8080).fetch('http://container' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(120000),
  });
  const result: unknown = JSON.parse(
    new TextDecoder().decode(await boundedBytes(response.body, 4 * 1024 * 1024)),
  );
  if (!response.ok) {
    const reported = z.object({ error: z.string() }).safeParse(result);
    throw new Error(
      reported.success && buildErrors.includes(reported.data.error)
        ? reported.data.error
        : 'package_build_failed',
    );
  }
  return result;
}

function readLock(text: string, ref: PackageRef) {
  if (!text || new TextEncoder().encode(text).byteLength > lockLimit)
    throw new Error('dependency_limit');
  try {
    return inspectLock(JSON.parse(text), ref.name, ref.version);
  } catch (error) {
    if (error instanceof Error && error.message === 'dependency_limit') throw error;
    throw new Error('dependency_source');
  }
}

/** Pin the first verified resolution. If two attempts race, both must build the winner's graph. */
async function pinnedLock(
  container: Container,
  bucket: R2Bucket,
  tenantId: string,
  ref: PackageRef,
) {
  const base = 'automation-js/' + tenantId + '/libraries/locks/';
  const pinKey = base + 'pins/' + encodeURIComponent(ref.name) + '@' + ref.version + '.sha256';
  let pin = await bucket.get(pinKey);
  if (!pin) {
    const response = z
      .strictObject({ lockfile: z.string().min(1).max(lockLimit) })
      .parse(await postContainer(container, '/resolve', ref));
    readLock(response.lockfile, ref);
    const digest = await sha256Hex(response.lockfile);
    await putImmutable(bucket, base + digest + '.json', response.lockfile, 'application/json');
    // Persist the content before its pointer, so even a terminated alarm can resume safely.
    await bucket.put(pinKey, digest, {
      onlyIf: { etagDoesNotMatch: '*' },
      httpMetadata: { contentType: 'text/plain' },
    });
    pin = await bucket.get(pinKey);
  }
  if (!pin || pin.size !== 64) throw new Error('package_artifact_conflict');
  const digest = await pin.text();
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('package_artifact_conflict');
  const key = base + digest + '.json';
  const file = await bucket.get(key);
  if (!file || file.size > lockLimit) throw new Error('package_artifact_conflict');
  const lockfile = await file.text();
  if ((await sha256Hex(lockfile)) !== digest) throw new Error('package_artifact_conflict');
  return { key, digest, lockfile, manifest: readLock(lockfile, ref) };
}

async function startBuilder(container: Container, registry: Fetcher): Promise<void> {
  if (container.running) await container.destroy();
  await container.interceptOutboundHttps(REGISTRY_HOST, registry);
  container.start({
    enableInternet: false,
    env: { NODE_EXTRA_CA_CERTS: '/etc/cloudflare/certs/cloudflare-containers-ca.crt' },
  });
  await container.setInactivityTimeout(180000);
  const until = Date.now() + 60000;
  while (Date.now() < until) {
    try {
      const health = await container
        .getTcpPort(8080)
        .fetch('http://container/health', { signal: AbortSignal.timeout(2000) });
      if (health.ok) return;
    } catch {
      /* The process can take a moment to listen on a cold start. */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('package_builder_unavailable');
}

/** One persistent slot per installation tenant. The alarm covers both interrupted builds and receipt delivery. */
export class AutomationPackageBuilder extends DurableObject<Env> {
  async schedule(tenantId: string, raw: PackageJob): Promise<void> {
    const job = jobSchema.parse(raw);
    if (
      !idSchema.safeParse(tenantId).success ||
      !this.env.AUTOMATION_PACKAGES?.idFromName(tenantId).equals(this.ctx.id)
    )
      throw new Error('invalid_tenant');
    await this.ctx.storage.transaction(async (tx) => {
      const current = await tx.get<Stored>(storedKey);
      if (current) {
        const queue = (await tx.get<PackageJob[]>('pending')) ?? [];
        const existing = [current.job, ...queue].find((p) => p.jobId === job.jobId);
        if (existing) {
          if (existing.name !== job.name || existing.version !== job.version)
            throw new Error('invalid_job');
          return;
        }
        // The Engine reserves up to eight packages per tenant, including the running build.
        if (queue.length >= 7) throw new Error('package_builder_busy');
        await tx.put('pending', [...queue, job]);
        return;
      }
      await tx.put(storedKey, { tenantId, job, attempts: 0 } satisfies Stored);
      await tx.setAlarm(Date.now());
    });
  }

  override async alarm(): Promise<void> {
    const stored = await this.ctx.storage.get<Stored>(storedKey);
    if (!stored) return;
    if (!stored.receipt) {
      // A replacement isolate reruns at most two attempts against immutable artifact keys.
      stored.attempts++;
      await this.ctx.storage.transaction(async (tx) => {
        await tx.put(storedKey, stored);
        await tx.setAlarm(Date.now() + 330000);
      });
      try {
        if (stored.attempts > 2) throw new Error('package_build_failed');
        stored.receipt = await this.build(stored);
      } catch (error) {
        const code =
          error instanceof Error && buildErrors.includes(error.message)
            ? error.message
            : 'package_build_failed';
        stored.receipt = { ...stored.job, digest: null, bytes: null, license: null, error: code };
      }
      // Persist the receipt before the callback. A retry never rebuilds an acknowledged artifact.
      await this.ctx.storage.put(storedKey, stored);
    }
    try {
      if (this.ctx.container?.running) await this.ctx.container.destroy();
      await this.env.ENGINE.get(this.env.ENGINE.idFromName(stored.tenantId)).runtimeBuildResult(
        stored.tenantId,
        stored.receipt,
      );
    } catch {
      stored.deliveries = (stored.deliveries ?? 0) + 1;
      await this.ctx.storage.transaction(async (tx) => {
        await tx.put(storedKey, stored);
        await tx.setAlarm(
          Date.now() + Math.min(3600000, 5000 * 2 ** Math.min(10, stored.deliveries!)),
        );
      });
      return;
    }
    await this.ctx.storage.transaction(async (tx) => {
      const queue = (await tx.get<PackageJob[]>('pending')) ?? [];
      const next = queue.shift();
      if (queue.length) await tx.put('pending', queue);
      else await tx.delete('pending');
      if (next) {
        await tx.put(storedKey, {
          tenantId: stored.tenantId,
          job: next,
          attempts: 0,
        } satisfies Stored);
        await tx.setAlarm(Date.now());
      } else {
        await tx.delete(storedKey);
        await tx.deleteAlarm();
      }
    });
  }

  private async build({ tenantId, job }: Stored): Promise<Receipt> {
    const container = this.ctx.container,
      loader = this.env.AUTOMATION_JS;
    if (!container || !loader) throw new Error('package_builder_unavailable');
    const entrypoints = this.ctx.exports as unknown as {
      AutomationPackageRegistry(options: { props: Record<string, never> }): Fetcher;
    };
    await startBuilder(container, entrypoints.AutomationPackageRegistry({ props: {} }));
    const ref = { name: job.name, version: job.version };
    const lock = await pinnedLock(container, this.env.FILES, tenantId, ref);
    const { code, manifest, license } = buildSchema.parse(
      await postContainer(container, '/build', { ...ref, lockfile: lock.lockfile }),
    );
    if (JSON.stringify(manifest) !== JSON.stringify(lock.manifest))
      throw new Error('dependency_source');
    const bytes = new TextEncoder().encode(code).byteLength;
    if (bytes > 512 * 1024) throw new Error('package_too_large');
    if (
      !manifest.some(
        (p) =>
          p.path === 'node_modules/' + job.name &&
          p.version === job.version &&
          p.license === license,
      )
    )
      throw new Error('dependency_source');
    try {
      await runAutomationJavaScript(loader, tenantId, {
        code: 'require(' + JSON.stringify(job.name) + '); return true',
        inputData: {},
        now: 0,
        libraries: { [job.name]: code },
      });
    } catch {
      throw new Error('package_incompatible');
    }
    const digest = await sha256Hex(code);
    const prefix = 'automation-js/' + tenantId + '/libraries/' + digest;
    await putImmutable(this.env.FILES, prefix + '.js', code, 'text/javascript');
    await putImmutable(
      this.env.FILES,
      prefix + '/' + encodeURIComponent(job.name) + '@' + job.version + '.json',
      JSON.stringify({
        name: job.name,
        version: job.version,
        digest,
        license,
        lockfile_key: lock.key,
        lockfile_sha256: lock.digest,
        manifest,
      }),
      'application/json',
    );
    return { ...job, digest, bytes, license, error: null };
  }
}
