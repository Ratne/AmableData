import { checkoutDefinitionSchema } from '@amable/checkout';
import type { OrderItem, Product } from '@amable/api-types';
import { describe, expect, it, vi } from 'vitest';
import {
  previewAvailability,
  previewCheckoutConfig,
} from '../../src/features/commerce/components/checkout-preview';
import { withoutItem } from '../../src/features/commerce/components/checkout-sections/items';
import {
  seatGroups,
  spreadSeats,
} from '../../src/features/commerce/components/release-seats-dialog';

vi.mock('@amable/checkout/bundle', () => ({ CHECKOUT_WIDGET_BUNDLE: '' }));

const product = (id: string, extra: Partial<Product> = {}): Product =>
  ({
    id,
    name: id,
    description: 'Catalog description',
    price_minor: 9000,
    currency: 'EUR',
    capacity: null,
    seats_sold: null,
    seats_held: null,
    plans: [],
    ...extra,
  }) as unknown as Product;

const definition = checkoutDefinitionSchema.parse({
  items: [
    { id: 'sat', kind: 'product', ref_id: 'sat', opens_at: '2030-01-01T10:00' },
    { id: 'sun', kind: 'product', ref_id: 'sun', description: 'Own text', max_quantity: 4 },
  ],
  fields: [
    {
      id: 'f1',
      key: 'group',
      kind: 'text',
      label: 'Group',
      show_for: { items: ['sat', 'sun'], min_quantity: 2, max_quantity: null },
    },
  ],
  participants: {
    enabled: true,
    items: ['sat'],
    fields: [{ id: 'p1', key: 'name', kind: 'text', label: 'Name' }],
  },
  settings: { item_selection: 'one', allow_quantity: true, seats: { show: 'low' } },
});
const products = [
  product('sat', { capacity: 60, seats_sold: 54, seats_held: 2 }),
  product('sun', { capacity: 60, seats_sold: 10, seats_held: 0 }),
];

describe('checkout editor', () => {
  it('previews what the public page shows', () => {
    const config = previewCheckoutConfig('co', 'Course', 'acme', 'EUR', definition, products);
    // An empty description stays empty: the one of the product is not used.
    expect(config.items.map((i) => i.description)).toEqual(['', 'Own text']);
    expect(config.items.map((i) => i.max_quantity)).toEqual([50, 4]);
    // Always on sale in the preview, whatever the opening time.
    expect(config.items[0]?.sales.opens_at).toBeNull();
    expect(config.sales.hold_minutes).toBe(30);
    for (const hidden of ['sales', 'seats', 'confirmation_email', 'allowed_domains']) {
      expect(config.settings).not.toHaveProperty(hidden);
    }
  });

  it('shows the seats left following the seats settings', () => {
    expect(previewAvailability(definition, products).items).toEqual([
      { id: 'sat', state: 'open', left: 4 },
      { id: 'sun', state: 'open', left: null },
    ]);
    const full = [product('sat', { capacity: 2, seats_sold: 2, seats_held: 0 })];
    expect(previewAvailability(definition, full).items[0]).toEqual({
      id: 'sat',
      state: 'sold_out',
      left: 0,
    });
  });

  it('removing an option leaves a checkout that can be saved', () => {
    const next = withoutItem(definition, 'sat');
    expect(next.items.map((i) => i.id)).toEqual(['sun']);
    expect(next.fields[0]?.show_for?.items).toEqual(['sun']);
    expect(next.participants.items).toEqual([]);
    expect(checkoutDefinitionSchema.safeParse(next).success).toBe(true);
  });

  it('frees the seats of an option split by tiered prices together', () => {
    const line = (id: string, name: string, quantity: number) =>
      ({ id, name, quantity, product_id: 'p', seats_released: 0 }) as OrderItem;
    const [sat, sun] = seatGroups([line('a', 'Sat', 1), line('b', 'Sat', 2), line('c', 'Sun', 1)]);
    expect(spreadSeats(sat!, 2)).toEqual([
      { item_id: 'a', released: 1 },
      { item_id: 'b', released: 1 },
    ]);
    expect(spreadSeats(sun!, 0)).toEqual([{ item_id: 'c', released: 0 }]);
  });
});
