import type { EmailSendRequest, QuotaCheck } from '@amable/core';
import { describe, expect, it } from 'vitest';
import { messagesFor } from '../../src/booking/flow';
import { emailRequest } from '../../src/booking/messages';
import { createCrmContext, SYSTEM_ACTOR } from '../../src/crm/context';
import { holdOutbound } from '../../src/crm/outbound-hold';
import { parseEmailSendRequest } from '../../src/email/consumer';
import { resumeParkedSends } from '../../src/email/scheduled-send-hold';
import { suppress } from '../../src/email/suppressions';
import { setSetting, WARMUP_CAPS } from '../../src/email/settings';
import { nextMonday, seedBooking, SOURCE } from '../booking/helpers';
import { configureSender, createMailWorld, sendRequest, TENANT_ID } from './helpers';

type World = ReturnType<typeof createMailWorld>;

const TRANSACTIONAL: EmailSendRequest['source'] = {
  type: 'transactional',
  purpose: 'checkout',
  referenceId: 'checkout_fixture',
  userId: 'user_owner',
};

const BOOKING_DOC = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Hi ' },
        {
          type: 'liquidVariable',
          attrs: { path: 'contact.first_name', label: null, fallback: null, filter: null },
        },
        { type: 'text', text: ', your booking is confirmed.' },
      ],
    },
  ],
};

async function send(
  world: World,
  id: string,
  contactId: string,
  source: EmailSendRequest['source'] = TRANSACTIONAL,
  toEmail?: string,
) {
  const base = sendRequest(contactId, { id, source, ...(toEmail === undefined ? {} : { toEmail }) });
  const request = {
    ...base,
    content: { ...base.content, subject: 'Confirmed', body: BOOKING_DOC },
  };
  const [outcome] = await world.op('send.process', { batch: [{ request, queueAttempts: 1 }] });
  return outcome;
}

function row(world: World, requestId: string) {
  return world.deps.db.all<{ status: string; status_reason: string | null; source_type: string }>(
    `SELECT status, status_reason, source_type FROM mail_messages WHERE request_id = ?`,
    requestId,
  )[0];
}

function bookInvitee(world: World, email: string) {
  const { eventType } = seedBooking(world.crm);
  return world.crm.op('booking.book', {
    eventTypeId: eventType.id,
    start: nextMonday(world.clock.now, 10),
    timeZone: 'Europe/Rome',
    locale: 'en',
    invitee: { given_name: 'Ada', family_name: '', email, phone: '' },
    answers: { topic: 'Sales' },
    source: SOURCE,
    visitorId: null,
    manageTokenHash: 'fixture',
    externalBusy: {},
    channel: 'public',
  });
}

describe('transactional sends', () => {
  it('holds queued booking mail for the registered invitee and honours reminder expiry', async () => {
    const world = createMailWorld();
    await configureSender(world);
    world.deps.crm.outboundHold = async () => world.crm.op('workspace.outboundHold.status', {});
    holdOutbound(createCrmContext(world.crm.db, SYSTEM_ACTOR, world.crm.mode, { now: () => world.clock.now }));
    const outcome = bookInvitee(world, 'invitee@fixture.test');
    expect(outcome.booking.status).toBe('confirmed');
    const { email, reminders } = messagesFor({
      outcome,
      tenantId: TENANT_ID,
      manageUrl: 'https://t.acme.test/b/acme/manage/fixture',
      hostName: 'Alice',
      now: world.clock.now,
    });
    const reminder = reminders[0]!;
    world.crm.op('contacts.update', {
      id: outcome.booking.contact_id!,
      data: { emails: [{ email: 'different@fixture.test' }] },
    });
    world.clock.now = reminder.fireAt;
    const batch = [email!, reminder.request].map((request) => ({ request, queueAttempts: 1 }));
    expect(await world.op('send.process', { batch })).toMatchObject([
      { status: 'parked' },
      { status: 'parked' },
    ]);
    expect(world.provider.sent).toHaveLength(0);

    world.clock.now = Date.parse(outcome.booking.starts_at) + 1;
    world.crm.op('workspace.outboundHold.approve', { generation: 1 });
    await resumeParkedSends(world.deps);
    await world.drain();
    expect(world.provider.sent.map(({ to }) => to)).toEqual(['invitee@fixture.test']);
    expect(row(world, reminder.request.id)).toMatchObject({ status: 'skipped', status_reason: 'expired' });
  });

  it('reach contacts who unsubscribed from marketing, without unsubscribe footer or headers', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({ email: 'ada@example.com', given: 'Ada' });
    world.crm.op('contacts.update', { id: contactId, data: { marketable_status: 'unsubscribed' } });
    await world.op('suppressions.add', { email: 'ada@example.com', reason: 'unsubscribe' });

    expect(
      await send(world, 'marketing', contactId, { type: 'single', userId: 'user_owner' }),
    ).toMatchObject({ status: 'skipped' });
    expect(await send(world, 'tx', contactId)).toEqual({ id: 'tx', action: 'ack', status: 'sent' });
    expect(row(world, 'tx')).toMatchObject({ status: 'sent', source_type: 'transactional' });
    const [email] = world.provider.sent;
    expect(email?.to).toBe('ada@example.com');
    expect(email?.headers?.['List-Unsubscribe']).toBeUndefined();
    expect(email?.html).toContain('Hi Ada, your booking is confirmed.');
    expect(email?.html).not.toMatch(/\/unsub\//);
    const events = await world.op('events.pending', {});
    expect(events.find((e) => e.type === 'email.sent')?.payload).toMatchObject({
      source: TRANSACTIONAL,
    });
  });

  it('still skip hard-bounced, complaining and manually suppressed addresses', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const bounced = world.contact({ email: 'b@example.com' });
    world.crm.op('contacts.update', { id: bounced, data: { marketable_status: 'bounced' } });
    const complained = world.contact({ email: 'c@example.com' });
    world.crm.op('contacts.update', { id: complained, data: { marketable_status: 'complained' } });
    const manual = world.contact({ email: 'm@example.com' });
    await world.op('suppressions.add', { email: 'm@example.com', reason: 'manual' });
    await send(world, 'b', bounced);
    await send(world, 'c', complained);
    await send(world, 'm', manual);
    expect(row(world, 'b')?.status_reason).toBe('unmarketable: bounced');
    expect(row(world, 'c')?.status_reason).toBe('unmarketable: complained');
    expect(row(world, 'm')).toMatchObject({ status: 'skipped', status_reason: 'suppressed' });
    expect(world.provider.sent).toHaveLength(0);
  });

  it('keep the strongest suppression reason, so a marketing opt-out never lifts a block', async () => {
    const world = createMailWorld();
    // [first reason, later reason, kept]: bounce/complaint > manual > unsubscribe; equal rank keeps the first.
    const cases = [
      ['unsubscribe', 'bounce', 'bounce'],
      ['unsubscribe', 'complaint', 'complaint'],
      ['unsubscribe', 'manual', 'manual'],
      ['manual', 'bounce', 'bounce'],
      ['manual', 'complaint', 'complaint'],
      ['manual', 'unsubscribe', 'manual'],
      ['bounce', 'unsubscribe', 'bounce'],
      ['bounce', 'manual', 'bounce'],
      ['bounce', 'complaint', 'bounce'],
      ['complaint', 'bounce', 'complaint'],
      ['complaint', 'unsubscribe', 'complaint'],
    ] as const;
    for (const [i, [first, later, kept]] of cases.entries()) {
      const email = `p${String(i)}@example.com`;
      suppress(world.deps, { email, reason: first, source: 'api', contactId: null });
      suppress(world.deps, {
        email: email.toUpperCase(),
        reason: later,
        source: 'webhook',
        contactId: 'c1',
      });
      expect(
        world.deps.db.all(
          `SELECT reason, source, contact_id FROM mail_suppressions WHERE email = ?`,
          email,
        ),
      ).toEqual([{ reason: kept, source: 'api', contact_id: 'c1' }]);
    }
  });

  it('are blocked on an unverified sending domain', async () => {
    const world = createMailWorld({ verified: false });
    await configureSender(world);
    const contactId = world.contact({});
    expect(await send(world, 'tx', contactId)).toMatchObject({ action: 'ack', status: 'blocked' });
    expect(row(world, 'tx')?.status_reason).toBe('domain_not_verified');
  });

  it('skip the quota guard and the warm-up cap but respect the rate limit', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const checks: QuotaCheck[] = [];
    world.quota.current = {
      check: (input) => {
        checks.push(input);
        return Promise.resolve({ action: 'deny', reason: 'no_balance' });
      },
    };
    const contactId = world.contact({});
    expect(
      await send(world, 'single', contactId, { type: 'single', userId: 'user_owner' }),
    ).toMatchObject({ status: 'skipped' });
    expect(checks).toHaveLength(1);

    setSetting(world.deps, 'warmup_started_at', String(world.clock.now));
    const day = new Date(world.clock.now).toISOString().slice(0, 10);
    world.deps.db.run(
      `UPDATE mail_counters SET count = ? WHERE bucket = ?`,
      WARMUP_CAPS[0] ?? 0,
      `day:${day}`,
    );
    world.deps.db.run(
      `INSERT OR IGNORE INTO mail_counters (bucket, count) VALUES (?, ?)`,
      `day:${day}`,
      WARMUP_CAPS[0] ?? 0,
    );
    expect(await send(world, 'tx', contactId)).toMatchObject({ status: 'sent' });
    expect(checks).toHaveLength(1);

    await world.op('settings.update', { rate_per_minute: 1 });
    const other = world.contact({ email: 'z@example.com' });
    expect(await send(world, 'tx2', other)).toMatchObject({
      action: 'retry',
      reason: 'rate_limit',
    });
  });

  it('booking emails render contact Liquid and reach unsubscribed invitees', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const { booking } = bookInvitee(world, 'ada@example.com');
    const contactId = booking.contact_id!;
    world.crm.op('contacts.update', { id: contactId, data: { marketable_status: 'unsubscribed' } });
    const request = emailRequest({
      id: `booking:${booking.id}:confirmation:0`,
      tenantId: sendRequest(contactId).tenantId,
      contactId,
      bookingId: booking.id,
      hostUserId: 'user_owner',
      kind: 'confirmation',
      messages: {
        confirmation_subject: '',
        confirmation_body: '',
      },
      vars: {
        eventTitle: 'Intro call',
        startsAt: Date.UTC(2026, 9, 20, 8),
        endsAt: Date.UTC(2026, 9, 20, 8, 30),
        timeZone: 'Europe/Rome',
        locale: 'en',
        hostName: 'Owner',
        location: '',
        manageUrl: 'https://t.acme.test/b/acme/manage/tok',
        inviteeName: 'Ada',
      },
      now: world.clock.now,
      notAfter: null,
    });
    expect(request.source).toEqual({
      type: 'transactional',
      purpose: 'booking',
      referenceId: booking.id,
      userId: 'user_owner',
    });
    const [outcome] = await world.op('send.process', { batch: [{ request, queueAttempts: 1 }] });
    expect(outcome).toMatchObject({ status: 'sent' });
    const [email] = world.provider.sent;
    expect(email?.html).toContain('Hi Ada,');
    expect(email?.text).toContain('Hi Ada,');
    expect(email?.html).not.toContain('{{');
  });

  it('are validated by the queue consumer', () => {
    const contactId = 'con_1';
    expect(parseEmailSendRequest(sendRequest(contactId, { source: TRANSACTIONAL }))).not.toBeNull();
    expect(
      parseEmailSendRequest(sendRequest(contactId, { source: { ...TRANSACTIONAL, userId: null } })),
    ).not.toBeNull();
    const bad = {
      ...sendRequest(contactId),
      source: { type: 'transactional', purpose: 'newsletter', referenceId: 'x', userId: null },
    };
    expect(parseEmailSendRequest(bad)).toBeNull();
  });
});

describe('undelivered transactional emails', () => {
  it('are reported back to the module that sent them, sent ones are not', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const reports: unknown[] = [];
    world.deps.crm.transactionalUndelivered = (input) => {
      reports.push(input);
      return Promise.resolve();
    };
    const esign: EmailSendRequest['source'] = {
      type: 'transactional',
      purpose: 'esign',
      referenceId: 'req_1',
      userId: null,
    };
    const ok = world.contact({ email: 'ok@example.com' });
    const bounced = world.contact({ email: 'bounced@example.com' });
    world.crm.op('contacts.update', { id: bounced, data: { marketable_status: 'bounced' } });

    await send(world, 'ok', ok, esign, 'ok@example.com');
    await send(world, 'bounced', bounced, esign, 'bounced@example.com');
    expect(reports).toEqual([
      {
        purpose: 'esign',
        referenceId: 'req_1',
        email: 'bounced@example.com',
        reason: 'unmarketable: bounced',
      },
    ]);
  });
});
