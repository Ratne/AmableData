import { beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUP_INTERVAL_MS,
  BACKUP_STAGING_PREFIX,
  BACKUP_RETENTION_MANUAL,
  BACKUP_RETENTION_SCHEDULED,
  BACKUP_STATE_KEY,
  INSTALLATION_BACKUP_PREFIX,
  tenantBackupPrefix,
} from '../../src/backup/format';
import { createR2JsonlGzipWriter, readJsonlGzip } from '../../src/backup/jsonl-gzip';
import { SYSTEM_ACTOR } from '../../src/crm/context';
import {
  createTenantBackup,
  listBackups,
  pruneBackups,
  restoreTenantBackup,
  runScheduledBackups,
  validateTenantBackup,
  type BackupDeps,
} from '../../src/backup/service';
import {
  addMember,
  createHarness,
  login,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
} from '../helpers/harness';
import { FakeDos, FakeR2, testDeps } from './helpers';

const T0 = Date.UTC(2026, 9, 15, 3, 0, 0);

let h: Harness;
let r2: FakeR2;
let dos: FakeDos;
let clock: { now: number };
let deps: BackupDeps;
let acme: { id: string; slug: string };

function gate() {
  let open = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

function seedDos(tenantId: string, contacts = 150): void {
  const t = dos.get(tenantId);
  for (let i = 0; i < contacts; i += 1) {
    t.crm.op('contacts.create', { given_name: `Ada${i}`, family_name: 'Lovelace' });
  }
  const insert = t.mail.prepare(
    `INSERT INTO mail_templates (id, name, body, body_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 120; i += 1)
    insert.run(`tpl_${i}`, `Template ${i}`, `<p>${i}</p>`, `h${i}`, i, i);
  t.mail.prepare(`INSERT INTO mail_meta (key, value) VALUES ('tenant_id', ?)`).run(tenantId);
  t.engine.prepare(`INSERT INTO engine_meta (key, value) VALUES ('tenant_id', ?)`).run(tenantId);
}

function counts(tenantId: string) {
  const t = dos.get(tenantId);
  const one = (row: unknown) => (row as { n: number }).n;
  return {
    contacts: one(t.crm.db.raw.prepare(`SELECT COUNT(*) AS n FROM crm_contacts`).get()),
    search: one(
      t.crm.db.raw
        .prepare(`SELECT COUNT(*) AS n FROM crm_search_fts WHERE crm_search_fts MATCH 'lovelace'`)
        .get(),
    ),
    templates: one(t.mail.prepare(`SELECT COUNT(*) AS n FROM mail_templates`).get()),
    engineTenant: t.engine.prepare(`SELECT value FROM engine_meta WHERE key = 'tenant_id'`).get(),
  };
}

async function lines(key: string): Promise<Record<string, unknown>[]> {
  const object = await r2.get(key);
  const out: Record<string, unknown>[] = [];
  for await (const line of readJsonlGzip(object?.body as ReadableStream<Uint8Array>)) {
    out.push(line as Record<string, unknown>);
  }
  return out;
}

beforeEach(async () => {
  h = await createHarness();
  r2 = new FakeR2();
  dos = new FakeDos();
  clock = { now: T0 };
  deps = testDeps(r2, dos, h.env.DB, clock, 16 * 1024);
  acme = await seedTenant(h, 'acme');
});

describe('tenant backups', () => {
  it('writes header, every DO row, the tenant D1 rows (no credentials) and an end line', async () => {
    seedDos(acme.id);
    const owner = await seedUser(h, { email: 'owner@acme.test' });
    await addMember(h, owner.id, acme.id, 'owner');
    const info = await createTenantBackup(deps, acme, 'manual');
    expect(info.key.startsWith(tenantBackupPrefix(acme.id))).toBe(true);
    expect(info.kind).toBe('manual');
    expect(info.createdAt).toBe(new Date(T0).toISOString());

    const all = await lines(info.key);
    const header = all[0] as Record<string, unknown>;
    expect(header).toMatchObject({
      type: 'header',
      format: 'amable-backup',
      version: 1,
      scope: 'tenant',
      tenantId: acme.id,
      tenantSlug: 'acme',
    });
    expect(Object.keys(header['schemas'] as object).sort()).toEqual([
      'd1',
      'engine',
      'mail_db',
      'tenant_db',
    ]);
    const rows = all.slice(1, -1);
    expect(all[all.length - 1]).toEqual({ type: 'end', rows: rows.length });
    const of = (db: string, table: string) =>
      rows.filter((r) => r['db'] === db && r['table'] === table);
    expect(of('tenant_db', 'crm_contacts')).toHaveLength(150);
    expect(of('mail_db', 'mail_templates')).toHaveLength(120);
    expect(of('d1', 'tenants')).toHaveLength(1);
    expect(of('d1', 'memberships')).toHaveLength(1);
    expect(of('d1', 'users')).toHaveLength(0);
    expect(of('d1', 'sessions')).toHaveLength(0);
    expect(rows.some((r) => String(r['table']).startsWith('crm_search_fts'))).toBe(false);
    expect(rows.some((r) => r['table'] === 'do_migrations')).toBe(false);
  });

  it('keeps the newest backups of each kind (retention)', async () => {
    for (let i = 0; i < BACKUP_RETENTION_SCHEDULED + 3; i += 1) {
      clock.now += 60_000;
      await createTenantBackup(deps, acme, 'scheduled');
    }
    for (let i = 0; i < BACKUP_RETENTION_MANUAL + 2; i += 1) {
      clock.now += 60_000;
      await createTenantBackup(deps, acme, 'manual');
    }
    const kept = await listBackups(deps, tenantBackupPrefix(acme.id));
    expect(kept.filter((b) => b.kind === 'scheduled')).toHaveLength(BACKUP_RETENTION_SCHEDULED);
    expect(kept.filter((b) => b.kind === 'manual')).toHaveLength(BACKUP_RETENTION_MANUAL);
    expect(kept[0]?.createdAt).toBe(new Date(clock.now).toISOString());
    const newestScheduled = kept.find((b) => b.kind === 'scheduled');
    expect(newestScheduled?.createdAt).toBe(
      new Date(T0 + (BACKUP_RETENTION_SCHEDULED + 3) * 60_000).toISOString(),
    );
    expect(await pruneBackups(deps, tenantBackupPrefix(acme.id))).toEqual([]);
  });

  it('restores into a fresh tenant (lost DOs) and over modified data', async () => {
    seedDos(acme.id);
    const before = counts(acme.id);
    expect(before).toMatchObject({ contacts: 150, search: 150, templates: 120 });
    const backup = await createTenantBackup(deps, acme, 'manual');

    dos.tenants.delete(acme.id);
    expect(counts(acme.id)).toMatchObject({ contacts: 0, templates: 0, engineTenant: undefined });
    clock.now += 60_000;
    const summary = await restoreTenantBackup(deps, acme, backup.id);
    expect(summary.rows.tenant_db).toBeGreaterThan(150);
    expect(summary.rows.mail_db).toBe(121);
    expect(summary.skippedD1Rows).toBe(1);
    expect(counts(acme.id)).toEqual(before);
    expect(dos.get(acme.id).restoredCalls).toBe(3);

    dos.get(acme.id).crm.op('contacts.create', { given_name: 'Extra', family_name: 'Lovelace' });
    dos.get(acme.id).mail.prepare(`DELETE FROM mail_templates WHERE id = 'tpl_1'`).run();
    clock.now += 60_000;
    await restoreTenantBackup(deps, acme, backup.id);
    expect(counts(acme.id)).toEqual(before);

    const list = await listBackups(deps, tenantBackupPrefix(acme.id));
    expect(list.map((b) => b.id)).toContain(backup.id);
    expect(list.map((b) => b.id)).toContain(summary.safetyBackupId);
  });

  it('queues again the lesson videos a restore leaves queued or processing without a job', async () => {
    seedDos(acme.id, 1);
    const t = dos.get(acme.id);
    const course = t.crm.op('courses.create', { title: 'Course' });
    const module = t.crm.op('courses.modules.create', { course_id: course.id, title: 'M' });
    const lesson = t.crm.op('courses.lessons.create', { module_id: module.id, title: 'L' });
    const video = (id: string, status: string, deleted: number | null = null) =>
      t.crm.db.run(
        `INSERT INTO course_videos (id, lesson_id, locale, status, source_key, source_filename, source_size,
           source_container, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'src', 'a.mp4', 10, 'mp4', ?, 1, 1)`,
        id,
        lesson.id,
        id,
        status,
        deleted,
      );
    // One slot per language: the id doubles as the locale to keep them apart.
    video('it', 'queued');
    video('en', 'processing');
    video('es', 'ready');
    video('de', 'queued', 5);
    const backup = await createTenantBackup(deps, acme, 'manual');
    // The jobs are gone since (done, dropped), and one video still has its running job.
    await h.env.DB.prepare(
      `INSERT INTO video_jobs (video_id, tenant_id, status, job_id, attempts, enqueued_at, started_at, lease_until)
       VALUES ('en', ?, 'running', 'job_1', 1, 1, 1, ?)`,
    )
      .bind(acme.id, T0 + 600_000)
      .run();
    clock.now += 60_000;
    await restoreTenantBackup(deps, acme, backup.id);
    const jobs = await h.env.DB.prepare(
      `SELECT video_id, tenant_id, status, job_id FROM video_jobs ORDER BY video_id`,
    ).all();
    expect(jobs.results).toEqual([
      { video_id: 'en', tenant_id: acme.id, status: 'running', job_id: 'job_1' },
      { video_id: 'it', tenant_id: acme.id, status: 'queued', job_id: null },
    ]);
  });

  it('holds scheduled effects through JSON restore and ignores an older snapshot hold', async () => {
    seedDos(acme.id, 2);
    const original = await createTenantBackup(deps, acme, 'manual');
    const crm = dos.get(acme.id).crm;
    crm.db.run(
      "INSERT INTO tenant_meta (key, value) VALUES ('mcp.outbound_hold', ?)",
      '{"generation":5,"held":true}',
    );
    const current = await createTenantBackup(deps, acme, 'manual');
    expect(
      (await lines(current.key)).some((line) =>
        JSON.stringify(line).includes('"mcp.outbound_hold"'),
      ),
    ).toBe(false);

    const historicalId = '2026-10-15T03-00-00-000Z-manual-hist0001';
    const writer = createR2JsonlGzipWriter(
      r2.asBucket(),
      `${tenantBackupPrefix(acme.id)}${historicalId}.jsonl.gz`,
    );
    const all = await lines(original.key);
    for (const line of all.slice(0, -1)) await writer.write(line);
    await writer.write({
      type: 'row',
      db: 'tenant_db',
      table: 'tenant_meta',
      row: { key: 'mcp.outbound_hold', value: '{"generation":1,"held":false}' },
    });
    await writer.write({ type: 'end', rows: all.length - 1 });
    await writer.close();

    const inProgress = gate();
    const resume = gate();
    const paused: BackupDeps = {
      ...deps,
      stub(tenantId, name) {
        const stub = deps.stub(tenantId, name);
        if (name !== 'mail_db') return stub;
        return {
          ...stub,
          async backupWipe(restore) {
            inProgress.open();
            await resume.wait;
            await stub.backupWipe(restore);
          },
        };
      },
    };
    const restoring = restoreTenantBackup(paused, acme, historicalId);
    try {
      await Promise.race([inProgress.wait, restoring]);
      expect(counts(acme.id).contacts).toBe(0);
      expect(crm.op('workspace.outboundHold.status', {})).toEqual({
        generation: 6,
        held: true,
        restoring: 6,
      });
      expect(() => crm.op('workspace.outboundHold.approve', { generation: 6 })).toThrow(
        'Workspace backup restore in progress.',
      );
      await expect(restoreTenantBackup(deps, acme, original.id)).rejects.toMatchObject({
        code: 'backup_restore_in_progress',
      });
    } finally {
      resume.open();
      await restoring;
    }
    expect(counts(acme.id).contacts).toBe(2);
    expect(crm.op('workspace.outboundHold.status', {})).toEqual({ generation: 7, held: true });
    expect(() => crm.op('workspace.outboundHold.approve', { generation: 6 })).toThrow(
      'Workspace outbound hold generation changed.',
    );
    expect(crm.op('workspace.outboundHold.approve', { generation: 7 })).toEqual({
      generation: 7,
      held: false,
    });
  });

  it('rejects JSON restore before writing if the TenantDb guard is unavailable', async () => {
    seedDos(acme.id, 2);
    const backup = await createTenantBackup(deps, acme, 'manual');
    const before = counts(acme.id);
    const unavailable: BackupDeps = {
      ...deps,
      stub(tenantId, name) {
        const stub = deps.stub(tenantId, name);
        if (name !== 'tenant_db') return stub;
        const { backupBeginRestore: _begin, ...oldStub } = stub;
        return oldStub;
      },
    };

    await expect(restoreTenantBackup(unavailable, acme, backup.id)).rejects.toMatchObject({
      code: 'backup_restore_unavailable',
    });
    expect(counts(acme.id)).toEqual(before);
    expect(dos.get(acme.id).restoredCalls).toBe(0);
  });

  it('lets an owner retry an interrupted restore while rejecting late writes from its generation', async () => {
    seedDos(acme.id, 2);
    const backup = await createTenantBackup(deps, acme, 'manual');
    const before = counts(acme.id);
    const interrupted = gate();
    const resume = gate();
    const paused: BackupDeps = {
      ...deps,
      stub(tenantId, name) {
        const stub = deps.stub(tenantId, name);
        if (name !== 'mail_db') return stub;
        return {
          ...stub,
          async backupWipe(restore) {
            interrupted.open();
            await resume.wait;
            await stub.backupWipe(restore);
          },
        };
      },
    };
    const abandoned = restoreTenantBackup(paused, acme, backup.id);
    const outcome = abandoned.then(
      () => null,
      (error: unknown) => error,
    );
    try {
      await Promise.race([interrupted.wait, abandoned]);
      const { crm, restoredCalls: beforeRestoredCalls } = dos.get(acme.id);
      crm.op(
        'contacts.create',
        { given_name: 'Local concurrent fixture' },
        { ...SYSTEM_ACTOR, suppressOutbound: true },
      );
      expect(crm.op('workspace.outboundHold.status', {})).toEqual({
        generation: 2,
        held: true,
        restoring: 1,
      });
      await expect(restoreTenantBackup(deps, acme, backup.id, 2)).rejects.toMatchObject({
        code: 'backup_restore_generation_changed',
      });
      await restoreTenantBackup(deps, acme, backup.id, 1);
      expect(counts(acme.id)).toEqual(before);
      expect(dos.get(acme.id).restoredCalls - beforeRestoredCalls).toBe(3);
      expect(crm.op('workspace.outboundHold.status', {})).toEqual({ generation: 4, held: true });
      for (const name of ['tenant_db', 'mail_db', 'engine'] as const) {
        const stub = deps.stub(acme.id, name);
        const fence = stub.backupFenceRestore;
        if (fence !== undefined) {
          await expect(async () => fence(1)).rejects.toThrow('restore authorization changed');
        }
        for (const invoke of [
          () => stub.backupWipe(1),
          () => stub.backupRestore('reserved_fixture', [], 1),
          () => stub.backupRestored(1),
        ]) {
          await expect(async () => invoke()).rejects.toThrow('restore authorization changed');
        }
      }
      expect(crm.op('workspace.outboundHold.approve', { generation: 4 })).toEqual({
        generation: 4,
        held: false,
      });
    } finally {
      resume.open();
      await outcome;
    }
    expect(await outcome).toMatchObject({ code: 'backup_restore_generation_changed' });
    expect(counts(acme.id)).toEqual(before);
  });

  it('keeps recovery locked if a database cannot acknowledge its fence', async () => {
    seedDos(acme.id, 2);
    const { crm: seedCrm } = dos.get(acme.id);
    const revision = crypto.randomUUID();
    seedCrm.db.run(
      `INSERT INTO crm_fic_config_revisions (revision, company_id, config_json, created_at)
       VALUES (?, 12345, '{}', 1)`,
      revision,
    );
    const backup = await createTenantBackup(deps, acme, 'manual');
    const before = counts(acme.id);
    const failure = new Error('fixture fence unavailable');
    const partial: BackupDeps = {
      ...deps,
      stub(tenantId, name) {
        const stub = deps.stub(tenantId, name);
        if (name !== 'engine') return stub;
        return { ...stub, backupFenceRestore: () => Promise.reject(failure) };
      },
    };

    await expect(restoreTenantBackup(partial, acme, backup.id)).rejects.toBe(failure);
    const { crm } = dos.get(acme.id);
    expect(counts(acme.id)).toEqual(before);
    expect(crm.op('workspace.outboundHold.status', {})).toEqual({
      generation: 1,
      held: true,
      restoring: 1,
    });
    expect(
      crm.db.all<{ value: string }>(
        `SELECT value FROM tenant_meta WHERE key = 'fattureincloud.restore_authorized'`,
      ),
    ).toEqual([]);
    expect(() =>
      crm.db.run('DELETE FROM crm_fic_config_revisions WHERE revision = ?', revision),
    ).toThrow(/immutable/);
    expect(() => crm.op('workspace.outboundHold.approve', { generation: 1 })).toThrow(
      'Workspace backup restore in progress.',
    );
    await restoreTenantBackup(deps, acme, backup.id, 1);
    expect(crm.op('workspace.outboundHold.status', {})).toEqual({ generation: 3, held: true });
  });

  it('discards the safety backup when recovery supersedes its paginated dump', async () => {
    seedDos(acme.id);
    const backup = await createTenantBackup(deps, acme, 'manual');
    const crm = dos.get(acme.id).crm;
    for (let i = 0; i < 30; i += 1) {
      crm.op('contacts.create', { given_name: `Before recovery ${i}` });
    }

    const interrupted = gate();
    const resume = gate();
    const paused: BackupDeps = {
      ...deps,
      stub(tenantId, name) {
        const stub = deps.stub(tenantId, name);
        if (name !== 'tenant_db') return stub;
        return {
          ...stub,
          async backupDump(cursor, restore?: number) {
            if (cursor !== null) {
              interrupted.open();
              await resume.wait;
            }
            return stub.backupDump(cursor, restore);
          },
        };
      },
    };
    const abandoned = restoreTenantBackup(paused, acme, backup.id);
    const outcome = abandoned.then(
      () => null,
      (error: unknown) => error,
    );
    let safetyId: string;
    try {
      await Promise.race([interrupted.wait, abandoned]);
      const { safetyBackupId } = await restoreTenantBackup(deps, acme, backup.id, 1);
      safetyId = safetyBackupId;
      expect(counts(acme.id).contacts).toBe(150);
    } finally {
      resume.open();
      await outcome;
    }
    expect(await outcome).toMatchObject({ code: 'backup_restore_generation_changed' });
    const backups = await listBackups(deps, tenantBackupPrefix(acme.id));
    expect(backups.map(({ id }) => id).sort()).toEqual([backup.id, safetyId].sort());
    const safety = backups.find(({ id }) => id === safetyId)!;
    const contactRows = (await lines(safety.key)).filter(
      (line) => line['db'] === 'tenant_db' && line['table'] === 'crm_contacts',
    );
    expect(contactRows).toHaveLength(180);
    expect((await r2.list({ prefix: BACKUP_STAGING_PREFIX })).objects).toEqual([]);
  });

  it('keeps scheduled effects held after a known restore error without rearming DOs', async () => {
    seedDos(acme.id, 2);
    const { crm } = dos.get(acme.id);
    const revision = crypto.randomUUID();
    crm.db.run(
      `INSERT INTO crm_fic_config_revisions (revision, company_id, config_json, created_at)
       VALUES (?, 12345, '{}', 1)`,
      revision,
    );
    const backup = await createTenantBackup(deps, acme, 'manual');
    const error = new Error('restore write interrupted');
    const failing: BackupDeps = {
      ...deps,
      stub(tenantId, name) {
        const stub = deps.stub(tenantId, name);
        if (name !== 'mail_db') return stub;
        return { ...stub, backupWipe: () => Promise.reject(error) };
      },
    };
    await expect(restoreTenantBackup(failing, acme, backup.id)).rejects.toBe(error);
    const { crm: restoredCrm, restoredCalls } = dos.get(acme.id);
    expect(restoredCalls).toBe(0);
    expect(restoredCrm.op('workspace.outboundHold.status', {})).toEqual({ generation: 2, held: true });
    expect(
      restoredCrm.db.all<{ value: string }>(
        `SELECT value FROM tenant_meta WHERE key = 'fattureincloud.restore_authorized'`,
      ),
    ).toEqual([]);
    const interruptedRevision = crypto.randomUUID();
    restoredCrm.db.run(
      `INSERT INTO crm_fic_config_revisions (revision, company_id, config_json, created_at)
       VALUES (?, 12345, '{}', 2)`,
      interruptedRevision,
    );
    expect(() =>
      restoredCrm.db.run(
        'DELETE FROM crm_fic_config_revisions WHERE revision = ?',
        interruptedRevision,
      ),
    ).toThrow(/immutable/);
    expect(() => restoredCrm.op('workspace.outboundHold.approve', { generation: 1 })).toThrow(
      'Workspace outbound hold generation changed.',
    );
    await restoreTenantBackup(deps, acme, backup.id);
    expect(counts(acme.id).contacts).toBe(2);
    expect(
      restoredCrm.db.all<{ revision: string }>(
        'SELECT revision FROM crm_fic_config_revisions WHERE revision = ?',
        revision,
      ),
    ).toEqual([{ revision }]);
    expect(
      restoredCrm.db.all<{ value: string }>(
        `SELECT value FROM tenant_meta WHERE key = 'fattureincloud.restore_authorized'`,
      ),
    ).toEqual([]);
    expect(restoredCrm.op('workspace.outboundHold.status', {})).toEqual({ generation: 4, held: true });
  });

  it('rejects foreign, mismatched and truncated backups before touching data', async () => {
    seedDos(acme.id, 5);
    const other = await seedTenant(h, 'other');
    seedDos(other.id, 3);
    const backup = await createTenantBackup(deps, acme, 'manual');

    const stored = r2.objects.get(backup.key);
    await r2.put(`${tenantBackupPrefix(other.id)}${backup.id}.jsonl.gz`, stored?.bytes);
    await expect(restoreTenantBackup(deps, other, backup.id)).rejects.toMatchObject({
      code: 'backup_wrong_tenant',
    });
    expect(counts(other.id).contacts).toBe(3);

    const truncatedId = '2026-10-15T03-00-00-000Z-manual-trunc0001';
    const writer = createR2JsonlGzipWriter(
      r2.asBucket(),
      `${tenantBackupPrefix(acme.id)}${truncatedId}.jsonl.gz`,
    );
    const all = await lines(backup.key);
    for (const line of all.slice(0, -1)) await writer.write(line);
    await writer.close();
    await expect(validateTenantBackup(deps, acme, truncatedId)).rejects.toMatchObject({
      code: 'backup_invalid',
    });

    dos
      .get(acme.id)
      .mail.prepare(`UPDATE mail_meta SET value = '999' WHERE key = 'schema_version'`)
      .run();
    await expect(restoreTenantBackup(deps, acme, backup.id)).rejects.toMatchObject({
      code: 'backup_schema_mismatch',
    });
    await expect(restoreTenantBackup(deps, acme, 'missing')).rejects.toMatchObject({
      code: 'backup_not_found',
    });
    expect(counts(acme.id).contacts).toBe(5);
  });
});

describe('scheduled backups', () => {
  it('runs once a day per scope, oldest first, within the per-tick cap', async () => {
    const beta = await seedTenant(h, 'beta');
    seedDos(acme.id, 2);
    seedDos(beta.id, 2);

    const first = await runScheduledBackups(deps, { maxBackups: 2 });
    expect(first).toEqual({ status: 'ran', done: ['_installation', acme.id], failed: [] });
    clock.now += 5 * 60_000;
    const second = await runScheduledBackups(deps, { maxBackups: 2 });
    expect(second.done).toEqual([beta.id]);
    clock.now += 5 * 60_000;
    expect((await runScheduledBackups(deps)).status).toBe('idle');

    expect(await listBackups(deps, INSTALLATION_BACKUP_PREFIX)).toHaveLength(1);
    const install = await lines(
      (await listBackups(deps, INSTALLATION_BACKUP_PREFIX))[0]?.key ?? '',
    );
    expect(install.some((l) => l['table'] === 'users' || l['table'] === 'tenants')).toBe(true);
    expect((await listBackups(deps, tenantBackupPrefix(beta.id)))[0]?.kind).toBe('scheduled');

    clock.now = T0 + BACKUP_INTERVAL_MS;
    const next = await runScheduledBackups(deps);
    expect(next.done).toEqual(['_installation', acme.id]);
    clock.now += 5 * 60_000;
    expect((await runScheduledBackups(deps)).done).toEqual([beta.id]);
  });

  it('suspends on the tick budget and resumes across ticks into complete files', async () => {
    seedDos(acme.id, 150);
    // One page per slice, and a clock that moves 25 ms per look at it: a 60 ms
    // budget forces every tick to suspend after a couple of slices.
    const base = testDeps(r2, dos, h.env.DB, clock, 16 * 1024, 1);
    const ticking: BackupDeps = {
      ...base,
      now: () => {
        clock.now += 25;
        return clock.now;
      },
    };
    let ticks = 0;
    let suspendedTicks = 0;
    let sawStaging = false;
    const doneScopes = new Set<string>();
    while (!doneScopes.has(acme.id) || !doneScopes.has('_installation')) {
      ticks += 1;
      expect(ticks).toBeLessThan(500);
      const summary = await runScheduledBackups(ticking, { maxBackups: 1, budgetMs: 60 });
      expect(summary.failed).toEqual([]);
      expect(summary.status).toBe('ran');
      for (const scope of summary.done) doneScopes.add(scope);
      if (summary.done.length === 0) {
        suspendedTicks += 1;
        // A tick can suspend even before its first slice; count the ones with stored slices.
        const staged = await r2.list({ prefix: BACKUP_STAGING_PREFIX });
        if (staged.objects.length > 0) sawStaging = true;
      }
      clock.now += 5 * 60_000;
    }
    expect(suspendedTicks).toBeGreaterThan(0);
    expect(sawStaging).toBe(true);

    const backup = (await listBackups(ticking, tenantBackupPrefix(acme.id)))[0];
    const all = await lines(backup?.key ?? '');
    expect(all[0]).toMatchObject({ type: 'header', scope: 'tenant', tenantId: acme.id });
    expect(all[all.length - 1]).toEqual({ type: 'end', rows: all.length - 2 });
    expect(all.filter((l) => l['table'] === 'crm_contacts')).toHaveLength(150);
    expect(all.filter((l) => l['table'] === 'mail_templates')).toHaveLength(120);
    const install = (await listBackups(ticking, INSTALLATION_BACKUP_PREFIX))[0];
    const installLines = await lines(install?.key ?? '');
    expect(installLines[installLines.length - 1]).toMatchObject({ type: 'end' });
    expect(installLines.some((l) => l['table'] === 'tenants')).toBe(true);

    expect((await r2.list({ prefix: BACKUP_STAGING_PREFIX })).objects).toHaveLength(0);
    const state = JSON.parse(new TextDecoder().decode(r2.objects.get(BACKUP_STATE_KEY)?.bytes)) as {
      inProgress: unknown;
    };
    expect(state.inProgress).toBeNull();
  });

  it('stops a tick at its page budget (D1 queries per invocation) and completes on later ticks', async () => {
    seedDos(acme.id, 150);
    const deps = testDeps(r2, dos, h.env.DB, clock, 16 * 1024, 1);
    let pages = 0;
    const counting: BackupDeps = {
      ...deps,
      stub: (tenantId, name) => {
        const stub = deps.stub(tenantId, name);
        return {
          ...stub,
          backupDump: (cursor) => {
            pages += 1;
            return stub.backupDump(cursor);
          },
        };
      },
    };
    const first = await runScheduledBackups(counting, { maxBackups: 5, maxPages: 3 });
    expect(first.status).toBe('ran');
    expect(pages).toBeLessThanOrEqual(3);
    let ticks = 1;
    const done = new Set(first.done);
    while (!done.has(acme.id)) {
      ticks += 1;
      expect(ticks).toBeLessThan(500);
      clock.now += 5 * 60_000;
      for (const scope of (await runScheduledBackups(counting, { maxBackups: 5, maxPages: 3 }))
        .done)
        done.add(scope);
    }
    expect(ticks).toBeGreaterThan(1);
    const backup = (await listBackups(counting, tenantBackupPrefix(acme.id)))[0];
    const all = await lines(backup?.key ?? '');
    expect(all.filter((l) => l['table'] === 'crm_contacts')).toHaveLength(150);
  });

  it('keeps the stored slices after a failure and resumes after the retry window', async () => {
    seedDos(acme.id, 150);
    const base = testDeps(r2, dos, h.env.DB, clock, 16 * 1024, 1);
    let failures = 1;
    const deps2: BackupDeps = {
      ...base,
      stub: (tenantId, name) => {
        const stub = base.stub(tenantId, name);
        if (name !== 'mail_db') return stub;
        return {
          ...stub,
          backupDump: (cursor) => {
            if (failures > 0) {
              failures -= 1;
              return Promise.reject(new Error('mail DO unreachable'));
            }
            return stub.backupDump(cursor);
          },
        };
      },
    };
    // The installation is fresh: only acme is due.
    await r2.put(
      BACKUP_STATE_KEY,
      JSON.stringify({
        version: 1,
        installation: clock.now,
        tenants: {},
        retryAt: {},
        leaseUntil: null,
      }),
    );
    const first = await runScheduledBackups(deps2);
    expect(first).toMatchObject({ status: 'ran', done: [], failed: [acme.id] });
    const afterFailure = JSON.parse(
      new TextDecoder().decode(r2.objects.get(BACKUP_STATE_KEY)?.bytes),
    ) as { inProgress: { scope: string; staged: number } | null };
    expect(afterFailure.inProgress?.scope).toBe(acme.id);
    expect(afterFailure.inProgress?.staged).toBeGreaterThan(0);

    // Inside the retry window nothing is due.
    clock.now += 60_000;
    expect((await runScheduledBackups(deps2)).status).toBe('idle');

    clock.now += 60 * 60_000;
    const second = await runScheduledBackups(deps2);
    expect(second).toMatchObject({ status: 'ran', done: [acme.id], failed: [] });
    const backup = (await listBackups(deps2, tenantBackupPrefix(acme.id)))[0];
    const all = await lines(backup?.key ?? '');
    expect(all[all.length - 1]).toEqual({ type: 'end', rows: all.length - 2 });
    expect(all.filter((l) => l['table'] === 'crm_contacts')).toHaveLength(150);
    expect(all.filter((l) => l['table'] === 'mail_templates')).toHaveLength(120);
    expect((await r2.list({ prefix: BACKUP_STAGING_PREFIX })).objects).toHaveLength(0);
  });

  it('skips while another tick holds the lease and drops deleted tenants from the state', async () => {
    seedDos(acme.id, 1);
    await r2.put(
      BACKUP_STATE_KEY,
      JSON.stringify({
        version: 1,
        installation: null,
        tenants: { t_gone: T0 },
        retryAt: {},
        leaseUntil: T0 + 60_000,
      }),
    );
    expect((await runScheduledBackups(deps)).status).toBe('locked');
    clock.now += 61_000;
    expect((await runScheduledBackups(deps)).status).toBe('ran');
    const state = JSON.parse(new TextDecoder().decode(r2.objects.get(BACKUP_STATE_KEY)?.bytes)) as {
      tenants: Record<string, number>;
      leaseUntil: number | null;
    };
    expect(Object.keys(state.tenants)).toEqual([acme.id]);
    expect(state.leaseUntil).toBeNull();
  });
});

describe('backup routes', () => {
  async function setup() {
    Object.assign(h.env, { FILES: r2.asBucket(), ...dos.namespaces() });
    seedDos(acme.id, 3);
    const owner = await seedUser(h, { email: 'owner@acme.test' });
    const admin = await seedUser(h, { email: 'admin@acme.test' });
    await addMember(h, owner.id, acme.id, 'owner');
    await addMember(h, admin.id, acme.id, 'admin');
    return { owner: await login(h, owner.email), admin: await login(h, admin.email) };
  }

  it('is owner only and requires a step-up for create, download and restore', async () => {
    const { owner, admin } = await setup();
    expect((await admin.get('/api/t/acme/backups')).status).toBe(403);
    await stepUp(h, admin);
    expect((await admin.post('/api/t/acme/backups')).status).toBe(403);

    const empty = await owner.get('/api/t/acme/backups');
    expect(empty.status).toBe(200);
    expect(empty.body['backups']).toEqual([]);

    const noStepUp = await owner.post('/api/t/acme/backups');
    expect(noStepUp.status).toBe(403);
    expect(noStepUp.body['error']).toBe('step_up_required');

    await stepUp(h, owner);
    const created = await owner.post('/api/t/acme/backups');
    expect(created.status).toBe(201);
    const backup = created.body['backup'] as { id: string; kind: string; size: number };
    expect(backup.kind).toBe('manual');
    expect(backup.size).toBeGreaterThan(0);
    expect((await owner.post('/api/t/acme/backups')).status).toBe(429);

    const listed = await owner.get('/api/t/acme/backups');
    expect((listed.body['backups'] as { id: string }[]).map((b) => b.id)).toEqual([backup.id]);

    const download = await owner.get(`/api/t/acme/backups/${backup.id}/download`);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('application/gzip');
    expect(download.headers.get('content-disposition')).toContain('amable-backup-acme-');
    expect((await owner.get('/api/t/acme/backups/..%2F..%2Fx/download')).status).toBe(404);

    const wrong = await owner.post(`/api/t/acme/backups/${backup.id}/restore`, { confirm: 'nope' });
    expect(wrong.status).toBe(422);
    dos.get(acme.id).crm.op('contacts.create', { given_name: 'Later', family_name: 'Lovelace' });
    const restored = await owner.post(`/api/t/acme/backups/${backup.id}/restore`, {
      confirm: 'acme',
    });
    expect(restored.status).toBe(200);
    expect(counts(acme.id).contacts).toBe(3);

    h.clock.advance(6 * 60_000);
    const stale = await owner.get(`/api/t/acme/backups/${backup.id}/download`);
    expect(stale.body['error']).toBe('step_up_required');

    const { results } = await h.env.DB.prepare(
      `SELECT action FROM audit_log WHERE action LIKE 'tenant.backup_%' ORDER BY created_at, action`,
    ).all<{ action: string }>();
    expect(results.map((r) => r.action).sort()).toEqual([
      'tenant.backup_created',
      'tenant.backup_downloaded',
      'tenant.backup_restored',
    ]);
  });

  it('audits a stepped-up owner recovering the observed generation', async () => {
    const { owner, admin } = await setup();
    const backup = await createTenantBackup(deps, acme, 'manual');
    const created = await deps.stub(acme.id, 'tenant_db').backupBeginRestore?.();
    expect(created).toBe(1);
    const route = `/api/t/acme/backups/${backup.id}/restore`;
    const body = { confirm: 'acme', recover_generation: 1 };
    expect((await owner.post(route, body)).body['error']).toBe('step_up_required');
    await stepUp(h, admin);
    expect((await admin.post(route, body)).status).toBe(403);
    await stepUp(h, owner);
    expect((await owner.get('/api/t/acme/mcp-outbound-hold')).body).toEqual({
      generation: 1,
      held: true,
      restoring: 1,
    });
    expect(await owner.post(route, { confirm: 'acme' })).toMatchObject({
      status: 409,
      body: { error: 'backup_restore_in_progress' },
    });
    expect(await owner.post(route, { ...body, recover_generation: 2 })).toMatchObject({
      status: 409,
      body: { error: 'backup_restore_generation_changed' },
    });
    expect((await owner.post(route, body)).status).toBe(200);
    expect((await owner.get('/api/t/acme/mcp-outbound-hold')).body).toEqual({
      generation: 3,
      held: true,
    });
    const { results } = await h.env.DB.prepare(
      `SELECT actor_type, target, details FROM audit_log
       WHERE tenant_id = ? AND action = 'tenant.backup_restore_recovery_requested'`,
    )
      .bind(acme.id)
      .all<{ actor_type: string; target: string; details: string }>();
    expect(results).toHaveLength(2);
    expect(results).toEqual(
      expect.arrayContaining(
        [1, 2].map((generation) => ({
          actor_type: 'user',
          target: backup.id,
          details: JSON.stringify({ generation }),
        })),
      ),
    );
  });
});
