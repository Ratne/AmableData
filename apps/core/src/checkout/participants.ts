import type { OrderAnswer, ParticipantsExportQuery } from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import type { SqlValue } from '../crm/db/sql';
import { displayName } from '../crm/contacts';
import { toIso } from '../crm/util';
import { orderDetailsForApi } from '../commerce/serialize';
import { purchasedItems } from './details';

/** Participants of the purchases of a checkout, a page of orders at a time (CSV export). */

const PAGE_ORDERS = 200;

interface Scope {
  checkoutId: string;
  filter: ParticipantsExportQuery;
}

function where({ checkoutId, filter }: Scope): { sql: string; params: SqlValue[] } {
  const sql = [
    `o.checkout_id = ?`,
    `o.deleted_at IS NULL`,
    `o.status <> 'draft'`,
    'o.parent_order_id IS NULL',
  ];
  const params: SqlValue[] = [checkoutId];
  if (filter.order_id !== undefined) {
    sql.push('o.id = ?');
    params.push(filter.order_id);
  }
  if (filter.status !== undefined) {
    sql.push('o.status = ?');
    params.push(filter.status);
  }
  if (filter.product_id !== undefined) {
    sql.push(
      'EXISTS (SELECT 1 FROM crm_order_items i WHERE i.order_id = o.id AND i.product_id = ?)',
    );
    params.push(filter.product_id);
  }
  return { sql: sql.join(' AND '), params };
}

export interface AnswerColumn {
  key: string;
  label: string;
}

/** Columns of the answers found in the orders, labelled as in the latest purchase. */
export function participantColumns(
  ctx: CrmContext,
  input: Scope,
): { orders: number; order: AnswerColumn[]; person: AnswerColumn[] } {
  const { sql, params } = where(input);
  const columns = (from: string): AnswerColumn[] =>
    ctx.db
      .all<AnswerColumn & { latest: number }>(
        `SELECT a.value ->> '$.key' AS key, a.value ->> '$.label' AS label, MAX(o.created_at) AS latest
         FROM crm_orders o, ${from} a
         WHERE ${sql} AND o.checkout_details IS NOT NULL
         GROUP BY a.value ->> '$.key' ORDER BY MIN(a.key), key`,
        ...params,
      )
      .map(({ key, label }) => ({ key, label }));
  return {
    orders:
      ctx.db.all<{ n: number }>(`SELECT COUNT(*) AS n FROM crm_orders o WHERE ${sql}`, ...params)[0]
        ?.n ?? 0,
    order: columns(`json_each(o.checkout_details, '$.answers')`),
    person: columns(
      `json_each(o.checkout_details, '$.participants') p, json_each(p.value, '$.answers')`,
    ),
  };
}

export interface ParticipantRow {
  order_number: string;
  order_date: string;
  status: string;
  /** The option of the participant, or everything bought when nobody is listed. */
  item: string;
  buyer_name: string;
  buyer_email: string;
  buyer_phone: string;
  answers: Record<string, string>;
  /** Null: the order lists no participants. */
  participant: Record<string, string> | null;
}

const valuesOf = (answers: readonly OrderAnswer[]): Record<string, string> =>
  Object.fromEntries(answers.map((answer) => [answer.key, answer.value]));

export function participantRows(
  ctx: CrmContext,
  input: Scope & { cursor: { at: number; id: string } | null },
): { rows: ParticipantRow[]; next: { at: number; id: string } | null } {
  const { sql, params } = where(input);
  const orders = ctx.db.all<{
    id: string;
    number: string;
    order_date: number;
    status: string;
    created_at: number;
    checkout_details: string | null;
    given_name: string | null;
    family_name: string | null;
    email: string | null;
    phone: string | null;
  }>(
    `SELECT o.id, o.number, o.order_date, o.status, o.created_at, o.checkout_details,
       c.given_name, c.family_name, c.primary_email AS email, c.primary_phone AS phone
     FROM crm_orders o LEFT JOIN crm_contacts c ON c.id = o.contact_id
     WHERE ${sql} AND (? IS NULL OR o.created_at > ? OR (o.created_at = ? AND o.id > ?))
     ORDER BY o.created_at, o.id LIMIT ?`,
    ...params,
    input.cursor?.at ?? null,
    input.cursor?.at ?? null,
    input.cursor?.at ?? null,
    input.cursor?.id ?? null,
    PAGE_ORDERS,
  );
  const last = orders[orders.length - 1];
  return {
    rows: orders.flatMap((order): ParticipantRow[] => {
      const details = orderDetailsForApi(ctx, order);
      const base = {
        order_number: order.number,
        order_date: toIso(order.order_date),
        status: order.status,
        buyer_name: displayName(order),
        buyer_email: order.email ?? '',
        buyer_phone: order.phone ?? '',
        answers: valuesOf(details?.answers ?? []),
      };
      const people = details?.participants ?? [];
      if (people.length > 0)
        return people.map((person) => ({
          ...base,
          item: person.item,
          participant: valuesOf(person.answers),
        }));
      const item = purchasedItems(ctx, [order.id])
        .map((i) => `${String(i.quantity)} × ${i.name}`)
        .join(', ');
      return [{ ...base, item, participant: null }];
    }),
    next:
      orders.length === PAGE_ORDERS && last !== undefined
        ? { at: last.created_at, id: last.id }
        : null,
  };
}
