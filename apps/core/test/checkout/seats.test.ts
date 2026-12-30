import { afterEach, describe, expect, it } from 'vitest';
import { refusal, restore, seatsWorld, type SeatsWorld } from './seats-world';

const MINUTE = 60_000;
const DAY = 86_400_000;
const two = { selection: { items: ['sat'], quantities: { sat: 2 } } };
const buyer = (email: string) => ({ buyer: { email, given_name: 'B', family_name: 'B' } });

afterEach(restore);

const product = (w: SeatsWorld, id: string) => w.t.op('products.get', { id });
const seats = (w: SeatsWorld, id: string): [number | null, number | null] => {
  const p = product(w, id);
  return [p.seats_sold, p.seats_held];
};
const orders = (w: SeatsWorld) =>
  w.t.op('orders.list', { limit: 50 }).data.map((o) => ({ id: o.id, status: o.status }));

describe('seats of a product', () => {
  it('sells the last seat once when two buyers pay together', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell({}, { capacity: 1 });
    const contacts = w.t.op('contacts.list', { limit: 50 }).data.length;
    const results = await Promise.all([
      refusal(w.pay(checkoutId, buyer('one@example.test'))),
      refusal(w.pay(checkoutId, buyer('two@example.test'))),
    ]);
    expect(results.sort((a, b) => a.length - b.length)).toEqual([
      [],
      ['selection.seats: sold_out'],
    ]);
    expect(seats(w, productId)).toEqual([0, 1]);
    // Nothing of the refused buyer is kept: no contact, no order, no payment.
    expect(w.t.op('contacts.list', { limit: 50 }).data).toHaveLength(contacts + 1);
    expect(orders(w)).toHaveLength(1);
    expect(w.stripe.intents.size).toBe(1);
  });

  it('counts people, not orders, and lets the same buyer change the quantity', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell({}, { capacity: 3 });
    const first = await w.pay(checkoutId, two);
    expect(seats(w, productId)).toEqual([0, 2]);
    expect(await refusal(w.pay(checkoutId, { ...buyer('x@example.test'), ...two }))).toEqual([
      'selection.seats: not_enough_seats',
    ]);
    // Their own reservation does not count against them.
    await w.pay(checkoutId, {
      selection: { items: ['sat'], quantities: { sat: 3 } },
      session_token: first.session_token,
    });
    expect(seats(w, productId)).toEqual([0, 3]);
    expect(orders(w)).toHaveLength(1);
  });

  it('adds up every line selling the same product', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell({}, { capacity: 2 });
    const checkout = w.t.op('checkouts.get', { id: checkoutId });
    w.t.op('checkouts.update', {
      id: checkoutId,
      data: {
        definition: {
          ...checkout.definition,
          bumps: [{ id: 'extra', product_id: productId, title: 'Un altro posto' }],
        },
      },
    });
    expect(
      await refusal(w.pay(checkoutId, { selection: { ...two.selection, bumps: ['extra'] } })),
    ).toEqual(['selection.seats: not_enough_seats']);
    expect(
      await refusal(w.pay(checkoutId, { selection: { items: ['sat'], bumps: ['extra'] } })),
    ).toEqual([]);
  });

  it('closes the payment at Stripe before the seats go back on sale', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell({}, { capacity: 1 });
    await w.pay(checkoutId);
    const intent = w.stripe.intents.get('pi_1')!;
    w.t.clock.now += 29 * MINUTE;
    await w.release();
    expect(intent.status).toBe('requires_payment_method');
    expect(seats(w, productId)).toEqual([0, 1]);
    // Stripe not answering: the buyer could still pay, so the seat stays taken.
    w.t.clock.now += 2 * MINUTE;
    w.stripe.down = true;
    await w.release();
    expect(seats(w, productId)).toEqual([0, 1]);
    expect(await refusal(w.pay(checkoutId, buyer('late@example.test')))).not.toEqual([]);
    w.stripe.down = false;
    w.t.clock.now += 6 * MINUTE;
    await w.release();
    expect(intent.status).toBe('canceled');
    expect(seats(w, productId)).toEqual([0, 0]);
    expect(await refusal(w.pay(checkoutId, buyer('late@example.test')))).toEqual([]);
  });

  it('records a purchase paid in the last moment instead of freeing its seat', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell({}, { capacity: 1 });
    await w.pay(checkoutId);
    // Paid, but neither the browser nor the webhook reported it.
    w.stripe.intents.get('pi_1')!.status = 'succeeded';
    w.t.clock.now += 31 * MINUTE;
    expect(await w.release()).toEqual({ settledTenant: 'tenant_test' });
    expect(seats(w, productId)).toEqual([1, 0]);
    expect(orders(w).map((o) => o.status)).toEqual(['paid']);
  });

  it('keeps the seat while a delayed payment is being processed', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell({}, { capacity: 1 });
    await w.pay(checkoutId);
    const intent = w.stripe.intents.get('pi_1')!;
    w.t.clock.now += 31 * MINUTE;
    // A processing payment cannot be cancelled.
    Object.defineProperty(intent, 'status', {
      get: () => 'processing',
      set: () => undefined,
      configurable: true,
    });
    await w.release();
    expect(seats(w, productId)).toEqual([0, 1]);
  });

  it('closes a hosted page, and frees the seat of a bank debit that failed after it', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell({}, { capacity: 2 });
    const open = await w.pay(checkoutId, buyer('open@example.test'));
    const debit = await w.pay(checkoutId, buyer('debit@example.test'));
    w.stripe.pages.set('cs_1', { status: 'open', payment_intent: null });
    w.stripe.pages.set('cs_2', { status: 'complete', payment_intent: 'pi_2' });
    for (const n of ['1', '2'])
      w.t.db.run(
        `UPDATE crm_checkout_sessions SET intent_kind = 'checkout', intent_id = ? WHERE intent_id = ?`,
        `cs_${n}`,
        `pi_${n}`,
      );
    const intent = w.stripe.intents.get('pi_2')!;
    intent.status = 'processing';
    w.t.clock.now += 32 * MINUTE;
    await w.release();
    expect(w.stripe.pages.get('cs_1')?.status).toBe('expired');
    expect(seats(w, productId)).toEqual([0, 1]);
    // The bank refused it: the page stays `complete` and `unpaid` for ever.
    intent.status = 'requires_payment_method';
    w.t.clock.now += 61 * MINUTE;
    await w.release();
    expect(seats(w, productId)).toEqual([0, 0]);
    expect(await w.call('checkout.complete', { token: debit.session_token })).toMatchObject({
      status: 'failed',
      message: 'the payment did not go through',
    });
    expect(open.session_token).not.toBe(debit.session_token);
  });

  it('resumes a purchase whose reservation ran out, if there is still room', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell({}, { capacity: 1 });
    const first = await w.pay(checkoutId);
    w.t.clock.now += 31 * MINUTE;
    await w.release();
    const again = await w.pay(checkoutId, { session_token: first.session_token });
    expect(seats(w, productId)).toEqual([0, 1]);
    expect(await w.confirm(again.session_token)).toMatchObject({ status: 'paid' });
    expect(w.stripe.intents.size).toBe(2);
    expect(seats(w, productId)).toEqual([1, 0]);
  });

  it('frees seats on cancellation and refund', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell({}, { capacity: 5 });
    await w.confirm((await w.pay(checkoutId, two)).session_token);
    const [paid] = orders(w);
    expect(seats(w, productId)).toEqual([2, 0]);
    const refund = (amount: number, key: string) =>
      w.t.op('refunds.record', {
        orderId: paid!.id,
        data: { amount_minor: amount, reason: 'x', idempotency_key: key },
      } as never);
    // Default: a partial refund leaves the seats to the operator.
    refund(9000, '00000000-0000-4000-8000-000000000001');
    expect(seats(w, productId)).toEqual([2, 0]);
    const line = w.t.op('orders.get', { id: paid!.id }).items[0]!;
    w.t.op('orders.releaseSeats', {
      id: paid!.id,
      data: { items: [{ item_id: line.id, released: 1 }] },
    });
    expect(seats(w, productId)).toEqual([1, 0]);
    refund(9000, '00000000-0000-4000-8000-000000000002');
    expect(orders(w)[0]?.status).toBe('refunded');
    expect(seats(w, productId)).toEqual([0, 0]);
  });

  it('can free the seats a partial refund pays for', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell(
      { settings: { seats: { partial_refund: 'proportional' } } },
      { capacity: 5 },
    );
    await w.confirm((await w.pay(checkoutId, two)).session_token);
    const [paid] = orders(w);
    const refund = (amount: number, n: number) =>
      w.t.op('refunds.record', {
        orderId: paid!.id,
        data: {
          amount_minor: amount,
          reason: 'x',
          idempotency_key: `00000000-0000-4000-8000-00000000000${String(n)}`,
        },
      } as never);
    refund(8999, 1);
    expect(seats(w, productId)).toEqual([2, 0]);
    refund(1, 2);
    expect(seats(w, productId)).toEqual([1, 0]);
  });

  it('refuses to free more seats than the line holds, or seats of a draft', async () => {
    const w = seatsWorld();
    const { checkoutId } = w.sell({}, { capacity: 5 });
    const session = await w.pay(checkoutId, two);
    const draft = w.t.op('orders.list', { limit: 5 }).data[0]!;
    const release = (released: number, itemId = draft.items[0]!.id) =>
      w.t.op('orders.releaseSeats', {
        id: draft.id,
        data: { items: [{ item_id: itemId, released }] },
      });
    expect(() => release(1)).toThrow(/not placed yet/);
    await w.confirm(session.session_token);
    expect(() => release(3)).toThrow(/validation_failed/);
    expect(() => release(1, 'missing')).toThrow(/not_found/);
    expect(release(2).items[0]?.seats_released).toBe(2);
    expect(release(0).items[0]?.seats_released).toBe(0);
  });

  it('keeps the seats of a bank transfer until cancelled, or for the chosen days', async () => {
    for (const days of [null, 3]) {
      const w = seatsWorld();
      const account = w.t.op('bankAccounts.create', {
        label: 'Main',
        holder: 'Demo',
        iban: 'IT60X0542811101000000123456',
      } as never) as { id: string };
      const { checkoutId, productId } = w.sell(
        {
          payments: { card: true, bank_transfer: { enabled: true, account_id: account.id } },
          settings: { seats: { bank_transfer_days: days } },
        },
        { capacity: 1 },
      );
      await w.pay(checkoutId, { payment_method: 'bank_transfer' });
      expect(seats(w, productId)).toEqual([1, 0]);
      w.t.clock.now += 4 * DAY;
      expect(seats(w, productId)).toEqual(days === null ? [1, 0] : [0, 0]);
      if (days === null) {
        w.t.op('orders.cancel', { id: orders(w)[0]!.id, data: {} });
        expect(seats(w, productId)).toEqual([0, 0]);
      }
    }
  });

  it('counts orders entered by hand and leaves products without a capacity alone', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell({}, { capacity: 2 });
    w.t.op('orders.create', {
      contact_id: w.contactId,
      currency: 'EUR',
      items: [{ product_id: productId, quantity: 2 }],
    });
    expect(await refusal(w.pay(checkoutId))).toEqual(['selection.seats: sold_out']);
    const free = w.sell();
    expect(
      await refusal(
        w.pay(free.checkoutId, { selection: { items: ['sat'], quantities: { sat: 900 } } }),
      ),
    ).toEqual([]);
    expect(product(w, free.productId)).toMatchObject({
      capacity: null,
      seats_sold: null,
      seats_held: null,
    });
  });
});

describe('availability', () => {
  const read = (w: SeatsWorld, checkoutId: string) =>
    w.call<{
      state: string;
      items: Array<{ id: string; state: string; left: number | null }>;
      sold_out_bumps: string[];
    }>('checkout.availability', { checkoutId });

  it('shows the seats left always, only when few, or never', async () => {
    const w = seatsWorld();
    const sell = (show: string, capacity: number) =>
      w.sell({ settings: { seats: { show, low_threshold: 5 } } }, { capacity }).checkoutId;
    expect((await read(w, sell('always', 60))).items[0]).toEqual({
      id: 'sat',
      state: 'open',
      left: 60,
    });
    expect((await read(w, sell('low', 6))).items[0]?.left).toBeNull();
    expect((await read(w, sell('low', 5))).items[0]?.left).toBe(5);
    expect((await read(w, sell('never', 1))).items[0]?.left).toBeNull();
    // Sold out is always told: it cannot be bought.
    expect(await read(w, sell('never', 0))).toMatchObject({
      state: 'sold_out',
      items: [{ state: 'sold_out' }],
    });
  });

  it('still shows their seat to the buyer who is paying it', async () => {
    const w = seatsWorld();
    const { checkoutId } = w.sell({}, { capacity: 1 });
    const { session_token: token } = await w.pay(checkoutId);
    expect(await read(w, checkoutId)).toMatchObject({ state: 'sold_out' });
    const own = (id: string) => w.call('checkout.availability', { checkoutId: id, token });
    expect(await own(checkoutId)).toMatchObject({ state: 'open', items: [{ left: 1 }] });
    // The token of another checkout changes nothing.
    const { definition } = w.t.op('checkouts.get', { id: checkoutId });
    const twin = w.t.op('checkouts.create', { name: 'Twin', status: 'active', definition });
    expect(await own(twin.id)).toMatchObject({ state: 'sold_out' });
  });

  it('is sold out when fewer seats are left than the minimum quantity', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell({}, { capacity: 3 });
    const { definition } = w.t.op('checkouts.get', { id: checkoutId });
    w.t.op('checkouts.update', {
      id: checkoutId,
      data: {
        definition: {
          ...definition,
          items: [{ id: 'sat', kind: 'product', ref_id: productId, quantity: 4, min_quantity: 4 }],
        },
      },
    });
    expect(await read(w, checkoutId)).toMatchObject({ state: 'sold_out' });
  });
});

describe('sales windows', () => {
  // 15 January 2027, 10:00 in Rome is 09:00 UTC.
  const OPENS = Date.UTC(2027, 0, 15, 9, 0);

  it('opens and closes at the time of the chosen time zone, checked by the server', async () => {
    const w = seatsWorld();
    const { checkoutId } = w.sell({
      settings: {
        sales: {
          opens_at: '2027-01-15T10:00',
          closes_at: '2027-01-16T10:00',
          before_message: 'Presto',
        },
      },
    });
    w.t.clock.now = OPENS - 1000;
    expect(await refusal(w.pay(checkoutId))).toEqual(['selection.items: not_open']);
    expect(await w.call('checkout.availability', { checkoutId })).toMatchObject({
      state: 'before',
    });
    expect(await w.call('checkout.config', { checkoutId })).toMatchObject({
      live: true,
      sales: { opens_at: OPENS, before_message: 'Presto', timezone: 'Europe/Rome' },
    });
    w.t.clock.now = OPENS;
    expect(await refusal(w.pay(checkoutId))).toEqual([]);
    w.t.clock.now = OPENS + DAY;
    expect(await refusal(w.pay(checkoutId, buyer('late@example.test')))).toEqual([
      'selection.items: closed',
    ]);
  });

  it('applies the window of a single option', async () => {
    const w = seatsWorld();
    const other = w.sell().productId;
    const { checkoutId } = w.sell({
      items: [
        { id: 'now', kind: 'product', ref_id: other },
        { id: 'later', kind: 'product', ref_id: w.course, opens_at: '2027-01-15T10:00' },
      ],
    });
    w.t.clock.now = OPENS - 1000;
    expect(await refusal(w.pay(checkoutId, { selection: { items: ['later'] } }))).toEqual([
      'selection.items: not_open',
    ]);
    expect(await refusal(w.pay(checkoutId, { selection: { items: ['now'] } }))).toEqual([]);
    expect(await w.call('checkout.availability', { checkoutId })).toMatchObject({
      state: 'open',
      items: [{ state: 'open' }, { state: 'before' }],
    });
  });

  it('lets who opened the payment in time finish it, for as long as the seats are held', async () => {
    const w = seatsWorld();
    const { checkoutId } = w.sell({ settings: { sales: { closes_at: '2027-01-15T10:00' } } });
    w.t.clock.now = OPENS - 5 * MINUTE;
    const { session_token } = await w.pay(checkoutId);
    w.t.clock.now = OPENS + 5 * MINUTE;
    expect(await refusal(w.pay(checkoutId, { session_token }))).toEqual([]);
    w.t.clock.now = OPENS + 40 * MINUTE;
    expect(await refusal(w.pay(checkoutId, { session_token }))).toEqual([
      'selection.items: closed',
    ]);
  });

  it('sells an option that opened while the buyer was paying another one', async () => {
    const w = seatsWorld();
    const other = w.sell().productId;
    const { checkoutId } = w.sell({
      items: [
        { id: 'now', kind: 'product', ref_id: other, closes_at: '2027-01-15T10:00' },
        { id: 'later', kind: 'product', ref_id: w.course, opens_at: '2027-01-15T10:00' },
      ],
    });
    w.t.clock.now = OPENS - 5 * MINUTE;
    const { session_token } = await w.pay(checkoutId, { selection: { items: ['now'] } });
    w.t.clock.now = OPENS + 5 * MINUTE;
    expect(
      await w.call('checkout.availability', { checkoutId, token: session_token }),
    ).toMatchObject({
      items: [{ state: 'open' }, { state: 'open' }],
    });
    expect(
      await refusal(w.pay(checkoutId, { session_token, selection: { items: ['later'] } })),
    ).toEqual([]);
  });
});

describe('quantities and price tiers', () => {
  const item = (w: SeatsWorld, fields: Record<string, unknown>) => {
    const { productId } = w.sell();
    return w.sell({ items: [{ id: 'sat', kind: 'product', ref_id: productId, ...fields }] })
      .checkoutId;
  };
  const quote = (w: SeatsWorld, checkoutId: string, quantity: number) =>
    w.call<{ total_minor: number; lines: Array<{ quantity: number; total_minor: number }> }>(
      'checkout.quote',
      {
        checkoutId,
        selection: { items: ['sat'], quantities: { sat: quantity } },
      },
    );

  it('refuses quantities outside minimum, maximum and step', async () => {
    const w = seatsWorld();
    const checkoutId = item(w, { quantity: 2, min_quantity: 2, max_quantity: 8, quantity_step: 3 });
    const allowed = [];
    for (let n = 1; n <= 9; n += 1)
      if ((await refusal(quote(w, checkoutId, n))).length === 0) allowed.push(n);
    expect(allowed).toEqual([2, 5, 8]);
    expect(
      await refusal(w.pay(checkoutId, { selection: { items: ['sat'], quantities: { sat: 3 } } })),
    ).toEqual(['selection.quantities: this quantity is not available']);
  });

  it('charges the tier price from its unit on, on one line for the buyer', async () => {
    const w = seatsWorld();
    const checkoutId = item(w, {
      price_tiers: [
        { from_quantity: 2, price_minor: 7000 },
        { from_quantity: 4, price_minor: 5000 },
      ],
    });
    expect((await quote(w, checkoutId, 1)).total_minor).toBe(9000);
    expect((await quote(w, checkoutId, 2)).total_minor).toBe(16_000);
    const five = await quote(w, checkoutId, 5);
    expect(five.total_minor).toBe(9000 + 7000 * 2 + 5000 * 2);
    expect(five.lines).toEqual([expect.objectContaining({ quantity: 5, total_minor: 33_000 })]);
    const { session_token } = await w.pay(checkoutId, {
      selection: { items: ['sat'], quantities: { sat: 5 } },
    });
    expect(w.stripe.intents.get('pi_1')?.amount).toBe(33_000);
    expect(await w.confirm(session_token)).toMatchObject({ status: 'paid' });
  });

  it('never replaces an option that is not sold any more with another one', async () => {
    const w = seatsWorld();
    const { checkoutId } = w.sell();
    expect(await refusal(w.pay(checkoutId, { selection: { items: ['gone'] } }))).toEqual([
      'selection.items: this option is not available any more',
    ]);
  });

  it('keeps an empty description empty', async () => {
    const w = seatsWorld();
    const { checkoutId, productId } = w.sell();
    w.t.op('products.update', { id: productId, data: { description: 'Dal catalogo' } });
    const config = await w.call<{ items: Array<{ description: string }> }>('checkout.config', {
      checkoutId,
    });
    expect(config.items[0]?.description).toBe('');
  });
});

describe('post-purchase offers with seats', () => {
  it('skips a sold out offer and goes on with its alternative', async () => {
    const w = seatsWorld();
    const full = w.sell({}, { capacity: 0 }).productId;
    const { checkoutId } = w.sell({
      offers: [
        { key: 'a', ref_id: full, title: 'Pieno', on_decline: 'b' },
        { key: 'b', ref_id: w.mug, title: 'Tazza' },
      ],
      settings: { first_offer: 'a' },
    });
    const { session_token } = await w.pay(checkoutId);
    await w.confirm(session_token);
    expect(await w.call('checkout.offer', { token: session_token })).toMatchObject({
      status: 'offer',
      offer: { key: 'b' },
    });
  });

  it('refuses an offer whose last seat was taken in the meantime', async () => {
    const w = seatsWorld();
    const extra = w.sell({}, { capacity: 1 });
    const { checkoutId } = w.sell({
      offers: [{ key: 'a', ref_id: extra.productId, title: 'Posto extra' }],
      settings: { first_offer: 'a' },
    });
    const { session_token } = await w.pay(checkoutId);
    await w.confirm(session_token);
    expect(await w.call('checkout.offer', { token: session_token })).toMatchObject({
      status: 'offer',
    });
    await w.pay(extra.checkoutId, buyer('faster@example.test'));
    const charges = w.stripe.intents.size;
    expect(
      await refusal(w.call('checkout.offerAccept', { token: session_token, offerKey: 'a' })),
    ).toEqual(['selection.seats: sold_out']);
    expect(w.stripe.intents.size).toBe(charges);
  });
});
