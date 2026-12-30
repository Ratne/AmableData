import { zonedToUtc } from '@amable/booking';
import {
  overallState,
  type AvailabilityState,
  type CheckoutAvailability,
  type CheckoutDefinition,
  type ItemAvailability,
  type PublicSalesWindow,
  type UnavailableCode,
} from '@amable/checkout';
import type { CrmContext } from '../crm/context';
import { chunks, placeholders } from '../crm/db/sql';
import { invalidMany } from '../crm/errors';
import type { ProductRow } from '../commerce/catalog';
import type { OrderRow } from '../commerce/rows';
import type { Cart, ResolvedCatalog, ResolvedEntry } from './pricing';

/**
 * What a checkout can sell right now: opening and closing times, and the seats
 * of the products with a capacity. Seats are counted from the orders, never
 * kept in a counter, and the check runs in the same TenantDb transaction that
 * writes the order: two buyers can never take the last seat.
 */

const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;
/** Shortest life Stripe accepts for a hosted page (30 minutes), with a margin for the request. */
const MIN_HOSTED_HOLD_MS = 31 * MINUTE_MS;

// -------------------------------------------------------------- sales windows

/** Instant of a wall-clock time (`2027-03-20T10:00`) in a time zone. */
function instantOf(local: string | null, timeZone: string): number | null {
  if (local === null) return null;
  const [date = '', time = ''] = local.split('T');
  const [y = 0, m = 0, d = 0] = date.split('-').map(Number);
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return zonedToUtc({ y, m, d }, hour * 60 + minute, timeZone);
}

export function publicWindow(
  sales: {
    opens_at: string | null;
    closes_at: string | null;
    before_message: string;
    after_message: string;
  },
  timeZone: string,
): PublicSalesWindow {
  return {
    opens_at: instantOf(sales.opens_at, timeZone),
    closes_at: instantOf(sales.closes_at, timeZone),
    before_message: sales.before_message,
    after_message: sales.after_message,
  };
}

type Window = Pick<PublicSalesWindow, 'opens_at' | 'closes_at'>;

function windowState(w: Window, now: number): 'open' | 'before' | 'after' {
  if (w.opens_at !== null && now < w.opens_at) return 'before';
  return w.closes_at !== null && now >= w.closes_at ? 'after' : 'open';
}

/** The checkout window first, then the one of the item. */
function itemWindowState(
  d: CheckoutDefinition,
  itemId: string,
  now: number,
): 'open' | 'before' | 'after' {
  const { timezone, ...sales } = d.settings.sales;
  const whole = windowState(publicWindow(sales, timezone), now);
  const item = d.items.find((i) => i.id === itemId);
  return whole !== 'open' || item === undefined
    ? whole
    : windowState(publicWindow(item, timezone), now);
}

function hasSalesWindows(d: CheckoutDefinition): boolean {
  return [d.settings.sales, ...d.items].some((w) => w.opens_at !== null || w.closes_at !== null);
}

// ---------------------------------------------------------------------- seats

/**
 * Orders holding seats: paid ones, unpaid ones until `seats_until` (null:
 * until cancelled) and drafts while their payment can still go through
 * (`seats_until` is only cleared once Stripe closed it).
 */
const HOLDS_SEATS = `o.deleted_at IS NULL AND (
  o.status IN ('paid', 'partially_paid')
  OR (o.status = 'unpaid' AND (o.seats_until IS NULL OR o.seats_until > ?))
  OR (o.status = 'draft' AND o.seats_until IS NOT NULL))`;

export interface SeatUse {
  sold: number;
  /** Purchases being paid. */
  held: number;
}

/** Seats in use per product. Subscriptions and setup fees take none. */
export function seatsInUse(
  ctx: CrmContext,
  productIds: readonly string[],
  exceptOrderId: string | null = null,
): Map<string, SeatUse> {
  const out = new Map<string, SeatUse>(productIds.map((id) => [id, { sold: 0, held: 0 }]));
  const read = (ids: string[]) =>
    ctx.db.all<{ product_id: string; held: number; seats: number }>(
      `SELECT i.product_id, o.status = 'draft' AS held, SUM(MAX(i.quantity - i.seats_released, 0)) AS seats
     FROM crm_order_items i JOIN crm_orders o ON o.id = i.order_id
     WHERE i.product_id IN (${placeholders(ids.length)}) AND i.plan_id IS NULL AND o.id IS NOT ? AND ${HOLDS_SEATS}
     GROUP BY i.product_id, held`,
      ...ids,
      exceptOrderId,
      ctx.now(),
    );
  for (const row of chunks([...out.keys()]).flatMap(read)) {
    const use = out.get(row.product_id);
    if (use !== undefined) use[row.held === 1 ? 'held' : 'sold'] += row.seats;
  }
  return out;
}

/** Free seats of the products with a capacity (the others are left out). */
export function seatsLeft(
  ctx: CrmContext,
  products: ReadonlyArray<Pick<ProductRow, 'id' | 'capacity'>>,
  exceptOrderId: string | null = null,
): Map<string, number> {
  const limited = new Map<string, number>();
  for (const p of products) if (p.capacity !== null) limited.set(p.id, p.capacity);
  const use = seatsInUse(ctx, [...limited.keys()], exceptOrderId);
  return new Map(
    [...limited].map(([id, capacity]) => {
      const { sold, held } = use.get(id) ?? { sold: 0, held: 0 };
      return [id, Math.max(0, capacity - sold - held)];
    }),
  );
}

/** Seats the lines of a purchase take, per product. */
export function seatsWanted(
  lines: ReadonlyArray<{
    productId: string | null;
    planId: string | null;
    seatless?: boolean;
    quantity: number;
  }>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) {
    if (l.productId === null || l.planId !== null || l.seatless === true) continue;
    out.set(l.productId, (out.get(l.productId) ?? 0) + l.quantity);
  }
  return out;
}

const refuse = (path: string, code: UnavailableCode): never => {
  throw invalidMany([{ path, message: code }]);
};

/** Refuses a purchase of more seats than the free ones. True: some product has a capacity. */
export function assertSeats(
  ctx: CrmContext,
  entries: readonly ResolvedEntry[],
  lines: Parameters<typeof seatsWanted>[0],
  exceptOrderId: string | null,
): boolean {
  const left = seatsLeft(
    ctx,
    entries.map((e) => e.product),
    exceptOrderId,
  );
  const wanted = seatsWanted(lines);
  let limited = false;
  for (const [productId, free] of left) {
    const seats = wanted.get(productId) ?? 0;
    if (seats === 0) continue;
    limited = true;
    if (seats > free) refuse('selection.seats', free === 0 ? 'sold_out' : 'not_enough_seats');
  }
  return limited;
}

/**
 * Refuses what is not on sale now. `startedAt`: a purchase opened before the
 * closing time can still be completed for as long as its seats are reserved.
 */
export function assertOnSale(
  ctx: CrmContext,
  d: CheckoutDefinition,
  cart: Pick<Cart, 'items'>,
  startedAt: number | null,
): void {
  for (const item of cart.items) {
    const state = saleState(ctx, d, item.id, startedAt);
    if (state !== 'open') refuse('selection.items', state === 'before' ? 'not_open' : 'closed');
  }
}

/** On sale now, or when the purchase started if its seats are still reserved. */
function saleState(
  ctx: CrmContext,
  d: CheckoutDefinition,
  itemId: string,
  startedAt: number | null,
): 'open' | 'before' | 'after' {
  const now = ctx.now();
  const grace = d.settings.seats.hold_minutes * MINUTE_MS;
  const kept =
    startedAt !== null &&
    now < startedAt + grace &&
    itemWindowState(d, itemId, startedAt) === 'open';
  return kept ? 'open' : itemWindowState(d, itemId, now);
}

/** Until when the seats of a purchase stay reserved while it is paid. */
export function holdUntil(ctx: CrmContext, d: CheckoutDefinition, hosted: boolean): number {
  const hold = d.settings.seats.hold_minutes * MINUTE_MS;
  return ctx.now() + (hosted ? Math.max(hold, MIN_HOSTED_HOLD_MS) : hold);
}

/** Order placed with a bank transfer: seats kept for the days of the checkout, or until cancelled. */
export function keepSeatsForTransfer(
  ctx: CrmContext,
  d: CheckoutDefinition,
  orderId: string,
): void {
  const days = d.settings.seats.bank_transfer_days;
  setSeatsUntil(ctx, orderId, days === null ? null : ctx.now() + days * DAY_MS);
}

export function setSeatsUntil(ctx: CrmContext, orderId: string, until: number | null): void {
  ctx.db.run(`UPDATE crm_orders SET seats_until = ? WHERE id = ?`, until, orderId);
}

/**
 * Partial refund of a checkout set to free seats in proportion: as many seats
 * as the refunded amount pays for. Seats freed by hand are never taken back.
 */
export function releaseRefundedSeats(
  ctx: CrmContext,
  order: OrderRow,
  d: CheckoutDefinition,
): void {
  if (d.settings.seats.partial_refund !== 'proportional') return;
  let refunded = order.refunded_minor;
  const lines = ctx.db.all<{
    id: string;
    quantity: number;
    total_minor: number;
    seats_released: number;
  }>(
    `SELECT i.id, i.quantity, i.total_minor, i.seats_released
     FROM crm_order_items i JOIN crm_products p ON p.id = i.product_id
     WHERE i.order_id = ? AND i.plan_id IS NULL AND p.capacity IS NOT NULL AND i.total_minor > 0
     ORDER BY CAST(i.total_minor AS REAL) / i.quantity DESC, i.position`,
    order.id,
  );
  for (const line of lines) {
    // Seats of a line cost the same within a cent: compare whole amounts, not rounded shares.
    let seats = 0;
    while (
      seats < line.quantity &&
      Math.floor((line.total_minor * (seats + 1)) / line.quantity) <= refunded
    )
      seats += 1;
    if (seats === 0) continue;
    refunded -= Math.floor((line.total_minor * seats) / line.quantity);
    if (seats > line.seats_released)
      ctx.db.run(`UPDATE crm_order_items SET seats_released = ? WHERE id = ?`, seats, line.id);
  }
}

// --------------------------------------------------------------- availability

/** Something opens, closes or can sell out: the page reads the availability. */
export function isLive(d: CheckoutDefinition, catalog: ResolvedCatalog): boolean {
  return (
    hasSalesWindows(d) ||
    [...catalog.items, ...catalog.bumps].some((e) => e.plan === null && e.product.capacity !== null)
  );
}

/**
 * `ignoreWindows`: private test link, where nothing is closed yet or any more.
 * `purchase`: the one the buyer is paying, whose seats are still theirs.
 */
export function availabilityOf(
  ctx: CrmContext,
  d: CheckoutDefinition,
  catalog: ResolvedCatalog,
  ignoreWindows: boolean,
  purchase: { order_id: string | null; created_at: number } | null,
): CheckoutAvailability {
  const { show, low_threshold } = d.settings.seats;
  const entries = [...catalog.items, ...catalog.bumps].filter((e) => e.plan === null);
  const left = seatsLeft(
    ctx,
    entries.map((e) => e.product),
    purchase?.order_id ?? null,
  );
  const needed = (entry: ResolvedEntry): number =>
    d.settings.allow_quantity ? entry.minQuantity : entry.quantity;
  const items: ItemAvailability[] = catalog.items.map((entry) => {
    const free = entry.plan === null ? left.get(entry.product.id) : undefined;
    const window = ignoreWindows
      ? 'open'
      : saleState(ctx, d, entry.id, purchase?.created_at ?? null);
    const state: AvailabilityState =
      window !== 'open' ? window : free !== undefined && free < needed(entry) ? 'sold_out' : 'open';
    const shown =
      free !== undefined && (show === 'always' || (show === 'low' && free <= low_threshold));
    return { id: entry.id, state, left: shown ? free : null };
  });
  const state = overallState(d.settings.item_selection, items);
  // One product sold by several items: together they may need more seats than each alone.
  const together = seatsWanted(
    catalog.items.map((e) => ({
      productId: e.product.id,
      planId: e.plan?.id ?? null,
      quantity: needed(e),
    })),
  );
  const fits =
    d.settings.item_selection !== 'all' ||
    [...together].every(([id, seats]) => seats <= (left.get(id) ?? Infinity));
  return {
    state: state === 'open' && !fits ? 'sold_out' : state,
    items,
    sold_out_bumps: catalog.bumps
      .filter((bump) => (left.get(bump.product.id) ?? Infinity) < bump.quantity)
      .map((bump) => bump.id),
  };
}
