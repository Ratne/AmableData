import type { FormField } from '@amable/forms';
import type {
  CheckoutField,
  CheckoutItem,
  CheckoutParticipants,
  CheckoutSettings,
  PriceTier,
} from './schema';

/**
 * Rules shared by the widget and the server (source of truth): quantities,
 * price tiers, fields shown by option and quantity, participants. No Zod here:
 * the widget bundles this file.
 */

export const MAX_QUANTITY = 999;
/** Largest quantity of an option that asks the details of every participant. */
export const MAX_PARTICIPANTS_PER_ITEM = 50;
export const MAX_PARTICIPANTS = 200;

/** An item in the cart. */
export interface PickedItem {
  readonly id: string;
  readonly quantity: number;
}

export interface QuantityRules {
  readonly min_quantity: number;
  readonly max_quantity: number | null;
  readonly quantity_step: number;
}

export function maxQuantity(rules: QuantityRules): number {
  return rules.max_quantity ?? MAX_QUANTITY;
}

/** `min`, `min + step`, `min + 2 × step`… up to `max`. */
export function quantityAllowed(rules: QuantityRules, quantity: number): boolean {
  return (
    Number.isInteger(quantity) &&
    quantity >= rules.min_quantity &&
    quantity <= maxQuantity(rules) &&
    (quantity - rules.min_quantity) % rules.quantity_step === 0
  );
}

/** The closest allowed quantity, not above `quantity` when possible. */
export function fitQuantity(rules: QuantityRules, quantity: number): number {
  const capped = Math.min(
    Math.max(Math.trunc(quantity) || 0, rules.min_quantity),
    maxQuantity(rules),
  );
  return capped - ((capped - rules.min_quantity) % rules.quantity_step);
}

/** Quantity rules of an item, with the cap of the participant details applied. */
export function quantityRulesOf(
  item: Pick<CheckoutItem, 'id' | 'min_quantity' | 'max_quantity' | 'quantity_step'>,
  participants: Pick<CheckoutParticipants, 'enabled' | 'items'>,
): QuantityRules {
  const max =
    participants.enabled && listed(participants.items, item.id)
      ? Math.min(item.max_quantity ?? MAX_PARTICIPANTS_PER_ITEM, MAX_PARTICIPANTS_PER_ITEM)
      : item.max_quantity;
  return { min_quantity: item.min_quantity, max_quantity: max, quantity_step: item.quantity_step };
}

export interface PricedUnits {
  readonly quantity: number;
  readonly unit_price_minor: number;
}

/**
 * Tiered price: units from `from_quantity` on cost the tier price, the ones
 * before keep theirs. Consecutive units at the same price share a group, so
 * quantity × unit price is always exact.
 */
export function tierUnits(
  basePrice: number,
  tiers: readonly PriceTier[],
  quantity: number,
): PricedUnits[] {
  const steps = [
    { from: 1, price: basePrice },
    ...[...tiers]
      .sort((a, b) => a.from_quantity - b.from_quantity)
      .map((tier) => ({ from: tier.from_quantity, price: tier.price_minor })),
  ];
  const out: Array<{ quantity: number; unit_price_minor: number }> = [];
  steps.forEach((step, i) => {
    const until = Math.min(quantity, (steps[i + 1]?.from ?? Infinity) - 1);
    const units = until - step.from + 1;
    if (units <= 0) return;
    const last = out[out.length - 1];
    if (last !== undefined && last.unit_price_minor === step.price) last.quantity += units;
    else out.push({ quantity: units, unit_price_minor: step.price });
  });
  return out;
}

const listed = (ids: readonly string[], id: string): boolean =>
  ids.length === 0 || ids.includes(id);

/** Fields hidden by the options and quantities in the cart (`show_for`). */
export function hiddenBySelection(
  fields: readonly CheckoutField[],
  picked: readonly PickedItem[],
): Set<string> {
  const out = new Set<string>();
  for (const field of fields) {
    const rule = field.show_for;
    if (rule === null) continue;
    const matching = picked.filter((item) => listed(rule.items, item.id));
    const quantity = matching.reduce((sum, item) => sum + item.quantity, 0);
    if (
      matching.length === 0 ||
      (rule.min_quantity !== null && quantity < rule.min_quantity) ||
      (rule.max_quantity !== null && quantity > rule.max_quantity)
    ) {
      out.add(field.key);
    }
  }
  return out;
}

const UNSEEN_KINDS: ReadonlySet<string> = new Set(['heading', 'html', 'page_break', 'hidden']);

/** A heading whose section holds fields, none of them visible, is left out with them. */
export function withoutEmptyHeadings(
  fields: readonly FormField[],
  visible: ReadonlySet<string>,
): Set<string> {
  const out = new Set(visible);
  fields.forEach((field, i) => {
    if (field.kind !== 'heading') return;
    const rest = fields.slice(i + 1);
    const end = rest.findIndex((f) => f.kind === 'heading' || f.kind === 'page_break');
    const section = (end === -1 ? rest : rest.slice(0, end)).filter(
      (f) => !UNSEEN_KINDS.has(f.kind),
    );
    if (section.length > 0 && !section.some((f) => visible.has(f.key))) out.delete(field.key);
  });
  return out;
}

/** One entry per person: the option they take part in. */
export function participantSlots(
  participants: Pick<CheckoutParticipants, 'enabled' | 'items'>,
  picked: readonly PickedItem[],
): string[] {
  if (!participants.enabled) return [];
  return picked
    .filter((item) => listed(participants.items, item.id))
    .flatMap((item) => Array.from({ length: item.quantity }, () => item.id));
}

/** Codes the server answers with when a selection cannot be bought (`details[].message`). */
export const UNAVAILABLE_CODES = ['not_open', 'closed', 'sold_out', 'not_enough_seats'] as const;
export type UnavailableCode = (typeof UNAVAILABLE_CODES)[number];

export type AvailabilityState = 'open' | 'before' | 'after' | 'sold_out';

export interface ItemAvailability {
  readonly id: string;
  readonly state: AvailabilityState;
  /** Seats left to show; null: unlimited, or not to be shown (`seats.show`). */
  readonly left: number | null;
}

/** State of the whole checkout from its items (`item_selection` tells how many are needed). */
export function overallState(
  selection: CheckoutSettings['item_selection'],
  items: readonly ItemAvailability[],
): AvailabilityState {
  if (items.length === 0) return 'open';
  const blocked = items.filter((item) => item.state !== 'open');
  if (blocked.length === 0) return 'open';
  if (selection !== 'all' && blocked.length < items.length) return 'open';
  const states = new Set(blocked.map((item) => item.state));
  if (selection === 'all') {
    return states.has('sold_out') ? 'sold_out' : states.has('after') ? 'after' : 'before';
  }
  // Something will still open: say so before "sold out" or "closed".
  return states.has('before') ? 'before' : states.has('sold_out') ? 'sold_out' : 'after';
}
