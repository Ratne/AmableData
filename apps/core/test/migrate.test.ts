import { createD1MigrationStore, installationMigrations, runMigrations } from '@amable/db';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createShimD1 } from './helpers/d1-shim';

type Ensure = typeof import('../src/migrate').ensureInstallationMigrated;
let ensureInstallationMigrated: Ensure;

beforeEach(async () => {
  // Fresh module state per test (the memo lives at module scope, like an isolate).
  vi.resetModules();
  ({ ensureInstallationMigrated } = await import('../src/migrate'));
});

/** D1 whose queries wait until `release()`: a request stalled (or ended) mid-migration. */
function stalledD1() {
  const { db } = createShimD1();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const wrap = (stmt: object): object =>
    new Proxy(stmt, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') return value;
        if (prop === 'bind') return (...args: unknown[]) => wrap(value.apply(target, args));
        return async (...args: unknown[]) => {
          await gate;
          return value.apply(target, args);
        };
      },
    });
  const stalled = new Proxy(db, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      if (prop === 'prepare') return (sql: string) => wrap(value.call(target, sql));
      return async (...args: unknown[]) => {
        await gate;
        return value.apply(target, args);
      };
    },
  });
  return { db: stalled as D1Database, release };
}

/** D1 that counts the statements it prepares. */
function countingD1() {
  const { db } = createShimD1();
  const counter = { prepared: 0 };
  const counted = new Proxy(db, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop === 'prepare') {
        return (sql: string) => {
          counter.prepared++;
          return (value as (sql: string) => unknown).call(target, sql);
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db: counted as D1Database, counter };
}

describe('ensureInstallationMigrated', () => {
  it.each([16, 20])('preserves installation data upgrading schema %i to 26', async (version) => {
    const { db } = createShimD1();
    const store = createD1MigrationStore(db, { metaTable: 'installation_meta' });
    expect(
      await runMigrations(
        store,
        installationMigrations.filter((m) => m.id <= version),
      ),
    ).toBe(version);
    await db
      .prepare(
        "INSERT INTO tenants (id, slug, name, created_at) VALUES ('tenant', 'acme', 'Acme', 1)",
      )
      .run();
    await db
      .prepare(
        `INSERT INTO api_keys (id, tenant_id, name, prefix, key_hash, created_at)
         VALUES ('legacy', 'tenant', 'Legacy', 'fixture-prefix', 'fixture-hash', 1)`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO audit_log (id, tenant_id, action, created_at)
         VALUES ('audit', 'tenant', 'fixture.created', 1)`,
      )
      .run();

    const addDomain = (id: string, kind: string) =>
      db
        .prepare(
          'INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at, zone_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(id, 'tenant', 'preview.example.test', kind, 'verified', 1, 'fixture-zone')
        .run();
    await addDomain('sending-domain', 'sending');
    if (version === 20) await addDomain('site-domain', 'app');
    const readDomains = async () =>
      (await db.prepare("SELECT * FROM domains WHERE tenant_id = 'tenant' ORDER BY id").all())
        .results;
    const savedDomains = await readDomains();

    expect(await ensureInstallationMigrated(db)).toBe(26);
    expect(
      await db
        .prepare("SELECT value FROM installation_meta WHERE key = 'schema_version'")
        .first('value'),
    ).toBe('26');
    expect([...(await store.appliedIds())].filter((id) => id > 16).sort((a, b) => a - b)).toEqual([
      20, 21, 22, 23, 24, 25, 26,
    ]);
    expect(await readDomains()).toEqual(
      savedDomains.map((row) => ({ ...row, www_status: 'pending', www_error: null })),
    );
    expect(
      await db.prepare("SELECT mcp_disabled_at FROM tenants WHERE id = 'tenant'").first(),
    ).toEqual({ mcp_disabled_at: null });
    expect(await db.prepare('SELECT COUNT(*) AS count FROM mcp_calls').first('count')).toBe(0);
    expect(await db.prepare('SELECT COUNT(*) AS count FROM video_jobs').first('count')).toBe(0);
    const key = await db
      .prepare(
        `SELECT id, tenant_id, name, prefix, key_hash, created_at, kind, description, expires_at, revoked_by, agent_policy FROM api_keys
         WHERE id = 'legacy'`,
      )
      .first();
    expect(key).toEqual({
      id: 'legacy',
      tenant_id: 'tenant',
      name: 'Legacy',
      prefix: 'fixture-prefix',
      key_hash: 'fixture-hash',
      created_at: 1,
      kind: 'api',
      description: null,
      expires_at: null,
      revoked_by: null,
      agent_policy: null,
    });
    const audit = await db
      .prepare(
        "SELECT id, tenant_id, action, created_at, actor_key_id FROM audit_log WHERE id = 'audit'",
      )
      .first();
    expect(audit).toEqual({
      id: 'audit',
      tenant_id: 'tenant',
      action: 'fixture.created',
      created_at: 1,
      actor_key_id: null,
    });
  });

  it('does not make a request wait on another request still migrating', async () => {
    const first = stalledD1();
    const firstRun = ensureInstallationMigrated(first.db);
    const second = ensureInstallationMigrated(createShimD1().db);
    const outcome = await Promise.race([
      second.then((version) => ({ version })),
      new Promise((resolve) => setTimeout(() => resolve('waited on the first request'), 1000)),
    ]);
    expect(outcome).toEqual({ version: expect.any(Number) });
    first.release();
    await firstRun;
  });

  it('memoizes the finished schema version', async () => {
    const { db, counter } = countingD1();
    const version = await ensureInstallationMigrated(db);
    expect(version).toBeGreaterThan(0);
    const after = counter.prepared;
    expect(await ensureInstallationMigrated(db)).toBe(version);
    expect(counter.prepared).toBe(after);
  });

  it('retries on the next request after a failure', async () => {
    const broken = {
      prepare: () => {
        throw new Error('d1 down');
      },
    } as unknown as D1Database;
    await expect(ensureInstallationMigrated(broken)).rejects.toThrow('d1 down');
    expect(await ensureInstallationMigrated(createShimD1().db)).toBeGreaterThan(0);
  });
});
