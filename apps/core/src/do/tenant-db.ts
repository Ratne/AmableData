import { DurableObject } from 'cloudflare:workers';
import { createDoSqliteMigrationStore, runMigrations, tenantMigrations } from '@amable/db';
import { TENANT_ARCHIVE_STREAMS } from '../archive/model';
import { runArchiveOp, type ArchiveHost, type ArchiveOpResult } from '../archive/store';
import type { BackupRow } from '../backup/format';
import {
  backupSqlFromStorage,
  createSqlBackup,
  type BackupDbInfo,
  type DumpCursor,
  type DumpPage,
} from '../backup/sql-dump';
import {
  BOOKING_EFFECT_PREFIX,
  nextBookingEffectDue,
  pendingBookingIds,
  recoverBookingEffect,
} from '../booking/effects';
import { BOOKING_RESTORE_EPOCH } from '../booking/revision';
import { affectsChargeSchedule } from '../checkout/ops';
import { nextConfirmationDue } from '../checkout/confirmation';
import { nextSeatHoldDue, releaseSeatHolds } from '../checkout/holds';
import { runRenewalCharges, type TenantCall } from '../checkout/renewals';
import { nextSessionCleanup } from '../checkout/sessions';
import { nextLeadDue } from '../checkout/leads';
import { nextSummaryDue } from '../checkout/bank-transfer';
import { affectsBillingSchedule } from '../commerce/ops';
import { seedCommerce, type CommerceSeedSummary } from '../commerce/seed';
import { nextBillingDue, nextChargeDue } from '../commerce/subscriptions';
import { queuesCourseRecalc } from '../courses/ops';
import { PORTAL_SECRET_TABLES } from '../courses/portal/gdpr';
import { hasCourseRecalc, queueAllCourseRecalcs } from '../courses/progress';
import { pendingVideoJobs } from '../videos/sources';
import { createCrmContext, SYSTEM_ACTOR, type CrmActor, type SearchMode } from '../crm/context';
import { createDoSqlDb } from '../crm/db/do-sql';
import type { SqlDb } from '../crm/db/sql';
import { runCrmOp, type CrmOpOutput, type CrmResult } from '../crm/ops';
import {
  beginOutboundHoldRestore,
  finishOutboundHoldRestore,
  OUTBOUND_HOLD_META_KEY,
  readOutboundHold,
  requireOutboundHoldRestore,
} from '../crm/outbound-hold';
import { ensureSearchIndex } from '../crm/search/index-store';
import { seedCrm, type CrmSeedSummary } from '../crm/seed';
import {
  AUDIT_RETRY_MS,
  drainWriteAudits,
  hasPendingWriteAudit,
  PENDING_WRITE_AUDIT_PREFIX,
} from '../crm/write-receipt';
import { nextSalesRecordingDue } from '../crm/sales-recordings';
import type { Env } from '../env';
import { nextEsignDue } from '../esign/due';
import { runEsignDue } from '../esign/runner';
import { AlarmStepError, reportAlarmFailure, withAlarmReporting } from '../platform/telemetry';
import { tenantUsageCounts, type TenantUsageCounts } from '../platform/usage-counts';
import { armPointInTime } from './point-in-time';

const FIC_RESTORE_AUTHORIZATION_KEY = 'fattureincloud.restore_authorized';

/**
 * TenantDb — one SQLite-backed Durable Object per tenant (addressed by tenant id).
 * Holds all CRM data of that tenant; total isolation, no noisy neighbors.
 *
 * Normal RPCs and alarms initialize the database under blockConcurrencyWhile.
 * The metadata estimate can read its existing schema without initializing it.
 */
/** Only RPC mutations that can move an invitation, reminder, expiry or sealing timer. */
function affectsEsignSchedule(op: string, input: unknown): boolean {
  switch (op) {
    case 'esign.requests.create':
    case 'esign.requests.createFromAutomation':
    case 'esign.requests.void':
    case 'esign.requests.remind':
    case 'esign.requests.retryFinalize':
    case 'esign.signer.complete':
    case 'esign.signer.decline':
    case 'esign.markFinalized':
    case 'esign.markFinalizeFailed':
      return true;
    case 'automation.once':
      return (
        input !== null &&
        typeof input === 'object' &&
        'op' in input &&
        input.op === 'esign.requests.createFromAutomation'
      );
    default:
      return false;
  }
}

const ESIGN_RETRY_MS = 60_000;
const JOB_WAKE_KEY = 'tenant-alarm.jobs-at';
/** Course enrollments rebuilt per transaction and batches per alarm (L5): the next wake follows at once. */
const COURSE_RECALC_BATCH = 1000;
const COURSE_RECALC_BATCHES_PER_WAKE = 5;
const COURSE_RECALC_RETRY_MS = 60_000;
const SALES_RECORDING_RETRY_MS = 60_000;

export class TenantDb extends DurableObject<Env> {
  private schemaVersion = 0;
  private readonly crmDb: SqlDb;
  private searchMode: SearchMode = 'fts5';
  private initialization?: Promise<void>;
  private auditRetryAt = 0;
  private recalcRetryAt = 0;
  private salesRecordingRetryAt = 0;
  private readonly bookingEffects = new Map<string, Promise<void>>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.crmDb = createDoSqlDb(ctx.storage);
  }

  private initialize(): Promise<void> {
    return (this.initialization ??= this.ctx.blockConcurrencyWhile(async () => {
      this.schemaVersion = await runMigrations(
        createDoSqliteMigrationStore(this.ctx.storage, { metaTable: 'tenant_meta' }),
        tenantMigrations,
      );
      // FTS5 index over crm_search_documents (falls back to trigram + LIKE).
      this.searchMode = ensureSearchIndex(this.crmDb);
    }));
  }

  /** Highest applied tenant migration id. */
  async getSchemaVersion(): Promise<number> {
    await this.initialize();
    return this.schemaVersion;
  }

  /**
   * Single entry point of the CRM domain (apps/core/src/crm/ops.ts). Only the
   * core worker can reach this DO, and only through `tenantDb(c)` after the
   * auth + tenant + permission guards; `actor` comes from that verified context.
   */
  async crm(op: string, actor: CrmActor, input: unknown): Promise<CrmResult<unknown>> {
    if (op !== 'forms.estimateSensitiveMappings') await this.initialize();
    const audited = actor.auditedWrite !== undefined;
    if (audited) await this.ensureAuditWake();
    // A surviving wake must find the delivery deadline even after interruption
    // between the successful SQLite commit and the physical alarm update.
    const rearmEsign =
      audited &&
      actor.suppressOutbound !== true &&
      (op === 'esign.requests.create' || op === 'esign.requests.remind');
    const result = runCrmOp(
      {
        db: this.crmDb,
        searchMode: this.searchMode,
        ...(rearmEsign ? { beforeCommit: () => this.recordJobWake(0) } : {}),
      },
      actor,
      op,
      input,
    );
    if (audited) {
      this.scheduleAlarm();
    } else if (
      result.ok &&
      (op === 'workspace.outboundHold.approve' ||
        op.startsWith('sales.recordings.') ||
        queuesCourseRecalc(op) ||
        affectsBillingSchedule(op) ||
        affectsEsignSchedule(op, input) ||
        affectsChargeSchedule(op))
    ) {
      this.armAlarm();
    }
    return result;
  }

  async flushBookingEffect(bookingId: string): Promise<void> {
    await this.initialize();
    const active = this.bookingEffects.get(bookingId);
    if (active !== undefined) return active;
    const run = recoverBookingEffect(
      createCrmContext(this.crmDb, SYSTEM_ACTOR, this.searchMode),
      this.env,
      bookingId,
    ).finally(() => this.bookingEffects.delete(bookingId));
    this.bookingEffects.set(bookingId, run);
    return run;
  }

  /**
   * The tenant alarm multiplexes the existing job schedule and audit recovery.
   * The job deadline is durable so an earlier audit wake cannot advance it.
   */
  override async alarm(): Promise<void> {
    await this.initialize();
    await withAlarmReporting(this.env, 'tenant-db', this.ctx, async () => {
      const jobWake = this.ctx.storage.kv.get<number | null>(JOB_WAKE_KEY);
      // An existing alarm without the new marker was armed by the legacy jobs.
      if (jobWake === undefined || (jobWake !== null && jobWake <= Date.now())) {
        this.recordJobWake(await this.runTenantJobs());
      }
      try {
        await drainWriteAudits(this.crmDb, this.env.DB);
      } catch {
        await reportAlarmFailure(
          this.env,
          'write-audit',
          this.ctx,
          new AlarmStepError('D1 audit append failed'),
        );
      }
      for (const id of pendingBookingIds(this.crmDb, Date.now())) {
        try {
          await this.flushBookingEffect(id);
        } catch {
          await reportAlarmFailure(
            this.env,
            'booking-effects',
            this.ctx,
            new AlarmStepError('Booking effects remain pending'),
          );
        }
      }
      try {
        await this.purgeExpiredSalesRecordings();
        this.salesRecordingRetryAt = 0;
      } catch {
        this.salesRecordingRetryAt = Date.now() + SALES_RECORDING_RETRY_MS;
        await reportAlarmFailure(
          this.env,
          'sales-recordings-retention',
          this.ctx,
          new AlarmStepError('Sales recording retention cleanup remains pending'),
        );
      }
      this.auditRetryAt = Date.now() + AUDIT_RETRY_MS;
      this.scheduleAlarm();
    });
  }

  private async runTenantJobs(): Promise<number> {
    const result = runCrmOp(
      { db: this.crmDb, searchMode: this.searchMode },
      SYSTEM_ACTOR,
      'billing.run',
      {},
    );
    if (!result.ok) {
      console.error('[billing] run failed:', result.error);
      await reportAlarmFailure(
        this.env,
        'billing',
        this.ctx,
        new AlarmStepError(`billing.run ${result.error.code}: ${result.error.message}`),
      );
    }
    const cleanup = runCrmOp(
      { db: this.crmDb, searchMode: this.searchMode },
      SYSTEM_ACTOR,
      'checkout.expireSessions',
      {},
    );
    if (!cleanup.ok) console.error('[checkout] session cleanup failed:', cleanup.error);
    // One transaction per batch of enrollments, a bounded number of batches per wake.
    for (
      let batch = 0;
      batch < COURSE_RECALC_BATCHES_PER_WAKE && hasCourseRecalc(this.crmDb);
      batch += 1
    ) {
      const recalc = runCrmOp(
        { db: this.crmDb, searchMode: this.searchMode },
        SYSTEM_ACTOR,
        'courses.recalc.run',
        { limit: COURSE_RECALC_BATCH },
      );
      if (!recalc.ok) {
        this.recalcRetryAt = Date.now() + COURSE_RECALC_RETRY_MS;
        console.error('[courses] counters rebuild failed:', recalc.error);
        await reportAlarmFailure(
          this.env,
          'courses-recalc',
          this.ctx,
          new AlarmStepError(`courses.recalc.run ${recalc.error.code}: ${recalc.error.message}`),
        );
        break;
      }
    }
    await this.abandonCheckoutLeads();
    await this.releaseSeats();
    await this.sendCheckoutEmails('checkout.dueSummaries', 'checkout.summaryFailed');
    await this.sendCheckoutEmails('checkout.dueConfirmations', 'checkout.confirmationFailed');
    try {
      await runRenewalCharges(this.env, this.systemCall);
    } catch (error) {
      console.error('[renewals] charge run failed:', error);
      await reportAlarmFailure(
        this.env,
        'renewals',
        this.ctx,
        error instanceof Error ? error : new AlarmStepError(String(error)),
      );
    }
    let esignFailed = false;
    try {
      const run = await runEsignDue(this.env, (op, input) => {
        const out = runCrmOp(
          { db: this.crmDb, searchMode: this.searchMode },
          SYSTEM_ACTOR,
          op,
          input,
        );
        if (!out.ok) throw new AlarmStepError(`${op} ${out.error.code}: ${out.error.message}`);
        return out.value as never;
      });
      esignFailed = run.failed;
      if (run.changed && run.tenantId !== null) {
        await this.env.ENGINE.get(this.env.ENGINE.idFromName(run.tenantId))
          .kick(run.tenantId)
          .catch(() => undefined);
      }
    } catch (error) {
      esignFailed = true;
      console.error('[esign] run failed:', error);
      await reportAlarmFailure(
        this.env,
        'esign',
        this.ctx,
        error instanceof Error ? error : new AlarmStepError(String(error)),
      );
    }
    return esignFailed ? ESIGN_RETRY_MS : 0;
  }

  private async ensureAuditWake(): Promise<void> {
    const alarm = await this.ctx.storage.getAlarm();
    // Adopt a pre-upgrade alarm before replacing it with an earlier audit wake.
    if (this.ctx.storage.kv.get(JOB_WAKE_KEY) === undefined) {
      this.ctx.storage.kv.put(JOB_WAKE_KEY, alarm);
    }
    const auditWake = Date.now() + AUDIT_RETRY_MS;
    if (alarm === null || alarm > auditWake) await this.ctx.storage.setAlarm(auditWake);
  }

  /** Abandoned carts past their delay: `checkout.abandoned` is in the outbox, the engine is woken to run it. */
  private async abandonCheckoutLeads(): Promise<void> {
    const run = runCrmOp(
      { db: this.crmDb, searchMode: this.searchMode },
      SYSTEM_ACTOR,
      'checkout.abandonLeads',
      {},
    );
    if (!run.ok) {
      console.error('[checkout] abandoned carts failed:', run.error);
      return;
    }
    const { tenantId } = run.value as CrmOpOutput<'checkout.abandonLeads'>;
    if (tenantId !== null) {
      await this.env.ENGINE.get(this.env.ENGINE.idFromName(tenantId))
        .kick(tenantId)
        .catch(() => undefined);
    }
  }

  /** Synchronous op as the system actor, for the jobs that work with Stripe between two ops. */
  private readonly systemCall: TenantCall = (op, input) => {
    const out = runCrmOp({ db: this.crmDb, searchMode: this.searchMode }, SYSTEM_ACTOR, op, input);
    if (!out.ok) throw new AlarmStepError(`${op} ${out.error.code}: ${out.error.message}`);
    return out.value as never;
  };

  /** Seats of purchases never completed: back on sale once Stripe closed their payment. */
  private async releaseSeats(): Promise<void> {
    try {
      const { settledTenant } = await releaseSeatHolds(this.env, this.systemCall);
      if (settledTenant !== null) {
        await this.env.ENGINE.get(this.env.ENGINE.idFromName(settledTenant))
          .kick(settledTenant)
          .catch(() => undefined);
      }
    } catch (error) {
      console.error('[checkout] seat reservations not released:', error);
      await reportAlarmFailure(
        this.env,
        'checkout-seats',
        this.ctx,
        error instanceof Error ? error : new AlarmStepError(String(error)),
      );
    }
  }

  /** Purchase emails due: bank transfer summaries, confirmations of paid purchases. */
  private async sendCheckoutEmails(
    dueOp: 'checkout.dueSummaries' | 'checkout.dueConfirmations',
    failedOp: 'checkout.summaryFailed' | 'checkout.confirmationFailed',
  ): Promise<void> {
    const due = runCrmOp({ db: this.crmDb, searchMode: this.searchMode }, SYSTEM_ACTOR, dueOp, {});
    if (!due.ok) {
      console.error(`[checkout] ${dueOp} failed:`, due.error);
      return;
    }
    const failed: string[] = [];
    for (const email of (due.value as CrmOpOutput<typeof dueOp>).emails) {
      try {
        await this.env.EMAIL_SEND.send(email);
      } catch (error) {
        console.error('[checkout] purchase email not queued', email.source, error);
        if (email.source.type === 'transactional') failed.push(email.source.referenceId);
      }
    }
    if (failed.length > 0) {
      runCrmOp({ db: this.crmDb, searchMode: this.searchMode }, SYSTEM_ACTOR, failedOp, {
        sessionIds: failed,
      });
    }
  }

  /** `esignDelay`: after a failed signature run, wait before retrying what is still due. */
  private recordJobWake(esignDelay: number): void {
    const now = Date.now();
    const billing = nextBillingDue(this.crmDb);
    const chargeDue = nextChargeDue(this.crmDb);
    const charge =
      chargeDue !== null && readOutboundHold({ db: this.crmDb }).restoring !== undefined
        ? Math.max(chargeDue, now + 60_000)
        : chargeDue;
    const sessions = nextSessionCleanup(this.crmDb);
    const esign = nextEsignDue(this.crmDb, now);
    const summaries = nextSummaryDue(this.crmDb, now);
    const leads = nextLeadDue(this.crmDb);
    const seats = nextSeatHoldDue(this.crmDb, now);
    const confirmations = nextConfirmationDue(this.crmDb, now);
    // A rebuild of course counters goes on at once (after a failure: a minute later).
    const recalc = hasCourseRecalc(this.crmDb) ? Math.max(now, this.recalcRetryAt) : null;
    const candidates = [
      recalc,
      billing,
      charge,
      sessions,
      summaries,
      leads,
      seats,
      confirmations,
      esign === null ? null : Math.max(esign, now + esignDelay),
    ].filter((t): t is number => t !== null);
    this.ctx.storage.kv.put(JOB_WAKE_KEY, candidates.length === 0 ? null : Math.min(...candidates));
  }

  private scheduleAlarm(): void {
    const now = Date.now();
    const jobs = this.ctx.storage.kv.get<number | null>(JOB_WAKE_KEY) ?? null;
    const audit = hasPendingWriteAudit(this.crmDb) ? this.auditRetryAt : null;
    const booking = nextBookingEffectDue(this.crmDb);
    const recordingDue = nextSalesRecordingDue(
      createCrmContext(this.crmDb, SYSTEM_ACTOR, this.searchMode),
    );
    const recording =
      recordingDue === null ? null : Math.max(recordingDue, this.salesRecordingRetryAt);
    const at = Math.min(
      jobs ?? Infinity,
      audit ?? Infinity,
      booking ?? Infinity,
      recording ?? Infinity,
    );
    if (at === Infinity) void this.ctx.storage.deleteAlarm();
    else void this.ctx.storage.setAlarm(Math.max(at, now));
  }

  private async purgeExpiredSalesRecordings(): Promise<void> {
    const due = runCrmOp(
      { db: this.crmDb, searchMode: this.searchMode },
      SYSTEM_ACTOR,
      'sales.recordings.expired',
      { limit: 98 },
    );
    if (!due.ok) throw new AlarmStepError(`sales.recordings.expired ${due.error.code}`);
    const records = due.value as Array<{ id: string; object_key: string }>;
    if (records.length === 0) return;
    await this.env.FILES.delete(records.map(({ object_key }) => object_key));
    const marked = runCrmOp(
      { db: this.crmDb, searchMode: this.searchMode },
      SYSTEM_ACTOR,
      'sales.recordings.markPurged',
      { ids: records.map(({ id }) => id) },
    );
    if (!marked.ok) throw new AlarmStepError(`sales.recordings.markPurged ${marked.error.code}`);
  }

  private armAlarm(): void {
    this.recordJobWake(0);
    this.scheduleAlarm();
  }

  /** Event archive (apps/core/src/archive): the retention cron and the archive read routes only. */
  async archive(op: string, input: unknown): Promise<ArchiveOpResult<unknown>> {
    await this.initialize();
    const host: ArchiveHost = {
      db: this.crmDb,
      streams: TENANT_ARCHIVE_STREAMS,
      outbox: 'crm_outbox',
      settingsTable: 'tenant_meta',
      now: () => Date.now(),
    };
    return runArchiveOp(host, op, input);
  }

  /** Size of this object's SQLite database (bytes), for the owner diagnostics. */
  async storageInfo(): Promise<{ bytes: number }> {
    await this.initialize();
    return { bytes: this.ctx.storage.sql.databaseSize };
  }

  /** Workspace counts for the anonymous usage telemetry (apps/core/src/platform/usage-telemetry.ts). */
  async usageCounts(): Promise<TenantUsageCounts> {
    await this.initialize();
    return tenantUsageCounts(this.crmDb);
  }

  private readonly backup = createSqlBackup(backupSqlFromStorage(this.ctx.storage), {
    metaTable: 'tenant_meta',
    preservedMetaKeys: [
      OUTBOUND_HOLD_META_KEY,
      BOOKING_RESTORE_EPOCH,
      FIC_RESTORE_AUTHORIZATION_KEY,
    ],
    preservedMetaPrefixes: [PENDING_WRITE_AUDIT_PREFIX, BOOKING_EFFECT_PREFIX],
    exclude: [
      'do_migrations',
      'mcp_outbound_hold_periods',
      'stripe_renewal_attempts',
      'crm_stripe_refund_requests',
    ],
    cleared: PORTAL_SECRET_TABLES,
  });

  /** Backup RPCs (apps/core/src/backup), reached only by the owner-guarded backup routes and the cron. */
  async backupInfo(restore?: number): Promise<BackupDbInfo> {
    await this.initialize();
    if (restore !== undefined) this.requireBackupRestore(restore);
    return this.backup.info();
  }

  async backupDump(cursor: DumpCursor | null, restore?: number): Promise<DumpPage> {
    await this.initialize();
    if (restore !== undefined) this.requireBackupRestore(restore);
    return this.backup.dump(cursor);
  }

  /** Point-in-time recovery (apps/core/src/platform/restore.ts), signed control plane call only. */
  async pointInTimeArm(atMs: number): Promise<string> {
    await this.initialize();
    return armPointInTime(this.ctx.storage, atMs);
  }

  async pointInTimeApply(): Promise<void> {
    await this.initialize();
    this.ctx.abort('point-in-time restore');
  }

  async backupBeginRestore(previous?: number): Promise<number | null> {
    await this.initialize();
    const crm = createCrmContext(this.crmDb, SYSTEM_ACTOR, this.searchMode);
    return this.crmDb.transaction(() => {
      const restore = beginOutboundHoldRestore(crm, previous);
      if (restore !== null) {
        this.crmDb.run(
          'INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          BOOKING_RESTORE_EPOCH,
          String(restore),
        );
      }
      return restore;
    });
  }

  async backupEndRestore(restore: number, completed = true): Promise<boolean> {
    await this.initialize();
    const crm = createCrmContext(this.crmDb, SYSTEM_ACTOR, this.searchMode);
    return this.crmDb.transaction(() => {
      const finished = finishOutboundHoldRestore(crm, restore);
      if (finished && completed) {
        this.crmDb.run(
          'DELETE FROM tenant_meta WHERE key = ? AND value = ?',
          FIC_RESTORE_AUTHORIZATION_KEY,
          String(restore),
        );
      }
      return finished;
    });
  }

  private requireBackupRestore(restore: number): void {
    requireOutboundHoldRestore(
      createCrmContext(this.crmDb, SYSTEM_ACTOR, this.searchMode),
      restore,
    );
  }

  async backupWipe(restore: number): Promise<void> {
    await this.initialize();
    this.requireBackupRestore(restore);
    this.backup.wipe({
      beforeWipe: () =>
        this.crmDb.run(
          'INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          FIC_RESTORE_AUTHORIZATION_KEY,
          String(restore),
        ),
      afterWipe: () =>
        this.crmDb.run(
          'DELETE FROM tenant_meta WHERE key = ? AND value = ?',
          FIC_RESTORE_AUTHORIZATION_KEY,
          String(restore),
        ),
    });
  }

  async backupRestore(table: string, rows: BackupRow[], restore: number): Promise<number> {
    await this.initialize();
    this.requireBackupRestore(restore);
    return this.backup.restore(table, rows);
  }

  async backupRestored(restore: number): Promise<void> {
    await this.initialize();
    this.requireBackupRestore(restore);
    // Course counters and report aggregates are rebuilt from the restored rows, in batches.
    this.crmDb.transaction(() => queueAllCourseRecalcs(this.crmDb, Date.now()));
    this.armAlarm();
  }

  /** Videos left queued or processing by a restore: the caller queues their jobs again. */
  async backupPendingVideos(restore: number): Promise<ReturnType<typeof pendingVideoJobs>> {
    await this.initialize();
    this.requireBackupRestore(restore);
    return pendingVideoJobs(createCrmContext(this.crmDb, SYSTEM_ACTOR, this.searchMode));
  }

  /** Dev-only: fills the tenant with fake CRM data (idempotent). */
  async crmDevSeed(): Promise<CrmSeedSummary> {
    await this.initialize();
    if (this.env.ENVIRONMENT !== 'dev') {
      throw new Error('crmDevSeed is only available when ENVIRONMENT=dev');
    }
    return seedCrm(this.crmDb, this.searchMode);
  }

  /** Dev-only: a year of e-commerce history on top of the CRM seed (idempotent). */
  async commerceDevSeed(): Promise<CommerceSeedSummary> {
    await this.initialize();
    if (this.env.ENVIRONMENT !== 'dev') {
      throw new Error('commerceDevSeed is only available when ENVIRONMENT=dev');
    }
    const summary = seedCommerce(this.crmDb, this.searchMode);
    this.armAlarm();
    return summary;
  }

  /**
   * Dev-only seeding helper (local `pnpm seed`). Upserts key/value placeholder
   * rows into tenant_meta.
   */
  async devSeed(entries: Record<string, string>): Promise<number> {
    await this.initialize();
    if (this.env.ENVIRONMENT !== 'dev') {
      throw new Error('devSeed is only available when ENVIRONMENT=dev');
    }
    let written = 0;
    for (const [key, value] of Object.entries(entries)) {
      this.ctx.storage.sql.exec(
        `INSERT INTO tenant_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        key,
        value,
      );
      written += 1;
    }
    return written;
  }

  /** Reads back tenant_meta rows — used by the seed flow to verify DO state. */
  async listMeta(): Promise<{ key: string; value: string }[]> {
    await this.initialize();
    return this.ctx.storage.sql
      .exec<{ key: string; value: string }>(`SELECT key, value FROM tenant_meta ORDER BY key`)
      .toArray();
  }
}
