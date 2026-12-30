/**
 * @amable/checkout — checkout definition schema (items, custom fields, order
 * bumps, post-purchase offer chain), public widget types, widget strings and
 * the edge ↔ core gateway op types. The embeddable preact widget lives in
 * `src/widget` and ships prebuilt through `@amable/checkout/bundle`.
 */

export * from './schema';
export * from './public';
export * from './rules';
export * from './strings';
export * from './countries';
export * from './payment-methods';
export type { CheckoutGatewayOps } from './gateway';
export {
  CHECKOUT_GATEWAY_OPS,
  OFFER_RETURN_PARAM,
  SESSION_PARAM,
  SUMMARY_PARAM,
  TEST_PARAM,
} from './gateway';
