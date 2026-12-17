import { beforeEach, describe, expect, it } from 'vitest';
import { archiveCall, archiveTenant, type ArchiveDeps } from '../../src/archive/scheduler';
import { FakeDos, FakeR2 } from '../backup/helpers';

/**
 * Student portal retention in the archive daily pass (spec §1.7): sessions
 * ended (expired or revoked) more than 30 days ago and magic links expired
 * more than a day ago are deleted; anything newer stays.
 */

const NOW = Date.UTC(2026, 9, 25, 12, 0, 0);
const TENANT = 'tenant_acme';
const DAY = 86_400_000;

let dos: FakeDos;
let deps: ArchiveDeps;

beforeEach(() => {
  dos = new FakeDos();
  const r2 = new FakeR2();
  deps = {
    bucket: r2.asBucket(),
    db: {
      prepare: () => ({ all: () => Promise.resolve({ results: [{ id: TENANT }] }) }),
    } as unknown as D1Database,
    stub: (tenantId, db) => dos.archiveStub(tenantId, db, () => NOW),
    now: () => NOW,
  };
});

const db = () => dos.get(TENANT).crm.db;

function session(id: string, expiresAt: number, revokedAt: number | null = null) {
  db().run(
    `INSERT INTO portal_sessions (id, token_hash, contact_id, origin, created_at, last_seen_at, expires_at, revoked_at)
     VALUES (?, ?, 'c1', 'link', ?, ?, ?, ?)`,
    id,
    `hash_${id}`,
    expiresAt - 7 * DAY,
    expiresAt - 7 * DAY,
    expiresAt,
    revokedAt,
  );
}

function token(hash: string, expiresAt: number) {
  db().run(
    `INSERT INTO portal_tokens (token_hash, contact_id, email_normalized, purpose, expires_at, created_at)
     VALUES (?, 'c1', 'a@example.test', 'link', ?, ?)`,
    hash,
    expiresAt,
    expiresAt - 15 * 60_000,
  );
}

const ids = (sql: string) =>
  db()
    .all<{ id: string }>(sql)
    .map((r) => r.id);

describe('portal retention', () => {
  it('deletes sessions ended over 30 days ago and links expired over a day ago in the daily pass', async () => {
    session('expired_old', NOW - 31 * DAY);
    session('expired_recent', NOW - 29 * DAY);
    // A revocation also ends the session at that moment (expires_at), see REVOKE_SET.
    session('revoked_old', NOW - 31 * DAY, NOW - 31 * DAY);
    session('live', NOW + 5 * DAY);
    token('t_old', NOW - 2 * DAY);
    token('t_recent', NOW - 3_600_000);
    token('t_live', NOW + 60_000);

    const report = await archiveTenant(deps, TENANT, NOW + 10_000);
    expect(report.complete).toBe(true);
    expect(ids(`SELECT id FROM portal_sessions ORDER BY id`)).toEqual(['expired_recent', 'live']);
    expect(ids(`SELECT token_hash AS id FROM portal_tokens ORDER BY token_hash`)).toEqual([
      't_live',
      't_recent',
    ]);
  });

  it('works in batches and says when more is left', async () => {
    for (let i = 0; i < 5; i += 1) session(`s${i}`, NOW - 40 * DAY);
    const first = await archiveCall<{ deleted: number; more: boolean }>(
      deps,
      TENANT,
      'tenant_db',
      'portal.purge',
      {
        limit: 3,
      },
    );
    expect(first).toEqual({ deleted: 3, more: true });
    const second = await archiveCall<{ deleted: number; more: boolean }>(
      deps,
      TENANT,
      'tenant_db',
      'portal.purge',
      {
        limit: 3,
      },
    );
    expect(second).toEqual({ deleted: 2, more: false });
    await expect(archiveCall(deps, TENANT, 'mail_db', 'portal.purge', {})).rejects.toThrow(
      /TenantDb/,
    );
  });
});
