import type {
  CheckoutAvailability,
  PublicCheckoutConfig,
  PublicCheckoutItem,
  Quote,
  QuoteLine,
} from '../public';
import { fitQuantity, maxQuantity, tierUnits, type PickedItem, type PricedUnits } from '../rules';

/** What the buyer picked, before the server prices it. */
export interface Selection {
  items: string[];
  quantities: Record<string, number>;
  bumps: string[];
}

export function initialSelection(config: PublicCheckoutConfig): Selection {
  const items =
    config.settings.item_selection === 'one'
      ? [(config.items.find((i) => i.preselected) ?? config.items[0])?.id ?? ''].filter(
          (id) => id !== '',
        )
      : config.settings.item_selection === 'any'
        ? config.items.filter((i) => i.preselected).map((i) => i.id)
        : config.items.map((i) => i.id);
  return { items, quantities: {}, bumps: config.bumps.filter((b) => b.checked).map((b) => b.id) };
}

export function quantityOf(selection: Selection, item: PublicCheckoutItem): number {
  return selection.quantities[item.id] ?? item.quantity;
}

export function pickedItems(config: PublicCheckoutConfig, selection: Selection): PickedItem[] {
  return config.items
    .filter((item) => selection.items.includes(item.id))
    .map((item) => ({ id: item.id, quantity: quantityOf(selection, item) }));
}

export function pricedUnits(item: PublicCheckoutItem, quantity: number): PricedUnits[] {
  return tierUnits(
    item.unit_price_minor,
    item.recurring === null ? item.price_tiers : [],
    quantity,
  );
}

export function unitsTotal(units: readonly PricedUnits[]): number {
  return units.reduce((sum, u) => sum + u.quantity * u.unit_price_minor, 0);
}

/** Quantity one step away; the same one when there is none. */
export function steppedQuantity(
  item: PublicCheckoutItem,
  quantity: number,
  direction: 1 | -1,
  left: number | null,
): number {
  const next = quantity + direction * item.quantity_step;
  const max = Math.min(maxQuantity(item), left ?? Infinity);
  return next < item.min_quantity || (direction === 1 && next > max) ? quantity : next;
}

export function typedQuantity(item: PublicCheckoutItem, text: string, left: number | null): number {
  const max = Math.max(item.min_quantity, Math.min(maxQuantity(item), left ?? Infinity));
  return fitQuantity({ ...item, max_quantity: max }, Number(text));
}

/**
 * The selection without what cannot be bought any more. An option the buyer
 * chose is never swapped for another one; the one picked by the page is.
 */
export function sellable(
  config: PublicCheckoutConfig,
  selection: Selection,
  availability: CheckoutAvailability,
  chosenByBuyer: boolean,
): Selection {
  const bumps = selection.bumps.filter((id) => !availability.sold_out_bumps.includes(id));
  const { item_selection } = config.settings;
  if (item_selection === 'all') return { ...selection, bumps };
  const open = availability.items.filter((i) => i.state === 'open').map((i) => i.id);
  const items = selection.items.filter((id) => open.includes(id));
  if (items.length === 0 && item_selection === 'one' && !chosenByBuyer)
    items.push(...open.slice(0, 1));
  return { ...selection, items, bumps };
}

/** Before (or without) the server quote: list prices, no promo nor taxes. */
export function localQuote(config: PublicCheckoutConfig, selection: Selection): Quote {
  const lines: QuoteLine[] = [];
  let recurring: Quote['recurring'] = null;
  const line = (name: string, amount: number, quantity: number, kind: QuoteLine['kind']) =>
    lines.push({
      name,
      quantity,
      subtotal_minor: amount,
      discount_minor: 0,
      total_minor: amount,
      kind,
    });
  for (const item of config.items) {
    if (!selection.items.includes(item.id)) continue;
    const quantity = quantityOf(selection, item);
    const amount = unitsTotal(pricedUnits(item, quantity));
    const r = item.recurring;
    if (r !== null) {
      recurring = {
        amount_minor: amount,
        interval: r.interval,
        interval_count: r.interval_count,
        trial_days: r.trial_days,
        discounted_periods: null,
        discounted_amount_minor: null,
      };
      if (r.trial_days > 0) line(item.name, 0, quantity, 'trial');
      else line(item.name, amount, quantity, 'item');
      if (r.setup_fee_minor > 0) line(item.name, r.setup_fee_minor, 1, 'setup_fee');
    } else line(item.name, amount, quantity, 'item');
  }
  for (const bump of config.bumps) {
    if (selection.bumps.includes(bump.id))
      line(bump.title, bump.unit_price_minor * bump.quantity, bump.quantity, 'bump');
  }
  const total = lines.reduce((sum, l) => sum + l.total_minor, 0);
  return {
    currency: config.currency,
    lines,
    subtotal_minor: total,
    discount_minor: 0,
    tax_minor: 0,
    prices_include_vat: config.settings.billing_enabled,
    total_minor: total,
    recurring,
    promo: null,
    discounts: [],
  };
}
