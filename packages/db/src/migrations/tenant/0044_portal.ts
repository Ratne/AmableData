import type { Migration } from '../types';

/**
 * Courses module, student portal identity (plan: corsi M4, spec §1.5 and §5.4).
 *
 * - `portal_accounts`: the identity a contact logs in with. Login (link and
 *   password) resolves ONLY through `email_normalized`; it is set when the
 *   first magic link is consumed and never follows later CRM email changes
 *   (an admin "reset identity" unlinks it).
 * - `portal_credentials`: optional password (Argon2id + pepper, `packages/auth`).
 * - `portal_tokens`: single-use magic links; only the SHA-256 of the token is
 *   stored, bound to the contact and the address it was sent to.
 * - `portal_sessions`: opaque session tokens (SHA-256 only), sliding 7 days,
 *   absolute 30 days from `created_at`; `origin` is `link` or `password`.
 *
 * Settings are `portal.*` rows of tenant_meta, no table.
 */
export const t0044Portal: Migration = {
  id: 44,
  name: 'portal',
  statements: [
    `CREATE TABLE portal_accounts (
      contact_id TEXT PRIMARY KEY REFERENCES crm_contacts (id),
      email_normalized TEXT NOT NULL UNIQUE,
      locale TEXT,
      bound_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE portal_credentials (
      contact_id TEXT PRIMARY KEY REFERENCES crm_contacts (id),
      password_hash TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE portal_tokens (
      token_hash TEXT PRIMARY KEY,
      contact_id TEXT NOT NULL,
      email_normalized TEXT NOT NULL,
      purpose TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER,
      created_at INTEGER NOT NULL
    )`,
    `CREATE INDEX portal_tokens_contact ON portal_tokens (contact_id, purpose)`,
    `CREATE INDEX portal_tokens_expires ON portal_tokens (expires_at)`,
    `CREATE TABLE portal_sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      contact_id TEXT NOT NULL,
      origin TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      country TEXT,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER
    )`,
    `CREATE INDEX portal_sessions_contact ON portal_sessions (contact_id, revoked_at)`,
    `CREATE INDEX portal_sessions_expires ON portal_sessions (expires_at)`,
  ],
};
