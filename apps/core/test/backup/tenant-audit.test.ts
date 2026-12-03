import { afterEach, expect, it, vi } from 'vitest';
import * as renewals from '../../src/checkout/renewals';
import type { SqlValue } from '../../src/crm/db/sql';
import { TenantDb } from '../../src/do/tenant-db';
import * as signatureDue from '../../src/esign/due';
import * as signatures from '../../src/esign/runner';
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
  const h = await createHarness();
  const db = createNodeSqlDb();
  const values = new Map<string, unknown>();
  let time: number | null = null;
  const state = {
    storage: {
      sql: {
        exec: (sql: string, ...args: SqlValue[]) => {
          const rows = db.all(sql, ...args);
          return { toArray: () => rows };
        },
      },
      kv: {
        get: (key: string) => values.get(key),
        put: (key: string, value: unknown) => values.set(key, value),
      },
      transactionSync: db.transaction,
      getAlarm: async () => time,
      setAlarm: async (at: number) => {
        time = at;
      },
      deleteAlarm: async () => {
        time = null;
      },
    },
    blockConcurrencyWhile: <T>(run: () => Promise<T>) => run(),
    waitUntil() {},
  };
  const tenant = () => new TenantDb(state as unknown as DurableObjectState, h.env);
  await tenant().getSchemaVersion();
  return {
    h,
    db,
    tenant,
    alarmAt: () => time,
    clearAlarm: () => {
      time = null;
    },
  };
}

function record(id: string) {
  return {
    id,
    tenantId: null,
    actorUserId: null,
    actorType: 'system' as const,
    action: 'fixture.pending_audit',
    target: 'fixture',
    details: null,
    ip: null,
    now: Date.now(),
  };
}

it('recovers live audit after restore without dumping it or applying a stale row', async () => {
  const { h, db, tenant, clearAlarm } = await fixture();
  const live = record('fixture-live');
  db.run(
    'INSERT INTO tenant_meta (key, value) VALUES (?, ?)',
    'audit.pending:fixture-live',
    JSON.stringify(live),
  );
  const stub = tenant();
  const restore = await stub.backupBeginRestore();
  if (restore === null) throw new Error('test restore not started');
  const exported = [];
  let cursor = null;
  do {
    const page = await stub.backupDump(cursor, restore);
    exported.push(...page.rows);
    cursor = page.next;
  } while (cursor !== null);
  const leaked = exported.some(({ row }) => row.key === 'audit.pending:fixture-live');
  h.shim.sqlite.exec(`CREATE TEMP TRIGGER fail_append BEFORE INSERT ON audit_log
    WHEN NEW.id = 'fixture-live' BEGIN SELECT RAISE(FAIL, 'test D1 append failure'); END`);
  clearAlarm();
  await stub.alarm();
  await stub.backupWipe(restore);
  await stub.backupRestore(
    'tenant_meta',
    [{ key: 'audit.pending:fixture-stale', value: JSON.stringify(record('fixture-stale')) }],
    restore,
  );
  await stub.backupRestored(restore);
  await stub.backupEndRestore(restore);
  expect(leaked).toBe(false);
  expect(db.all("SELECT key FROM tenant_meta WHERE key GLOB 'audit.pending:*'")).toEqual([
    { key: 'audit.pending:fixture-live' },
  ]);
  h.shim.sqlite.exec('DROP TRIGGER fail_append');
  await tenant().alarm();
  await tenant().alarm();
  expect(
    h.shim.sqlite.prepare("SELECT id FROM audit_log WHERE action = 'fixture.pending_audit'").all(),
  ).toEqual([{ id: 'fixture-live' }]);
});

it('keeps audit-only alarms from running legacy jobs before the previous deadline', async () => {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const { h, db, tenant, alarmAt, clearAlarm } = await fixture();
  const nextSignature = vi.spyOn(signatureDue, 'nextEsignDue').mockReturnValue(now + 180_000);
  const runEsign = vi.spyOn(signatures, 'runEsignDue');
  const runRenewal = vi.spyOn(renewals, 'runRenewalCharges');
  const stub = tenant();
  await stub.backupBeginRestore().then(async (restore) => {
    if (restore === null) throw new Error('test restore not started');
    await stub.backupRestored(restore);
    await stub.backupEndRestore(restore);
  });
  const result = await stub.crm(
    'esign.requests.void',
    {
      ...USER_ACTOR,
      suppressOutbound: true,
      auditedWrite: { audit: record('fixture-rejected'), status: 200 },
    },
    { id: 'missing-request', reason: '', client: { ip: null, country: null, user_agent: null } },
  );
  expect(result).toMatchObject({ ok: false });
  expect(alarmAt()).toBe(now + 180_000);
  db.run(
    `INSERT INTO esign_templates (id, name, created_at, updated_at)
    VALUES ('fixture-template', 'Fixture', ?, ?)`,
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
  // The earlier computed time can represent pending invitations during an existing backoff.
  nextSignature.mockReturnValue(now + 30_000);
  const voided = await stub.crm(
    'esign.requests.void',
    {
      ...USER_ACTOR,
      suppressOutbound: true,
      auditedWrite: { audit: record('fixture-voided'), status: 200 },
    },
    { id: 'fixture-request', reason: 'Fixture' },
  );
  expect(voided).toMatchObject({ ok: true, value: { status: 'voided' } });
  // The pending audit gets its own wake even after isolate eviction.
  expect(alarmAt()).toBeLessThan(now + 180_000);
  vi.mocked(Date.now).mockReturnValue(now + 60_000);
  clearAlarm();
  await tenant().alarm();
  expect(runEsign).not.toHaveBeenCalled();
  expect(runRenewal).not.toHaveBeenCalled();
  expect(
    h.shim.sqlite
      .prepare("SELECT id, target FROM audit_log WHERE action = 'fixture.pending_audit'")
      .all(),
  ).toEqual([{ id: 'fixture-voided', target: 'fixture-request' }]);
  expect(alarmAt()).toBe(now + 180_000);
  nextSignature.mockReturnValue(null);
  vi.mocked(Date.now).mockReturnValue(now + 180_000);
  clearAlarm();
  await tenant().alarm();
  expect(runEsign).toHaveBeenCalledTimes(1);
  expect(runRenewal).toHaveBeenCalledTimes(1);
});
