import type { Migration } from '../types';

/** Preserves pre-sales payment history when the first-customer table is added. */
export const t0063SalesFirstPaymentBackfill: Migration = {
  id: 63,
  name: 'sales_first_payment_backfill',
  statements: [
    `WITH RECURSIVE contact_chain (
       payment_id, source_contact_id, contact_id, merged_into_id, order_id,
       amount_minor, currency, paid_at, depth
     ) AS (
       SELECT p.id, p.contact_id, c.id, c.merged_into_id, p.order_id,
              p.amount_minor, p.currency, p.paid_at, 0
         FROM crm_payments p
         JOIN crm_contacts c ON c.id = p.contact_id
        WHERE p.status = 'succeeded' AND p.amount_minor > 0
       UNION ALL
       SELECT chain.payment_id, chain.source_contact_id, parent.id, parent.merged_into_id,
              chain.order_id, chain.amount_minor, chain.currency, chain.paid_at, chain.depth + 1
         FROM contact_chain chain
         JOIN crm_contacts parent ON parent.id = chain.merged_into_id
        WHERE chain.merged_into_id IS NOT NULL AND chain.depth < 10
     ), roots AS (
       SELECT payment_id, source_contact_id, contact_id, order_id, amount_minor, currency, paid_at,
              ROW_NUMBER() OVER (PARTITION BY contact_id ORDER BY paid_at, payment_id) AS position
         FROM contact_chain WHERE merged_into_id IS NULL
     )
     INSERT OR IGNORE INTO crm_sales_first_payments
       (contact_id, payment_id, order_id, amount_minor, currency, paid_at, seller_id, group_id, recorded_at)
     SELECT roots.contact_id, roots.payment_id, roots.order_id, roots.amount_minor, roots.currency,
            roots.paid_at, COALESCE(history.user_id, contact.owner_id), history.group_id, roots.paid_at
       FROM roots
       JOIN crm_contacts contact ON contact.id = roots.contact_id AND contact.deleted_at IS NULL
       LEFT JOIN crm_sales_assignment_history history ON history.id = (
         SELECT candidate.id FROM crm_sales_assignment_history candidate
          WHERE candidate.contact_id = roots.source_contact_id
            AND candidate.started_at <= roots.paid_at
            AND (candidate.ended_at IS NULL OR candidate.ended_at > roots.paid_at)
          ORDER BY candidate.started_at DESC, candidate.id DESC LIMIT 1
       )
      WHERE roots.position = 1`,
  ],
};
