import type { CrmContext } from '../../crm/context';
import type { SqlDb } from '../../crm/db/sql';
import { eraseProgressOf, mergeProgress, progressDataOf } from '../progress';

/**
 * Portal rows in the contact lifecycle (erasure, merge, soft delete, access
 * export) and their retention. Plain SQL, no CRM imports: `crm/contacts.ts`
 * and `crm/merge.ts` call these.
 */

const DAY = 86_400_000;

/**
 * Portal secrets (password hashes, sign-in links, sessions): never in a
 * workspace backup, like the credentials of the workspace members. A restore
 * empties them: every student signs in again with a new link (and sets a
 * password again), so nothing issued after the backup outlives the restore.
 */
export const PORTAL_SECRET_TABLES = ['portal_credentials', 'portal_tokens', 'portal_sessions'];

/** Ended sessions are kept this long for the admin view, then purged. */
const PORTAL_SESSION_RETENTION_MS = 30 * DAY;
/** Expired or used magic links are kept this long, then purged. */
const PORTAL_TOKEN_RETENTION_MS = DAY;

/**
 * SET clause of every revocation (two parameters: now, now). The session also
 * expires at that moment, so the retention purge finds ended sessions through
 * the `expires_at` index alone.
 */
export const REVOKE_SET = 'revoked_at = ?, expires_at = MIN(expires_at, ?)';

/** Ends every live session of a contact; returns how many. */
export function revokePortalSessions(ctx: CrmContext, contactId: string): number {
  const now = ctx.now();
  return ctx.db.all(
    `UPDATE portal_sessions SET ${REVOKE_SET} WHERE contact_id = ? AND revoked_at IS NULL RETURNING id`,
    now,
    now,
    contactId,
  ).length;
}

/**
 * The portal domain was disconnected: the session cookies lived on that
 * hostname and the pending magic links point to it. Every session ends and
 * every pending link goes (accounts and passwords stay for the next domain).
 */
export function closePortalDomain(
  ctx: CrmContext,
  _input: Record<string, never>,
): { revoked_sessions: number; dropped_links: number } {
  const now = ctx.now();
  const revoked = ctx.db.all(
    `UPDATE portal_sessions SET ${REVOKE_SET} WHERE revoked_at IS NULL RETURNING id`,
    now,
    now,
  ).length;
  const dropped = ctx.db.all(
    `DELETE FROM portal_tokens WHERE used_at IS NULL RETURNING token_hash`,
  ).length;
  return { revoked_sessions: revoked, dropped_links: dropped };
}

/** Soft delete of the contact: sessions end and pending magic links are dropped (the account stays). */
export function closePortalOf(ctx: CrmContext, contactId: string): void {
  revokePortalSessions(ctx, contactId);
  ctx.db.run(`DELETE FROM portal_tokens WHERE contact_id = ?`, contactId);
}

/** GDPR erasure: nothing of the portal identity nor of the course progress is kept. */
export function erasePortalOf(ctx: CrmContext, contactId: string): void {
  eraseProgressOf(ctx.db, contactId);
  for (const table of [
    'portal_sessions',
    'portal_tokens',
    'portal_credentials',
    'portal_accounts',
  ]) {
    ctx.db.run(`DELETE FROM ${table} WHERE contact_id = ?`, contactId);
  }
}

/**
 * Merge: the account (with its password) of a source moves to the target only
 * when the target has none (the first source that has one wins); every other
 * source account and password is deleted. Sessions and pending links of the
 * sources end: the student logs in again on the merged contact. Course
 * progress moves too (`mergeProgress`: the target's rows win).
 */
export function mergePortal(ctx: CrmContext, targetId: string, sourceIds: readonly string[]): void {
  for (const sourceId of sourceIds) {
    mergeProgress(ctx.db, targetId, sourceId, ctx.now());
    ctx.db.run(`DELETE FROM portal_sessions WHERE contact_id = ?`, sourceId);
    ctx.db.run(`DELETE FROM portal_tokens WHERE contact_id = ?`, sourceId);
    const targetHasAccount =
      ctx.db.all(`SELECT 1 FROM portal_accounts WHERE contact_id = ?`, targetId).length > 0;
    const sourceHasAccount =
      ctx.db.all(`SELECT 1 FROM portal_accounts WHERE contact_id = ?`, sourceId).length > 0;
    if (sourceHasAccount && !targetHasAccount) {
      ctx.db.run(`DELETE FROM portal_credentials WHERE contact_id = ?`, targetId);
      ctx.db.run(
        `UPDATE portal_accounts SET contact_id = ?, updated_at = ? WHERE contact_id = ?`,
        targetId,
        ctx.now(),
        sourceId,
      );
      ctx.db.run(
        `UPDATE portal_credentials SET contact_id = ? WHERE contact_id = ?`,
        targetId,
        sourceId,
      );
    } else {
      ctx.db.run(`DELETE FROM portal_credentials WHERE contact_id = ?`, sourceId);
      ctx.db.run(`DELETE FROM portal_accounts WHERE contact_id = ?`, sourceId);
    }
  }
}

/** Right of access: the portal account and sessions of a contact (no hashes), and its course progress. */
export function portalDataOf(ctx: CrmContext, input: { contactId: string }) {
  const account =
    ctx.db.all<{ email_normalized: string; locale: string | null; bound_at: number }>(
      `SELECT email_normalized, locale, bound_at FROM portal_accounts WHERE contact_id = ?`,
      input.contactId,
    )[0] ?? null;
  const hasPassword =
    ctx.db.all(`SELECT 1 FROM portal_credentials WHERE contact_id = ?`, input.contactId).length > 0;
  const sessions = ctx.db.all<{
    id: string;
    origin: string;
    ip: string | null;
    user_agent: string | null;
    country: string | null;
    created_at: number;
    last_seen_at: number;
    expires_at: number;
    revoked_at: number | null;
  }>(
    `SELECT id, origin, ip, user_agent, country, created_at, last_seen_at, expires_at, revoked_at
     FROM portal_sessions WHERE contact_id = ? ORDER BY created_at DESC, id DESC`,
    input.contactId,
  );
  const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
  return {
    account:
      account === null
        ? null
        : {
            email: account.email_normalized,
            locale: account.locale,
            bound_at: iso(account.bound_at),
            has_password: hasPassword,
          },
    sessions: sessions.map((s) => ({
      ...s,
      created_at: iso(s.created_at),
      last_seen_at: iso(s.last_seen_at),
      expires_at: iso(s.expires_at),
      revoked_at: iso(s.revoked_at),
    })),
    progress: progressDataOf(ctx.db, input.contactId),
  };
}

/**
 * Retention (archive daily pass): sessions that ended (expired or revoked:
 * a revocation also sets `expires_at`) more than 30 days ago, magic links
 * expired more than a day ago. At most `limit` rows of each per call; `more`
 * asks for another call.
 */
export function purgePortal(
  db: SqlDb,
  now: number,
  limit: number,
): { deleted: number; more: boolean } {
  const sessions = db.all(
    `DELETE FROM portal_sessions WHERE id IN (
       SELECT id FROM portal_sessions WHERE expires_at < ? LIMIT ?) RETURNING id`,
    now - PORTAL_SESSION_RETENTION_MS,
    limit,
  ).length;
  const tokens = db.all(
    `DELETE FROM portal_tokens WHERE token_hash IN (
       SELECT token_hash FROM portal_tokens WHERE expires_at < ? LIMIT ?) RETURNING token_hash`,
    now - PORTAL_TOKEN_RETENTION_MS,
    limit,
  ).length;
  return { deleted: sessions + tokens, more: sessions === limit || tokens === limit };
}
