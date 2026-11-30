import { createD1MigrationStore, installationMigrations, runMigrations } from '@amable/db';

let schemaVersion: number | null = null;

/**
 * Applies pending installation migrations at the first requests after boot,
 * which is what makes fleet updates "deploy and forget". Only the finished
 * result is memoized per isolate: a pending run is never shared, because a
 * promise created by one request can never settle in another once the first
 * has ended (Workers I/O is bound to its request). Requests arriving while
 * migrations run each call the runner, whose D1 lock lets one apply them while
 * the others wait and re-read. A failure memoizes nothing, so the next request
 * retries.
 */
export async function ensureInstallationMigrated(db: D1Database): Promise<number> {
  if (schemaVersion !== null) return schemaVersion;
  const version = await runMigrations(
    createD1MigrationStore(db, { metaTable: 'installation_meta' }),
    installationMigrations,
  );
  schemaVersion = version;
  return version;
}
