import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { tenantMigrations } from '../src/migrations/tenant/index';
import { runMigrations } from '../src/runner/runner';
import { createNodeSqliteMigrationStore } from './node-sqlite-store';

/**
 * Student portal identity (tenant migration 0044): one account per contact and
 * per address, credentials of known contacts only, single tokens and sessions
 * by hash, and the indexes the session checks and the retention purge use.
 */
describe('portal schema (tenant migration 0044)', () => {
  let db: DatabaseSync;

  beforeEach(async () => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    await runMigrations(
      createNodeSqliteMigrationStore(db, {
        migrationsTable: 'do_migrations',
        metaTable: 'tenant_meta',
      }),
      tenantMigrations,
    );
    for (const id of ['c1', 'c2']) {
      db.exec(`INSERT INTO crm_contacts (id, created_at, updated_at) VALUES ('${id}', 1, 1)`);
    }
  });

  const account = (contact: string, email: string) =>
    db
      .prepare(
        `INSERT INTO portal_accounts (contact_id, email_normalized, bound_at, updated_at) VALUES (?, ?, 1, 1)`,
      )
      .run(contact, email);

  it('binds one address to one contact and only to existing contacts', () => {
    account('c1', 'ada@example.test');
    expect(() => account('c2', 'ada@example.test')).toThrow(/UNIQUE/);
    expect(() => account('c1', 'other@example.test')).toThrow(/UNIQUE|PRIMARY/);
    expect(() => account('ghost', 'ghost@example.test')).toThrow(/FOREIGN KEY/);
    expect(db.prepare(`SELECT locale FROM portal_accounts WHERE contact_id = 'c1'`).get()).toEqual({
      locale: null,
    });
    expect(() =>
      db.exec(
        `INSERT INTO portal_credentials (contact_id, password_hash, updated_at) VALUES ('ghost', 'h', 1)`,
      ),
    ).toThrow(/FOREIGN KEY/);
    db.exec(
      `INSERT INTO portal_credentials (contact_id, password_hash, updated_at) VALUES ('c1', 'h', 1)`,
    );
  });

  it('stores tokens and sessions by hash, each hash once', () => {
    const token = () =>
      db.exec(
        `INSERT INTO portal_tokens (token_hash, contact_id, email_normalized, purpose, expires_at, created_at)
         VALUES ('t1', 'c1', 'ada@example.test', 'link', 10, 1)`,
      );
    token();
    expect(token).toThrow(/UNIQUE|PRIMARY/);
    const session = (id: string) =>
      db
        .prepare(
          `INSERT INTO portal_sessions (id, token_hash, contact_id, origin, created_at, last_seen_at, expires_at)
           VALUES (?, 's1', 'c1', 'link', 1, 1, 10)`,
        )
        .run(id);
    session('a');
    expect(() => session('b')).toThrow(/UNIQUE/);
    expect(db.prepare(`SELECT revoked_at, ip FROM portal_sessions WHERE id = 'a'`).get()).toEqual({
      revoked_at: null,
      ip: null,
    });
  });

  it('indexes sessions and tokens by contact and by expiry', () => {
    const indexes = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('portal_sessions', 'portal_tokens') AND sql IS NOT NULL ORDER BY name`,
      )
      .all()
      .map((r) => (r as { name: string }).name);
    expect(indexes).toEqual([
      'portal_sessions_contact',
      'portal_sessions_expires',
      'portal_tokens_contact',
      'portal_tokens_expires',
    ]);
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT id FROM portal_sessions WHERE contact_id = 'c1' AND revoked_at IS NULL`,
      )
      .all()
      .map((r) => (r as { detail: string }).detail)
      .join(' ');
    expect(plan).toContain('portal_sessions_contact');
  });
});
