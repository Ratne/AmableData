import type { Migration } from '../types';

/**
 * Checkout seats, participants, confirmation email, purchase summary and
 * private test purchases. Seats are always counted from the orders: no counter
 * to keep in sync.
 */
export const t0072CheckoutSeats: Migration = {
  id: 72,
  name: 'checkout_seats',
  statements: [
    // Null: unlimited.
    'ALTER TABLE crm_products ADD COLUMN capacity INTEGER CHECK (capacity IS NULL OR capacity >= 0)',
    // Draft: seats held until the payment is closed; unpaid: seats freed after it (null: until cancelled).
    'ALTER TABLE crm_orders ADD COLUMN seats_until INTEGER',
    // Answers and participants of the checkout, with their labels at purchase time (JSON).
    'ALTER TABLE crm_orders ADD COLUMN checkout_details TEXT',
    'ALTER TABLE crm_order_items ADD COLUMN seats_released INTEGER NOT NULL DEFAULT 0 CHECK (seats_released >= 0)',
    'CREATE INDEX crm_orders_seats_until ON crm_orders (seats_until) WHERE seats_until IS NOT NULL',
    'ALTER TABLE crm_checkout_sessions ADD COLUMN tenant_id TEXT',
    'ALTER TABLE crm_checkout_sessions ADD COLUMN summary_hash TEXT',
    'ALTER TABLE crm_checkout_sessions ADD COLUMN confirmation_due_at INTEGER',
    'ALTER TABLE crm_checkout_sessions ADD COLUMN confirmation_sent_at INTEGER',
    'CREATE INDEX crm_checkout_sessions_summary_token ON crm_checkout_sessions (summary_hash) WHERE summary_hash IS NOT NULL',
    'CREATE INDEX crm_checkout_sessions_confirmation ON crm_checkout_sessions (confirmation_due_at) WHERE confirmation_due_at IS NOT NULL',
    'ALTER TABLE crm_checkouts ADD COLUMN test_token_hash TEXT',
    `CREATE TABLE crm_checkout_tests (
      token_hash TEXT PRIMARY KEY,
      summary_hash TEXT NOT NULL,
      checkout_id TEXT NOT NULL,
      intent_id TEXT,
      status TEXT NOT NULL,
      result TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    'CREATE INDEX crm_checkout_tests_summary ON crm_checkout_tests (summary_hash)',
    'CREATE INDEX crm_checkout_tests_expiry ON crm_checkout_tests (expires_at)',
  ],
};
