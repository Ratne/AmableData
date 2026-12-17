import type { ContactPortal, PortalSessionOrigin } from '@amable/api-types';
import {
  AUTH_POLICY,
  describeUserAgent,
  newSessionTimes,
  sessionState,
  slideSession,
  type SessionTimes,
} from '@amable/auth';
import { DEFAULT_LOCALE, isLocale, matchLocale, type Locale } from '@amable/i18n/locale';
import { getContactRow } from '../../crm/contacts';
import type { CrmContext } from '../../crm/context';
import { CrmError } from '../../crm/errors';
import { getWorkspace } from '../../workspace/settings';
import { hasVisibleLesson } from '../visibility';
import { REVOKE_SET, revokePortalSessions } from './gdpr';
import { getPortalSettings } from './settings';

/**
 * Student portal identity in the TenantDb (spec §5.4). Synchronous ops, one
 * transaction each: hashing (SHA-256 of tokens, Argon2id of passwords),
 * rate limits and emails happen in the worker (`./auth.ts`), which passes
 * only hashes here. Tokens never reach this database in clear.
 *
 * - Login resolves only through `portal_accounts.email_normalized`.
 * - First binding: a link for an address without an account goes to the one
 *   live, not merged contact whose PRIMARY email it is, if that contact may
 *   log in (DC-1); the account is created when the link is consumed.
 * - A session check (`requirePortalSession`) backs every later portal op.
 */

const MINUTE = 60_000;
export const PORTAL_LINK_TTL_MS = AUTH_POLICY.magicLinkTtlMs;
/** A session born from a magic link may set or change the password without the current one for this long. */
export const PORTAL_STEP_UP_MS = 15 * MINUTE;
const SESSIONS_SHOWN = 50;
const HASH_RE = /^[0-9a-f]{64}$/;

export interface PortalClient {
  readonly ip: string | null;
  readonly user_agent: string | null;
  readonly country: string | null;
}

interface AccountRow {
  contact_id: string;
  email_normalized: string;
  locale: string | null;
  bound_at: number;
}

interface ContactState {
  id: string;
  given_name: string | null;
  preferred_locale: string | null;
  primary_email: string | null;
}

interface SessionRow {
  id: string;
  token_hash: string;
  contact_id: string;
  origin: PortalSessionOrigin;
  ip: string | null;
  user_agent: string | null;
  country: string | null;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  revoked_at: number | null;
}

const unauthorized = (message: string) => new CrmError('unauthorized', message);
const forbidden = (message: string) => new CrmError('forbidden', message);

function assertHash(value: unknown, path: string): string {
  if (typeof value !== 'string' || !HASH_RE.test(value)) {
    throw new CrmError('bad_request', `${path} must be a SHA-256 hex digest`);
  }
  return value;
}

export function normalizePortalEmail(email: string): string {
  return email.trim().toLowerCase();
}

function clip(value: string | null | undefined, max: number): string | null {
  return value === null || value === undefined || value === '' ? null : value.slice(0, max);
}

/**
 * The account of an address, if its contact is live and not merged. The
 * account a deleted contact keeps (for a restore) does not hold the address:
 * a new contact with it can bind, and that binding drops the old account.
 */
function accountByEmail(ctx: CrmContext, email: string): AccountRow | undefined {
  return ctx.db.all<AccountRow>(
    `SELECT a.contact_id, a.email_normalized, a.locale, a.bound_at FROM portal_accounts a
     JOIN crm_contacts c ON c.id = a.contact_id
     WHERE a.email_normalized = ? AND c.deleted_at IS NULL AND c.merged_into_id IS NULL`,
    email,
  )[0];
}

function accountOf(ctx: CrmContext, contactId: string): AccountRow | undefined {
  return ctx.db.all<AccountRow>(
    `SELECT contact_id, email_normalized, locale, bound_at FROM portal_accounts WHERE contact_id = ?`,
    contactId,
  )[0];
}

/**
 * The address the audit shows for a contact (D3, emails instead of ids): the
 * sign-in address of its account, else its primary email, else null.
 */
function auditEmail(ctx: CrmContext, contactId: string): string | null {
  return (
    accountOf(ctx, contactId)?.email_normalized ??
    ctx.db.all<{ primary_email: string | null }>(
      `SELECT primary_email FROM crm_contacts WHERE id = ?`,
      contactId,
    )[0]?.primary_email ??
    null
  );
}

function passwordHashOf(ctx: CrmContext, contactId: string): string | null {
  return (
    ctx.db.all<{ password_hash: string }>(
      `SELECT password_hash FROM portal_credentials WHERE contact_id = ?`,
      contactId,
    )[0]?.password_hash ?? null
  );
}

/** The contact if it is live and was not merged into another one. */
function liveContact(ctx: CrmContext, contactId: string): ContactState | null {
  return (
    ctx.db.all<ContactState>(
      `SELECT id, given_name, preferred_locale, primary_email FROM crm_contacts
       WHERE id = ? AND deleted_at IS NULL AND merged_into_id IS NULL`,
      contactId,
    )[0] ?? null
  );
}

/** DC-1: a live, not merged contact with at least one visible lesson. */
function portalEligible(ctx: CrmContext, contactId: string): boolean {
  return liveContact(ctx, contactId) !== null && hasVisibleLesson(ctx, contactId);
}

/** Live, not merged contacts whose primary email is `email` (two are enough to call it ambiguous). */
function primaryHolders(ctx: CrmContext, email: string): string[] {
  return ctx.db
    .all<{ id: string }>(
      `SELECT c.id FROM crm_contact_emails e JOIN crm_contacts c ON c.id = e.contact_id
       WHERE e.email_normalized = ? AND e.is_primary = 1 AND c.deleted_at IS NULL AND c.merged_into_id IS NULL
       ORDER BY c.id LIMIT 2`,
      email,
    )
    .map((r) => r.id);
}

/**
 * A live contact without any primary email that holds `email` as a secondary
 * one (kept so after a phone match): no link goes there, but the request
 * leaves a trace for the admin, since the student may be the real owner.
 */
function unprovenHolder(ctx: CrmContext, email: string): string | null {
  return (
    ctx.db.all<{ id: string }>(
      `SELECT c.id FROM crm_contact_emails e JOIN crm_contacts c ON c.id = e.contact_id
       WHERE e.email_normalized = ? AND c.deleted_at IS NULL AND c.merged_into_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM crm_contact_emails p WHERE p.contact_id = c.id AND p.is_primary = 1)
       ORDER BY c.id LIMIT 1`,
      email,
    )[0]?.id ?? null
  );
}

/** Email language: the account's, then the contact's, then the portal default, then the workspace. */
function mailLocale(
  ctx: CrmContext,
  account: AccountRow | undefined,
  contact: ContactState,
): Locale {
  const own = account?.locale;
  if (own !== undefined && own !== null && isLocale(own)) return own;
  const preferred = matchLocale(contact.preferred_locale);
  if (preferred !== null) return preferred;
  return getPortalSettings(ctx).default_locale ?? getWorkspace(ctx).language ?? DEFAULT_LOCALE;
}

function sessionTimes(
  row: Pick<SessionRow, 'created_at' | 'last_seen_at' | 'expires_at'>,
): SessionTimes {
  return {
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
    absoluteExpiresAt: row.created_at + AUTH_POLICY.sessionAbsoluteMs,
  };
}

function revokeByHash(ctx: CrmContext, tokenHash: string | null | undefined): void {
  if (tokenHash === null || tokenHash === undefined) return;
  const now = ctx.now();
  ctx.db.run(
    `UPDATE portal_sessions SET ${REVOKE_SET} WHERE token_hash = ? AND revoked_at IS NULL`,
    now,
    now,
    assertHash(tokenHash, 'previous_session_hash'),
  );
}

export interface PortalSessionStart {
  readonly session_id: string;
  readonly contact_id: string;
  /** Sign-in address of the account (for the audit, never sent to the browser). */
  readonly email: string;
  readonly origin: PortalSessionOrigin;
  /** Epoch ms: idle expiry (sliding) and absolute expiry (cookie lifetime). */
  readonly expires_at: number;
  readonly absolute_expires_at: number;
  /** The account was created by this login (first magic link). */
  readonly bound: boolean;
}

function startSession(
  ctx: CrmContext,
  input: {
    contactId: string;
    email: string;
    origin: PortalSessionOrigin;
    tokenHash: string;
    previousHash: string | null | undefined;
    client: PortalClient;
    bound: boolean;
  },
): PortalSessionStart {
  revokeByHash(ctx, input.previousHash);
  const times = newSessionTimes(ctx.now());
  const id = ctx.newId();
  ctx.db.run(
    `INSERT INTO portal_sessions (id, token_hash, contact_id, origin, ip, user_agent, country, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    assertHash(input.tokenHash, 'session_token_hash'),
    input.contactId,
    input.origin,
    clip(input.client.ip, 64),
    clip(input.client.user_agent, 512),
    clip(input.client.country, 8),
    times.createdAt,
    times.lastSeenAt,
    times.expiresAt,
  );
  return {
    session_id: id,
    contact_id: input.contactId,
    email: input.email,
    origin: input.origin,
    expires_at: times.expiresAt,
    absolute_expires_at: times.absoluteExpiresAt,
    bound: input.bound,
  };
}

// ------------------------------------------------------------- magic link

export type PortalLinkIssue =
  | {
      readonly outcome: 'issued';
      readonly contact_id: string;
      readonly email: string;
      readonly locale: Locale;
      readonly first_name: string | null;
      readonly expires_at: number;
    }
  | {
      readonly outcome:
        'disabled' | 'unknown' | 'ambiguous' | 'bound_elsewhere' | 'ineligible' | 'not_primary';
      readonly contact_id: string | null;
    };

/**
 * Link request for an address (already rate limited by the worker). Issues a
 * token (stored as `token_hash`) only for the account of that address, or for
 * the one contact that can be bound to it; every other outcome sends nothing.
 */
export function issuePortalLink(
  ctx: CrmContext,
  input: { email: string; token_hash: string },
): PortalLinkIssue {
  const email = normalizePortalEmail(input.email);
  const tokenHash = assertHash(input.token_hash, 'token_hash');
  if (!getPortalSettings(ctx).enabled) return { outcome: 'disabled', contact_id: null };
  let account = accountByEmail(ctx, email);
  let contactId: string;
  if (account !== undefined) {
    contactId = account.contact_id;
  } else {
    const holders = primaryHolders(ctx, email);
    if (holders.length === 0) {
      const holder = unprovenHolder(ctx, email);
      return holder === null
        ? { outcome: 'unknown', contact_id: null }
        : { outcome: 'not_primary', contact_id: holder };
    }
    if (holders.length > 1) return { outcome: 'ambiguous', contact_id: null };
    contactId = holders[0]!;
    // After the first binding CRM email changes never move the account (reset identity does).
    account = accountOf(ctx, contactId);
    if (account !== undefined) return { outcome: 'bound_elsewhere', contact_id: contactId };
  }
  const contact = liveContact(ctx, contactId);
  if (contact === null || !hasVisibleLesson(ctx, contactId)) {
    return { outcome: 'ineligible', contact_id: contactId };
  }
  const now = ctx.now();
  const expiresAt = now + PORTAL_LINK_TTL_MS;
  ctx.db.run(
    `INSERT INTO portal_tokens (token_hash, contact_id, email_normalized, purpose, expires_at, created_at)
     VALUES (?, ?, ?, 'link', ?, ?)`,
    tokenHash,
    contactId,
    email,
    expiresAt,
    now,
  );
  return {
    outcome: 'issued',
    contact_id: contactId,
    email,
    locale: mailLocale(ctx, account, contact),
    first_name: contact.given_name,
    expires_at: expiresAt,
  };
}

/**
 * Consumes a magic link (single use, 15 minutes): binds the account at the
 * first use, starts a session and ends the one the browser had. Unknown,
 * used, expired links and contacts that lost access all fail the same way.
 */
export function consumePortalLink(
  ctx: CrmContext,
  input: {
    token_hash: string;
    session_token_hash: string;
    previous_session_hash?: string | null;
    client: PortalClient;
  },
): PortalSessionStart {
  const invalidLink = () => unauthorized('invalid or expired link');
  if (!getPortalSettings(ctx).enabled) throw invalidLink();
  const now = ctx.now();
  const token = ctx.db.all<{ contact_id: string; email_normalized: string }>(
    `UPDATE portal_tokens SET used_at = ?
     WHERE token_hash = ? AND purpose = 'link' AND used_at IS NULL AND expires_at > ?
     RETURNING contact_id, email_normalized`,
    now,
    assertHash(input.token_hash, 'token_hash'),
    now,
  )[0];
  if (token === undefined) throw invalidLink();
  if (!portalEligible(ctx, token.contact_id)) throw invalidLink();
  const account = accountOf(ctx, token.contact_id);
  let bound = false;
  if (account !== undefined) {
    // Reset or rebound since the link left: the link belongs to the old identity.
    if (account.email_normalized !== token.email_normalized) throw invalidLink();
  } else {
    const holders = primaryHolders(ctx, token.email_normalized);
    const taken = accountByEmail(ctx, token.email_normalized) !== undefined;
    if (taken || holders.length !== 1 || holders[0] !== token.contact_id) throw invalidLink();
    // An account a deleted contact kept on this address gives it up (with its password).
    for (const stale of ctx.db.all<{ contact_id: string }>(
      `DELETE FROM portal_accounts WHERE email_normalized = ? RETURNING contact_id`,
      token.email_normalized,
    )) {
      ctx.db.run(`DELETE FROM portal_credentials WHERE contact_id = ?`, stale.contact_id);
    }
    ctx.db.run(
      `INSERT INTO portal_accounts (contact_id, email_normalized, locale, bound_at, updated_at) VALUES (?, ?, NULL, ?, ?)`,
      token.contact_id,
      token.email_normalized,
      now,
      now,
    );
    bound = true;
  }
  return startSession(ctx, {
    contactId: token.contact_id,
    email: token.email_normalized,
    origin: 'link',
    tokenHash: input.session_token_hash,
    previousHash: input.previous_session_hash,
    client: input.client,
    bound,
  });
}

// --------------------------------------------------------------- password

/**
 * What a password login checks, read before hashing: the stored hash of the
 * account of this address (null when there is none, so the worker hashes a
 * dummy value and takes the same time) and whether password sign-in is on.
 * Access to the lessons is checked only after the password
 * (`startPortalPasswordSession`): checking it here would take longer for an
 * address with an account than for an unknown one.
 */
export function portalPasswordLookup(
  ctx: CrmContext,
  input: { email: string },
): { contact_id: string | null; password_hash: string | null; allowed: boolean } {
  const settings = getPortalSettings(ctx);
  const account = accountByEmail(ctx, normalizePortalEmail(input.email));
  if (account === undefined) return { contact_id: null, password_hash: null, allowed: false };
  return {
    contact_id: account.contact_id,
    password_hash: passwordHashOf(ctx, account.contact_id),
    allowed: settings.enabled && settings.password_login,
  };
}

/** Starts a session after a verified password; the hash it was verified against must still be the stored one. */
export function startPortalPasswordSession(
  ctx: CrmContext,
  input: {
    email: string;
    contact_id: string;
    password_hash: string;
    session_token_hash: string;
    previous_session_hash?: string | null;
    client: PortalClient;
  },
): PortalSessionStart {
  const lookup = portalPasswordLookup(ctx, { email: input.email });
  if (
    !lookup.allowed ||
    lookup.contact_id !== input.contact_id ||
    lookup.password_hash === null ||
    lookup.password_hash !== input.password_hash ||
    !portalEligible(ctx, input.contact_id)
  ) {
    throw unauthorized('invalid credentials');
  }
  return startSession(ctx, {
    contactId: input.contact_id,
    email: normalizePortalEmail(input.email),
    origin: 'password',
    tokenHash: input.session_token_hash,
    previousHash: input.previous_session_hash,
    client: input.client,
    bound: false,
  });
}

// --------------------------------------------------------------- sessions

export interface PortalSessionInfo {
  readonly session_id: string;
  readonly contact_id: string;
  readonly origin: PortalSessionOrigin;
  readonly created_at: number;
  readonly expires_at: number;
  readonly absolute_expires_at: number;
  readonly account: {
    readonly email: string;
    readonly locale: Locale | null;
    readonly has_password: boolean;
  };
  readonly contact: { readonly first_name: string | null; readonly locale: Locale | null };
}

/**
 * Session check behind every portal op. 401 `unauthorized` for a missing,
 * revoked or expired session and for a contact that was deleted, merged or
 * lost its account; 403 `forbidden` when the portal is off or (with `access`)
 * when the contact no longer sees any lesson. Slides the idle expiry, at most
 * once a minute. Ops of a single lesson pass `access: false` and check their
 * own chain instead (spec §2 rule 8).
 */
export function requirePortalSession(
  ctx: CrmContext,
  tokenHash: string,
  options: { access: boolean },
): PortalSessionInfo {
  if (!getPortalSettings(ctx).enabled) throw forbidden('portal_disabled');
  const row = ctx.db.all<SessionRow>(
    `SELECT * FROM portal_sessions WHERE token_hash = ?`,
    assertHash(tokenHash, 'token_hash'),
  )[0];
  const invalid = () => unauthorized('session_invalid');
  if (row === undefined || row.revoked_at !== null) throw invalid();
  const now = ctx.now();
  const times = sessionTimes(row);
  if (sessionState(times, now) !== 'valid') throw invalid();
  const contact = liveContact(ctx, row.contact_id);
  const account = accountOf(ctx, row.contact_id);
  if (contact === null || account === undefined) throw invalid();
  if (options.access && !hasVisibleLesson(ctx, row.contact_id)) throw forbidden('no_access');
  const slid = slideSession(times, now);
  if (slid !== null) {
    ctx.db.run(
      `UPDATE portal_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?`,
      slid.lastSeenAt,
      slid.expiresAt,
      row.id,
    );
  }
  return {
    session_id: row.id,
    contact_id: row.contact_id,
    origin: row.origin,
    created_at: row.created_at,
    expires_at: slid?.expiresAt ?? row.expires_at,
    absolute_expires_at: times.absoluteExpiresAt,
    account: {
      email: account.email_normalized,
      locale: account.locale !== null && isLocale(account.locale) ? account.locale : null,
      has_password: passwordHashOf(ctx, row.contact_id) !== null,
    },
    contact: { first_name: contact.given_name, locale: matchLocale(contact.preferred_locale) },
  };
}

export function validatePortalSession(
  ctx: CrmContext,
  input: { token_hash: string; access?: boolean },
): PortalSessionInfo {
  return requirePortalSession(ctx, input.token_hash, { access: input.access ?? true });
}

/** Ends the session of this token (unknown or already ended: nothing to do). */
export function logoutPortalSession(
  ctx: CrmContext,
  input: { token_hash: string },
): { contact_id: string | null; email: string | null } {
  const now = ctx.now();
  const row = ctx.db.all<{ contact_id: string }>(
    `UPDATE portal_sessions SET ${REVOKE_SET} WHERE token_hash = ? AND revoked_at IS NULL RETURNING contact_id`,
    now,
    now,
    assertHash(input.token_hash, 'token_hash'),
  )[0];
  return row === undefined
    ? { contact_id: null, email: null }
    : { contact_id: row.contact_id, email: auditEmail(ctx, row.contact_id) };
}

/** The student's portal language (null = follow the contact and the browser). */
export function setPortalLocale(
  ctx: CrmContext,
  input: { token_hash: string; locale: Locale | null },
): { locale: Locale | null } {
  if (input.locale !== null && !isLocale(input.locale)) {
    throw new CrmError('validation_failed', 'unsupported locale', [
      { path: 'locale', message: 'unsupported locale' },
    ]);
  }
  const session = requirePortalSession(ctx, input.token_hash, { access: false });
  ctx.db.run(
    `UPDATE portal_accounts SET locale = ?, updated_at = ? WHERE contact_id = ?`,
    input.locale,
    ctx.now(),
    session.contact_id,
  );
  return { locale: input.locale };
}

/**
 * Before a password change: the stored hash (to verify `current` against) and
 * whether `current` is needed. It is not when there is no password yet, or
 * when the session came from a magic link less than 15 minutes ago.
 */
export function portalPasswordState(
  ctx: CrmContext,
  input: { token_hash: string },
): {
  contact_id: string;
  password_hash: string | null;
  current_required: boolean;
  password_login: boolean;
} {
  const session = requirePortalSession(ctx, input.token_hash, { access: true });
  const hash = passwordHashOf(ctx, session.contact_id);
  const fresh = session.origin === 'link' && ctx.now() - session.created_at < PORTAL_STEP_UP_MS;
  return {
    contact_id: session.contact_id,
    password_hash: hash,
    current_required: hash !== null && !fresh,
    password_login: getPortalSettings(ctx).password_login,
  };
}

/**
 * Saves a new password (`new_hash`, already checked against the policy and
 * hashed by the worker). `expected_hash` is the stored hash the worker read
 * (and verified `current` against): a change in between is a 409. The
 * current session gets a new token, every other session of the contact ends.
 */
export function setPortalPassword(
  ctx: CrmContext,
  input: {
    token_hash: string;
    expected_hash: string | null;
    new_hash: string;
    new_session_token_hash: string;
  },
): {
  contact_id: string;
  email: string;
  locale: Locale;
  first_name: string | null;
  had_password: boolean;
  revoked_sessions: number;
  expires_at: number;
  absolute_expires_at: number;
} {
  const session = requirePortalSession(ctx, input.token_hash, { access: true });
  if (!getPortalSettings(ctx).password_login) throw forbidden('password_login_disabled');
  const current = passwordHashOf(ctx, session.contact_id);
  if (current !== input.expected_hash) {
    throw new CrmError('conflict', 'the password changed meanwhile, try again');
  }
  if (
    typeof input.new_hash !== 'string' ||
    input.new_hash.length < 20 ||
    input.new_hash.length > 512
  ) {
    throw new CrmError('bad_request', 'new_hash is not a password hash');
  }
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO portal_credentials (contact_id, password_hash, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(contact_id) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at`,
    session.contact_id,
    input.new_hash,
    now,
  );
  ctx.db.run(
    `UPDATE portal_sessions SET token_hash = ? WHERE id = ?`,
    assertHash(input.new_session_token_hash, 'new_session_token_hash'),
    session.session_id,
  );
  const revoked = ctx.db.all(
    `UPDATE portal_sessions SET ${REVOKE_SET} WHERE contact_id = ? AND id <> ? AND revoked_at IS NULL RETURNING id`,
    now,
    now,
    session.contact_id,
    session.session_id,
  ).length;
  const contact = liveContact(ctx, session.contact_id)!;
  return {
    contact_id: session.contact_id,
    email: session.account.email,
    locale: mailLocale(ctx, accountOf(ctx, session.contact_id), contact),
    first_name: contact.given_name,
    had_password: current !== null,
    revoked_sessions: revoked,
    expires_at: session.expires_at,
    absolute_expires_at: session.absolute_expires_at,
  };
}

// ------------------------------------------------------------------ admin

/** Portal identity of a contact for the admin (network details only with `contacts:read_sensitive`). */
export function contactPortal(ctx: CrmContext, input: { contact_id: string }): ContactPortal {
  const row = getContactRow(ctx, input.contact_id);
  const account = accountOf(ctx, row.id);
  const masked = !ctx.actor.canReadSensitive;
  const now = ctx.now();
  const sessions = ctx.db.all<SessionRow>(
    `SELECT * FROM portal_sessions WHERE contact_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
    row.id,
    SESSIONS_SHOWN,
  );
  const iso = (ms: number) => new Date(ms).toISOString();
  const primary = row.primary_email === null ? null : normalizePortalEmail(row.primary_email);
  return {
    contact_id: row.id,
    account:
      account === undefined
        ? null
        : {
            email: account.email_normalized,
            locale: account.locale !== null && isLocale(account.locale) ? account.locale : null,
            bound_at: iso(account.bound_at),
            has_password: passwordHashOf(ctx, row.id) !== null,
          },
    sessions: sessions.map((s) => ({
      id: s.id,
      origin: s.origin,
      device: describeUserAgent(s.user_agent),
      ip: masked ? null : s.ip,
      user_agent: masked ? null : s.user_agent,
      country: masked ? null : s.country,
      created_at: iso(s.created_at),
      last_seen_at: iso(s.last_seen_at),
      expires_at: iso(s.expires_at),
      revoked_at: s.revoked_at === null ? null : iso(s.revoked_at),
      active: s.revoked_at === null && sessionState(sessionTimes(s), now) === 'valid',
    })),
    masked,
    ambiguous_email:
      account === undefined && primary !== null && primaryHolders(ctx, primary).length > 1,
    eligible: row.merged_into_id === null && hasVisibleLesson(ctx, row.id),
    link_blocked:
      account !== undefined
        ? null
        : primary === null
          ? 'no_primary_email'
          : (accountByEmail(ctx, primary)?.contact_id ?? row.id) !== row.id
            ? 'email_in_use'
            : null,
  };
}

/** Admin: ends every session of the contact (`email` is for the audit, not the API answer). */
export function revokeContactPortalSessions(
  ctx: CrmContext,
  input: { contact_id: string },
): { revoked: number; email: string | null } {
  const row = getContactRow(ctx, input.contact_id);
  return { revoked: revokePortalSessions(ctx, row.id), email: auditEmail(ctx, row.id) };
}

/**
 * Admin: unlinks the portal account (the next link request binds again from
 * the primary email), ends every session, deletes pending links and the password.
 */
export function resetPortalIdentity(
  ctx: CrmContext,
  input: { contact_id: string },
): { unlinked: boolean; revoked_sessions: number; email: string | null } {
  const row = getContactRow(ctx, input.contact_id);
  const unlinked = accountOf(ctx, row.id) !== undefined;
  // Read before the account goes: the audit shows the address that was unlinked.
  const email = auditEmail(ctx, row.id);
  const revoked = revokePortalSessions(ctx, row.id);
  ctx.db.run(`DELETE FROM portal_tokens WHERE contact_id = ?`, row.id);
  ctx.db.run(`DELETE FROM portal_credentials WHERE contact_id = ?`, row.id);
  ctx.db.run(`DELETE FROM portal_accounts WHERE contact_id = ?`, row.id);
  return { unlinked, revoked_sessions: revoked, email };
}
