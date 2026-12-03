import type { Migration } from '../types';

/**
 * Orders scheduled by the runner without a ledger may already have a charge at
 * Stripe that was never recorded here. They wait for a verified event or a
 * manual payment; later billing periods are charged normally. With an attempt
 * already counted, every remaining one is held: the counted charge can still
 * succeed after a later attempt fails.
 */
export const t0034HoldLegacyRenewals: Migration = {
  id: 34,
  name: 'hold_legacy_renewals',
  statements: [
    `INSERT INTO stripe_renewal_attempts
       (order_id, attempt, subscription_id, billing_period_start, request_hash, started_at, reconcile_at)
     SELECT id, n.attempt, subscription_id, billing_period_start, 'legacy-unverified',
       unixepoch() * 1000, unixepoch() * 1000
     FROM crm_orders JOIN (SELECT 1 AS attempt UNION ALL SELECT 2 UNION ALL SELECT 3) n
       ON n.attempt = auto_charge_attempts + 1 OR (auto_charge_attempts > 0 AND n.attempt > auto_charge_attempts)
     WHERE next_charge_at IS NOT NULL AND subscription_id IS NOT NULL AND billing_period_start IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM stripe_renewal_attempts a WHERE a.order_id = crm_orders.id)`,
    `UPDATE crm_orders SET next_charge_at = NULL
     WHERE id IN (SELECT order_id FROM stripe_renewal_attempts WHERE request_hash = 'legacy-unverified')`,
  ],
};
