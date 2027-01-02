import type {
  AddressInput,
  Contact,
  ContactEmailInput,
  ContactPhoneInput,
  UpdateContactInput,
} from '@amable/api-types';
import type { CrmContext } from './context';
import { CrmError, invalid } from './errors';
import { emit } from './events';
import { mergeAppEntityData } from '../apps/tenant-ops';
import { mergeConversations } from '../conversations/ops';
import { mergePortal } from '../courses/portal/gdpr';
import { mergeVideoViewers } from '../videos/purge';
import * as calendar from './calendar';
import * as deals from './deals';
import {
  getContact,
  getContactRow,
  indexContact,
  purgeContactSatellites,
  serializeContacts,
  updateContact,
  type ContactRow,
} from './contacts';
import { removeDocument } from './search/index-store';
import { applyTagsToContact } from './tags';

const FILLABLE = [
  'given_name',
  'middle_name',
  'family_name',
  'prefix',
  'suffix',
  'preferred_name',
  'job_title',
  'company_id',
  'birthday',
  'anniversary',
  'website',
  'spouse_name',
  'time_zone',
  'preferred_locale',
  'owner_id',
  'lead_source_id',
] as const satisfies ReadonlyArray<keyof UpdateContactInput & keyof ContactRow>;

const UTM = ['source', 'medium', 'campaign', 'term', 'content'] as const;

/**
 * Folds `sourceIds` into `targetId`:
 * - empty scalar fields of the target are filled from the sources (in order);
 * - emails/phones are unioned (up to 5), addresses taken from the first source
 *   when the target has none; tags are unioned; empty custom fields are filled;
 * - notes, tasks, appointments, opportunities, timeline and signers move to the target;
 * - a student portal account moves only to a target without one; source sessions and links end;
 * - sources are soft-deleted with `merged_into_id` and leave the search index.
 * Emits `contact.updated` (via the update), `contact.tag_applied` for new tags
 * and one `contact.merged`.
 */
export function mergeContacts(
  ctx: CrmContext,
  input: { targetId: string; sourceIds: string[]; salesOwnerId?: string | null },
): Contact {
  const sourceIds = [...new Set(input.sourceIds)];
  if (sourceIds.includes(input.targetId)) {
    throw invalid('source_ids', 'a contact cannot be merged into itself');
  }
  const target = getContactRow(ctx, input.targetId);
  const sourceRows = sourceIds.map((id) => getContactRow(ctx, id));
  const previousSalesOwnerIds = new Set(
    [target.owner_id, ...sourceRows.map((row) => row.owner_id)].filter(
      (id): id is string => id !== null,
    ),
  );
  const salesEnabled =
    ctx.db.all<{ enabled: number }>(
      `SELECT enabled FROM crm_sales_settings WHERE id = 'workspace'`,
    )[0]?.enabled === 1;
  let salesOwnerId = target.owner_id;
  if (salesEnabled) {
    const distinctOwners = new Set([target.owner_id, ...sourceRows.map((row) => row.owner_id)]);
    if (distinctOwners.size > 1 && input.salesOwnerId === undefined) {
      throw new CrmError(
        'conflict',
        'contacts have different sales owners; choose the owner for the merged contact',
      );
    }
    if (input.salesOwnerId !== undefined) {
      if (ctx.actor.role !== 'owner' && ctx.actor.role !== 'admin') {
        throw new CrmError('forbidden', 'only an administrator can choose the merged sales owner');
      }
      salesOwnerId = input.salesOwnerId;
    }
    if (distinctOwners.size > 1 && ctx.actor.role !== 'owner' && ctx.actor.role !== 'admin') {
      throw new CrmError(
        'forbidden',
        'only an administrator can merge contacts with different sales owners',
      );
    }
    if (salesOwnerId !== null) {
      const member = ctx.db.all<{ present: number }>(
        `SELECT 1 AS present FROM crm_sales_group_members member
          JOIN crm_sales_groups group_row ON group_row.id = member.group_id
         WHERE member.user_id = ? AND member.member_role = 'seller' AND member.active = 1
           AND group_row.enabled = 1 AND group_row.deleted_at IS NULL LIMIT 1`,
        salesOwnerId,
      )[0];
      if (member === undefined)
        throw invalid('owner_id', 'the selected sales owner must be an active seller');
    }
  }
  const [targetFull, ...sources] = serializeContacts(ctx, [target, ...sourceRows]);
  if (targetFull === undefined) throw invalid('id', 'target not found');

  const data: UpdateContactInput = {};
  for (const field of FILLABLE) {
    if (target[field] !== null) continue;
    const donor = sourceRows.find((s) => s[field] !== null);
    if (donor !== undefined) data[field] = donor[field];
  }
  const utm: NonNullable<UpdateContactInput['utm']> = {};
  for (const key of UTM) {
    if (target[`utm_${key}`] !== null) continue;
    const donor = sourceRows.find((s) => s[`utm_${key}`] !== null);
    if (donor !== undefined) utm[key] = donor[`utm_${key}`];
  }
  if (salesEnabled) data.owner_id = salesOwnerId;
  if (Object.keys(utm).length > 0) data.utm = utm;
  const maxScore = Math.max(target.score_value, ...sourceRows.map((s) => s.score_value));
  if (maxScore !== target.score_value) data.score_value = maxScore;

  const emails: ContactEmailInput[] = [];
  const seenEmails = new Set<string>();
  for (const contact of [targetFull, ...sources]) {
    for (const e of contact.emails) {
      const key = e.email.toLowerCase();
      if (seenEmails.has(key) || emails.length >= 5) continue;
      seenEmails.add(key);
      emails.push({
        email: e.email,
        ...(e.label === null ? {} : { label: e.label as ContactEmailInput['label'] }),
      });
    }
  }
  // The primary is the first address that was primary on the target or a source; none when no
  // contact had one: an address kept secondary (a phone match, `addSecondaryEmail`) never is.
  const primaries = new Set(
    [targetFull, ...sources].flatMap((c) =>
      c.emails.filter((e) => e.is_primary).map((e) => e.email.toLowerCase()),
    ),
  );
  const lead = emails.findIndex((e) => primaries.has(e.email.toLowerCase()));
  if (lead > 0) emails.unshift(...emails.splice(lead, 1));
  const merged = emails.map((e, i) => ({ ...e, is_primary: lead !== -1 && i === 0 }));
  const flags = (list: ReadonlyArray<{ email: string; is_primary: boolean }>) =>
    JSON.stringify(list.map((e) => [e.email.toLowerCase(), e.is_primary]));
  if (flags(merged) !== flags(targetFull.emails)) data.emails = merged;

  const phones: ContactPhoneInput[] = [];
  const seenPhones = new Set<string>();
  for (const contact of [targetFull, ...sources]) {
    for (const p of contact.phones) {
      const key = p.number.replace(/\D/g, '');
      if (seenPhones.has(key) || phones.length >= 5) continue;
      seenPhones.add(key);
      phones.push({
        number: p.number,
        ...(p.extension === null ? {} : { extension: p.extension }),
        ...(p.type === null ? {} : { type: p.type as ContactPhoneInput['type'] }),
      });
    }
  }
  if (phones.length !== targetFull.phones.length) data.phones = phones;

  if (targetFull.addresses.length === 0) {
    const donor = sources.find((s) => s.addresses.length > 0);
    if (donor !== undefined) {
      data.addresses = donor.addresses.map((a): AddressInput => ({
        ...a,
        type: a.type as AddressInput['type'],
      }));
    }
  }

  // Tags of the sources, applied before they are purged.
  const sourceTags = [...new Set(sources.flatMap((s) => s.tag_ids))];

  const now = ctx.now();
  mergeFirstSalesPayment(ctx, target.id, sourceIds);
  if (salesEnabled) mergeSalesRecords(ctx, target.id, sourceIds, salesOwnerId, now);
  for (const source of sourceRows) {
    ctx.db.run(
      `INSERT OR IGNORE INTO crm_custom_field_values (entity, entity_id, field_id, value_text, value_number, value_json, updated_at)
       SELECT entity, ?, field_id, value_text, value_number, value_json, ? FROM crm_custom_field_values
       WHERE entity = 'contact' AND entity_id = ?`,
      target.id,
      now,
      source.id,
    );
    for (const table of [
      'crm_notes',
      'crm_tasks',
      'crm_appointments',
      'crm_opportunities',
      'crm_activities',
      'crm_orders',
      'crm_payments',
      'crm_refunds',
      'crm_invoices',
      'crm_subscriptions',
      'booking_bookings',
      'esign_signers',
    ]) {
      ctx.db.run(`UPDATE ${table} SET contact_id = ? WHERE contact_id = ?`, target.id, source.id);
    }
    mergeAppEntityData(ctx, target.id, [source.id]);
    mergeConversations(ctx, target.id, [source.id]);
    mergePortal(ctx, target.id, [source.id]);
    mergeVideoViewers(ctx.db, target.id, source.id);
    purgeContactSatellites(ctx, source.id);
    ctx.db.run(
      `UPDATE crm_contacts SET deleted_at = ?, updated_at = ?, merged_into_id = ?, primary_email = NULL,
         primary_phone = NULL WHERE id = ?`,
      now,
      now,
      target.id,
      source.id,
    );
    removeDocument(ctx, 'contact', source.id);
  }

  updateContact(ctx, { id: target.id, data });
  if (salesEnabled) {
    const opportunities = ctx.db.all<{ id: string }>(
      `SELECT id FROM crm_opportunities WHERE contact_id = ? AND status = 'open' AND deleted_at IS NULL`,
      target.id,
    );
    for (const opportunity of opportunities) {
      deals.updateOpportunity(ctx, { id: opportunity.id, data: { owner_id: salesOwnerId } });
    }
    const openTasks = ctx.db.all<{ id: string; assigned_to: string | null }>(
      `SELECT task.id, task.assigned_to FROM crm_tasks task
        WHERE task.contact_id = ? AND task.status = 'open' AND task.deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM crm_sales_booking_tasks booking WHERE booking.task_id = task.id
          )`,
      target.id,
    );
    for (const task of openTasks) {
      if (task.assigned_to === null || !previousSalesOwnerIds.has(task.assigned_to)) continue;
      calendar.updateTask(ctx, { id: task.id, data: { assigned_to: salesOwnerId } });
    }
  }
  applyTagsToContact(ctx, target.id, sourceTags);
  emit(ctx, 'contact.merged', { contactId: target.id, mergedContactIds: sourceIds });
  indexContact(ctx, target.id);
  return getContact(ctx, { id: target.id });
}

/** Preserve sales history and canonicalize active work and first-payment conversion on merge. */
function mergeSalesRecords(
  ctx: CrmContext,
  targetId: string,
  sourceIds: readonly string[],
  ownerId: string | null,
  now: number,
): void {
  const contactIds = [targetId, ...sourceIds];
  const marks = contactIds.map(() => '?').join(', ');
  const params = contactIds;

  ctx.db.run(
    `UPDATE crm_sales_assignment_history SET ended_at = ?
      WHERE contact_id IN (${marks}) AND ended_at IS NULL`,
    now,
    ...params,
  );
  for (const table of [
    'crm_sales_assignment_history',
    'crm_sales_assignment_requests',
    'crm_sales_calls',
    'crm_sales_call_intents',
    'crm_sales_recordings',
    'crm_sales_email_aliases',
    'crm_sales_email_replies',
    'crm_sales_transfers',
    'crm_sales_booking_outcomes',
  ]) {
    ctx.db.run(
      `UPDATE ${table} SET contact_id = ? WHERE contact_id IN (${sourceIds.map(() => '?').join(', ')})`,
      targetId,
      ...sourceIds,
    );
  }

  ctx.db.run(
    `UPDATE crm_sales_call_intents SET status = 'cancelled', version = version + 1, updated_at = ?
      WHERE contact_id = ? AND status = 'open'`,
    now,
    targetId,
  );

  for (const sourceId of sourceIds) {
    const drafts = ctx.db.all<{
      seller_id: string;
      subject: string;
      body_json: string;
      version: number;
      created_at: number;
      updated_at: number;
    }>(
      `SELECT seller_id, subject, body_json, version, created_at, updated_at
         FROM crm_sales_email_drafts WHERE contact_id = ?`,
      sourceId,
    );
    for (const draft of drafts) {
      ctx.db.run(
        `INSERT INTO crm_sales_email_drafts
           (id, contact_id, seller_id, subject, body_json, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(contact_id, seller_id) DO UPDATE SET
         subject = excluded.subject, body_json = excluded.body_json, version = excluded.version,
         updated_at = excluded.updated_at
       WHERE excluded.updated_at > crm_sales_email_drafts.updated_at`,
        ctx.newId(),
        targetId,
        draft.seller_id,
        draft.subject,
        draft.body_json,
        draft.version,
        draft.created_at,
        draft.updated_at,
      );
    }
    ctx.db.run(`DELETE FROM crm_sales_email_drafts WHERE contact_id = ?`, sourceId);
  }

  if (ownerId !== null) {
    ctx.db.run(
      `UPDATE crm_sales_assignment_requests
          SET state = 'assigned', assigned_to = ?, assigned_at = COALESCE(assigned_at, ?),
              version = version + 1, updated_at = ?
        WHERE contact_id = ? AND state = 'waiting' AND (
          group_id IS NULL OR EXISTS (
            SELECT 1 FROM crm_sales_group_members member
            JOIN crm_sales_groups group_row ON group_row.id = member.group_id
            WHERE member.group_id = crm_sales_assignment_requests.group_id
              AND member.user_id = ? AND member.member_role = 'seller' AND member.active = 1
              AND group_row.enabled = 1 AND group_row.deleted_at IS NULL
          )
        )`,
      ownerId,
      now,
      now,
      targetId,
      ownerId,
    );
    const groupId = ctx.db.all<{ group_id: string }>(
      `SELECT group_row.id AS group_id FROM crm_sales_groups group_row
       JOIN crm_sales_group_members member ON member.group_id = group_row.id
       WHERE member.user_id = ? AND member.member_role = 'seller' AND member.active = 1
         AND group_row.enabled = 1 AND group_row.deleted_at IS NULL
       ORDER BY group_row.id LIMIT 1`,
      ownerId,
    )[0]?.group_id;
    if (groupId !== undefined) {
      ctx.db.run(
        `INSERT INTO crm_sales_assignment_history
           (id, contact_id, group_id, user_id, source_type, reason, started_at)
         VALUES (?, ?, ?, ?, 'manual', 'contact merge', ?)`,
        ctx.newId(),
        targetId,
        groupId,
        ownerId,
        now,
      );
    }
  }
}

/** Deduplicate first payments whenever contacts are merged, even while Sales is disabled. */
function mergeFirstSalesPayment(
  ctx: CrmContext,
  targetId: string,
  sourceIds: readonly string[],
): void {
  const contactIds = [targetId, ...sourceIds];
  const marks = contactIds.map(() => '?').join(', ');
  const firstPayment = ctx.db.all<{
    payment_id: string;
    order_id: string;
    amount_minor: number;
    currency: string;
    paid_at: number;
    seller_id: string | null;
    group_id: string | null;
    recorded_at: number;
  }>(
    `SELECT payment_id, order_id, amount_minor, currency, paid_at, seller_id, group_id, recorded_at
       FROM crm_sales_first_payments WHERE contact_id IN (${marks})
      ORDER BY paid_at, payment_id LIMIT 1`,
    ...contactIds,
  )[0];
  ctx.db.run(`DELETE FROM crm_sales_first_payments WHERE contact_id IN (${marks})`, ...contactIds);
  if (firstPayment === undefined) return;
  ctx.db.run(
    `INSERT INTO crm_sales_first_payments
       (contact_id, payment_id, order_id, amount_minor, currency, paid_at, seller_id, group_id, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    targetId,
    firstPayment.payment_id,
    firstPayment.order_id,
    firstPayment.amount_minor,
    firstPayment.currency,
    firstPayment.paid_at,
    firstPayment.seller_id,
    firstPayment.group_id,
    firstPayment.recorded_at,
  );
}
