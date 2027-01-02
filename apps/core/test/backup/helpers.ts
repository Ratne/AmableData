import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { tenantMigrations, type Migration } from '@amable/db';
import { engineMigrations } from '../../src/automation/migrations';
import type { BackupRow, TenantDoName } from '../../src/backup/format';
import type { BackupDeps, BackupDoStub } from '../../src/backup/service';
import {
  BACKUP_RESTORE_FENCE_KEY,
  createSqlBackup,
  type BackupSql,
  type BackupSqlRow,
  type BackupSqlValue,
} from '../../src/backup/sql-dump';
import { pendingVideoJobs } from '../../src/videos/sources';
import { mailMigrations } from '../../src/email/db/migrations';
import type { CrmActor } from '../../src/crm/context';
import { runCrmOp } from '../../src/crm/ops';
import {
  beginOutboundHoldRestore,
  finishOutboundHoldRestore,
  OUTBOUND_HOLD_META_KEY,
  requireOutboundHoldRestore,
} from '../../src/crm/outbound-hold';
import type { Env } from '../../src/env';
import {
  MAIL_ARCHIVE_STREAMS,
  TENANT_ARCHIVE_STREAMS,
  type ArchiveDb,
} from '../../src/archive/model';
import type { ArchiveDoStub } from '../../src/archive/scheduler';
import { runArchiveOp, type ArchiveHost } from '../../src/archive/store';
import { createNodeSqlDb, createTestTenant, type TestTenant } from '../crm/helpers';

/** BackupSql over node:sqlite; records the largest parameter count seen. */
export function nodeBackupSql(db: DatabaseSync): BackupSql & { maxParams: number } {
  let depth = 0;
  const port = {
    maxParams: 0,
    query(sql: string, ...params: BackupSqlValue[]): BackupSqlRow[] {
      port.maxParams = Math.max(port.maxParams, params.length);
      const bound = params.map((p): SQLInputValue =>
        p instanceof ArrayBuffer ? new Uint8Array(p) : p,
      );
      return db.prepare(sql).all(...bound) as BackupSqlRow[];
    },
    transaction<T>(fn: () => T): T {
      const name = `sp${depth}`;
      db.exec(depth === 0 ? 'BEGIN' : `SAVEPOINT ${name}`);
      depth += 1;
      try {
        const result = fn();
        depth -= 1;
        db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${name}`);
        return result;
      } catch (error) {
        depth -= 1;
        db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`);
        throw error;
      }
    },
  };
  return port;
}

function migrate(db: DatabaseSync, migrations: readonly Migration[], metaTable: string): void {
  for (const migration of migrations) {
    for (const statement of migration.statements) db.exec(statement);
  }
  const last = migrations[migrations.length - 1]?.id ?? 0;
  db.prepare(`INSERT OR REPLACE INTO ${metaTable} (key, value) VALUES ('schema_version', ?)`).run(
    String(last),
  );
}

export interface FakeTenantDos {
  crm: TestTenant;
  mail: DatabaseSync;
  engine: DatabaseSync;
  restoredCalls: number;
}

function createTenantDos(): FakeTenantDos {
  const crm = createTestTenant();
  crm.db.run(
    `INSERT OR REPLACE INTO tenant_meta (key, value) VALUES ('schema_version', ?)`,
    String(tenantMigrations[tenantMigrations.length - 1]?.id ?? 0),
  );
  const mail = new DatabaseSync(':memory:');
  migrate(mail, mailMigrations, 'mail_meta');
  const engine = new DatabaseSync(':memory:');
  migrate(engine, engineMigrations, 'engine_meta');
  return { crm, mail, engine, restoredCalls: 0 };
}

const META: Record<TenantDoName, string> = {
  tenant_db: 'tenant_meta',
  mail_db: 'mail_meta',
  engine: 'engine_meta',
};
const BOOKING_RESTORE_EPOCH = 'booking.effects-restore-epoch';
const FIC_RESTORE_AUTHORIZATION_KEY = 'fattureincloud.restore_authorized';

/** One set of node:sqlite "DOs" per tenant id, behind RPC-like stubs (structuredClone at the boundary). */
export class FakeDos {
  readonly tenants = new Map<string, FakeTenantDos>();

  get(tenantId: string): FakeTenantDos {
    let dos = this.tenants.get(tenantId);
    if (dos === undefined) {
      dos = createTenantDos();
      this.tenants.set(tenantId, dos);
    }
    return dos;
  }

  stub(tenantId: string, name: TenantDoName): BackupDoStub {
    const dos = this.get(tenantId);
    const raw = name === 'tenant_db' ? dos.crm.db.raw : name === 'mail_db' ? dos.mail : dos.engine;
    const isTenant = name === 'tenant_db';
    const backup = createSqlBackup(nodeBackupSql(raw), {
      metaTable: META[name],
      preservedMetaKeys: isTenant
        ? [OUTBOUND_HOLD_META_KEY, BOOKING_RESTORE_EPOCH, FIC_RESTORE_AUTHORIZATION_KEY]
        : [BACKUP_RESTORE_FENCE_KEY],
    });
    const rpc = <T>(value: T): Promise<T> => Promise.resolve(structuredClone(value));
    const requireRestore = (restore: number): void => {
      if (isTenant) requireOutboundHoldRestore(dos.crm.ctx(), restore);
      else backup.requireRestore(restore);
    };
    return {
      ...(isTenant
        ? {
            backupBeginRestore: (previous?: number) => {
              const restore = dos.crm.db.transaction(() => {
                const generation = beginOutboundHoldRestore(dos.crm.ctx(), previous);
                if (generation !== null) {
                  dos.crm.db.run(
                    'INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
                    BOOKING_RESTORE_EPOCH,
                    String(generation),
                  );
                }
                return generation;
              });
              return rpc(restore);
            },
            backupEndRestore: (restore: number, completed = true) =>
              rpc(
                dos.crm.db.transaction(() => {
                  const finished = finishOutboundHoldRestore(dos.crm.ctx(), restore);
                  if (finished && completed) {
                    dos.crm.db.run(
                      'DELETE FROM tenant_meta WHERE key = ? AND value = ?',
                      FIC_RESTORE_AUTHORIZATION_KEY,
                      String(restore),
                    );
                  }
                  return finished;
                }),
              ),
            backupPendingVideos: (restore: number) => {
              requireRestore(restore);
              return rpc(pendingVideoJobs(dos.crm.ctx()));
            },
          }
        : { backupFenceRestore: (restore: number) => rpc(backup.fenceRestore(restore)) }),
      backupInfo: (restore) => {
        if (restore !== undefined) requireRestore(restore);
        return rpc(backup.info());
      },
      backupDump: (cursor, restore) => {
        if (restore !== undefined) requireRestore(restore);
        return rpc(backup.dump(structuredClone(cursor)));
      },
      backupWipe: (restore) => {
        requireRestore(restore);
        return rpc(
          backup.wipe(
            isTenant
              ? {
                  beforeWipe: () =>
                    dos.crm.db.run(
                      'INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
                      FIC_RESTORE_AUTHORIZATION_KEY,
                      String(restore),
                    ),
                  afterWipe: () =>
                    dos.crm.db.run(
                      'DELETE FROM tenant_meta WHERE key = ? AND value = ?',
                      FIC_RESTORE_AUTHORIZATION_KEY,
                      String(restore),
                    ),
                }
              : undefined,
          ),
        );
      },
      backupRestore: (table: string, rows: BackupRow[], restore) => {
        requireRestore(restore);
        return rpc(backup.restore(table, structuredClone(rows)));
      },
      backupRestored: (restore) => {
        requireRestore(restore);
        dos.restoredCalls += 1;
        return Promise.resolve();
      },
    };
  }

  /** The `archive(op, input)` RPC of the tenant's TenantDb or MailDb. */
  archiveStub(
    tenantId: string,
    name: ArchiveDb,
    now: () => number = () => Date.now(),
  ): ArchiveDoStub {
    const dos = this.get(tenantId);
    const host: ArchiveHost =
      name === 'tenant_db'
        ? {
            db: dos.crm.db,
            streams: TENANT_ARCHIVE_STREAMS,
            outbox: 'crm_outbox',
            settingsTable: 'tenant_meta',
            now,
          }
        : {
            db: createNodeSqlDb(dos.mail),
            streams: MAIL_ARCHIVE_STREAMS,
            outbox: 'mail_outbox',
            settingsTable: null,
            now,
          };
    return {
      archive: (op, input) =>
        Promise.resolve(structuredClone(runArchiveOp(host, op, structuredClone(input)))),
    };
  }

  /** Env namespaces sharing fixture storage across backup and CRM calls. */
  namespaces(): Pick<Env, 'TENANT_DB' | 'MAIL_DB' | 'ENGINE'> {
    const make = (name: TenantDoName) => ({
      idFromName: (id: string) => id,
      get: (id: string) => {
        const stub = this.stub(id, name);
        if (name !== 'tenant_db') return stub;
        const crm = this.get(id).crm;
        return {
          ...stub,
          crm: (op: string, actor: CrmActor, input: unknown) =>
            Promise.resolve(
              structuredClone(runCrmOp({ db: crm.db, searchMode: crm.mode }, actor, op, input)),
            ),
        };
      },
    });
    return {
      TENANT_DB: make('tenant_db'),
      MAIL_DB: make('mail_db'),
      ENGINE: make('engine'),
    } as unknown as Pick<Env, 'TENANT_DB' | 'MAIL_DB' | 'ENGINE'>;
  }
}

interface StoredObject {
  key: string;
  bytes: Uint8Array;
  etag: string;
  uploaded: Date;
  customMetadata: Record<string, string>;
}

async function toBytes(value: unknown): Promise<Uint8Array> {
  if (typeof value === 'string') return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value.slice();
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (value instanceof ReadableStream)
    return new Uint8Array(await new Response(value).arrayBuffer());
  throw new Error('fake R2: unsupported body');
}

/** In-memory R2 subset: put/get/head/list/delete, conditional put, multipart. */
export class FakeR2 {
  readonly objects = new Map<string, StoredObject>();
  readonly partSizes: number[][] = [];
  private seq = 0;

  private store(key: string, bytes: Uint8Array, customMetadata: Record<string, string>) {
    this.seq += 1;
    const object: StoredObject = {
      key,
      bytes,
      etag: `etag-${this.seq}`,
      uploaded: new Date(),
      customMetadata,
    };
    this.objects.set(key, object);
    return this.view(object);
  }

  private view(object: StoredObject) {
    return {
      key: object.key,
      size: object.bytes.length,
      etag: object.etag,
      uploaded: object.uploaded,
      customMetadata: object.customMetadata,
    };
  }

  async put(
    key: string,
    value: unknown,
    options: { customMetadata?: Record<string, string>; onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string } } = {},
  ) {
    const existing = this.objects.get(key);
    if(existing && options.onlyIf?.etagDoesNotMatch === '*') return null;
    const want = options.onlyIf?.etagMatches;
    if (want !== undefined && existing?.etag !== want) return null;
    return this.store(key, await toBytes(value), options.customMetadata ?? {});
  }

  get(key: string) {
    const object = this.objects.get(key);
    if (object === undefined) return Promise.resolve(null);
    const bytes = object.bytes;
    return Promise.resolve({
      ...this.view(object),
      body: new Blob([bytes]).stream(),
      json: () => Promise.resolve(JSON.parse(new TextDecoder().decode(bytes)) as unknown),
      text: () => Promise.resolve(new TextDecoder().decode(bytes)),
    });
  }

  head(key: string) {
    const object = this.objects.get(key);
    return Promise.resolve(object === undefined ? null : this.view(object));
  }

  /** Like R2: `limit` (default 1000) with `truncated` + `cursor`, and `delimiter` grouping into `delimitedPrefixes`. */
  list(options: { prefix?: string; limit?: number; cursor?: string; delimiter?: string } = {}) {
    const prefix = options.prefix ?? '';
    const entries: Array<{ prefix: string } | { object: StoredObject }> = [];
    const seen = new Set<string>();
    for (const o of [...this.objects.values()].sort((a, b) => (a.key < b.key ? -1 : 1))) {
      if (!o.key.startsWith(prefix)) continue;
      const at =
        options.delimiter === undefined ? -1 : o.key.indexOf(options.delimiter, prefix.length);
      if (at < 0) {
        entries.push({ object: o });
        continue;
      }
      const group = o.key.slice(0, at + (options.delimiter?.length ?? 0));
      if (!seen.has(group)) {
        seen.add(group);
        entries.push({ prefix: group });
      }
    }
    const start = options.cursor === undefined ? 0 : Number(options.cursor);
    const limit = options.limit ?? 1000;
    const page = entries.slice(start, start + limit);
    const truncated = start + limit < entries.length;
    return Promise.resolve({
      objects: page.flatMap((e) => ('object' in e ? [this.view(e.object)] : [])),
      delimitedPrefixes: page.flatMap((e) => ('prefix' in e ? [e.prefix] : [])),
      truncated,
      ...(truncated ? { cursor: String(start + limit) } : {}),
    });
  }

  delete(keys: string | string[]) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
    return Promise.resolve();
  }

  createMultipartUpload(key: string, options: { customMetadata?: Record<string, string> } = {}) {
    const parts = new Map<number, Uint8Array>();
    const sizes: number[] = [];
    this.partSizes.push(sizes);
    return Promise.resolve({
      key,
      uploadId: `upload-${key}`,
      uploadPart: async (partNumber: number, value: unknown) => {
        const bytes = await toBytes(value);
        parts.set(partNumber, bytes);
        sizes.push(bytes.length);
        return { partNumber, etag: `part-${partNumber}` };
      },
      complete: (uploaded: { partNumber: number }[]) => {
        const ordered = uploaded.map((p) => parts.get(p.partNumber) as Uint8Array);
        const total = ordered.reduce((n, b) => n + b.length, 0);
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const part of ordered) {
          bytes.set(part, offset);
          offset += part.length;
        }
        return Promise.resolve(this.store(key, bytes, options.customMetadata ?? {}));
      },
      abort: () => Promise.resolve(),
    });
  }

  asBucket(): R2Bucket {
    return this as unknown as R2Bucket;
  }
}

export function testDeps(
  bucket: FakeR2,
  dos: FakeDos,
  db: D1Database,
  clock: { now: number },
  partSize?: number,
  slicePages?: number,
): BackupDeps {
  let n = 0;
  return {
    bucket: bucket.asBucket(),
    db,
    stub: (tenantId, name) => dos.stub(tenantId, name),
    now: () => clock.now,
    rand: () => {
      n += 1;
      return `r${String(n).padStart(8, '0')}`;
    },
    ...(partSize === undefined ? {} : { partSize }),
    ...(slicePages === undefined ? {} : { slicePages }),
  };
}
