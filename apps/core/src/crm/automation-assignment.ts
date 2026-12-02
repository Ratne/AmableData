import { updateContact } from './contacts';
import type { CrmContext } from './context';
import { first } from './db/sql';
import { invalid } from './errors';

interface RoundRobinAssignment {
  id: string;
  key: string;
  userIds: readonly string[];
  legacyCursor: number;
}

/** Nested in automation.once so the assignment, next turn and receipt commit together. */
export function assignOwnerRoundRobin(ctx: CrmContext, input: RoundRobinAssignment) {
  const key = `automation.${input.key}`;
  const previous = first<{ value: string }>(
    ctx.db,
    'SELECT value FROM tenant_meta WHERE key = ?',
    key,
  );
  const cursor = previous === undefined ? input.legacyCursor : Number(previous.value);
  const ownerId = input.userIds[cursor % input.userIds.length];
  if (ownerId === undefined) throw invalid('userIds', 'missing round-robin assignee');

  const saved = updateContact(ctx, { id: input.id, data: { owner_id: ownerId } });
  ctx.db.run(
    'INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    String(cursor + 1),
  );
  return saved;
}
