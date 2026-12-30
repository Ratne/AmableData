import type { PublicCheckoutConfig, PublicSalesWindow } from '../src/public';
import { quantityRulesOf } from '../src/rules';
import { checkoutDefinitionSchema, type CheckoutDefinitionInput } from '../src/schema';

export const noWindow: PublicSalesWindow = {
  opens_at: null,
  closes_at: null,
  before_message: '',
  after_message: '',
};

/** The configuration the server sends for a definition, every item at 90.00. */
export function publicConfig(
  input: CheckoutDefinitionInput,
  extra: Partial<PublicCheckoutConfig> = {},
): PublicCheckoutConfig {
  const d = checkoutDefinitionSchema.parse(input);
  return {
    id: 'co_1',
    name: 'Launch',
    tenant: 'acme',
    currency: 'EUR',
    items: d.items.map((item) => ({
      id: item.id,
      kind: item.kind,
      name: item.label,
      description: item.description,
      image_url: '',
      unit_price_minor: item.price_minor ?? 9000,
      quantity: item.quantity,
      preselected: item.preselected,
      recurring: null,
      ...quantityRulesOf(item, d.participants),
      price_tiers: item.price_tiers,
      sales: noWindow,
    })),
    bumps: [],
    fields: d.fields,
    participants: d.participants,
    contact: d.contact,
    settings: d.settings,
    sales: { ...noWindow, timezone: 'Europe/Rome', sold_out_message: '', hold_minutes: null },
    live: false,
    test: false,
    style: d.style,
    offers_enabled: false,
    stripe_publishable_key: null,
    payments: {
      card: false,
      bank_transfer: true,
      card_flow: 'redirect',
      stripe_methods: d.payments.stripe_methods,
    },
    ...extra,
  };
}
