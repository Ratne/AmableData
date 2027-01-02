import { afterEach, expect, it, vi } from 'vitest';
import { OAUTH_SCOPES } from '@amable/core';
import { getAuthServices } from '../../src/auth/services';
import type { BackupRow } from '../../src/backup/format';
import {
  BOOKING_EFFECT_PREFIX,
  bookingTokenContext,
  nextBookingEffectDue,
} from '../../src/booking/effects';
import { newManageToken } from '../../src/booking/flow';
import { SYSTEM_ACTOR } from '../../src/crm/context';
import type { CrmResult } from '../../src/crm/ops';
import { fakeCalendars, fakeEmailQueue, nextMonday, ROME, SOURCE } from '../booking/helpers';
import * as renewals from '../../src/checkout/renewals';
import type { SqlValue } from '../../src/crm/db/sql';
import { TenantDb } from '../../src/do/tenant-db';
import { processSends } from '../../src/email/pipeline';
import * as signatureDue from '../../src/esign/due';
import * as signatures from '../../src/esign/runner';
import { createNodeSqlDb, USER_ACTOR } from '../crm/helpers';
import { configureSender, createMailWorld } from '../email/helpers';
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

it.each(['unstarted', 'calendar-retry', 'mail-pending'])(
  'preserves pending Booking across restore: %s',
  async (stage) => {
    const partlyApplied = stage === 'calendar-retry';
    const queued = stage !== 'unstarted';
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const { h, db, tenant } = await fixture();
    const stub = tenant();
    const providerCalls: string[] = [];
    let googleHasEvent = false;
    const calendars = fakeCalendars({
      now,
      canWriteEvent: async (id, change) => {
        const result = await stub.crm('booking.calendarWriteAllowed', USER_ACTOR, {
          id,
          version: change.version,
          removing: change.event === null,
        });
        return result.ok && result.value === true;
      },
      oauth: {
        available: true,
        startConnect: () => Promise.reject(new Error('unused')),
        finishConnect: () => Promise.reject(new Error('unused')),
        getAccessToken: async () => ({
          accessToken: 'restore-provider-fixture',
          expiresAt: now + 60_000,
          scopes: [OAUTH_SCOPES.calendar],
          stub: false,
        }),
        revoke: async () => {},
      },
      fetch: async (_url, init) => {
        providerCalls.push(init?.method ?? 'GET');
        if (init?.method === 'PUT') {
          return googleHasEvent ? Response.json({}) : new Response(null, { status: 404 });
        }
        googleHasEvent = true;
        return partlyApplied ? new Response(null, { status: 503 }) : Response.json({});
      },
    });
    const mail = fakeEmailQueue();
    h.env.BOOKING_CALENDAR = calendars.namespace;
    h.env.EMAIL_SEND = mail.queue;
    const tenantId = 'booking-restore-fixture';
    const calendar = (await stub.crm('booking.createCalendar', USER_ACTOR, {
      name: 'Restore host fixture',
      host_user_id: 'fixture-host',
      time_zone: ROME,
    })) as CrmResult<{ id: string }>;
    if (!calendar.ok) throw new Error('test calendar was not created');
    expect(
      await stub.crm('booking.setCalendarGoogle', USER_ACTOR, {
        id: calendar.value.id,
        accountId: 'fixture-calendar-account',
        email: 'fixture-host@example.test',
      }),
    ).toMatchObject({ ok: true });
    const event = (await stub.crm('booking.createEventType', USER_ACTOR, {
      slug: 'restore-fixture',
      title: 'Restore fixture',
      duration_minutes: 30,
      host_calendar_ids: [calendar.value.id],
      notifications: [{ when: 'before', offset_minutes: 60 }],
    })) as CrmResult<{ id: string }>;
    if (!event.ok) throw new Error('test event type was not created');
    const { token, hash } = await newManageToken();
    const encryptedToken = await (
      await getAuthServices(h.env)
    ).secretBox.encrypt(token, bookingTokenContext(tenantId));
    const result = (await stub.crm(
      'booking.book',
      {
        ...USER_ACTOR,
        auditedWrite: {
          audit: record('booking-restore-audit'),
          status: 201,
          bookingEffect: { tenantId, tenantSlug: 'fixture', encryptedToken, notify: true },
        },
      },
      {
        eventTypeId: event.value.id,
        start: nextMonday(now, 10),
        timeZone: ROME,
        locale: 'en',
        invitee: {
          given_name: 'Guest',
          family_name: '',
          email: 'booking-restore@example.test',
          phone: '',
        },
        answers: {},
        source: SOURCE,
        visitorId: null,
        manageTokenHash: hash,
        externalBusy: {},
        channel: 'staff',
      },
    )) as CrmResult<{ booking: { id: string; contact_id: string } }>;
    if (!result.ok) throw new Error('test booking was not created');
    const { id, contact_id: contactId } = result.value.booking;
    const pending = () =>
      db.all<{ value: string }>(
        'SELECT value FROM tenant_meta WHERE key = ?',
        BOOKING_EFFECT_PREFIX + id,
      )[0];
    const receipt = () =>
      stub.crm('booking.emailRecipient', USER_ACTOR, {
        bookingId: id,
        contactId,
        deliveryId: `booking:${id}:confirmation:0`,
      });
    expect(await receipt()).toMatchObject({ ok: true, value: 'booking-restore@example.test' });
    if (queued) {
      await stub.flushBookingEffect(id);
      const calendarCore = calendars.cores.get(`${tenantId}:${calendar.value.id}`);
      expect(calendarCore?.eventState(id)).toMatchObject({
        pending: partlyApplied,
        lastError: partlyApplied ? 'Google answered 503' : null,
      });
      expect(providerCalls).toEqual(['PUT', 'POST']);
      expect(mail.messages).toHaveLength(1);
      expect(pending()).toBeDefined();
      if (!partlyApplied) expect(nextBookingEffectDue(db)).toBeNull();
      vi.mocked(Date.now).mockReturnValue(now + 60_001);
      await stub.flushBookingEffect(id);
      expect(providerCalls).toEqual(['PUT', 'POST']);
      expect(mail.messages).toHaveLength(1);
    }
    const restore = await stub.backupBeginRestore();
    if (restore === null) throw new Error('test restore not started');
    const exported = new Map<string, BackupRow[]>();
    let cursor = null;
    do {
      const page = await stub.backupDump(cursor, restore);
      for (const { table, row } of page.rows) {
        const rows = exported.get(table) ?? [];
        rows.push(row);
        exported.set(table, rows);
      }
      cursor = page.next;
    } while (cursor !== null);
    const dump = JSON.stringify([...exported]);
    expect(dump.includes(encryptedToken) || dump.includes(token)).toBe(false);
    await stub.backupWipe(restore);
    for (const [table, rows] of exported) await stub.backupRestore(table, rows, restore);
    await stub.backupRestore(
      'tenant_meta',
      [{ key: BOOKING_EFFECT_PREFIX + 'fixture-stale', value: JSON.stringify({ encryptedToken }) }],
      restore,
    );
    await stub.backupRestored(restore);
    await stub.backupEndRestore(restore);
    expect(
      db.all('SELECT key FROM tenant_meta WHERE key GLOB ?', BOOKING_EFFECT_PREFIX + '*'),
    ).toEqual([{ key: BOOKING_EFFECT_PREFIX + id }]);
    expect(await receipt()).toMatchObject({ ok: true, value: null });
    const mailWorld = createMailWorld({ tenantId });
    await configureSender(mailWorld);
    const callCrm = async <T>(op: string, input: unknown): Promise<T> => {
      const reply = (await stub.crm(op, SYSTEM_ACTOR, input)) as CrmResult<T>;
      if (!reply.ok) throw new Error(reply.error.code);
      return reply.value;
    };
    mailWorld.deps.crm.outboundHold = () => callCrm('workspace.outboundHold.status', {});
    mailWorld.deps.crm.contactsForSend = (ids) => callCrm('mail.contactsForSend', { ids });
    mailWorld.deps.crm.bookingEmailRecipient = (bookingId, contactId, deliveryId) =>
      callCrm('booking.emailRecipient', { bookingId, contactId, deliveryId });
    mailWorld.deps.crm.bookingEmailFinished = (bookingId, deliveryId) =>
      callCrm('booking.emailFinished', { bookingId, deliveryId });
    const waiting = mail.messages.map((request) => ({ request, queueAttempts: 1 }));
    if (queued) {
      expect(await processSends(mailWorld.deps, waiting)).toMatchObject([{ status: 'parked' }]);
    }
    calendars.clock.now += 60_001;
    const calendarCore = calendars.cores.get(`${tenantId}:${calendar.value.id}`);
    await calendarCore?.fireDue();
    await tenant().flushBookingEffect(id);
    expect(nextBookingEffectDue(db)).toBeNull();
    expect(mailWorld.provider.sent).toEqual([]);
    expect(mail.messages).toHaveLength(queued ? 1 : 0);
    expect(calendars.cores.size).toBe(queued ? 1 : 0);
    expect(providerCalls).toEqual(queued ? ['PUT', 'POST'] : []);

    const state = (await stub.crm('workspace.outboundHold.status', USER_ACTOR, {})) as CrmResult<{
      generation: number;
    }>;
    if (!state.ok) throw new Error('test restore hold status unavailable');
    expect(
      await stub.crm('workspace.outboundHold.approve', USER_ACTOR, {
        generation: state.value.generation,
      }),
    ).toMatchObject({ ok: true });
    if (queued) {
      expect(await processSends(mailWorld.deps, waiting)).toMatchObject([{ status: 'skipped' }]);
      expect(pending()).toBeDefined();
    }
    vi.mocked(Date.now).mockReturnValue(now + 120_002);
    await tenant().alarm();
    await tenant().alarm();
    expect(pending()).toBeUndefined();
    expect(mailWorld.provider.sent).toEqual([]);
    expect(mail.messages).toHaveLength(queued ? 1 : 0);
    expect(providerCalls).toEqual(queued ? ['PUT', 'POST', 'PUT'] : ['PUT', 'POST']);
    expect(calendars.cores.get(`${tenantId}:${calendar.value.id}`)?.eventState(id)).toMatchObject({
      pending: false,
    });
    const reminders = calendars.cores.get(`${tenantId}:${calendar.value.id}`)?.pendingReminders();
    expect(reminders).toMatchObject([{ bookingId: id, id: expect.stringMatching(/:r\d+$/) }]);
  },
);

it('keeps the portal secrets out of backups and signs every student out on restore', async () => {
  const { db, tenant } = await fixture();
  const stub = tenant();
  const created = (await stub.crm('contacts.create', USER_ACTOR, {
    given_name: 'Ada',
    emails: [{ email: 'ada@example.test' }],
  })) as CrmResult<{ id: string }>;
  if (!created.ok) throw new Error('test contact not created');
  const contactId = created.value.id;
  const now = Date.now();
  db.run(
    `INSERT INTO portal_accounts (contact_id, email_normalized, locale, bound_at, updated_at) VALUES (?, ?, NULL, ?, ?)`,
    contactId,
    'ada@example.test',
    now,
    now,
  );
  db.run(
    `INSERT INTO portal_credentials (contact_id, password_hash, updated_at) VALUES (?, ?, ?)`,
    contactId,
    '$argon2id$fixture-hash',
    now,
  );
  db.run(
    `INSERT INTO portal_tokens (token_hash, contact_id, email_normalized, purpose, expires_at, created_at)
     VALUES ('token-hash', ?, 'ada@example.test', 'link', ?, ?)`,
    contactId,
    now + 900_000,
    now,
  );
  const session = {
    id: 'session-1',
    token_hash: 'session-hash',
    contact_id: contactId,
    origin: 'link',
    ip: null,
    user_agent: null,
    country: null,
    created_at: now,
    last_seen_at: now,
    expires_at: now + 86_400_000,
    revoked_at: null,
  };
  db.run(
    `INSERT INTO portal_sessions (id, token_hash, contact_id, origin, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, 'link', ?, ?, ?)`,
    session.id,
    session.token_hash,
    contactId,
    now,
    now,
    session.expires_at,
  );
  const secrets = ['portal_credentials', 'portal_tokens', 'portal_sessions'];
  const count = (table: string) =>
    db.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0]?.n;

  // A file made before this rule (rows of these tables in it) still validates.
  expect((await stub.backupInfo()).tables).toEqual(expect.arrayContaining(secrets));
  const restore = await stub.backupBeginRestore();
  if (restore === null) throw new Error('test restore not started');
  const exported = new Map<string, BackupRow[]>();
  let cursor = null;
  do {
    const page = await stub.backupDump(cursor, restore);
    for (const { table, row } of page.rows)
      exported.set(table, [...(exported.get(table) ?? []), row]);
    cursor = page.next;
  } while (cursor !== null);
  expect(secrets.filter((table) => exported.has(table))).toEqual([]);
  expect(JSON.stringify([...exported])).not.toContain('fixture-hash');
  expect(exported.get('portal_accounts')).toHaveLength(1);

  await stub.backupWipe(restore);
  for (const [table, rows] of exported) await stub.backupRestore(table, rows, restore);
  // An older file with a session in it: the row is skipped, nothing comes back.
  expect(await stub.backupRestore('portal_sessions', [session], restore)).toBe(0);
  await stub.backupRestored(restore);
  await stub.backupEndRestore(restore);

  expect(db.all('SELECT id FROM crm_contacts')).toEqual([{ id: contactId }]);
  expect(db.all('SELECT contact_id FROM portal_accounts')).toEqual([{ contact_id: contactId }]);
  expect(secrets.map(count)).toEqual([0, 0, 0]);
});

it('lists the lesson videos a restore leaves queued or processing, only inside that restore', async () => {
  const { db, tenant } = await fixture();
  const stub = tenant();
  const op = async <T>(name: string, input: unknown): Promise<T> => {
    const result = (await stub.crm(name, USER_ACTOR, input)) as CrmResult<T>;
    if (!result.ok) throw new Error(`${name}: ${result.error.message}`);
    return result.value;
  };
  const course = await op<{ id: string }>('courses.create', { title: 'Course' });
  const module = await op<{ id: string }>('courses.modules.create', {
    course_id: course.id,
    title: 'M',
  });
  const lesson = await op<{ id: string }>('courses.lessons.create', {
    module_id: module.id,
    title: 'L',
  });
  for (const [id, status] of [
    ['it', 'queued'],
    ['en', 'processing'],
    ['es', 'ready'],
  ]) {
    db.run(
      `INSERT INTO course_videos (id, lesson_id, locale, status, source_key, source_filename, source_size,
         source_container, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'src', 'a.mp4', 10, 'mp4', 1, 1)`,
      id!,
      lesson.id,
      id!,
      status!,
    );
  }
  await expect(stub.backupPendingVideos(1)).rejects.toThrow();
  const restore = await stub.backupBeginRestore();
  if (restore === null) throw new Error('test restore not started');
  expect(await stub.backupPendingVideos(restore)).toEqual([
    { id: 'en', kind: 'course' },
    { id: 'it', kind: 'course' },
  ]);
  await stub.backupEndRestore(restore);
});

it('preserves Fatture in Cloud ledger rows through an authorized tenant restore', async () => {
  const { db, tenant } = await fixture();
  const stub = tenant();
  const call = async <T>(op: string, input: unknown): Promise<T> => {
    const result = (await stub.crm(op, USER_ACTOR, input)) as CrmResult<T>;
    if (!result.ok) throw new Error(`${op}: ${result.error.message}`);
    return result.value;
  };
  const contact = await call<{ id: string }>('contacts.create', { given_name: 'Fiscal' });
  const product = await call<{ id: string; plans: Array<{ id: string }> }>('products.create', {
    name: 'FIC restore fixture',
    price_minor: 1_000,
    currency: 'EUR',
    plans: [{ name: 'Monthly', interval: 'month', price_minor: 1_000 }],
  });
  const planId = product.plans[0]?.id;
  if (planId === undefined) throw new Error('test plan not created');
  const order = await call<{ id: string; total_minor: number; currency: string }>('orders.create', {
    contact_id: contact.id,
    items: [{ product_id: product.id }],
  });
  const payment = await call<{ id: string; amount_minor: number; currency: string }>(
    'payments.record',
    {
      orderId: order.id,
      data: { amount_minor: order.total_minor, method: 'bank_transfer' },
    },
  );
  const refund = await call<{ id: string }>('refunds.record', {
    orderId: order.id,
    data: { amount_minor: 100, payment_id: payment.id },
  });
  const subscription = await call<{ id: string }>('subscriptions.create', {
    contact_id: contact.id,
    plan_id: planId,
  });
  const revision = crypto.randomUUID();
  const now = Date.now();
  db.run(
    `INSERT INTO crm_fic_config_revisions (revision, company_id, config_json, created_at)
     VALUES (?, 12345, '{}', 1)`,
    revision,
  );
  db.run(
    `INSERT INTO crm_fic_order_profiles (order_id, config_revision, tax_country, customer_type, created_at)
     VALUES (?, ?, 'IT', 'private', ?)`,
    order.id,
    revision,
    now,
  );
  db.run(
    `INSERT INTO crm_fic_order_private_data (order_id, ad_key, protected_data, created_at)
     VALUES (?, 'order-fixture', '{}', ?)`,
    order.id,
    now,
  );
  db.run(
    `INSERT INTO crm_fic_subscription_profiles (subscription_id, config_revision, tax_country, customer_type, created_at)
     VALUES (?, ?, 'IT', 'private', ?)`,
    subscription.id,
    revision,
    now,
  );
  db.run(
    `INSERT INTO crm_fic_subscription_private_data (subscription_id, ad_key, protected_data, created_at)
     VALUES (?, 'subscription-fixture', '{}', ?)`,
    subscription.id,
    now,
  );
  db.run(
    `INSERT INTO crm_fic_refund_allocations (refund_id, payment_id, order_id, amount_minor, currency, created_at)
     VALUES (?, ?, ?, 100, ?, ?)`,
    refund.id,
    payment.id,
    order.id,
    payment.currency,
    now,
  );
  const documentId = crypto.randomUUID();
  db.run(
    `INSERT INTO crm_fic_documents
       (id, kind, order_id, payment_id, config_revision, payment_amount_minor, amount_minor, currency,
        status, created_at, updated_at)
     VALUES (?, 'invoice', ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    documentId,
    order.id,
    payment.id,
    revision,
    payment.amount_minor,
    payment.amount_minor,
    payment.currency,
    now,
    now,
  );
  db.run(
    `INSERT INTO crm_fic_refund_reconciliation_events
       (id, document_id, refund_id, stripe_refund_id, payment_id, currency, provider_reason, created_at)
     VALUES (?, ?, ?, 're_restore_fixture', ?, ?, 'test failure', ?)`,
    crypto.randomUUID(),
    documentId,
    refund.id,
    payment.id,
    payment.currency,
    now,
  );

  const exported: Array<{ table: string; row: BackupRow }> = [];
  let cursor: { table: string; after: number } | null = null;
  do {
    const page = await stub.backupDump(cursor);
    exported.push(...page.rows);
    cursor = page.next;
  } while (cursor !== null);
  expect(exported).toContainEqual({
    table: 'crm_fic_config_revisions',
    row: expect.objectContaining({ revision }),
  });
  expect(
    new Set(
      exported.filter((entry) => entry.table.startsWith('crm_fic_')).map((entry) => entry.table),
    ),
  ).toEqual(
    new Set([
      'crm_fic_config_revisions',
      'crm_fic_order_profiles',
      'crm_fic_order_private_data',
      'crm_fic_subscription_profiles',
      'crm_fic_subscription_private_data',
      'crm_fic_refund_allocations',
      'crm_fic_documents',
      'crm_fic_refund_reconciliation_events',
    ]),
  );
  expect(() => db.run('DELETE FROM crm_fic_config_revisions WHERE revision = ?', revision)).toThrow(
    /immutable/,
  );

  const restore = await stub.backupBeginRestore();
  if (restore === null) throw new Error('test restore not started');
  await stub.backupWipe(restore);
  const rows = new Map<string, BackupRow[]>();
  for (const entry of exported) {
    const tableRows = rows.get(entry.table) ?? [];
    tableRows.push(entry.row);
    rows.set(entry.table, tableRows);
  }
  for (const [table, tableRows] of rows) await stub.backupRestore(table, tableRows, restore);
  await stub.backupRestored(restore);
  expect(await stub.backupEndRestore(restore)).toBe(true);
  expect(
    db.all<{ revision: string }>(
      'SELECT revision FROM crm_fic_config_revisions WHERE revision = ?',
      revision,
    ),
  ).toEqual([{ revision }]);
  for (const table of [
    'crm_fic_order_profiles',
    'crm_fic_order_private_data',
    'crm_fic_subscription_profiles',
    'crm_fic_subscription_private_data',
    'crm_fic_refund_allocations',
    'crm_fic_documents',
    'crm_fic_refund_reconciliation_events',
  ]) {
    expect(db.all<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`)[0]?.count).toBe(1);
  }
  expect(() => db.run('DELETE FROM crm_fic_config_revisions WHERE revision = ?', revision)).toThrow(
    /immutable/,
  );
});
