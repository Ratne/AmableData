import type {
  SalesAnalytics,
  SalesAnalyticsQuery,
  SalesCallReportPage,
  SalesCallReportQuery,
} from '@amable/api-types';
import type { CrmContext } from './context';
import { CrmError, invalid, notFound } from './errors';
import { assertSalesEnabled, getSalesSettings, salesGroupScopeOwnerIds } from './sales-groups';
import { parseIsoMs, toIso } from './util';

interface ActivityRow {
  attempts: number;
  answered: number;
  durations: number;
  duration_seconds_total: number;
}

interface ConversionRow {
  contacts: number;
  converted: number;
  mature_contacts: number;
  mature_converted: number;
}

interface SalesCallReportRow {
  id: string;
  contact_id: string;
  contact_name: string;
  opportunity_id: string | null;
  seller_id: string;
  group_id: string | null;
  started_at: number;
  outcome: SalesCallReportPage['data'][number]['outcome'];
  duration_seconds: number | null;
}

export function salesAnalytics(ctx: CrmContext, input: SalesAnalyticsQuery): SalesAnalytics {
  const from = parseIsoMs(input.from, 'from');
  const to = parseIsoMs(input.to, 'to');
  if (from >= to) throw invalid('to', 'end of range must follow its start');
  assertSalesEnabled(ctx);
  const sellerScope = ctx.actor.role === 'sales' ? salesGroupScopeOwnerIds(ctx) : null;
  if (
    input.seller_id !== undefined &&
    sellerScope !== null &&
    !sellerScope.includes(input.seller_id)
  ) {
    throw notFound('salesperson', input.seller_id);
  }
  if (input.group_id !== undefined && ctx.actor.role === 'sales') {
    const visible = ctx.db.all<{ present: number }>(
      `SELECT 1 AS present FROM crm_sales_group_members m JOIN crm_sales_groups g ON g.id = m.group_id
        WHERE m.group_id = ? AND m.user_id = ? AND m.active = 1 AND g.enabled = 1 AND g.deleted_at IS NULL`,
      input.group_id,
      ctx.actor.id,
    )[0];
    if (visible === undefined) throw notFound('sales group', input.group_id);
  }

  const filters = ['c.started_at >= ?', 'c.started_at < ?'];
  const params: (string | number)[] = [from, to];
  if (ctx.actor.role === 'sales') {
    if (ctx.actor.id === null) throw new CrmError('forbidden', 'a signed-in seller is required');
    filters.push(`(c.seller_id = ? OR EXISTS (
      SELECT 1 FROM crm_sales_group_members manager
      JOIN crm_sales_groups g ON g.id = manager.group_id
      JOIN crm_sales_group_members member ON member.group_id = manager.group_id
      WHERE manager.user_id = ? AND manager.member_role = 'manager' AND manager.active = 1
        AND member.user_id = c.seller_id AND member.active = 1
        AND member.group_id = c.group_id
        AND g.enabled = 1 AND g.deleted_at IS NULL
    ))`);
    params.push(ctx.actor.id, ctx.actor.id);
  }
  if (input.seller_id !== undefined) {
    filters.push('c.seller_id = ?');
    params.push(input.seller_id);
  }
  if (input.group_id !== undefined) {
    filters.push('c.group_id = ?');
    params.push(input.group_id);
  }
  const where = filters.join(' AND ');
  const activity = ctx.db.all<ActivityRow>(
    `SELECT COUNT(*) AS attempts,
            SUM(CASE WHEN c.outcome IN ('answered', 'callback') THEN 1 ELSE 0 END) AS answered,
            SUM(CASE WHEN c.outcome IN ('answered', 'callback') AND c.duration_seconds > 0 THEN 1 ELSE 0 END) AS durations,
            SUM(CASE WHEN c.outcome IN ('answered', 'callback') AND c.duration_seconds > 0 THEN c.duration_seconds ELSE 0 END) AS duration_seconds_total
       FROM crm_sales_calls c WHERE ${where}`,
    ...params,
  )[0] ?? { attempts: 0, answered: 0, durations: 0, duration_seconds_total: 0 };
  const assignmentFilters = ['first_call_at >= ?', 'first_call_at < ?'];
  const assignmentParams: (string | number)[] = [from, to];
  if (ctx.actor.role === 'sales') {
    assignmentFilters.push(`(seller_id = ? OR EXISTS (
      SELECT 1 FROM crm_sales_group_members manager
      JOIN crm_sales_groups group_row ON group_row.id = manager.group_id
      JOIN crm_sales_group_members member ON member.group_id = manager.group_id
      WHERE manager.user_id = ? AND manager.member_role = 'manager' AND manager.active = 1
        AND member.user_id = first_calls.seller_id AND member.group_id = first_calls.group_id
        AND member.active = 1 AND group_row.enabled = 1 AND group_row.deleted_at IS NULL
    ))`);
    assignmentParams.push(ctx.actor.id ?? '', ctx.actor.id ?? '');
  }
  if (input.seller_id !== undefined) {
    assignmentFilters.push('seller_id = ?');
    assignmentParams.push(input.seller_id);
  }
  if (input.group_id !== undefined) {
    assignmentFilters.push('group_id = ?');
    assignmentParams.push(input.group_id);
  }
  const firstCallAfterAssignment = ctx.db.all<{ count: number; average_seconds: number | null }>(
    `WITH first_calls AS (
       SELECT history.id, history.user_id AS seller_id, history.group_id, history.started_at,
              MIN(call.started_at) AS first_call_at
         FROM crm_sales_assignment_history history
         JOIN crm_sales_calls call ON call.contact_id = history.contact_id
           AND call.seller_id = history.user_id
           AND call.started_at >= history.started_at
           AND (history.ended_at IS NULL OR call.started_at < history.ended_at)
        GROUP BY history.id, history.user_id, history.group_id, history.started_at
     )
     SELECT COUNT(*) AS count, AVG((first_call_at - started_at) / 1000.0) AS average_seconds
       FROM first_calls WHERE ${assignmentFilters.join(' AND ')}`,
    ...assignmentParams,
  )[0] ?? { count: 0, average_seconds: null };
  const now = ctx.now();
  const windowMs = input.cohort_days * 86_400_000;
  const conversion = ctx.db.all<ConversionRow>(
    `WITH cohort AS (
       SELECT c.contact_id, MIN(c.started_at) AS first_call_at
         FROM crm_sales_calls c WHERE ${where}
          AND NOT EXISTS (
            SELECT 1 FROM crm_sales_calls prior
             WHERE prior.contact_id = c.contact_id
               AND (prior.started_at < c.started_at OR (prior.started_at = c.started_at AND prior.id < c.id))
          )
        GROUP BY c.contact_id
     ), eligible AS (
       SELECT cohort.contact_id, cohort.first_call_at, payment.paid_at
         FROM cohort LEFT JOIN crm_sales_first_payments payment ON payment.contact_id = cohort.contact_id
        WHERE payment.paid_at IS NULL OR payment.paid_at >= cohort.first_call_at
     )
     SELECT COUNT(*) AS contacts,
            SUM(CASE WHEN paid_at < first_call_at + ? THEN 1 ELSE 0 END) AS converted,
            SUM(CASE WHEN first_call_at + ? <= ? THEN 1 ELSE 0 END) AS mature_contacts,
            SUM(CASE WHEN first_call_at + ? <= ? AND paid_at < first_call_at + ? THEN 1 ELSE 0 END) AS mature_converted
       FROM eligible`,
    ...params,
    windowMs,
    windowMs,
    now,
    windowMs,
    now,
    windowMs,
  )[0] ?? { contacts: 0, converted: 0, mature_contacts: 0, mature_converted: 0 };
  const paymentFilters = ['payment.paid_at >= ?', 'payment.paid_at < ?'];
  const paymentParams: (string | number)[] = [from, to];
  if (ctx.actor.role === 'sales') {
    paymentFilters.push(`(payment.seller_id = ? OR EXISTS (
      SELECT 1 FROM crm_sales_group_members manager
      JOIN crm_sales_groups group_row ON group_row.id = manager.group_id
      JOIN crm_sales_group_members member ON member.group_id = manager.group_id
      WHERE manager.user_id = ? AND manager.member_role = 'manager' AND manager.active = 1
        AND member.user_id = payment.seller_id AND member.group_id = payment.group_id
        AND member.active = 1 AND group_row.enabled = 1 AND group_row.deleted_at IS NULL
    ))`);
    paymentParams.push(ctx.actor.id ?? '', ctx.actor.id ?? '');
  }
  if (input.seller_id !== undefined) {
    paymentFilters.push('payment.seller_id = ?');
    paymentParams.push(input.seller_id);
  }
  if (input.group_id !== undefined) {
    paymentFilters.push('payment.group_id = ?');
    paymentParams.push(input.group_id);
  }
  const customerSummary = ctx.db.all<{
    customers: number;
    measured: number;
    origin_missing: number;
    average_seconds: number | null;
  }>(
    `WITH first_intake AS (
       SELECT contact_id, MIN(received_at) AS first_received_at
         FROM crm_sales_assignment_requests GROUP BY contact_id
     )
     SELECT COUNT(*) AS customers,
            SUM(CASE WHEN first_intake.first_received_at <= payment.paid_at THEN 1 ELSE 0 END) AS measured,
            SUM(CASE WHEN first_intake.first_received_at IS NULL
                       OR first_intake.first_received_at > payment.paid_at THEN 1 ELSE 0 END) AS origin_missing,
            AVG(CASE WHEN first_intake.first_received_at <= payment.paid_at
                     THEN (payment.paid_at - first_intake.first_received_at) / 1000.0 END) AS average_seconds
       FROM crm_sales_first_payments payment
       LEFT JOIN first_intake ON first_intake.contact_id = payment.contact_id
      WHERE ${paymentFilters.join(' AND ')}`,
    ...paymentParams,
  )[0] ?? { customers: 0, measured: 0, origin_missing: 0, average_seconds: null };
  const wonFilters = ['h.changed_at >= ?', 'h.changed_at < ?', "h.to_status = 'won'"];
  const wonParams: (string | number)[] = [from, to];
  if (input.seller_id !== undefined) {
    wonFilters.push('h.owner_id = ?');
    wonParams.push(input.seller_id);
  }
  if (input.group_id !== undefined) {
    wonFilters.push('h.sales_group_id = ?');
    wonParams.push(input.group_id);
  }
  if (ctx.actor.role === 'sales') {
    wonFilters.push(`(h.owner_id = ? OR EXISTS (
      SELECT 1 FROM crm_sales_group_members manager
      JOIN crm_sales_groups group_row ON group_row.id = manager.group_id
      JOIN crm_sales_group_members member ON member.group_id = manager.group_id
      WHERE manager.user_id = ? AND manager.member_role = 'manager' AND manager.active = 1
        AND member.user_id = h.owner_id AND member.group_id = h.sales_group_id
        AND member.active = 1 AND group_row.enabled = 1 AND group_row.deleted_at IS NULL
    ))`);
    wonParams.push(ctx.actor.id ?? '', ctx.actor.id ?? '');
  }
  const wonOpportunities =
    ctx.db.all<{ count: number }>(
      `SELECT COUNT(DISTINCT h.opportunity_id) AS count FROM crm_opportunity_stage_history h
      WHERE ${wonFilters.join(' AND ')}`,
      ...wonParams,
    )[0]?.count ?? 0;
  const attempts = activity.attempts ?? 0;
  const answered = activity.answered ?? 0;
  const durations = activity.durations ?? 0;
  const totalDuration = activity.duration_seconds_total ?? 0;
  const contacts = conversion.contacts ?? 0;
  const converted = conversion.converted ?? 0;
  const matureContacts = conversion.mature_contacts ?? 0;
  const matureConverted = conversion.mature_converted ?? 0;
  return {
    time_zone: getSalesSettings(ctx).time_zone,
    range: { from: toIso(from) ?? input.from, to: toIso(to) ?? input.to },
    activity: {
      attempts,
      answered,
      response_rate: attempts === 0 ? null : answered / attempts,
      durations,
      duration_missing: Math.max(0, answered - durations),
      duration_seconds_total: totalDuration,
      duration_seconds_average: durations === 0 ? null : totalDuration / durations,
      first_call_after_assignment: {
        count: firstCallAfterAssignment.count,
        average_seconds:
          firstCallAfterAssignment.average_seconds === null
            ? null
            : Math.round(firstCallAfterAssignment.average_seconds),
      },
    },
    conversion: {
      cohort_days: input.cohort_days,
      contacts,
      converted,
      conversion_rate: contacts === 0 ? null : converted / contacts,
      mature_contacts: matureContacts,
      mature_converted: matureConverted,
      mature_conversion_rate: matureContacts === 0 ? null : matureConverted / matureContacts,
      new_customers: customerSummary.customers,
      lead_to_customer: {
        measured: customerSummary.measured ?? 0,
        origin_missing: customerSummary.origin_missing ?? 0,
        average_seconds:
          customerSummary.average_seconds === null
            ? null
            : Math.round(customerSummary.average_seconds),
      },
    },
    won_opportunities: wonOpportunities,
  };
}

/** Paged call detail is restricted to contacts the caller can currently open. */
export function salesCallReport(ctx: CrmContext, input: SalesCallReportQuery): SalesCallReportPage {
  const from = parseIsoMs(input.from, 'from');
  const to = parseIsoMs(input.to, 'to');
  if (from >= to) throw invalid('to', 'end of range must follow its start');
  assertSalesEnabled(ctx);
  const sellerScope = ctx.actor.role === 'sales' ? salesGroupScopeOwnerIds(ctx) : null;
  if (
    input.seller_id !== undefined &&
    sellerScope !== null &&
    !sellerScope.includes(input.seller_id)
  ) {
    throw notFound('salesperson', input.seller_id);
  }
  if (input.group_id !== undefined && ctx.actor.role === 'sales') {
    const visible = ctx.db.all<{ present: number }>(
      `SELECT 1 AS present FROM crm_sales_group_members member
         JOIN crm_sales_groups group_row ON group_row.id = member.group_id
        WHERE member.group_id = ? AND member.user_id = ? AND member.active = 1
          AND group_row.enabled = 1 AND group_row.deleted_at IS NULL`,
      input.group_id,
      ctx.actor.id,
    )[0];
    if (visible === undefined) throw notFound('sales group', input.group_id);
  }

  const filters = ['call.started_at >= ?', 'call.started_at < ?', 'contact.deleted_at IS NULL'];
  const params: (string | number)[] = [from, to];
  if (ctx.actor.role === 'sales') {
    if (ctx.actor.id === null) throw new CrmError('forbidden', 'a signed-in seller is required');
    filters.push(`(contact.owner_id = ? OR EXISTS (
      SELECT 1 FROM crm_sales_group_members manager
      JOIN crm_sales_groups group_row ON group_row.id = manager.group_id
      JOIN crm_sales_group_members member ON member.group_id = manager.group_id
      WHERE manager.user_id = ? AND manager.member_role = 'manager' AND manager.active = 1
        AND member.user_id = contact.owner_id AND member.active = 1
        AND member.group_id = call.group_id
        AND group_row.enabled = 1 AND group_row.deleted_at IS NULL
    ))`);
    params.push(ctx.actor.id, ctx.actor.id);
  }
  if (input.seller_id !== undefined) {
    filters.push('call.seller_id = ?');
    params.push(input.seller_id);
  }
  if (input.group_id !== undefined) {
    filters.push('call.group_id = ?');
    params.push(input.group_id);
  }
  if (input.outcome !== undefined) {
    filters.push('call.outcome = ?');
    params.push(input.outcome);
  }
  const where = filters.join(' AND ');
  const total =
    ctx.db.all<{ total: number }>(
      `SELECT COUNT(*) AS total FROM crm_sales_calls call
       JOIN crm_contacts contact ON contact.id = call.contact_id
      WHERE ${where}`,
      ...params,
    )[0]?.total ?? 0;
  const offset = (input.page - 1) * input.per_page;
  const rows = ctx.db.all<SalesCallReportRow>(
    `SELECT call.id, call.contact_id,
            CASE WHEN TRIM(COALESCE(contact.given_name, '') || ' ' || COALESCE(contact.family_name, '')) = ''
              THEN '—'
              ELSE TRIM(COALESCE(contact.given_name, '') || ' ' || COALESCE(contact.family_name, ''))
            END AS contact_name,
            call.opportunity_id, call.seller_id, call.group_id, call.started_at,
            call.outcome, call.duration_seconds
       FROM crm_sales_calls call
       JOIN crm_contacts contact ON contact.id = call.contact_id
      WHERE ${where}
      ORDER BY call.started_at DESC, call.id DESC LIMIT ? OFFSET ?`,
    ...params,
    input.per_page,
    offset,
  );
  return {
    data: rows.map((row) => ({ ...row, started_at: toIso(row.started_at) ?? '' })),
    page: input.page,
    per_page: input.per_page,
    total,
  };
}
