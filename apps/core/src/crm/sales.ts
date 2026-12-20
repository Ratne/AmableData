import type {
  Contact,
  ListContactsQuery,
  ListOpportunitiesQuery,
  Opportunity,
  Page,
  SalesOpportunityStageUpdateInput,
} from '@amable/api-types';
import type { CrmContext } from './context';
import { notFound } from './errors';
import * as contacts from './contacts';
import { auditSalesOwnership } from './sales-audit';
import { isSalesContactVisible, salesContactScope } from './sales-groups';
import { executeSearch } from './search/query-builder';
import * as deals from './deals';

export interface SalesContactPage {
  data: Contact[];
  next_cursor: string | null;
  total: number;
}

/** Sales-role contact reads always intersect caller filters with server ownership. */
export function listSalesContacts(ctx: CrmContext, input: ListContactsQuery): SalesContactPage {
  const conditions = contacts.listContactsConditions(input);
  const scope = salesContactScope(ctx, 'r');
  if (scope?.sql === '0') return { data: [], next_cursor: null, total: 0 };

  const result = executeSearch(
    ctx,
    {
      entity: 'contact',
      ...(input.q === undefined ? {} : { q: input.q }),
      columns: ['id'],
      limit: input.limit,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      include_total: true,
    },
    {
      extra: conditions,
      ...(scope === null ? {} : { trustedExtraSql: scope }),
    },
  );
  const ids = result.data.map((row) => String(row['id']));
  return {
    data: contacts.contactsByIds(ctx, ids),
    next_cursor: result.next_cursor,
    total: result.total ?? 0,
  };
}

/** Direct-ID reads use the same owner check as list queries. */
export function getSalesContact(ctx: CrmContext, input: { id: string }): Contact {
  const row = contacts.getContactRow(ctx, input.id);
  if (ctx.actor.role === 'sales' && !isSalesContactVisible(ctx, row.id))
    throw notFound('contact', input.id);
  return contacts.getContact(ctx, input);
}

/** Opportunity reads inherit the contact-level sales scope. */
export function listSalesOpportunities(
  ctx: CrmContext,
  input: { contactId: string; query: Pick<ListOpportunitiesQuery, 'limit' | 'cursor'> },
): Page<Opportunity> {
  const contact = getSalesContact(ctx, { id: input.contactId });
  return deals.listOpportunities(ctx, { ...input.query, contact_id: contact.id });
}

/** Stage writes are limited to opportunities attached to a visible sales contact. */
export function updateSalesOpportunityStage(
  ctx: CrmContext,
  input: { id: string } & SalesOpportunityStageUpdateInput,
): Opportunity {
  const opportunity = deals.getOpportunity(ctx, { id: input.id });
  if (opportunity.contact_id === null) throw notFound('opportunity', input.id);
  const contact = getSalesContact(ctx, { id: opportunity.contact_id });
  const stage = deals
    .getPipeline(ctx, { id: opportunity.pipeline_id })
    .stages.find(({ id }) => id === input.stage_id);
  if (stage === undefined) throw notFound('stage', input.stage_id);
  return deals.updateOpportunity(ctx, {
    id: opportunity.id,
    data: {
      stage_id: stage.id,
      ...(input.reopen_reason === undefined ? {} : { reopen_reason: input.reopen_reason }),
      ...(stage.kind === 'open' ? { owner_id: contact.owner_id } : {}),
    },
  });
}

/** Read-only inventory used during migration planning; caller supplies current tenant members. */
export function salesOwnershipAudit(ctx: CrmContext, input: { activeMemberIds: string[] }) {
  return auditSalesOwnership(ctx.db, input.activeMemberIds);
}
