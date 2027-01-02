import type {
  ApplyTagsInput,
  Contact,
  GlobalSearchResponse,
  ListCompaniesQuery,
  ListContactsQuery,
  Page,
  Company,
  SearchQuery,
  SearchResult,
} from '@amable/api-types';
import { acknowledgeWriteAudit, assertWriteClaim, commitWriteReceipt } from './write-receipt';
import { createCrmContext, type CrmActor, type CrmContext, type SearchMode } from './context';
import type { SqlDb } from './db/sql';
import { CrmError, RollBack, type CrmErrorShape } from './errors';
import { automationContactInputs } from '../automation/contact-inputs';
import { automationValidationData } from '../automation/crm-validation';
import { assignOwnerRoundRobin } from './automation-assignment';
import {
  contactIdsByMonthDay,
  onceReceipts,
  pruneOnceReceipts,
  runOnce,
  type OnceInput,
} from './automation-queries';
import { getWorkspace, updateWorkspace } from '../workspace/settings';
import * as calendar from './calendar';
import * as companies from './companies';
import * as contacts from './contacts';
import { contactTabCounts, listContactTags } from './contact-tabs';
import * as customFields from './custom-fields/repo';
import * as deals from './deals';
import { analyticsCrmOps } from '../analytics/crm-ops';
import { registryCrmOps } from '../analytics/registry-ops';
import { salesCrmOps } from '../analytics/sales-ops';
import { suppressionCrmOps } from '../analytics/suppression-ops';
import * as events from './events';
import * as idempotency from './idempotency';
import * as imports from './import/service';
import { recordEmailEvents } from './email-events';
import * as mailReads from './mail-reads';
import { mergeContacts } from './merge';
import * as notes from './notes';
import {
  approveOutboundHold,
  automationEmailExpired,
  holdOutbound,
  writeNeedsHold,
  readOutboundHold,
  requireOutboundHoldGeneration,
} from './outbound-hold';
import * as savedSearches from './saved-searches';
import * as sales from './sales';
import * as salesGroups from './sales-groups';
import * as salesIntakes from './sales-intakes';
import * as salesPool from './sales-pool';
import * as salesCalls from './sales-calls';
import * as salesFollowUp from './sales-follow-up';
import * as salesTransfers from './sales-transfers';
import * as salesAnalytics from './sales-analytics';
import * as salesEmails from './sales-emails';
import * as salesBookings from './sales-bookings';
import * as salesRecordings from './sales-recordings';
import * as salesTimeline from './sales-timeline';
import { globalSearch, type SearchEntityKind } from './search/index-store';
import { describeFields, executeSearch } from './search/query-builder';
import * as tags from './tags';
import { checkoutOps } from '../checkout/ops';
import { commerceOps } from '../commerce/ops';
import { bookingOps } from '../booking/ops';
import { formsOps } from '../forms/ops';
import { pagesOps } from '../pages/ops';
import { reportTenantOps } from '../reports/tenant-ops';
import { appTenantOps } from '../apps/tenant-ops';
import { conversationOps } from '../conversations/ops';
import { esignOps } from '../esign/ops';
import { coursesOps } from '../courses/ops';
import { shortlinksOps } from '../shortlinks/ops';
import { videosOps } from '../videos/ops';

function listContacts(ctx: CrmContext, input: ListContactsQuery): Page<Contact> {
  const result = executeSearch(
    ctx,
    {
      entity: 'contact',
      ...(input.q === undefined ? {} : { q: input.q }),
      columns: ['id'],
      limit: input.limit,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    },
    {
      extra: contacts.listContactsConditions(input),
      includeDeleted: input.include_deleted === 'true',
    },
  );
  const ids = result.data.map((row) => String(row['id']));
  return { data: contacts.contactsByIds(ctx, ids), next_cursor: result.next_cursor };
}

function listCompanies(ctx: CrmContext, input: ListCompaniesQuery): Page<Company> {
  const result = executeSearch(
    ctx,
    {
      entity: 'company',
      ...(input.q === undefined ? {} : { q: input.q }),
      columns: ['id'],
      sort: { field: 'name', direction: 'asc' },
      limit: input.limit,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    },
    {
      extra:
        input.owner_id === undefined
          ? []
          : [{ type: 'field', field: 'owner_id', operator: 'equals', value: input.owner_id }],
    },
  );
  return {
    data: companies.companiesByIds(
      ctx,
      result.data.map((row) => String(row['id'])),
    ),
    next_cursor: result.next_cursor,
  };
}

function updateContact(ctx: CrmContext, input: Parameters<typeof contacts.updateContact>[1]) {
  if (
    salesGroups.getSalesSettings(ctx).enabled &&
    input.data.owner_id !== undefined &&
    input.data.owner_id !== contacts.getContactRow(ctx, input.id).owner_id
  ) {
    throw new CrmError('conflict', 'use sales assignment or transfer to change contact ownership');
  }
  return contacts.updateContact(ctx, input);
}

function createOpportunity(ctx: CrmContext, input: Parameters<typeof deals.createOpportunity>[1]) {
  if (!salesGroups.getSalesSettings(ctx).enabled || input.contact_id == null) {
    return deals.createOpportunity(ctx, input);
  }
  const ownerId = contacts.getContactRow(ctx, input.contact_id).owner_id;
  if (ownerId === null) {
    throw new CrmError(
      'conflict',
      'use sales intake to create an opportunity for an unassigned contact',
    );
  }
  if (input.owner_id !== undefined && input.owner_id !== ownerId) {
    throw new CrmError('conflict', 'all open opportunities must remain with the contact owner');
  }
  return deals.createOpportunity(ctx, { ...input, owner_id: ownerId });
}

function updateOpportunity(ctx: CrmContext, input: Parameters<typeof deals.updateOpportunity>[1]) {
  if (!salesGroups.getSalesSettings(ctx).enabled) return deals.updateOpportunity(ctx, input);
  const current = deals.getOpportunity(ctx, { id: input.id });
  if (input.data.owner_id !== undefined && input.data.owner_id !== current.owner_id) {
    throw new CrmError('conflict', 'use sales transfer to change opportunity ownership');
  }
  if (input.data.contact_id !== undefined && input.data.contact_id !== current.contact_id) {
    const targetOwner =
      input.data.contact_id === null
        ? null
        : contacts.getContactRow(ctx, input.data.contact_id).owner_id;
    if (targetOwner !== current.owner_id) {
      throw new CrmError('conflict', 'opportunity contact must have the same sales owner');
    }
  }
  if (current.contact_id !== null) {
    const contactOwner = contacts.getContactRow(ctx, current.contact_id).owner_id;
    if (contactOwner !== current.owner_id) {
      throw new CrmError(
        'conflict',
        'contact and opportunity owners differ; review ownership first',
      );
    }
  }
  return deals.updateOpportunity(ctx, input);
}

/**
 * Every CRM operation the TenantDb DO exposes, keyed by name. Routes call them
 * through one RPC method (`TenantDb.crm`) so the DO surface stays a single,
 * typed entry point; each call runs in one SQLite transaction.
 */
const crmOps = {
  // contacts
  'contacts.list': listContacts,
  'contacts.get': contacts.getContact,
  'contacts.create': (ctx: CrmContext, input: Parameters<typeof contacts.createContact>[1]) =>
    contacts.createContact(ctx, input),
  'contacts.update': updateContact,
  'contacts.delete': contacts.deleteContact,
  'contacts.restore': contacts.restoreContact,
  'contacts.merge': mergeContacts,
  'contacts.applyTags': (ctx: CrmContext, input: { id: string; data: ApplyTagsInput }) => {
    contacts.getContactRow(ctx, input.id);
    tags.applyTagsToContact(ctx, input.id, input.data.tag_ids);
    return contacts.getContact(ctx, { id: input.id });
  },
  'contacts.removeTag': (ctx: CrmContext, input: { id: string; tagId: string }) => {
    contacts.getContactRow(ctx, input.id);
    tags.removeTagsFromContact(ctx, input.id, [input.tagId]);
    return contacts.getContact(ctx, { id: input.id });
  },
  'contacts.tags': listContactTags,
  'contacts.counts': contactTabCounts,
  // dedicated salesperson scope
  'sales.contacts.list': sales.listSalesContacts,
  'sales.contacts.get': sales.getSalesContact,
  'sales.opportunities.list': sales.listSalesOpportunities,
  'sales.opportunities.stage': sales.updateSalesOpportunityStage,
  'sales.pipelines.list': deals.listPipelines,
  'sales.tasks.list': calendar.listSalesTasks,
  'sales.tasks.complete': calendar.completeSalesTask,
  'sales.ownershipAudit': sales.salesOwnershipAudit,
  'sales.settings.get': salesGroups.getSalesSettings,
  'sales.settings.update': salesGroups.updateSalesSettings,
  'sales.groups.list': salesGroups.listSalesGroups,
  'sales.groups.get': salesGroups.getSalesGroup,
  'sales.groups.create': salesGroups.createSalesGroup,
  'sales.groups.update': salesGroups.updateSalesGroup,
  'sales.membership.deactivate': salesGroups.deactivateSalesMembership,
  'sales.intake.create': salesIntakes.createSalesIntake,
  'sales.pool.list': salesPool.listSalesPool,
  'sales.pool.claim': salesPool.claimSalesPool,
  'sales.calls.intent.create': salesCalls.createSalesCallIntent,
  'sales.calls.intent.cancel': salesCalls.cancelSalesCallIntent,
  'sales.calls.record': salesCalls.recordSalesCall,
  'sales.calls.list': salesCalls.listSalesCalls,
  'sales.followUp.list': salesFollowUp.listSalesFollowUpRules,
  'sales.followUp.update': salesFollowUp.updateSalesFollowUpRules,
  'sales.followUp.suggest': salesFollowUp.getSalesFollowUpSuggestion,
  'sales.contacts.transfer': salesTransfers.transferSalesContact,
  'sales.contacts.transferBatch': salesTransfers.transferSalesContactsBatch,
  'sales.analytics': salesAnalytics.salesAnalytics,
  'sales.analytics.calls': salesAnalytics.salesCallReport,
  'sales.email.alias.create': salesEmails.createSalesEmailAlias,
  'sales.email.draft.get': salesEmails.getSalesEmailDraft,
  'sales.email.draft.save': salesEmails.saveSalesEmailDraft,
  'sales.email.reply.receive': salesEmails.receiveSalesEmailReply,
  'sales.email.replies.list': salesEmails.listSalesEmailReplies,
  'sales.bookings.hosted.list': salesBookings.listSalesHostBookings,
  'sales.bookings.outcome.record': salesBookings.recordSalesBookingOutcome,
  'sales.recordings.begin': salesRecordings.beginSalesRecording,
  'sales.recordings.complete': salesRecordings.completeSalesRecording,
  'sales.recordings.fail': salesRecordings.failSalesRecording,
  'sales.recordings.get': salesRecordings.getSalesRecording,
  'sales.recordings.archive': salesRecordings.archiveSalesRecording,
  'sales.recordings.restore': salesRecordings.restoreSalesRecording,
  'sales.recordings.expired': salesRecordings.expiredSalesRecordings,
  'sales.recordings.markPurged': salesRecordings.markSalesRecordingsPurged,
  'sales.recordings.contactKeys': salesRecordings.salesRecordingKeysForContact,
  'sales.recordings.purgeContact': salesRecordings.purgeSalesRecordingsForContact,
  'sales.contacts.timeline': salesTimeline.listSalesTimeline,
  'sales.contacts.note.create': salesTimeline.createSalesNote,
  timeline: events.timeline,
  'leadSources.list': companies.listLeadSources,
  'leadSources.create': companies.createLeadSource,
  // companies
  'companies.list': listCompanies,
  'companies.get': companies.getCompany,
  'companies.create': companies.createCompany,
  'companies.update': companies.updateCompany,
  'companies.delete': companies.deleteCompany,
  'companies.restore': companies.restoreCompany,
  // tags
  'tagCategories.list': tags.listTagCategories,
  'tagCategories.create': tags.createTagCategory,
  'tagCategories.update': tags.updateTagCategory,
  'tagCategories.delete': tags.deleteTagCategory,
  'tags.list': tags.listTags,
  'tags.get': tags.getTag,
  'tags.create': tags.createTag,
  'tags.update': tags.updateTag,
  'tags.delete': tags.deleteTag,
  'tags.restore': tags.restoreTag,
  'tags.apply': tags.applyTagToContacts,
  'tags.remove': tags.removeTagFromContacts,
  // custom fields
  'customFields.list': customFields.listCustomFields,
  'customFields.get': customFields.getCustomField,
  'customFields.create': customFields.createCustomField,
  'customFields.update': customFields.updateCustomField,
  'customFields.delete': customFields.deleteCustomField,
  'customFields.layout': customFields.customFieldLayout,
  'customFields.createTab': customFields.createCustomFieldTab,
  'customFields.updateTab': customFields.updateCustomFieldTab,
  'customFields.deleteTab': customFields.deleteCustomFieldTab,
  'customFields.createGroup': customFields.createCustomFieldGroup,
  'customFields.updateGroup': customFields.updateCustomFieldGroup,
  'customFields.deleteGroup': customFields.deleteCustomFieldGroup,
  // notes
  'notes.list': notes.listNotes,
  'notes.get': notes.getNote,
  'notes.create': notes.createNote,
  'notes.update': notes.updateNote,
  'notes.delete': notes.deleteNote,
  // tasks & appointments
  'tasks.list': calendar.listTasks,
  'tasks.get': calendar.getTask,
  'tasks.create': calendar.createTask,
  'tasks.update': calendar.updateTask,
  'tasks.complete': calendar.completeTask,
  'tasks.reopen': calendar.reopenTask,
  'tasks.delete': calendar.deleteTask,
  'tasks.restore': calendar.restoreTask,
  'appointments.list': calendar.listAppointments,
  'appointments.get': calendar.getAppointment,
  'appointments.create': calendar.createAppointment,
  'appointments.update': calendar.updateAppointment,
  'appointments.delete': calendar.deleteAppointment,
  calendar: calendar.calendar,
  // pipelines & opportunities
  'pipelines.list': deals.listPipelines,
  'pipelines.get': deals.getPipeline,
  'pipelines.create': deals.createPipeline,
  'pipelines.update': deals.updatePipeline,
  'pipelines.delete': deals.deletePipeline,
  'pipelines.createStage': deals.createStage,
  'pipelines.updateStage': deals.updateStage,
  'pipelines.deleteStage': deals.deleteStage,
  'opportunities.list': deals.listOpportunities,
  'opportunities.get': deals.getOpportunity,
  'opportunities.create': createOpportunity,
  'opportunities.update': updateOpportunity,
  'opportunities.delete': deals.deleteOpportunity,
  'opportunities.restore': deals.restoreOpportunity,
  // search
  'search.query': (ctx: CrmContext, input: SearchQuery): SearchResult => executeSearch(ctx, input),
  'search.global': (
    ctx: CrmContext,
    input: { q: string; types: SearchEntityKind[]; limit: number },
  ): GlobalSearchResponse => globalSearch(ctx, input),
  'search.fields': describeFields,
  'savedSearches.list': savedSearches.listSavedSearches,
  'savedSearches.get': savedSearches.getSavedSearch,
  'savedSearches.create': savedSearches.createSavedSearch,
  'savedSearches.update': savedSearches.updateSavedSearch,
  'savedSearches.delete': savedSearches.deleteSavedSearch,
  'savedSearches.execute': savedSearches.executeSavedSearch,
  'savedSearches.memberIds': savedSearches.savedSearchMemberIds,
  // imports
  'imports.create': imports.createImport,
  'imports.get': imports.getImport,
  'imports.rows': imports.importRows,
  'imports.finish': imports.finishImport,
  // outbox (automation engine) & idempotency (REST layer)
  'events.pending': events.pendingEvents,
  'events.ack': events.ackEvents,
  'automation.contactIdsByMonthDay': contactIdsByMonthDay,
  'automation.validationData': automationValidationData,
  'automation.contactInputs': automationContactInputs,
  'automation.assignOwner': assignOwnerRoundRobin,
  'automation.onceReceipts': onceReceipts,
  'automation.pruneOnceReceipts': pruneOnceReceipts,
  'automation.once': (
    ctx: CrmContext,
    input: OnceInput & { outboundHoldGeneration?: number },
  ): { replayed: boolean; value: unknown } => {
    if (input.outboundHoldGeneration !== undefined) {
      requireOutboundHoldGeneration(ctx, input.outboundHoldGeneration);
    }
    return runOnce(ctx, input, (op, opInput) => runNestedCrmOp(ctx, op, opInput));
  },
  'idempotency.begin': idempotency.idempotencyBegin,
  'idempotency.complete': idempotency.idempotencyComplete,
  'idempotency.abort': idempotency.idempotencyAbort,
  'idempotency.ackAudit': acknowledgeWriteAudit,
  'workspace.outboundHold.status': readOutboundHold,
  'workspace.outboundHold.approve': approveOutboundHold,
  'workspace.outboundHold.emailExpired': automationEmailExpired,
  'workspace.settings.get': getWorkspace,
  'workspace.settings.update': updateWorkspace,
  // e-commerce (apps/core/src/commerce) and checkouts (apps/core/src/checkout)
  ...commerceOps,
  ...checkoutOps,
  // web analytics sync, read-only (apps/core/src/analytics)
  ...analyticsCrmOps,
  // forms, calendars & bookings, landing pages (apps/core/src/{forms,booking,pages})
  ...formsOps,
  ...bookingOps,
  ...pagesOps,
  // report engine: read-only aggregates + saved reports/dashboards (apps/core/src/reports)
  ...reportTenantOps,
  // email module (read-only, apps/core/src/email)
  'mail.segmentMemberIds': mailReads.segmentMemberIds,
  'mail.recipientFacts': mailReads.recipientFacts,
  'mail.contactsForSend': mailReads.contactsForSend,
  // email events bridged into the outbox and the timeline (apps/core/src/email/bridge.ts)
  'mail.recordEvents': recordEmailEvents,
  // marketplace apps: per-app data, record values, owned fields, timeline, erasure (apps/core/src/apps)
  ...appTenantOps,
  // shared inbox (apps/core/src/conversations)
  ...conversationOps,
  // electronic signatures (apps/core/src/esign)
  ...esignOps,
  // short links on dedicated domains (apps/core/src/shortlinks)
  ...shortlinksOps,
  // courses: events, courses, modules, lessons, access (apps/core/src/courses)
  ...coursesOps,
  // videos for any page: settings, versions, statistics (apps/core/src/videos)
  ...videosOps,
  ...registryCrmOps,
  ...salesCrmOps,
  ...suppressionCrmOps,
} satisfies Record<string, (ctx: CrmContext, input: never) => unknown>;

type CrmOps = typeof crmOps;
export type CrmOpName = keyof CrmOps;
export type CrmOpInput<K extends CrmOpName> = Parameters<CrmOps[K]>[1];
export type CrmOpOutput<K extends CrmOpName> = ReturnType<CrmOps[K]>;

export type CrmResult<T> = { ok: true; value: T } | { ok: false; error: CrmErrorShape };

function isCrmOp(op: string): op is CrmOpName {
  return Object.hasOwn(crmOps, op);
}

/** Runs an operation inside the current one (same context and transaction). */
function runNestedCrmOp(ctx: CrmContext, op: string, input: unknown): unknown {
  if (
    !isCrmOp(op) ||
    op === 'automation.once' ||
    op === 'automation.onceReceipts' ||
    op === 'automation.pruneOnceReceipts'
  ) {
    throw new CrmError('bad_request', `unknown CRM operation ${op}`);
  }
  return (crmOps[op] as (ctx: CrmContext, input: unknown) => unknown)(ctx, input);
}

/**
 * Runs one operation atomically. Domain errors become `{ ok: false }` results
 * (structured clone across RPC would lose the error class); anything else is
 * rethrown and surfaces as a 500.
 */
export function runCrmOp(
  env: { db: SqlDb; searchMode: SearchMode; now?: () => number; beforeCommit?: () => void },
  actor: CrmActor,
  op: string,
  input: unknown,
): CrmResult<unknown> {
  if (!isCrmOp(op) || op === 'automation.assignOwner') {
    return {
      ok: false,
      error: new CrmError('bad_request', `unknown CRM operation ${op}`).toShape(),
    };
  }
  const dedicatedSalesWorkspace =
    actor.role === 'sales' &&
    env.db.all<{ enabled: number }>(
      `SELECT enabled FROM crm_sales_settings WHERE id = 'workspace'`,
    )[0]?.enabled === 1;
  if (
    dedicatedSalesWorkspace &&
    !op.startsWith('sales.') &&
    ![
      'conversations.list',
      'conversations.get',
      'conversations.messages',
      'conversations.counts',
      'conversations.update',
      'conversations.read',
      'conversations.addMessage',
      'conversations.start',
    ].includes(op) &&
    !['idempotency.begin', 'idempotency.complete', 'idempotency.abort'].includes(op)
  ) {
    return {
      ok: false,
      error: new CrmError('forbidden', 'sales role must use the scoped sales API').toShape(),
    };
  }
  const ctx = createCrmContext(
    env.db,
    actor,
    env.searchMode,
    env.now === undefined ? {} : { now: env.now },
  );
  const fn = crmOps[op] as (ctx: CrmContext, input: unknown) => unknown;
  try {
    const value = env.db.transaction(() => {
      // REST idempotency bookkeeping can run even when the application write fails.
      const trackOutbound = actor.suppressOutbound === true && !op.startsWith('idempotency.');
      const before = trackOutbound
        ? env.db.all<{ n: number }>('SELECT total_changes() AS n')[0]!.n
        : null;
      assertWriteClaim(ctx, actor.auditedWrite?.claim);
      const result = fn(ctx, input);
      if (
        before !== null &&
        env.db.all<{ n: number }>('SELECT total_changes() AS n')[0]!.n > before &&
        writeNeedsHold(ctx, op, input)
      ) {
        holdOutbound(ctx);
      }
      if (actor.auditedWrite !== undefined) commitWriteReceipt(ctx, actor.auditedWrite, result);
      env.beforeCommit?.();
      return result;
    });
    return { ok: true, value };
  } catch (error) {
    if (error instanceof RollBack) return { ok: true, value: error.value };
    if (error instanceof CrmError) return { ok: false, error: error.toShape() };
    throw error;
  }
}
