import { sha256Hex } from '@amable/auth';
import { afterEach, describe, expect, it } from 'vitest';
import { LIVE_KEY, refusal, restore, seatsWorld, TEST_KEY, type SeatsWorld } from './seats-world';

afterEach(restore);

const LINK = 'link-token-0123456789abcdef';
const HOUR = 3_600_000;

/** Every row of the tenant database, except the test purchases themselves. */
function everything(w: SeatsWorld): Record<string, unknown[]> {
  const tables = w.t.db.all<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('crm_checkout_tests')
       AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL%'`,
  );
  return Object.fromEntries(
    tables.map(({ name }) => [name, w.t.db.all(`SELECT * FROM "${name}"`)]),
  );
}

async function draft(definition: Record<string, unknown> = {}, capacity: number | null = null) {
  const w = seatsWorld();
  w.t.op('stripe.saveTestAccount', {
    tenantId: 'tenant_test',
    publishableKey: 'pk_test_0123456789abcdef',
    secret: { enc: `enc:${TEST_KEY}`, hint: 'cdef' },
  });
  const sold = w.sell(definition, { status: 'draft', capacity });
  w.t.op('checkouts.setTestLink', { id: sold.checkoutId, tokenHash: await sha256Hex(LINK) });
  return { w, ...sold };
}

describe('private test link', () => {
  it('opens a draft only with its token, with the test key', async () => {
    const { w, checkoutId } = await draft();
    const open = (test?: string) =>
      w.call('checkout.config', { checkoutId, ...(test === undefined ? {} : { test }) });
    expect(await open(LINK)).toMatchObject({
      test: true,
      stripe_publishable_key: 'pk_test_0123456789abcdef',
    });
    expect(await refusal(open())).toEqual([expect.stringMatching(/^not_found/)]);
    expect(await refusal(open('another-token-0123456789'))).toEqual([
      expect.stringMatching(/^not_found/),
    ]);
    // The public page of a live checkout never changes.
    w.t.op('checkouts.update', { id: checkoutId, data: { status: 'active' } });
    expect(await open()).toMatchObject({
      test: false,
      stripe_publishable_key: 'pk_live_0123456789abcdef',
    });
    w.t.op('checkouts.setTestLink', { id: checkoutId, tokenHash: null });
    expect(await refusal(open(LINK))).toEqual([expect.stringMatching(/^not_found/)]);
  });

  it('runs a whole purchase and leaves the workspace as it was', async () => {
    const { w, checkoutId } = await draft(
      {
        settings: {
          thank_you_details: true,
          thank_you_url: 'https://example.test/grazie',
          confirmation_email: { enabled: true },
        },
        participants: {
          enabled: true,
          fields: [{ id: 'n', key: 'name', kind: 'text', label: 'Nome', required: true }],
        },
      },
      1,
    );
    const before = everything(w);
    const selection = { items: ['sat'], quantities: { sat: 1 } };
    expect(await refusal(w.pay(checkoutId, { selection }, LINK))).toEqual([
      'participants.0.name: required',
    ]);
    const opened = await w.pay(checkoutId, { selection, participants: [{ name: 'Anna' }] }, LINK);
    expect(opened).toMatchObject({
      session_token: expect.stringMatching(/^test_/),
      intent: { kind: 'payment' },
    });
    expect(await w.call('checkout.complete', { token: opened.session_token })).toMatchObject({
      status: 'failed',
      next: null,
    });
    const done = await w.confirm(opened.session_token);
    expect(done).toMatchObject({ status: 'paid', order_number: 'TEST' });
    const token = new URL((done['next'] as { url: string }).url).searchParams.get('amb_order');
    expect(await w.call('checkout.summary', { token })).toMatchObject({
      status: 'paid',
      order_number: 'TEST',
      total_minor: 9000,
      participants: [{ answers: [{ label: 'Nome', value: 'Anna' }] }],
    });
    expect(everything(w)).toEqual(before);
    expect([...w.stripe.intents.values()].map((i) => i.secretKey)).toEqual([TEST_KEY]);
    // Kept for a day.
    w.t.clock.now += 25 * HOUR;
    expect(await refusal(w.call('checkout.summary', { token }))).not.toEqual([]);
  });

  it('never charges the live account', async () => {
    const w = seatsWorld();
    const { checkoutId } = w.sell({}, { status: 'draft' });
    w.t.op('checkouts.setTestLink', { id: checkoutId, tokenHash: await sha256Hex(LINK) });
    expect(await w.call('checkout.config', { checkoutId, test: LINK })).toMatchObject({
      stripe_publishable_key: null,
    });
    expect(await refusal(w.pay(checkoutId, {}, LINK))).not.toEqual([]);
    expect(w.stripe.intents.size).toBe(0);
    expect(LIVE_KEY).not.toBe(TEST_KEY);
  });

  it('tries a checkout that is sold out or not open yet', async () => {
    const { w, checkoutId } = await draft(
      { settings: { sales: { opens_at: '2099-01-01T10:00' } } },
      0,
    );
    expect(await refusal(w.pay(checkoutId, {}, LINK))).toEqual([]);
  });

  it('refuses the link of an archived checkout', async () => {
    const { w, checkoutId } = await draft();
    w.t.op('checkouts.update', { id: checkoutId, data: { status: 'archived' } });
    expect(await refusal(w.call('checkout.config', { checkoutId, test: LINK }))).not.toEqual([]);
  });
});
