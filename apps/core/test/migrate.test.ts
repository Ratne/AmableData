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
