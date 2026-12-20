import type { SqlDb } from './db/sql';

export type SalesOwnershipIssue =
  | { kind: 'contact_owner_inactive'; contact_id: string; owner_id: string }
  | { kind: 'opportunity_owner_inactive'; opportunity_id: string; owner_id: string }
  | {
      kind: 'opportunity_owner_mismatch';
      opportunity_id: string;
      contact_id: string;
      opportunity_owner_id: string;
      contact_owner_id: string;
    }
  | { kind: 'opportunity_without_contact'; opportunity_id: string; owner_id: string | null }
  | {
      kind: 'merged_contact_owner_mismatch';
      source_contact_id: string;
      target_contact_id: string;
      source_owner_id: string;
      target_owner_id: string;
    };

/** Read-only ownership inventory. Active member IDs come from the installation database. */
export function auditSalesOwnership(
  db: SqlDb,
  activeMemberIds: readonly string[],
): SalesOwnershipIssue[] {
  const active = new Set(activeMemberIds);
  const issues: SalesOwnershipIssue[] = [];
  const contacts = db.all<{
    id: string;
    owner_id: string | null;
    merged_into_id: string | null;
    deleted_at: number | null;
  }>(`SELECT id, owner_id, merged_into_id, deleted_at FROM crm_contacts ORDER BY id`);
  const contactsById = new Map(contacts.map((contact) => [contact.id, contact]));

  for (const contact of contacts) {
    if (contact.deleted_at !== null) continue;
    if (contact.owner_id !== null && !active.has(contact.owner_id)) {
      issues.push({
        kind: 'contact_owner_inactive',
        contact_id: contact.id,
        owner_id: contact.owner_id,
      });
    }
  }

  const opportunities = db.all<{
    id: string;
    contact_id: string | null;
    owner_id: string | null;
    contact_owner_id: string | null;
  }>(
    `SELECT o.id, o.contact_id, o.owner_id, c.owner_id AS contact_owner_id
       FROM crm_opportunities o LEFT JOIN crm_contacts c ON c.id = o.contact_id
      WHERE o.deleted_at IS NULL AND o.status = 'open' ORDER BY o.id`,
  );
  for (const opportunity of opportunities) {
    if (opportunity.owner_id !== null && !active.has(opportunity.owner_id)) {
      issues.push({
        kind: 'opportunity_owner_inactive',
        opportunity_id: opportunity.id,
        owner_id: opportunity.owner_id,
      });
    }
    if (opportunity.contact_id === null) {
      issues.push({
        kind: 'opportunity_without_contact',
        opportunity_id: opportunity.id,
        owner_id: opportunity.owner_id,
      });
    } else if (
      opportunity.owner_id !== null &&
      opportunity.contact_owner_id !== null &&
      opportunity.owner_id !== opportunity.contact_owner_id
    ) {
      issues.push({
        kind: 'opportunity_owner_mismatch',
        opportunity_id: opportunity.id,
        contact_id: opportunity.contact_id,
        opportunity_owner_id: opportunity.owner_id,
        contact_owner_id: opportunity.contact_owner_id,
      });
    }
  }

  for (const source of contacts) {
    if (source.merged_into_id === null || source.owner_id === null) continue;
    const target = contactsById.get(source.merged_into_id);
    if (
      target?.owner_id !== null &&
      target?.owner_id !== undefined &&
      target.owner_id !== source.owner_id
    ) {
      issues.push({
        kind: 'merged_contact_owner_mismatch',
        source_contact_id: source.id,
        target_contact_id: target.id,
        source_owner_id: source.owner_id,
        target_owner_id: target.owner_id,
      });
    }
  }

  return issues.sort(
    (a, b) => a.kind.localeCompare(b.kind) || issueId(a).localeCompare(issueId(b)),
  );
}

function issueId(issue: SalesOwnershipIssue): string {
  return 'contact_id' in issue
    ? issue.contact_id
    : 'opportunity_id' in issue
      ? issue.opportunity_id
      : issue.source_contact_id;
}
