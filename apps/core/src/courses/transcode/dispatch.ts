import { ulid } from 'ulid';
import { insertAudit } from '../../auth/store';
import type { CrmActor } from '../../crm/context';
import type { CrmOpInput, CrmOpName, CrmOpOutput, CrmResult } from '../../crm/ops';
import type { Env } from '../../env';
import { VIDEO_DOMAINS, type VideoKind } from './domains';
import {
  claimVideoJob,
  dropVideoJob,
  expiredVideoJobs,
  failingVideoJobs,
  markVideoJobFailing,
  requeueVideoJob,
  runningVideoJob,
  VIDEO_JOB_MAX_ATTEMPTS,
} from './jobs';
import type { VideoJobSource } from './store';

/**
 * Scheduling of the video transcoding (spec §4.2), without a queue: the D1
 * `video_jobs` table holds the slots. `dispatch()` runs after an upload, at
 * the end of every job and from the 5-minute cron; the watchdog of the cron
 * gives up the jobs whose lease ran out. Without the `VIDEO_TRANSCODER`
 * binding (installation without containers) videos simply stay queued.
 */

export type TranscodeEnv = Pick<
  Env,
  'DB' | 'TENANT_DB' | 'VIDEO_TRANSCODER' | 'VIDEO_TRANSCODE_CONCURRENCY'
>;

/** Version of the job contract understood by the container (`containers/video-transcoder`). */
const TRANSCODE_JOB_VERSION = 1;
/** Renditions on the short side, never above the source (the container drops the larger ones). */
export const TRANSCODE_LADDER = [
  { name: '1080p', short: 1080, bitrate: 5000 },
  { name: '720p', short: 720, bitrate: 2800 },
  { name: '480p', short: 480, bitrate: 1400 },
] as const;
/** Segments a job may produce (6 s each: more than 33 hours of video). */
const TRANSCODE_MAX_SEGMENTS = 20_000;

/** Body of `POST /transcode` on the container. */
export interface TranscodeJobBody {
  version: typeof TRANSCODE_JOB_VERSION;
  jobId: string;
  videoId: string;
  sourceContainer: VideoJobSource['source_container'];
  sourceSize: number;
  ladder: typeof TRANSCODE_LADDER;
  limits: { maxSegments: number };
}

/** TenantDb operations of the scheduler run as the system. */
const SCHEDULER_ACTOR: CrmActor = { type: 'system', id: null, canReadSensitive: false };

export async function tenantVideoOp<K extends CrmOpName>(
  env: Pick<Env, 'TENANT_DB'>,
  tenantId: string,
  op: K,
  input: CrmOpInput<K>,
): Promise<CrmOpOutput<K>> {
  const stub = env.TENANT_DB.get(env.TENANT_DB.idFromName(tenantId));
  const result = (await stub.crm(op, SCHEDULER_ACTOR, input)) as CrmResult<CrmOpOutput<K>>;
  if (!result.ok) throw new Error(`${op}: ${result.error.code} ${result.error.message}`);
  return result.value;
}

/** Audit entry of the processing itself (no user behind it). */
export async function auditVideo(
  env: Pick<Env, 'DB'>,
  input: {
    tenantId: string;
    action: string;
    videoId: string;
    details?: Record<string, string | number | boolean | null>;
  },
): Promise<void> {
  await insertAudit(env.DB, {
    tenantId: input.tenantId,
    actorUserId: null,
    actorType: 'system',
    action: input.action,
    target: input.videoId,
    details: input.details ?? null,
    ip: null,
    now: Date.now(),
  }).catch((error: unknown) => console.error('[videos] audit failed', error));
}

/** Slots of the installation (`VIDEO_TRANSCODE_CONCURRENCY`, default 2, keep it below `max_instances`). */
function transcodeConcurrency(env: Pick<Env, 'VIDEO_TRANSCODE_CONCURRENCY'>): number {
  const value = Number.parseInt(env.VIDEO_TRANSCODE_CONCURRENCY ?? '', 10);
  return Number.isFinite(value) && value >= 1 ? Math.min(value, 50) : 2;
}

export function transcodeJobBody(
  videoId: string,
  jobId: string,
  source: VideoJobSource,
): TranscodeJobBody {
  return {
    version: TRANSCODE_JOB_VERSION,
    jobId,
    videoId,
    sourceContainer: source.source_container,
    sourceSize: source.source_size,
    ladder: TRANSCODE_LADDER,
    limits: { maxSegments: TRANSCODE_MAX_SEGMENTS },
  };
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * The video fails for good, then its job leaves the queue (the video first, so
 * a lost D1 delete only means the watchdog comes back to a failed video). When
 * the workspace cannot record it, the job stays as `failing` (no slot, never
 * started again) and the cron tries again: a video never stays queued or
 * processing without a job.
 */
async function failForGood(
  env: TranscodeEnv,
  input: {
    tenantId: string;
    kind: VideoKind;
    id: string;
    job_id: string;
    error: string;
    counted: boolean;
    attempts: number;
  },
): Promise<void> {
  const { tenantId, kind, attempts, ...op } = input;
  const domain = VIDEO_DOMAINS[kind];
  let changed: boolean;
  try {
    changed = await tenantVideoOp(env, tenantId, domain.ops.fail, { ...op, final: true });
  } catch (failure) {
    console.error(`[videos] marking ${op.id} failed:`, message(failure));
    await markVideoJobFailing(env.DB, { videoId: op.id, jobId: op.job_id, error: op.error });
    return;
  }
  await dropVideoJob(env.DB, op.id, op.job_id);
  if (changed)
    await auditVideo(env, {
      tenantId,
      action: `${domain.audit}_failed`,
      videoId: op.id,
      details: { job_id: op.job_id, attempts, error: op.error.slice(0, 200) },
    });
}

/**
 * End of an attempt that did not make the video ready. A non retriable error,
 * or the last of `VIDEO_JOB_MAX_ATTEMPTS`, fails the video; otherwise it goes
 * back to the queue. `counted: false` (shutdown during a rollout) gives the
 * attempt back. Nothing happens when `jobId` is no longer the current job.
 */
export async function endVideoAttempt(
  env: TranscodeEnv,
  input: {
    tenantId: string;
    videoId: string;
    jobId: string;
    error: string;
    retriable: boolean;
    counted: boolean;
  },
): Promise<'stale' | 'queued' | 'failed'> {
  const job = await runningVideoJob(env.DB, input.videoId, input.jobId);
  if (job === null) return 'stale';
  const attempts = input.counted ? job.attempts : job.attempts - 1;
  const error = input.error.slice(0, 2000);
  const op = {
    id: input.videoId,
    job_id: input.jobId,
    error,
    counted: input.counted,
  };
  if (!input.retriable || attempts >= VIDEO_JOB_MAX_ATTEMPTS) {
    await failForGood(env, { tenantId: input.tenantId, kind: job.kind, attempts, ...op });
    return 'failed';
  }
  const requeued = await requeueVideoJob(env.DB, {
    videoId: input.videoId,
    jobId: input.jobId,
    error,
    giveBack: !input.counted,
  });
  if (!requeued) return 'stale';
  // Display only: the next start puts the video in processing whatever this says.
  await tenantVideoOp(env, input.tenantId, VIDEO_DOMAINS[job.kind].ops.fail, {
    ...op,
    final: false,
  }).catch((failure: unknown) =>
    console.error(`[videos] requeue of ${input.videoId}:`, message(failure)),
  );
  return 'queued';
}

/**
 * Starts queued jobs while slots are free: atomic claim on D1, then the video
 * goes to `processing` in its TenantDb and its `VideoTranscoder` gets the job.
 * A video that cannot be processed any more (trash, ready) loses its job.
 */
export async function dispatch(env: TranscodeEnv): Promise<{ started: number }> {
  const transcoder = env.VIDEO_TRANSCODER;
  if (transcoder === undefined) return { started: 0 };
  const concurrency = transcodeConcurrency(env);
  let started = 0;
  // Bounded: dropped jobs free their slot at once, failures stop the round (next tick retries).
  for (let round = 0; round < concurrency + 20; round += 1) {
    const job = await claimVideoJob(env.DB, { concurrency, jobId: ulid(), now: Date.now() });
    if (job === null || job.job_id === null) break;
    const { video_id: videoId, tenant_id: tenantId, job_id: jobId } = job;
    let source: VideoJobSource | null;
    try {
      source = await tenantVideoOp(env, tenantId, VIDEO_DOMAINS[job.kind].ops.start, {
        id: videoId,
        job_id: jobId,
      });
    } catch (error) {
      await endVideoAttempt(env, {
        tenantId,
        videoId,
        jobId,
        error: `workspace unreachable: ${message(error)}`,
        retriable: true,
        counted: true,
      });
      break;
    }
    if (source === null) {
      await dropVideoJob(env.DB, videoId, jobId);
      continue;
    }
    try {
      await transcoder
        .get(transcoder.idFromName(videoId))
        .startJob(tenantId, transcodeJobBody(videoId, jobId, source), job.kind);
      started += 1;
    } catch (error) {
      await endVideoAttempt(env, {
        tenantId,
        videoId,
        jobId,
        error: `processing unavailable: ${message(error)}`,
        retriable: true,
        counted: true,
      });
      break;
    }
  }
  return { started };
}

/**
 * Removes the job of a video that left its slot (deleted, replaced): its
 * container stops at once instead of at its next call to the gateway.
 */
export async function cancelVideoJob(env: TranscodeEnv, videoId: string): Promise<void> {
  const dropped = await dropVideoJob(env.DB, videoId);
  if (dropped?.status !== 'running' || dropped.job_id === null) return;
  const transcoder = env.VIDEO_TRANSCODER;
  if (transcoder === undefined) return;
  await transcoder
    .get(transcoder.idFromName(videoId))
    .cancel(dropped.job_id)
    .catch((error: unknown) => console.error(`[videos] stopping ${videoId}:`, message(error)));
}

/**
 * Cron: jobs without news for the lease time count as a failed attempt, failures
 * a workspace could not record are recorded, then free slots are filled.
 */
export async function runTranscodeCron(
  env: TranscodeEnv,
): Promise<{ expired: number; started: number }> {
  const expired = await expiredVideoJobs(env.DB, Date.now(), 100);
  for (const job of expired) {
    if (job.job_id === null) continue;
    await endVideoAttempt(env, {
      tenantId: job.tenant_id,
      videoId: job.video_id,
      jobId: job.job_id,
      error: 'No progress from the processing for 10 minutes.',
      retriable: true,
      counted: true,
    });
  }
  for (const job of await failingVideoJobs(env.DB, 100)) {
    if (job.job_id === null) continue;
    await failForGood(env, {
      tenantId: job.tenant_id,
      kind: job.kind,
      id: job.video_id,
      job_id: job.job_id,
      error: job.last_error ?? 'The processing failed.',
      counted: true,
      attempts: job.attempts,
    });
  }
  const { started } = await dispatch(env);
  return { expired: expired.length, started };
}
