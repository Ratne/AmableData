import { updateContact } from './contacts';
import type { CrmContext } from './context';
import { first } from './db/sql';
import { CrmError, invalid } from './errors';
import { getSalesSettings } from './sales-groups';

interface RoundRobinAssignment {
  id: string;
  key: string;
  userIds: readonly string[];
  legacyCursor: number;
  strategy?: 'fixed' | 'round_robin';
}

/** Nested in automation.once so the assignment, next turn and receipt commit together. */
export function assignOwnerRoundRobin(ctx: CrmContext, input: RoundRobinAssignment) {
  if (getSalesSettings(ctx).enabled) {
    const activeSalesWork = ctx.db.all(
      `SELECT 1 FROM crm_opportunities
        WHERE contact_id = ? AND status = 'open' AND deleted_at IS NULL
      UNION ALL
      SELECT 1 FROM crm_sales_assignment_history WHERE contact_id = ? AND ended_at IS NULL
      LIMIT 1`,
      input.id,
      input.id,
    )[0];
    if (activeSalesWork !== undefined) {
      throw new CrmError(
        'conflict',
        'use sales intake or transfer to change an active sales owner',
      );
    }
  }
  const key = `automation.${input.key}`;
  const previous = first<{ value: string }>(
    ctx.db,
    'SELECT value FROM tenant_meta WHERE key = ?',
    key,
  );
  const cursor = previous === undefined ? input.legacyCursor : Number(previous.value);
  const ownerId =
    input.strategy === 'fixed' ? input.userIds[0] : input.userIds[cursor % input.userIds.length];
  if (ownerId === undefined) throw invalid('userIds', 'missing round-robin assignee');

  const saved = updateContact(ctx, { id: input.id, data: { owner_id: ownerId } });
  if (input.strategy !== 'fixed') {
    ctx.db.run(
      'INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      String(cursor + 1),
    );
  }
  return saved;
}
