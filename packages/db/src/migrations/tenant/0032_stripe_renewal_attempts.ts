import type { Migration } from '../types';

export const t0032StripeRenewalAttempts: Migration = {
  id: 32,
  name: 'stripe_renewal_attempts',
  statements: [
    `CREATE TABLE stripe_renewal_attempts (
      order_id TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      subscription_id TEXT NOT NULL,
      billing_period_start INTEGER NOT NULL,
      request_hash TEXT NOT NULL,
      receipt_email_enc TEXT,
      started_at INTEGER NOT NULL,
      stripe_intent_id TEXT,
      reconcile_at INTEGER,
      PRIMARY KEY (order_id, attempt)
    )`,
    `CREATE INDEX idx_stripe_renewal_attempts_period
     ON stripe_renewal_attempts(subscription_id, billing_period_start, order_id)`,
  ],
};
