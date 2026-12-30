import { afterEach, describe, expect, it } from 'vitest';
import { appTenantOps } from '../../src/apps/tenant-ops';
import { refusal, restore, seatsWorld, type SeatsWorld } from './seats-world';
import { VIEWER_ACTOR } from '../crm/helpers';

afterEach(restore);

const field = (key: string, label: string, extra: Record<string, unknown> = {}) => ({
  id: key,
  key,
  kind: 'text',
  label,
  ...extra,
});
const pick = (id: string, quantity = 1) => ({ items: [id], quantities: { [id]: quantity } });

/** Two dates of the same course: "sat" and "sun". */
function dates(w: SeatsWorld, definition: Record<string, unknown> = {}): string {
  const sat = w.sell().productId;
  const sun = w.sell().productId;
  return w.sell({
    items: [
      { id: 'sat', kind: 'product', ref_id: sat, label: 'Sabato' },
      { id: 'sun', kind: 'product', ref_id: sun, label: 'Domenica' },
    ],
    ...definition,
  }).checkoutId;
}
const lastOrder = (w: SeatsWorld) => w.t.op('orders.list', { limit: 1 }).data[0]!;

describe('fields shown by option and quantity', () => {
  const fields = [
    field('room', 'Camera', { required: true, show_for: { items: ['sat'] } }),
    field('second', 'Secondo nome', { required: true, show_for: { items: [], min_quantity: 2 } }),
    field('alone', 'Solo', { show_for: { items: [], max_quantity: 1 } }),
  ];

  it('asks a required field only where it is shown', async () => {
    const w = seatsWorld();
    const checkoutId = dates(w, { fields });
    const errors = (selection: unknown, values = {}) =>
      refusal(w.pay(checkoutId, { selection, values }));
    expect(await errors(pick('sun'))).toEqual([]);
    expect(await errors(pick('sat'))).toEqual(['values.room: required']);
    expect(await errors(pick('sun', 2))).toEqual(['values.second: required']);
    expect(await errors(pick('sat', 2), { room: 'Doppia', second: 'Bea' })).toEqual([]);
  });

  it('does not keep an answer the buyer was not asked for', async () => {
    const w = seatsWorld();
    const checkoutId = dates(w, { fields });
    await w.pay(checkoutId, { selection: pick('sun'), values: { room: 'Doppia', alone: 'sì' } });
    expect(lastOrder(w).checkout_details?.answers.map((a) => a.key)).toEqual(['alone']);
  });

  it('applies visible_if and show_for together', async () => {
    const w = seatsWorld();
    const checkoutId = dates(w, {
      fields: [
        field('kids', 'Bambini', {
          kind: 'select',
          options: [
            { value: 'yes', label: 'Sì' },
            { value: 'no', label: 'No' },
          ],
        }),
        field('ages', 'Età', {
          required: true,
          visible_if: [{ field_key: 'kids', op: 'equals', value: 'yes' }],
          show_for: { items: ['sat'] },
        }),
      ],
    });
    const errors = (item: string, kids: string) =>
      refusal(w.pay(checkoutId, { selection: pick(item), values: { kids } }));
    expect(await errors('sat', 'yes')).toEqual(['values.ages: required']);
    expect(await errors('sat', 'no')).toEqual([]);
    expect(await errors('sun', 'yes')).toEqual([]);
  });
});

describe('participants', () => {
  const participants = {
    enabled: true,
    title: 'Partecipanti',
    fields: [
      field('name', 'Nome', { required: true }),
      field('mail', 'Email', { kind: 'email' }),
      field('allergies', 'Allergie', { sensitive: true }),
    ],
  };
  const people = [
    { name: 'Anna', mail: 'anna@example.test', allergies: 'Noci' },
    { name: '=Bea', mail: 'bea@example.test' },
  ];

  it('wants the details of every person, whatever the browser sends', async () => {
    const w = seatsWorld();
    const checkoutId = dates(w, { participants });
    const send = (list: unknown[], quantity = 2) =>
      refusal(w.pay(checkoutId, { selection: pick('sat', quantity), participants: list }));
    expect(await send([])).toEqual([
      'participants.0.name: required',
      'participants.1.name: required',
    ]);
    expect(await send([{ name: 'Anna' }, { name: 'Bea', mail: 'no' }])).toEqual([
      'participants.1.mail: invalid_email',
    ]);
    expect(await send(people)).toEqual([]);
    // One more than the seats bought: not kept.
    expect(await send(people, 1)).toEqual([]);
    expect(lastOrder(w).checkout_details?.participants).toHaveLength(1);
  });

  it('shows them on the order, sensitive answers only to who can read them', async () => {
    const w = seatsWorld();
    const checkoutId = dates(w, { participants });
    await w.confirm(
      (await w.pay(checkoutId, { selection: pick('sat', 2), participants: people })).session_token,
    );
    const { id } = lastOrder(w);
    const read = (actor?: typeof VIEWER_ACTOR) =>
      w.t.op('orders.get', { id }, actor).checkout_details?.participants[0];
    expect(read()).toMatchObject({
      item: 'Sabato',
      answers: [{ value: 'Anna' }, {}, { value: 'Noci' }],
    });
    expect(JSON.stringify(read(VIEWER_ACTOR))).not.toContain('Noci');
  });

  it('exports one row per person, and what was bought when nobody is listed', async () => {
    const w = seatsWorld();
    const checkoutId = dates(w, { participants: { ...participants, items: ['sat'] } });
    await w.confirm(
      (await w.pay(checkoutId, { selection: pick('sat', 2), participants: people })).session_token,
    );
    await w.confirm((await w.pay(checkoutId, { selection: pick('sun', 3) })).session_token);
    // Still paying: not a participant yet.
    await w.pay(checkoutId, { selection: pick('sat', 1), participants: [people[0]!] });
    const scope = { checkoutId, filter: {} };
    expect(w.t.op('checkouts.participantColumns', scope)).toMatchObject({
      orders: 2,
      person: [{ key: 'name', label: 'Nome' }, { key: 'mail' }, { key: 'allergies' }],
    });
    const { rows, next } = w.t.op('checkouts.participantRows', { ...scope, cursor: null });
    expect(next).toBeNull();
    expect(rows.map((r) => [r.item, r.participant?.['name'] ?? null, r.buyer_email])).toEqual([
      ['Sabato', 'Anna', 'anna@example.test'],
      ['Sabato', '=Bea', 'anna@example.test'],
      ['3 × Domenica', null, 'anna@example.test'],
    ]);
    const masked = w.t.op('checkouts.participantRows', { ...scope, cursor: null }, VIEWER_ACTOR);
    expect(rows[0]?.participant?.['allergies']).toBe('Noci');
    expect(JSON.stringify(masked)).not.toContain('Noci');
  });

  it('erases them with the contact', async () => {
    const w = seatsWorld();
    const checkoutId = dates(w, { participants });
    await w.confirm(
      (await w.pay(checkoutId, { selection: pick('sat', 2), participants: people })).session_token,
    );
    const order = lastOrder(w);
    appTenantOps['contacts.erase'](w.t.ctx(), { contactId: order.contact_id } as never);
    expect(w.t.db.all(`SELECT 1 FROM crm_orders WHERE checkout_details LIKE '%Anna%'`)).toEqual([]);
  });
});

describe('thank-you page', () => {
  it('reads the purchase with its own token, without contacts or sensitive answers', async () => {
    const w = seatsWorld();
    const checkoutId = dates(w, {
      fields: [field('note', 'Note'), field('health', 'Salute', { sensitive: true })],
      participants: {
        enabled: true,
        fields: [field('name', 'Nome'), field('mail', 'Email', { kind: 'email' })],
      },
      settings: { thank_you_details: true, thank_you_url: 'https://example.test/grazie?x=1' },
    });
    const { session_token } = await w.pay(checkoutId, {
      selection: pick('sat'),
      values: { note: 'Ciao', health: 'Segreto' },
      participants: [{ name: 'Anna', mail: 'anna@example.test' }],
    });
    const done = await w.confirm(session_token);
    const url = new URL((done['next'] as { url: string }).url);
    expect(url.searchParams.get('x')).toBe('1');
    const token = url.searchParams.get('amb_order')!;
    expect(token).not.toContain(session_token);
    const summary = await w.call('checkout.summary', { token });
    expect(summary).toMatchObject({
      status: 'paid',
      items: [{ name: 'Sabato', quantity: 1 }],
      answers: [{ label: 'Note', value: 'Ciao' }],
      participants: [{ item: 'Sabato', answers: [{ label: 'Nome', value: 'Anna' }] }],
    });
    // Only that view opens with it, and the session token does not open the view.
    expect(await refusal(w.call('checkout.complete', { token }))).not.toEqual([]);
    expect(await refusal(w.call('checkout.summary', { token: session_token }))).not.toEqual([]);
    w.t.clock.now += 31 * 86_400_000;
    expect(await refusal(w.call('checkout.summary', { token }))).not.toEqual([]);
  });

  it('adds nothing to the address when the option is off', async () => {
    const w = seatsWorld();
    const checkoutId = dates(w, { settings: { thank_you_url: 'https://example.test/grazie' } });
    const done = await w.confirm((await w.pay(checkoutId)).session_token);
    expect(done).toMatchObject({ next: { url: 'https://example.test/grazie' }, summary: null });
  });
});

describe('confirmation email', () => {
  const on = { confirmation_email: { enabled: true, intro: 'Ci vediamo presto' } };
  const due = (w: SeatsWorld) => w.t.op('checkout.dueConfirmations', {}).emails;

  it('goes out once, with the details of the purchase and no Liquid from the buyer', async () => {
    const w = seatsWorld();
    const checkoutId = dates(w, {
      settings: on,
      participants: { enabled: true, fields: [field('name', 'Nome')] },
    });
    const { session_token } = await w.pay(checkoutId, {
      selection: pick('sat'),
      participants: [{ name: 'Anna {{ contact.email }}' }],
    });
    expect(due(w)).toEqual([]);
    await w.confirm(session_token);
    await w.call('checkout.complete', { token: session_token });
    const [email, ...more] = due(w);
    expect(more).toEqual([]);
    const body = JSON.stringify(email?.content.body);
    expect(body).toContain('Ci vediamo presto');
    expect(body).toContain('1 × Sabato');
    expect(body).toContain('Anna contact.email');
    expect(body).not.toContain('{{');
    expect(due(w)).toEqual([]);
  });

  it('fits the mail queue however long the answers are', async () => {
    const w = seatsWorld();
    const keys = 'abcdefghijklmnop'.split('');
    const checkoutId = dates(w, {
      settings: { ...on, allow_quantity: true },
      participants: { enabled: true, fields: keys.map((key) => field(key, key)) },
    });
    const person = Object.fromEntries(keys.map((key) => [key, `${key}${'è'.repeat(180)}`]));
    const { session_token } = await w.pay(checkoutId, {
      selection: pick('sat', 50),
      participants: Array.from({ length: 50 }, () => person),
    });
    await w.confirm(session_token);
    const body = JSON.stringify(due(w)[0]?.content.body);
    expect(new TextEncoder().encode(body).length).toBeLessThan(120_000);
    // What was bought stays, the people that do not fit are cut with a sign.
    expect(body).toContain('50 × Sabato');
    expect(body).toContain('"…"');
  });

  it('waits for the offers, but not forever', async () => {
    const w = seatsWorld();
    const checkoutId = dates(w, {
      offers: [{ key: 'a', ref_id: w.mug, title: 'Tazza' }],
      settings: { ...on, first_offer: 'a' },
    });
    const answered = (await w.pay(checkoutId)).session_token;
    await w.confirm(answered);
    expect(due(w)).toEqual([]);
    await w.call('checkout.offerAccept', { token: answered, offerKey: 'a' });
    const [email] = due(w);
    expect(JSON.stringify(email?.content.body)).toContain('1 × Mug');
    await w.confirm((await w.pay(checkoutId)).session_token);
    expect(due(w)).toEqual([]);
    w.t.clock.now += 16 * 60_000;
    expect(due(w)).toHaveLength(1);
  });

  it('is sent for a bank transfer once the money arrived', async () => {
    const w = seatsWorld();
    const account = w.t.op('bankAccounts.create', {
      label: 'Main',
      holder: 'Demo',
      iban: 'IT60X0542811101000000123456',
    } as never) as { id: string };
    const checkoutId = dates(w, {
      payments: { card: true, bank_transfer: { enabled: true, account_id: account.id } },
      settings: on,
    });
    await w.pay(checkoutId, { payment_method: 'bank_transfer' });
    w.t.clock.now += 86_400_000;
    expect(due(w)).toEqual([]);
    const order = lastOrder(w);
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: order.total_minor, method: 'bank_transfer' },
    } as never);
    expect(due(w)).toHaveLength(1);
  });

  it('is off unless chosen', async () => {
    const w = seatsWorld();
    await w.confirm((await w.pay(dates(w))).session_token);
    w.t.clock.now += 86_400_000;
    expect(due(w)).toEqual([]);
  });
});

describe('order texts in automations', () => {
  it('gives the paid order as text, without sensitive answers', async () => {
    const w = seatsWorld();
    const checkoutId = dates(w, {
      fields: [field('health', 'Salute', { sensitive: true }), field('note', 'Note')],
      participants: { enabled: true, fields: [field('name', 'Nome')] },
    });
    await w.confirm(
      (
        await w.pay(checkoutId, {
          selection: pick('sat', 2),
          values: { health: 'Segreto', note: 'Ciao' },
          participants: [{ name: 'Anna' }, { name: 'Bea' }],
        })
      ).session_token,
    );
    expect(w.t.op('checkout.orderTexts', { orderId: lastOrder(w).id })).toEqual({
      orderItems: '2 × Sabato',
      orderAnswers: 'Note: Ciao',
      orderParticipants: '1. Nome: Anna\n2. Nome: Bea',
    });
  });
});
