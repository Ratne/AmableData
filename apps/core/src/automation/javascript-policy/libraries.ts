import { libraryRefSchema, type AutomationLibraryInfo } from '@amable/api-types';
import { sha256Hex } from '@amable/auth';
import { first, type SqlDb } from '../../crm/db/sql';
import { CrmError } from '../../crm/errors';
import type { Env } from '../../env';
import { AutomationPolicyHold } from './errors';
import { bumpRuntimePolicy } from './policy';

type LibraryRef = Pick<AutomationLibraryInfo, 'name' | 'version'>;
interface LibraryRow extends AutomationLibraryInfo {
  job_id: string;
  updated_at: number;
}
export interface PackageBuildResult extends LibraryRef {
  jobId: string;
  digest: string | null;
  bytes: number | null;
  license: string | null;
  error: string | null;
}
const MAX_BUNDLE = 512 * 1024;
function getLibrary(db: SqlDb, ref: LibraryRef) {
  return first<LibraryRow>(
    db,
    'SELECT * FROM eng_js_libs WHERE name=? AND version=?',
    ref.name,
    ref.version,
  );
}
function info(row: LibraryRow): AutomationLibraryInfo {
  const { name, version, state, bytes, license, digest, last_error } = row;
  return { name, version, state, bytes, license, digest, last_error };
}

export async function scheduleLibrary(db: SqlDb, env: Env, tenant: string, ref: LibraryRef) {
  libraryRefSchema.parse(ref);
  const namespace = env.AUTOMATION_PACKAGES;
  if (!namespace || !env.AUTOMATION_JS)
    throw new CrmError('conflict', 'The package builder is unavailable.');
  const now = Date.now();
  const existing = getLibrary(db, ref);
  if (existing?.state === 'ready') return info(existing);
  if (existing?.state === 'revoked' && existing.digest)
    throw new CrmError('conflict', 'This version was revoked.');
  const jobId = existing?.state === 'building' ? existing.job_id : crypto.randomUUID();
  if (existing?.state !== 'building') {
    const active = first<{ n: number }>(
      db,
      "SELECT COUNT(*) AS n FROM eng_js_libs WHERE state='building'",
    )!.n;
    if (active >= 8) throw new CrmError('conflict', 'The package build queue is full.');
    db.run(
      `INSERT INTO eng_js_libs(name,version,state,job_id,updated_at) VALUES(?,?,'building',?,?)
      ON CONFLICT(name,version) DO UPDATE SET state='building',job_id=excluded.job_id,updated_at=excluded.updated_at,last_error=NULL`,
      ref.name,
      ref.version,
      jobId,
      now,
    );
    bumpRuntimePolicy(db);
  }
  // An interrupted acknowledgment is recoverable by submitting the same build again.
  await namespace.get(namespace.idFromName(tenant)).schedule(tenant, { ...ref, jobId });
  return info(getLibrary(db, ref)!);
}

export function toggleLibrary(db: SqlDb, ref: LibraryRef, enabled: boolean) {
  const row = getLibrary(db, ref);
  if (!row) throw new CrmError('not_found', 'Unknown package version.');
  if (enabled && !row.digest)
    throw new CrmError('conflict', 'Build this package successfully before enabling it.');
  const state = enabled ? 'ready' : 'revoked';
  if (row.state !== state) {
    db.run(
      'UPDATE eng_js_libs SET state=?,job_id=?,updated_at=? WHERE name=? AND version=?',
      state,
      crypto.randomUUID(),
      Date.now(),
      ref.name,
      ref.version,
    );
    bumpRuntimePolicy(db);
  }
  return info(getLibrary(db, ref)!);
}

export function completeLibraryBuild(db: SqlDb, result: PackageBuildResult): boolean {
  const row = getLibrary(db, result);
  if (row?.state !== 'building' || row.job_id !== result.jobId) return false;
  const valid =
    result.error === null &&
    result.digest !== null &&
    /^[0-9a-f]{64}$/.test(result.digest) &&
    Number.isInteger(result.bytes) &&
    result.bytes! > 0 &&
    result.bytes! <= MAX_BUNDLE;
  // The coordinator reports diagnostic codes. Never store registry output or untrusted package text as an error.
  const reason =
    result.error && /^[a-z][a-z0-9_]{0,63}$/.test(result.error)
      ? result.error
      : 'package_build_failed';
  db.run(
    'UPDATE eng_js_libs SET state=?,digest=?,bytes=?,license=?,last_error=?,updated_at=? WHERE name=? AND version=? AND job_id=?',
    valid ? 'ready' : 'failed',
    valid ? result.digest : null,
    valid ? result.bytes : null,
    valid ? (result.license?.slice(0, 200) ?? null) : null,
    valid ? null : reason,
    Date.now(),
    result.name,
    result.version,
    result.jobId,
  );
  bumpRuntimePolicy(db);
  return true;
}

export function assertLibraries(db: SqlDb, refs: readonly LibraryRef[]) {
  const rows = refs.map((ref) => getLibrary(db, ref));
  if (
    new Set(refs.map((ref) => ref.name)).size !== refs.length ||
    rows.some((row) => row?.state !== 'ready' || !row.digest || !row.bytes)
  )
    throw new AutomationPolicyHold('policy');
  return rows as (LibraryRow & { digest: string; bytes: number })[];
}

export async function loadLibraries(
  db: SqlDb,
  bucket: R2Bucket,
  tenant: string,
  refs: readonly LibraryRef[],
) {
  const rows = assertLibraries(db, refs);
  if (rows.reduce((n, row) => n + row.bytes, 0) > 2 * 1024 * 1024)
    throw new AutomationPolicyHold('policy');
  const bundles: Record<string, string> = Object.create(null);
  for (const row of rows) {
    const object = await bucket.get('automation-js/' + tenant + '/libraries/' + row.digest + '.js');
    if (!object || object.size !== row.bytes || object.size > MAX_BUNDLE)
      throw new AutomationPolicyHold('policy');
    const code = await object.text();
    if ((await sha256Hex(code)) !== row.digest) throw new AutomationPolicyHold('policy');
    bundles[row.name] = code;
  }
  assertLibraries(db, refs);
  return bundles;
}
