import { expect, vi } from 'vitest';
import type { SqlDb } from '../../src/crm/db/sql';
import { drainWriteAudits } from '../../src/crm/write-receipt';
import type { Harness } from '../helpers/harness';

/** Hold the first real audit append open while a duplicate reaches the endpoint. */
export function holdAndFailAudit(h: Harness, action: string) {
  let enter!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const finish = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prepare = h.shim.prepare.bind(h.shim);
  const spy = vi.spyOn(h.shim, 'prepare').mockImplementation((sql) => {
    const statement = prepare(sql);
    if (sql.includes('INSERT INTO audit_log')) {
      const bind = statement.bind.bind(statement);
      statement.bind = (...values) => {
        const bound = bind(...values);
        if (values[6] === action) {
          bound.run = async () => {
            enter();
            await finish;
            throw new Error('D1 audit append failed in test');
          };
        }
        return bound;
      };
    }
    return statement;
  });
  return {
    started,
    release() {
      spy.mockRestore();
      release();
    },
  };
}

/** Exercise alarm recovery when D1 committed but the tenant has yet to acknowledge it. */
export async function expectAuditRecovery(db: SqlDb, h: Harness, action: string, target: string) {
  const logged = () =>
    h.shim.sqlite
      .prepare('SELECT id, action, target, actor_type FROM audit_log WHERE action = ?')
      .all(action);
  const pending = () =>
    db.all<{ value: string }>("SELECT value FROM tenant_meta WHERE key GLOB 'audit.pending:*'");
  expect(logged()).toEqual([]);
  expect(pending()).toEqual([{ value: expect.any(String) }]);
  const { id } = JSON.parse(pending()[0]!.value);
  const beforeAck: SqlDb = {
    ...db,
    run(sql, ...params) {
      if (sql.startsWith('DELETE FROM tenant_meta'))
        throw new Error('test interruption before acknowledgement');
      db.run(sql, ...params);
    },
  };
  await expect(drainWriteAudits(beforeAck, h.env.DB)).rejects.toThrow('before acknowledgement');
  expect(pending()).toHaveLength(1);
  // A second drain may race the first after the D1 write. Both append the same event ID.
  await Promise.all([drainWriteAudits(db, h.env.DB), drainWriteAudits(db, h.env.DB)]);
  expect(logged()).toEqual([{ id, action, target, actor_type: 'api_key' }]);
  expect(pending()).toEqual([]);
}
