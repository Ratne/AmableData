import type { BroadcastAudience, BroadcastSegment, Contact, SearchQuery } from '@amable/api-types';
import { contactsByIds } from './contacts';
import type { CrmContext } from './context';
import { chunks, placeholders } from './db/sql';
import { CrmError, invalid } from './errors';
import { getSavedSearch } from './saved-searches';
import { matchingIds } from './search/query-builder';

/**
 * Read-only CRM operations used by the email module (MailDb DO): segment
 * resolution, recipient facts for estimates/scheduling and the contact data
 * Liquid needs at render time. No schema change, no writes.
 */

const MAX_IDS = 500;
export interface MailRecipientFacts {
  id: string;
  email: string | null;
  marketable_status: Contact['marketable_status'];
  time_zone: string | null;
  open_tracking_opt_out: boolean;
}

export interface MailSendContact {
  contact: Contact;
  tag_names: string[];
  company: { name: string; website: string | null } | null;
}

function sharedContactSearch(ctx: CrmContext, id: string): SearchQuery {
  let saved: ReturnType<typeof getSavedSearch>;
  try {
    saved = getSavedSearch(ctx, { id });
  } catch (error) {
    if (error instanceof CrmError && error.code === 'not_found') {
      throw invalid('saved_search_id', id);
    }
    throw error;
  }
  if (!saved.shared || saved.entity !== 'contact') throw invalid('saved_search_id', id);
  return saved.query;
}

export function segmentMemberIds(
  ctx: CrmContext,
  input: { segment: BroadcastSegment; max?: number },
): string[] {
  const max = input.max ?? 100_000;
  if (input.segment.type === 'saved_search') {
    return matchingIds(ctx, sharedContactSearch(ctx, input.segment.saved_search_id), max);
  }
  if (input.segment.type === 'audience') return audienceMemberIds(ctx, input.segment, max);
  const query: SearchQuery = {
    entity: 'contact',
    filter: {
      type: 'group',
      op: 'and',
      conditions: [{ type: 'tags', match: input.segment.match, tag_ids: input.segment.tag_ids }],
    },
  };
  return matchingIds(ctx, query, max);
}

function tagQuery(match: 'any' | 'all', tagIds: readonly string[]): SearchQuery {
  return {
    entity: 'contact',
    filter: {
      type: 'group',
      op: 'and',
      conditions: [{ type: 'tags', match, tag_ids: [...tagIds] }],
    },
  };
}

/** Union of the includes minus the union of the excludes, in include order. */
function audienceMemberIds(ctx: CrmContext, audience: BroadcastAudience, max: number): string[] {
  const includeSearches = audience.include_saved_search_ids.map((id) => sharedContactSearch(ctx, id));
  const excludeSearches = audience.exclude_saved_search_ids.map((id) => sharedContactSearch(ctx, id));
  const included = new Set<string>();
  if (audience.include_tag_ids.length > 0) {
    for (const id of matchingIds(ctx, tagQuery(audience.tag_match, audience.include_tag_ids), max)) {
      included.add(id);
    }
  }
  for (const query of includeSearches) {
    for (const id of matchingIds(ctx, query, max)) included.add(id);
  }
  if (included.size === 0) return [];
  const excluded = new Set<string>();
  if (audience.exclude_tag_ids.length > 0) {
    for (const id of matchingIds(ctx, tagQuery('any', audience.exclude_tag_ids), max)) excluded.add(id);
  }
  for (const query of excludeSearches) {
    for (const id of matchingIds(ctx, query, max)) excluded.add(id);
  }
  const out: string[] = [];
  for (const id of included) {
    if (out.length >= max) break;
    if (!excluded.has(id)) out.push(id);
  }
  return out;
}

function boundedIds(ids: readonly string[]): string[] {
  if (ids.length > MAX_IDS) throw new Error(`at most ${String(MAX_IDS)} ids per call`);
  return [...ids];
}

export function recipientFacts(ctx: CrmContext, input: { ids: string[] }): MailRecipientFacts[] {
  const ids = boundedIds(input.ids);
  return chunks(ids).flatMap((chunk) =>
    ctx.db
      .all<Omit<MailRecipientFacts, 'open_tracking_opt_out'> & { open_tracking_opt_out: number }>(
        `SELECT id, primary_email AS email, marketable_status, time_zone, open_tracking_opt_out
           FROM crm_contacts
          WHERE id IN (${placeholders(chunk.length)}) AND deleted_at IS NULL`,
        ...chunk,
      )
      .map((row) => ({ ...row, open_tracking_opt_out: row.open_tracking_opt_out === 1 })),
  );
}

export function contactsForSend(ctx: CrmContext, input: { ids: string[] }): MailSendContact[] {
  const ids = boundedIds(input.ids);
  const contacts = chunks(ids)
    .flatMap((chunk) => contactsByIds(ctx, chunk))
    .filter((c) => c.deleted_at === null);
  if (contacts.length === 0) return [];
  const live = contacts.map((c) => c.id);
  const tagRows = chunks(live).flatMap((chunk) =>
    ctx.db.all<{ contact_id: string; name: string }>(
      `SELECT ct.contact_id, t.name FROM crm_contact_tags ct
         JOIN crm_tags t ON t.id = ct.tag_id AND t.deleted_at IS NULL
        WHERE ct.contact_id IN (${placeholders(chunk.length)})`,
      ...chunk,
    ),
  );
  const companyIds = [...new Set(contacts.map((c) => c.company_id).filter((id) => id !== null))];
  const companies = chunks(companyIds).flatMap((chunk) =>
    ctx.db.all<{ id: string; name: string; website: string | null }>(
      `SELECT id, name, website FROM crm_companies WHERE id IN (${placeholders(chunk.length)})`,
      ...chunk,
    ),
  );
  const companyById = new Map(companies.map((c) => [c.id, c]));
  return contacts.map((contact) => {
    const company = contact.company_id === null ? undefined : companyById.get(contact.company_id);
    return {
      contact,
      tag_names: tagRows.filter((r) => r.contact_id === contact.id).map((r) => r.name),
      company: company === undefined ? null : { name: company.name, website: company.website },
    };
  });
}
