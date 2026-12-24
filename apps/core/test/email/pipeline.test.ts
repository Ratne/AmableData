import { EmailProviderError, verifyEmailToken } from '@amable/core';
import { describe, expect, it } from 'vitest';
import { consumeEmailMessages, type QueueMessageLike } from '../../src/email/consumer';
import { backoffSeconds, MAX_SEND_ATTEMPTS, type SendOutcome } from '../../src/email/pipeline';
import { setSetting, WARMUP_CAPS } from '../../src/email/settings';
import {
  configureSender,
  createMailWorld,
  sampleDoc,
  SECRET,
  sendRequest,
  TENANT_ID,
} from './helpers';

async function process(
  world: ReturnType<typeof createMailWorld>,
  ids: string[],
  contactId: string,
) {
  return world.op('send.process', {
    batch: ids.map((id) => ({ request: sendRequest(contactId, { id }), queueAttempts: 1 })),
  });
}

function messageRow(world: ReturnType<typeof createMailWorld>, requestId: string) {
  return world.deps.db.all<{
    id: string;
    status: string;
    status_reason: string | null;
    attempts: number;
  }>(
    `SELECT id, status, status_reason, attempts FROM mail_messages WHERE request_id = ?`,
    requestId,
  )[0];
}

describe('send pipeline', () => {
  it('renders per recipient, rewrites links, adds the open pixel and List-Unsubscribe headers', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({ email: 'Ada@Example.com', given: 'Ada' });
    const [outcome] = await process(world, ['r1'], contactId);
    expect(outcome).toEqual({ id: 'r1', action: 'ack', status: 'sent' });
    const [email] = world.provider.sent;
    expect(email?.to).toBe('ada@example.com');
    expect(email?.subject).toBe('Hello Ada');
    expect(email?.from).toBe('"Acme" <news@acme.test>');
    expect(email?.providerTenantId).toBe('ps_acme');
    expect(email?.html).toContain('Hi Ada');
    expect(email?.html).not.toContain('https://example.com/news');
    expect(email?.html).toMatch(/https:\/\/t\.acme\.test\/o\/[\w-]+\.[\w-]+/);
    expect(email?.headers?.['List-Unsubscribe']).toMatch(
      /^<https:\/\/t\.acme\.test\/unsub\/[\w-]+\.[\w-]+>$/,
    );
    expect(email?.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    // Unsubscribe link in the footer is not rewritten for click tracking.
    const unsubUrl = email?.headers?.['List-Unsubscribe']?.slice(1, -1) ?? '';
    expect(email?.html).toContain(unsubUrl);

    const tracked = [
      ...(email?.html ?? '').matchAll(/href="https:\/\/t\.acme\.test\/r\/([^"]+)"/g),
    ].map((m) => m[1] ?? '');
    expect(tracked).toHaveLength(2);
    const first = await verifyEmailToken([SECRET], tracked[0] ?? '', 'click');
    expect(first).toMatchObject({
      t: TENANT_ID,
      c: contactId,
      l: 0,
      u: 'https://example.com/news?a=1&b=2',
    });
    const second = await verifyEmailToken([SECRET], tracked[1] ?? '', 'click');
    expect(second?.u).toBe('https://shop.example.com/');
    // Outbox: email.sent.
    const events = await world.op('events.pending', {});
    expect(events.map((e) => e.type)).toEqual(['email.sent']);
  });

  it('sends the preheader written next to the subject of an automation step', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({ given: 'Ada' });
    const paragraph = { type: 'paragraph', content: [{ type: 'text', text: 'Body' }] };
    const block = { type: 'emailPreheader', attrs: { text: 'From the block' } };
    const html = async (id: string, preheader: string | null, content: object[]) => {
      const request = sendRequest(contactId, { id });
      const body = { type: 'doc' as const, content } as never;
      await world.op('send.process', {
        batch: [
          {
            request: { ...request, content: { ...request.content, preheader, body } },
            queueAttempts: 1,
          },
        ],
      });
      return world.provider.sent.at(-1)?.html ?? '';
    };
    expect(await html('p1', 'News for {{ contact.first_name }}', [paragraph])).toContain(
      'News for Ada',
    );
    expect(await html('p2', null, [paragraph])).not.toContain('News for');
    expect(await html('p3', null, [block, paragraph])).toContain('From the block');
    const both = await html('p4', 'From the step', [block, paragraph]);
    expect(both).toContain('From the step');
    expect(both).not.toContain('From the block');
    // It was ignored until now: a broken one must not stop an email that was going out.
    const broken = [
      'Hi {{ contact.first_name | nope }}',
      'Hi {{ contact.first_name | append }}',
      'Hi {{ "100%" | url_decode }}',
      'Hi {{ contact.first_name | default: "}}" }}',
    ];
    for (const [index, preheader] of broken.entries()) {
      const sent = await html(`b${String(index)}`, preheader, [block, paragraph]);
      expect(sent, preheader).toContain('From the block');
      expect(sent, preheader).not.toContain('Hi ');
    }
    expect(await html('p5', 'Save {{ 50%', [paragraph])).toContain('Save &#123; 50%');
    expect(world.provider.sent).toHaveLength(5 + broken.length);
  });

  it('renders only the mapped automation inputs from the queued snapshot and escapes body values', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({ given: 'Ada' });
    const request = sendRequest(contactId, {
      id: 'mapped-mail',
      source: {
        type: 'automation',
        automationId: 'a',
        versionId: 'v',
        enrollmentId: 'e',
        stepId: 'mail',
        nodeId: 's',
      },
    });
    const result = await world.op('send.process', {
      batch: [
        {
          queueAttempts: 1,
          request: {
            ...request,
            automationInputs: { rank: 7, title: '<i>Booked</i>' },
            content: {
              ...request.content,
              subject: 'Score {{ inputData.rank }}',
              body: {
                type: 'doc',
                content: [
                  {
                    type: 'paragraph',
                    content: [
                      {
                        type: 'liquidVariable',
                        attrs: {
                          path: 'inputData.title',
                          fallback: null,
                          filter: null,
                          label: null,
                        },
                      },
                    ],
                  },
                ],
              },
            },
          },
        },
      ],
    });
    expect(result[0]).toMatchObject({ status: 'sent' });
    const [email] = world.provider.sent;
    expect(email?.subject).toBe('Score 7');
    expect(email?.html).toContain('&lt;i&gt;Booked&lt;/i&gt;');
  });

  it('is idempotent per request id (message × recipient)', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({});
    await process(world, ['dup'], contactId);
    const again = await process(world, ['dup', 'dup'], contactId);
    expect(again.map((o) => (o.action === 'ack' ? o.status : o.action))).toEqual([
      'duplicate',
      'duplicate',
    ]);
    expect(world.provider.sent).toHaveLength(1);
    expect(world.deps.db.all(`SELECT id FROM mail_messages`)).toHaveLength(1);
  });

  it('does not send a sales email after its contact owner or primary address changes', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const ownerChanged = world.contact({ email: 'ada@example.com' });
    const addressChanged = world.contact({ email: 'bea@example.com' });
    for (const id of [ownerChanged, addressChanged]) {
      world.crm.op('contacts.update', { id, data: { owner_id: 'seller-a' } });
    }
    world.crm.op('contacts.update', {
      id: ownerChanged,
      data: { owner_id: 'seller-b' },
    });
    world.crm.op('contacts.update', {
      id: addressChanged,
      data: { emails: [{ email: 'new@example.com' }] },
    });

    const ownerRequest = sendRequest(ownerChanged, {
      id: 'sales-owner-changed',
      expectedContactOwnerId: 'seller-a',
      toEmail: 'ada@example.com',
    });
    const addressRequest = sendRequest(addressChanged, {
      id: 'sales-address-changed',
      expectedContactOwnerId: 'seller-a',
      toEmail: 'bea@example.com',
    });
    const results = await world.op('send.process', {
      batch: [ownerRequest, addressRequest].map((request) => ({ request, queueAttempts: 1 })),
    });

    expect(results).toEqual([
      { id: 'sales-owner-changed', action: 'ack', status: 'skipped' },
      { id: 'sales-address-changed', action: 'ack', status: 'skipped' },
    ]);
    expect(messageRow(world, 'sales-owner-changed')?.status_reason).toBe('sales_owner_changed');
    expect(messageRow(world, 'sales-address-changed')?.status_reason).toBe('no_email');
    expect(world.provider.sent).toHaveLength(0);
  });

  it('snapshots the sales recipient when queueing a single email', async () => {
    const world = createMailWorld();
    const contactId = world.contact({ email: 'ada@example.com' });
    world.crm.op('contacts.update', { id: contactId, data: { owner_id: 'seller-a' } });
    await world.op('messages.sendSingle', {
      contactId,
      userId: 'seller-a',
      expectedContactOwnerId: 'seller-a',
      data: { subject: 'Hello', body: sampleDoc() as never },
    });

    expect(world.queue[0]).toMatchObject({
      contactId,
      expectedContactOwnerId: 'seller-a',
      toEmail: 'ada@example.com',
    });
  });

  it('retries retryable provider errors with exponential backoff, then succeeds', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({});
    world.provider.failNext(2);
    const first = await process(world, ['retry'], contactId);
    expect(first[0]).toMatchObject({ action: 'retry', delaySeconds: backoffSeconds(1) });
    const second = await process(world, ['retry'], contactId);
    expect(second[0]).toMatchObject({ action: 'retry', delaySeconds: backoffSeconds(2) });
    expect(backoffSeconds(2)).toBe(60);
    const third = await process(world, ['retry'], contactId);
    expect(third[0]).toMatchObject({ action: 'ack', status: 'sent' });
    expect(messageRow(world, 'retry')).toMatchObject({ status: 'sent', attempts: 3 });
    // Failed attempts gave their warm-up/rate slots back.
    expect(
      world.deps.db.all<{ count: number }>(
        `SELECT count FROM mail_counters WHERE bucket LIKE 'day:%'`,
      )[0]?.count,
    ).toBe(1);
  });

  it('fails after MAX_SEND_ATTEMPTS and on non-retryable errors', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({});
    world.provider.failNext(MAX_SEND_ATTEMPTS);
    let outcome: SendOutcome | undefined;
    for (let i = 0; i < MAX_SEND_ATTEMPTS; i += 1)
      [outcome] = await process(world, ['exhaust'], contactId);
    expect(outcome).toMatchObject({ action: 'ack', status: 'failed' });
    expect(messageRow(world, 'exhaust')?.attempts).toBe(MAX_SEND_ATTEMPTS);

    world.provider.failNext(1, new EmailProviderError('invalid recipient', false, 422));
    const [rejected] = await process(world, ['permanent'], contactId);
    expect(rejected).toMatchObject({ action: 'ack', status: 'failed' });
    expect(messageRow(world, 'permanent')?.status_reason).toBe('invalid recipient');
  });

  it('skips suppressed, unmarketable and email-less contacts', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const suppressed = world.contact({ email: 'gone@example.com' });
    await world.op('suppressions.add', { email: 'GONE@example.com', reason: 'manual' });
    const noEmail = world.contact({ email: null });
    const unmarketable = world.contact({ email: 'no@example.com' });
    world.crm.op('contacts.update', {
      id: unmarketable,
      data: { marketable_status: 'unsubscribed' },
    });
    await process(world, ['s'], suppressed);
    await process(world, ['n'], noEmail);
    await process(world, ['u'], unmarketable);
    expect(messageRow(world, 's')).toMatchObject({
      status: 'skipped',
      status_reason: 'suppressed',
    });
    expect(messageRow(world, 'n')).toMatchObject({ status: 'skipped', status_reason: 'no_email' });
    expect(messageRow(world, 'u')?.status_reason).toBe('unmarketable: unsubscribed');
    expect(world.provider.sent).toHaveLength(0);
  });

  it('blocks real sends while the sending domain is not verified (test sends still allowed)', async () => {
    const world = createMailWorld({ verified: false });
    await configureSender(world);
    const contactId = world.contact({});
    const [outcome] = await process(world, ['blocked'], contactId);
    expect(outcome).toMatchObject({ action: 'ack', status: 'blocked' });
    expect(messageRow(world, 'blocked')?.status_reason).toBe('domain_not_verified');
    expect(world.provider.sent).toHaveLength(0);
    const settings = await world.op('settings.get', {});
    expect(settings.sending).toMatchObject({
      state: 'unverified',
      can_send: false,
      block_reason: 'domain_not_verified',
    });

    // Dev override behaves like a verified domain.
    world.sending.current = { ...world.sending.current, state: 'dev_override' };
    const [ok] = await process(world, ['override'], contactId);
    expect(ok).toMatchObject({ status: 'sent' });
  });

  it('defers sends beyond the warm-up daily cap without consuming attempts', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({});
    setSetting(world.deps, 'warmup_started_at', String(world.clock.now));
    const cap = WARMUP_CAPS[0] ?? 0;
    const day = new Date(world.clock.now).toISOString().slice(0, 10);
    world.deps.db.run(`INSERT INTO mail_counters (bucket, count) VALUES (?, ?)`, `day:${day}`, cap);
    const [outcome] = await process(world, ['capped'], contactId);
    expect(outcome?.action).toBe('retry');
    if (outcome?.action !== 'retry') throw new Error('expected retry');
    expect(outcome.reason).toBe('warmup_cap');
    // Retry lands after midnight UTC (12:00 → +12 h).
    expect(outcome.delaySeconds).toBeGreaterThanOrEqual(12 * 3600);
    expect(messageRow(world, 'capped')).toMatchObject({ status: 'queued', attempts: 0 });

    // Next day the cap of day 1 applies and the message goes out.
    world.clock.now += 13 * 3600 * 1000;
    const [later] = await process(world, ['capped'], contactId);
    expect(later).toMatchObject({ status: 'sent' });
    const settings = await world.op('settings.get', {});
    expect(settings.warmup).toMatchObject({ day: 1, daily_cap: WARMUP_CAPS[1], sent_today: 1 });
  });

  it('waits for the provider capacity without consuming attempts or losing the message', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const a = world.contact({ email: 'a@x.test' });
    const b = world.contact({ email: 'b@x.test' });
    world.provider.failNext(
      1,
      new EmailProviderError('hourly send limit reached', true, 429, 1800, 'provider_cap_hour'),
    );
    const [refused] = await process(world, ['cap-a'], a);
    expect(refused).toEqual({
      id: 'cap-a',
      action: 'retry',
      delaySeconds: 1800,
      reason: 'provider_capacity',
    });
    expect(messageRow(world, 'cap-a')).toMatchObject({
      status: 'queued',
      attempts: 0,
      status_reason: 'provider_capacity',
    });
    expect(
      world.deps.db.all<{ count: number }>(
        `SELECT count FROM mail_counters WHERE bucket LIKE 'day:%'`,
      )[0]?.count ?? 0,
    ).toBe(0);
    expect((await world.op('settings.get', {})).capacity).toEqual({
      limited: true,
      window: 'hour',
      until: new Date(world.clock.now + 1800_000).toISOString(),
    });

    // The rest of the workspace waits without calling the provider, past MAX_SEND_ATTEMPTS.
    for (let i = 0; i < MAX_SEND_ATTEMPTS + 1; i += 1) {
      world.clock.now += 60_000;
      const [held] = await process(world, ['cap-a'], a);
      expect(held).toMatchObject({ action: 'retry', reason: 'provider_capacity' });
    }
    const [other] = await process(world, ['cap-b'], b);
    expect(other).toMatchObject({ action: 'retry', reason: 'provider_capacity' });
    expect(world.provider.sent).toHaveLength(0);
    expect(messageRow(world, 'cap-a')?.attempts).toBe(0);

    world.clock.now += 1800_000;
    expect(await process(world, ['cap-a'], a)).toEqual([
      { id: 'cap-a', action: 'ack', status: 'sent' },
    ]);
    expect(await process(world, ['cap-b'], b)).toEqual([
      { id: 'cap-b', action: 'ack', status: 'sent' },
    ]);
    expect(messageRow(world, 'cap-a')).toMatchObject({ status: 'sent', attempts: 1 });
    expect((await world.op('settings.get', {})).capacity).toEqual({
      limited: false,
      window: null,
      until: null,
    });
  });

  it('reports the plan caps as a sending limit, without numbers', async () => {
    const world = createMailWorld();
    await configureSender(world);
    world.quota.current = {
      check: () =>
        Promise.resolve({ action: 'pause', reason: 'daily_cap_reached', retryAfterMs: 7200_000 }),
    };
    const [paused] = await process(world, ['plan'], world.contact({}));
    expect(paused).toMatchObject({ action: 'retry', reason: 'quota_paused', delaySeconds: 7200 });
    expect((await world.op('settings.get', {})).capacity).toEqual({
      limited: true,
      window: 'day',
      until: new Date(world.clock.now + 7200_000).toISOString(),
    });
  });

  it('applies the per-tenant rate limit per minute', async () => {
    const world = createMailWorld();
    await configureSender(world);
    await world.op('settings.update', { rate_per_minute: 2 });
    const ids = [
      world.contact({ email: 'a@x.test' }),
      world.contact({ email: 'b@x.test' }),
      world.contact({ email: 'c@x.test' }),
    ];
    const outcomes = await world.op('send.process', {
      batch: ids.map((id, i) => ({
        request: sendRequest(id, { id: `rl${String(i)}` }),
        queueAttempts: 1,
      })),
    });
    expect(outcomes.map((o) => o.action)).toEqual(['ack', 'ack', 'retry']);
    expect(outcomes[2]).toMatchObject({ reason: 'rate_limit' });
  });

  it('uses the plan rate when the managed offering sets one, and refuses to change it', async () => {
    const world = createMailWorld();
    await configureSender(world);
    world.quota.current = {
      check: () => Promise.resolve({ action: 'allow' }),
      ratePerMinute: () => Promise.resolve(1),
    };
    expect(await world.op('settings.get', {})).toMatchObject({
      rate_per_minute: 1,
      rate_managed: true,
      rate_dedicated: false,
    });
    await expect(world.op('settings.update', { rate_per_minute: 5000 })).rejects.toThrow(
      /^rate_managed/,
    );
    world.quota.current = {
      ...world.quota.current,
      dedicatedCapacity: () => Promise.resolve(true),
    };
    expect(await world.op('settings.get', {})).toMatchObject({
      rate_managed: true,
      rate_dedicated: true,
    });
    const ids = [world.contact({ email: 'a@x.test' }), world.contact({ email: 'b@x.test' })];
    const outcomes = await world.op('send.process', {
      batch: ids.map((id, i) => ({
        request: sendRequest(id, { id: `pr${String(i)}` }),
        queueAttempts: 1,
      })),
    });
    expect(outcomes.map((o) => o.action)).toEqual(['ack', 'retry']);
    expect(outcomes[1]).toMatchObject({ reason: 'rate_limit' });
  });

  it('formats dates in the tenant timezone, in the body, subject and snippets; explicit zones still win', async () => {
    const world = createMailWorld();
    await configureSender(world);
    await world.op('snippets.create', {
      key: 'when',
      name: 'When',
      body: '{{ "2026-10-16T07:00:00Z" | date: "%H:%M" }}',
    });
    const at = '{{ "2026-10-16T07:00:00Z" | date: "%H:%M" }}';
    const subject = `${at} {{ "2026-12-01" | date: "%d/%m" }} {{ "2026-10-16T07:00:00Z" | date: "%H:%M", "Asia/Tokyo" }} {{ "2026-10-16T07:00:00Z" | date: "%H:%M", contact.time_zone }} {{ snippets.when }}`;
    const contactId = world.contact({});
    const send = async (id: string) => {
      await world.op('send.process', {
        batch: [
          {
            request: sendRequest(contactId, {
              id,
              content: { ...sendRequest(contactId).content, subject },
            }),
            queueAttempts: 1,
          },
        ],
      });
      return world.provider.sent.at(-1)?.subject;
    };

    expect(await send('tz-utc')).toBe('07:00 01/12 16:00 07:00 07:00');
    await world.op('settings.update', { timezone: 'America/New_York' });
    // Same content: the cached renderer must not keep the previous zone. Calendar dates never shift.
    expect(await send('tz-ny')).toBe('03:00 01/12 16:00 03:00 03:00');
    await world.op('settings.update', { timezone: 'Europe/Rome' });
    expect(await send('tz-rome')).toBe('09:00 01/12 16:00 09:00 09:00');

    const tokyoContact = world.contact({
      email: 'kenji@example.com',
      given: 'Kenji',
      tz: 'Asia/Tokyo',
    });
    await world.op('send.process', {
      batch: [
        {
          request: sendRequest(tokyoContact, {
            id: 'tz-contact',
            content: { ...sendRequest(tokyoContact).content, subject },
          }),
          queueAttempts: 1,
        },
      ],
    });
    expect(world.provider.sent.at(-1)?.subject).toBe('09:00 01/12 16:00 16:00 09:00');
  });

  it('applies the workspace brand at once to inline, template and broadcast emails', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({});
    const template = await world.op('templates.create', {
      name: 'T',
      subject: 'S',
      body: sampleDoc() as never,
      createdBy: 'user_owner',
    });
    const broadcast = await world.op('broadcasts.create', {
      name: 'B',
      subject: 'S',
      body: sampleDoc() as never,
      createdBy: 'user_owner',
      track_opens: false,
    });
    const content = sendRequest(contactId).content;
    const html = async (id: string) => {
      const before = world.provider.sent.length;
      const requests = [
        sendRequest(contactId, { id: `${id}-inline` }),
        sendRequest(contactId, {
          id: `${id}-template`,
          content: { ...content, body: null, templateId: template.id },
        }),
        sendRequest(contactId, {
          id: `${id}-broadcast`,
          content: { ...content, body: null },
          source: { type: 'broadcast', broadcastId: broadcast.id },
        }),
      ];
      await world.op('send.process', {
        batch: requests.map((request) => ({ request, queueAttempts: 1 })),
      });
      const sent = world.provider.sent.slice(before).map((email) => email.html);
      expect(sent).toHaveLength(3);
      return sent;
    };

    for (const out of await html('plain')) expect(out).toContain('background-color: #2563eb');
    await world.op('settings.update', {
      brand: { button_color: '#c2410c', font: 'georgia', logo_url: null },
    });
    expect((await world.op('settings.get', {})).brand).toEqual({
      button_color: '#c2410c',
      font: 'georgia',
    });
    for (const out of await html('brand')) {
      expect(out).toContain('background-color: #c2410c');
      expect(out).toContain('Georgia');
      expect(out).not.toContain('background-color: #2563eb');
    }
    await world.op('settings.update', { brand: null });
    expect((await world.op('settings.get', {})).brand).toBeNull();
    for (const out of await html('reset')) expect(out).toContain('background-color: #2563eb');
  });

  it('declares the language of an inline email, English when the sender gives none', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({});
    const content = sendRequest(contactId).content;
    const requests = [
      sendRequest(contactId, { id: 'es', content: { ...content, lang: 'es' } }),
      sendRequest(contactId, { id: 'none' }),
    ];
    await world.op('send.process', {
      batch: requests.map((request) => ({ request, queueAttempts: 1 })),
    });
    expect(
      world.provider.sent.map((email) => /<html[^>]* lang="([^"]+)"/.exec(email.html)?.[1]),
    ).toEqual(['es', 'en']);
  });

  it('refuses a single email that does not fit in the queue', async () => {
    const world = createMailWorld();
    const contactId = world.contact({});
    const body = (length: number) => ({
      type: 'doc' as const,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'è'.repeat(length) }] }],
    });
    const send = (length: number) =>
      world.op('messages.sendSingle', {
        contactId,
        userId: 'user_owner',
        data: { subject: 'S', body: body(length) },
      });
    await expect(send(60_000)).rejects.toThrow('email_too_large');
    expect(world.queue).toHaveLength(0);
    await send(50_000);
    expect(world.queue).toHaveLength(1);
  });
});

describe('email-send queue consumer', () => {
  function message(body: unknown) {
    const state = { acked: false, retryDelay: null as number | null };
    const msg: QueueMessageLike = {
      body,
      attempts: 1,
      ack: () => {
        state.acked = true;
      },
      retry: (options) => {
        state.retryDelay = options?.delaySeconds ?? 0;
      },
    };
    return { msg, state };
  }

  it('groups by tenant, acks done messages, retries with the pipeline delay and drops malformed ones', async () => {
    const world = createMailWorld();
    await configureSender(world);
    const contactId = world.contact({});
    world.provider.failNext(1);
    const good = message(sendRequest(contactId, { id: 'c1' }));
    const failing = message(sendRequest(contactId, { id: 'c0' }));
    const malformed = message({ kind: 'email.send', version: 1, id: 'x' });
    const calls: string[] = [];
    const stats = await consumeEmailMessages(
      [failing.msg, good.msg, malformed.msg],
      async (tenantId, batch) => {
        calls.push(tenantId);
        return world.op('send.process', { batch });
      },
    );
    expect(calls).toEqual([TENANT_ID]);
    expect(stats).toEqual({ acked: 1, retried: 1, dropped: 1 });
    expect(failing.state.retryDelay).toBe(backoffSeconds(1));
    expect(good.state.acked).toBe(true);
    expect(malformed.state.acked).toBe(true);
  });

  it('retries the whole group when the tenant DO call fails', async () => {
    const m = message(sendRequest('c', { id: 'boom' }));
    const stats = await consumeEmailMessages([m.msg], () =>
      Promise.reject(new Error('DO unavailable')),
    );
    expect(stats.retried).toBe(1);
    expect(m.state.retryDelay).toBe(60);
  });
});
