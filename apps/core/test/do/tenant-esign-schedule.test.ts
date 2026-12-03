import { afterEach, expect, it, vi } from 'vitest';
import type { SqlValue } from '../../src/crm/db/sql';
import { TenantDb } from '../../src/do/tenant-db';
import { createNodeSqlDb, USER_ACTOR } from '../crm/helpers';
import { createHarness } from '../helpers/harness';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: DurableObjectState,
      readonly env: unknown,
    ) {}
  },
}));

afterEach(() => vi.restoreAllMocks());

async function fixture() {
  const { env } = await createHarness();
  const db = createNodeSqlDb();
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  let wake: number | null = now + 60_000;
  const setAlarm = vi.fn(async (at: number) => {
    wake = at;
  });
  const deleteAlarm = vi.fn(async () => {
    wake = null;
  });
  const metadata = new Map<string, unknown>();
  const state = {
    storage: {
      sql: {
        exec: (sql: string, ...args: SqlValue[]) => {
          const rows = db.all(sql, ...args);
          return { toArray: () => rows };
        },
      },
      kv: {
        get: (key: string) => metadata.get(key),
        put: (key: string, value: unknown) => metadata.set(key, value),
      },
      transactionSync: db.transaction,
      setAlarm,
      deleteAlarm,
    },
    blockConcurrencyWhile: <T>(run: () => Promise<T>) => run(),
  };
  const tenant = new TenantDb(state as unknown as DurableObjectState, env);
  await tenant.getSchemaVersion();
  db.run(
    `INSERT INTO esign_templates (id, name, created_at, updated_at, source_r2_key)
    VALUES ('fixture-template', 'Fixture', ?, ?, 'fixture.pdf')`,
    now,
    now,
  );
  db.run(
    `INSERT INTO esign_requests (id, template_id, name, signing_order, parties, fields, pages,
     settings, source_r2_key, source_sha256, created_at, updated_at)
     VALUES ('fixture-request', 'fixture-template', 'Fixture', 'parallel', '[]', '[]', '[]',
       '{}', 'synthetic.pdf', 'fixture', ?, ?)`,
    now,
    now,
  );
  db.run(
    `INSERT INTO esign_signers (id, request_id, party_id, party_name, position,
    email, token_nonce, notify_due_at, created_at, updated_at)
    VALUES ('fixture-signer', 'fixture-request', 'party', 'Fixture', 0,
    'signer@example.test', 'fixture', ?, ?, ?)`,
    now - 1,
    now - 1,
    now - 1,
  );
  return { tenant, now, setAlarm, deleteAlarm, alarmAt: () => wake };
}

it.each([
  ['esign.templates.catalog', {}],
  ['esign.templates.list', { limit: 10 }],
  ['esign.templates.get', { id: 'fixture-template' }],
  ['esign.templates.file', { id: 'fixture-template' }],
  ['esign.requests.list', { limit: 10 }],
  ['esign.requests.get', { id: 'fixture-request' }],
  ['esign.requests.detail', { id: 'fixture-request' }],
  ['esign.requests.file', { id: 'fixture-request', kind: 'original' }],
  ['esign.scheduledDeliveryStates', { deliveries: [] }],
  ['esign.finalizeContext', { requestId: 'fixture-request' }],
] as const)('leaves the existing alarm untouched for %s', async (op, input) => {
  const { tenant, now, setAlarm, deleteAlarm, alarmAt } = await fixture();
  expect(await tenant.crm(op, USER_ACTOR, input)).toMatchObject({ ok: true });
  expect(setAlarm).not.toHaveBeenCalled();
  expect(deleteAlarm).not.toHaveBeenCalled();
  expect(alarmAt()).toBe(now + 60_000);
});

it('rearms for a reminder write and leaves the alarm alone on a rejected write', async () => {
  const { tenant, now, setAlarm } = await fixture();
  expect(
    await tenant.crm('esign.requests.remind', USER_ACTOR, { id: 'missing-request' }),
  ).toMatchObject({ ok: false });
  expect(setAlarm).not.toHaveBeenCalled();
  expect(
    await tenant.crm('esign.requests.remind', USER_ACTOR, { id: 'fixture-request' }),
  ).toMatchObject({ ok: true });
  expect(setAlarm).toHaveBeenCalledExactlyOnceWith(now);
});
