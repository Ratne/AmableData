import { DurableObject } from 'cloudflare:workers';
import type { CourseLessonFileImport } from '@amable/api-types';
import type { Env } from '../env';
import {
  importLoopbackAllowed,
  importView,
  newImportJob,
  runImport,
  type ImportJob,
  type ImportStart,
} from './imports';
import { actorIo } from './media-io';

const JOB_KEY = 'job';
const OUTCOME_KEY = 'outcome';
/** How long the outcome of an import stays readable (`GET /courseLessonFileImports/{id}`). */
const OUTCOME_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * One URL import of a lesson video or file (`idFromName(<tenant>:<kind>:<id>)`):
 * the download runs in alarms, never in a request, so it survives the request
 * that started it; each alarm is one run of `runImport` (checkpoint after each
 * part, next run now when there is more, later after a failure). Once it ends
 * only the outcome is kept, for a week.
 */
export class CourseImporter extends DurableObject<Env> {
  /** Records the import and starts it; the same import started again changes nothing. */
  async start(start: ImportStart): Promise<void> {
    const storage = this.ctx.storage;
    if (
      (await storage.get(JOB_KEY)) !== undefined ||
      (await storage.get(OUTCOME_KEY)) !== undefined
    ) {
      return;
    }
    await storage.put(JOB_KEY, newImportJob(start, Date.now()));
    await storage.setAlarm(Date.now());
  }

  /** Where a file import stands (null for an unknown one). */
  async status(): Promise<CourseLessonFileImport | null> {
    const job = await this.ctx.storage.get<ImportJob>(JOB_KEY);
    if (job !== undefined) return importView(job, 'importing', null, job.lastError);
    return (await this.ctx.storage.get<CourseLessonFileImport>(OUTCOME_KEY)) ?? null;
  }

  override async alarm(): Promise<void> {
    const storage = this.ctx.storage;
    const job = await storage.get<ImportJob>(JOB_KEY);
    if (job === undefined) {
      // The outcome was kept long enough.
      await storage.deleteAll();
      return;
    }
    const outcome = await runImport(
      {
        io: actorIo(this.env, job.tenantId, job.actor, (promise) => this.ctx.waitUntil(promise)),
        fetch: (input, init) => fetch(input, init),
        allowLoopback: importLoopbackAllowed(this.env),
        now: Date.now,
        save: (next) => storage.put(JOB_KEY, next),
      },
      job,
    );
    if (outcome.kind === 'continue' || outcome.kind === 'retry') {
      await storage.setAlarm(Date.now() + (outcome.kind === 'retry' ? outcome.delayMs : 0));
      return;
    }
    job.updatedAt = Date.now();
    const view =
      outcome.kind === 'done'
        ? importView(job, 'done', outcome.file, null)
        : importView(
            job,
            'failed',
            null,
            outcome.kind === 'failed' ? outcome.error : 'The import was stopped.',
          );
    await storage.delete(JOB_KEY);
    await storage.put(OUTCOME_KEY, view);
    await storage.setAlarm(Date.now() + OUTCOME_KEEP_MS);
  }
}
