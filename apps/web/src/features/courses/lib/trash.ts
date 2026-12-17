/**
 * Dates of the trash of the courses (the server lists it: what comes back
 * with what, and what waits for its container).
 */

/** Days an item stays restorable before the purge. */
export const TRASH_DAYS = 30;

/** When the item leaves the trash for good. */
export function purgeDate(deletedAt: string): string {
  return new Date(Date.parse(deletedAt) + TRASH_DAYS * 86_400_000).toISOString();
}

/** Past the purge date the server refuses the restore (404): the purge may already be under way. */
export function purgeDue(deletedAt: string, now = Date.now()): boolean {
  return Date.parse(purgeDate(deletedAt)) < now;
}
