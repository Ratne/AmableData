import { hmacSha256Hex } from '@amable/auth';
import { TRANSACTIONAL_EMAIL_PURPOSES } from '@amable/core';
import { describe, expect, it } from 'vitest';
import { portalEmail } from '../../src/courses/portal/messages';
import { capsuleSignature } from '../../src/email/public';
import { parseEmailSendRequest } from '../../src/email/consumer';
import { suppress } from '../../src/email/suppressions';
import { configureSender, createMailWorld, TENANT_ID } from '../email/helpers';
import { newToken } from './portal-helpers';

/**
 * Student portal emails (spec §5.4): purpose `portal`, sent only to the
 * account address, without link rewriting, open pixel or stored links, so
 * the login token is stored nowhere once the email has left.
 */

function linkEmail(
  contactId: string,
  token: string,
  now: number,
  overrides: Partial<Parameters<typeof portalEmail>[0]> = {},
) {
  return portalEmail({
    kind: 'link',
    id: `portal-link-${token.slice(0, 8)}`,
    tenantId: TENANT_ID,
    contactId,
    email: 'ada@example.com',
    locale: 'it',
    portalName: 'Accademia {{ x }}',
    firstName: 'Ada',
    url: `https://learn.acme.test/accesso#token=${token}`,
    minutes: 15,
    now,
    notAfter: now + 15 * 60_000,
    ...overrides,
  });
}

/** One provider webhook event (PostShiba, SendGrid format) about a message we sent, signed like the route. */
async function providerEvent(
  world: ReturnType<typeof createMailWorld>,
  requestId: string,
  event: Record<string, unknown>,
) {
  const [message] = world.deps.db.all<{ id: string; provider_message_id: string }>(
    `SELECT id, provider_message_id FROM mail_messages WHERE request_id = ?`,
    requestId,
  );
  if (message === undefined) throw new Error('no message');
  const rawBody = JSON.stringify([
    {
      email: 'x@example.com',
      timestamp: 1_790_000_000,
      sg_event_id: `capsule-${requestId}`,
      sg_message_id: message.provider_message_id,
      unique_args: { account: TENANT_ID, amb_message_id: message.id },
      ...event,
    },
  ]);
  const timestamp = String(Math.floor(world.clock.now / 1000));
  const hex = await hmacSha256Hex('whsec_portal', `${timestamp}.${rawBody}`);
  return world.op('webhooks.provider', {
    rawBody,
    signature: capsuleSignature(timestamp, `sha256=${hex}`),
    secrets: ['whsec_portal'],
  });
}

describe('portal emails', () => {
  it('builds a transactional request with the portal purpose, the account address and the link expiry', () => {
    const token = newToken();
    const request = linkEmail('contact_1', token, Date.UTC(2026, 9, 15, 12));
    expect(TRANSACTIONAL_EMAIL_PURPOSES).toContain('portal');
    expect(parseEmailSendRequest(request)).not.toBeNull();
    expect(request).toMatchObject({
      toEmail: 'ada@example.com',
      source: { type: 'transactional', purpose: 'portal', referenceId: 'contact_1', userId: null },
      notAfter: '2026-10-15T12:15:00.000Z',
      content: { subject: 'Il tuo link per accedere a Accademia  x', lang: 'it' },
    });
    const body = JSON.stringify(request.content.body);
    expect(body).toContain('Ciao Ada');
    expect(body).toContain(`https://learn.acme.test/accesso#token=${token}`);
    expect(body).toContain('scade tra 15 minuti');
    // Names cannot inject Liquid.
    expect(body).not.toContain('{{');
    for (const locale of ['en', 'es'] as const) {
      const other = JSON.stringify(
        linkEmail('contact_1', token, 0, { locale, firstName: null }).content,
      );
      expect(other).toContain(token);
      expect(other).not.toContain('portal.');
    }
    const notice = portalEmail({
      kind: 'password_changed',
      id: 'portal-password-1',
      tenantId: TENANT_ID,
      contactId: 'contact_1',
      email: 'ada@example.com',
      locale: 'es',
      portalName: 'Academia',
      firstName: null,
      now: 0,
      notAfter: null,
    });
    expect(notice).toMatchObject({
      notAfter: null,
      content: { subject: 'Se actualizó tu contraseña de Academia' },
    });
    expect(JSON.stringify(notice.content.body)).toContain('Hola,');
  });

  it('sends the link untouched to the account address and keeps no trace of the token', async () => {
    const world = createMailWorld();
    await configureSender(world);
    // The contact's primary address changed after the binding: the email still goes to the account one.
    const contactId = world.contact({ email: 'primary@example.com', given: 'Ada' });
    world.crm.op('contacts.update', {
      id: contactId,
      data: { emails: [{ email: 'primary@example.com' }, { email: 'ada@example.com' }] },
    });
    const token = newToken();
    const request = linkEmail(contactId, token, world.clock.now);
    const [outcome] = await world.op('send.process', { batch: [{ request, queueAttempts: 1 }] });
    expect(outcome).toEqual({ id: request.id, action: 'ack', status: 'sent' });
    const [sent] = world.provider.sent;
    expect(sent?.to).toBe('ada@example.com');
    // The link reaches the student as written, with no tracking redirect and no open pixel.
    expect(sent?.html).toContain(`href="https://learn.acme.test/accesso#token=${token}"`);
    expect(sent?.html).not.toMatch(/\/r\/|\/o\//);
    expect(sent?.headers?.['List-Unsubscribe']).toBeUndefined();
    const stored = JSON.stringify([
      world.deps.db.all(`SELECT * FROM mail_messages`),
      world.deps.db.all(`SELECT * FROM mail_message_links`),
      world.deps.db.all(`SELECT * FROM mail_clicks`),
      world.deps.db.all(`SELECT * FROM mail_outbox`),
      await world.op('events.pending', {}),
    ]);
    expect(world.deps.db.all(`SELECT * FROM mail_message_links`)).toEqual([]);
    expect(stored).not.toContain(token);
    expect(stored).toContain('"purpose":"portal"');
  });

  it('never falls back to another address of the contact', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({ email: 'primary@example.com', given: 'Ada' });
    const request = linkEmail(contactId, newToken(), world.clock.now, {
      email: 'gone@example.com',
    });
    await world.op('send.process', { batch: [{ request, queueAttempts: 1 }] });
    expect(world.provider.sent.map((m) => m.to)).toEqual(['gone@example.com']);
  });

  it('ignores the contact status and marketing opt-outs: only the exact address counts (D5)', async () => {
    const world = createMailWorld();
    await configureSender(world);
    // A hard bounce on another address of the contact marked the whole contact `bounced`.
    const contactId = world.contact({ email: 'old@example.com', given: 'Ada' });
    world.crm.op('contacts.update', {
      id: contactId,
      data: {
        emails: [{ email: 'old@example.com' }, { email: 'ada@example.com' }],
        marketable_status: 'bounced',
      },
    });
    suppress(world.deps, {
      email: 'old@example.com',
      reason: 'bounce',
      source: 'webhook',
      contactId,
    });
    const first = linkEmail(contactId, newToken(), world.clock.now);
    expect(
      (await world.op('send.process', { batch: [{ request: first, queueAttempts: 1 }] }))[0],
    ).toEqual({ id: first.id, action: 'ack', status: 'sent' });
    // A marketing unsubscribe of the account address itself does not stop it either.
    world.crm.op('contacts.update', { id: contactId, data: { marketable_status: 'unsubscribed' } });
    await world.op('suppressions.add', { email: 'ada@example.com', reason: 'unsubscribe' });
    const second = linkEmail(contactId, newToken(), world.clock.now, { id: 'portal-link-second' });
    expect(
      (await world.op('send.process', { batch: [{ request: second, queueAttempts: 1 }] }))[0],
    ).toEqual({ id: second.id, action: 'ack', status: 'sent' });
    expect(world.provider.sent.map((m) => m.to)).toEqual(['ada@example.com', 'ada@example.com']);
    // Other transactional emails keep the contact-wide rule.
    const receipt = {
      ...linkEmail(contactId, newToken(), world.clock.now, { id: 'checkout-mail' }),
      source: {
        type: 'transactional' as const,
        purpose: 'checkout' as const,
        referenceId: 'ord_1',
        userId: null,
      },
    };
    world.crm.op('contacts.update', { id: contactId, data: { marketable_status: 'bounced' } });
    expect(
      (await world.op('send.process', { batch: [{ request: receipt, queueAttempts: 1 }] }))[0],
    ).toMatchObject({ status: 'skipped' });
    expect(
      world.deps.db.all(
        `SELECT status_reason FROM mail_messages WHERE request_id = 'checkout-mail'`,
      ),
    ).toEqual([{ status_reason: 'unmarketable: bounced' }]);
    expect(world.provider.sent).toHaveLength(2);
  });

  it('skips the link when the account address itself is suppressed (bounce, complaint, manual)', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({ email: 'ada@example.com', given: 'Ada' });
    for (const reason of ['bounce', 'complaint', 'manual'] as const) {
      world.deps.db.run(`DELETE FROM mail_suppressions`);
      suppress(world.deps, { email: 'ADA@example.com', reason, source: 'webhook', contactId });
      const request = linkEmail(contactId, newToken(), world.clock.now, {
        id: `portal-link-${reason}`,
      });
      expect(
        (await world.op('send.process', { batch: [{ request, queueAttempts: 1 }] }))[0],
      ).toEqual({ id: request.id, action: 'ack', status: 'skipped' });
      expect(
        world.deps.db.all(
          `SELECT email, status, status_reason FROM mail_messages WHERE request_id = ?`,
          request.id,
        ),
      ).toEqual([{ email: 'ada@example.com', status: 'skipped', status_reason: 'suppressed' }]);
    }
    expect(world.provider.sent).toHaveLength(0);
  });

  it('skips the link once an address that left marketing hard-bounces or complains (D5)', async () => {
    const cases = [
      {
        event: { event: 'bounce', type: 'bounce', status: '5.1.1' },
        reason: 'bounce',
        status: 'bounced',
      },
      { event: { event: 'spamreport' }, reason: 'complaint', status: 'complained' },
    ] as const;
    for (const { event, reason, status } of cases) {
      const world = createMailWorld();
      await configureSender(world);
      const contactId = world.contact({ email: 'ada@example.com', given: 'Ada' });
      // A marketing opt-out alone does not stop the link.
      await world.op('suppressions.add', { email: 'ada@example.com', reason: 'unsubscribe' });
      const first = linkEmail(contactId, newToken(), world.clock.now, { id: `first-${reason}` });
      expect(
        (await world.op('send.process', { batch: [{ request: first, queueAttempts: 1 }] }))[0],
      ).toEqual({ id: first.id, action: 'ack', status: 'sent' });
      // The provider then reports a hard bounce or a spam complaint for that address.
      expect(await providerEvent(world, first.id, event)).toMatchObject({ processed: 1 });
      expect((await world.op('suppressions.list', { limit: 10 })).data).toMatchObject([
        { email: 'ada@example.com', reason },
      ]);
      expect(world.crm.op('contacts.get', { id: contactId }).marketable_status).toBe(status);
      const next = linkEmail(contactId, newToken(), world.clock.now, { id: `next-${reason}` });
      expect(
        (await world.op('send.process', { batch: [{ request: next, queueAttempts: 1 }] }))[0],
      ).toEqual({ id: next.id, action: 'ack', status: 'skipped' });
      expect(
        world.deps.db.all(`SELECT status_reason FROM mail_messages WHERE request_id = ?`, next.id),
      ).toEqual([{ status_reason: 'suppressed' }]);
      expect(world.provider.sent).toHaveLength(1);
    }
  });

  it('drops a link email processed after the link expired', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({ email: 'ada@example.com', given: 'Ada' });
    const request = linkEmail(contactId, newToken(), world.clock.now - 16 * 60_000);
    expect(
      (await world.op('send.process', { batch: [{ request, queueAttempts: 1 }] }))[0],
    ).toMatchObject({
      status: 'skipped',
    });
    expect(world.provider.sent).toHaveLength(0);
  });
});
