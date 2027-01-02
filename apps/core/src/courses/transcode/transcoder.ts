import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import type { Env } from '../../env';
import { dispatch, endVideoAttempt, type TranscodeJobBody } from './dispatch';
import type { VideoKind } from './domains';
import { handleTranscodeRequest, TRANSCODE_HOST, type TranscodeGatewayProps } from './gateway';

/**
 * Container side of the video processing (spec §4.3), with the Durable Object
 * container API (`ctx.container`). One instance per video
 * (`idFromName(videoId)`) runs at most one container, one job at a time.
 *
 * `startJob` only records the job and sets an alarm; the alarm boots the
 * container: stop the one still running, route its calls to
 * `transcode.internal` to a `TranscodeGateway` bound to this job, start it
 * without internet, wait for `/health`, send `POST /transcode` (202). The
 * gateway heartbeats keep the object active; `monitor()` reports the exit,
 * which ends the attempt unless the job already completed or failed through
 * the gateway (fenced on the job id). A job longer than 6 hours is stopped.
 */

const JOB_KEY = 'job';
const PORT = 8080;
const HEALTH_TIMEOUT_MS = 2 * 60 * 1000;
const HEALTH_POLL_MS = 500;
/** No activity (heartbeats every 30 s) for this long stops the container. */
const INACTIVITY_MS = 15 * 60 * 1000;
/** Longest a job may run. */
const JOB_MAX_MS = 6 * 60 * 60 * 1000;

interface StoredJob {
  tenantId: string;
  /** Left out by the jobs started before the videos module: a lesson video. */
  kind?: VideoKind;
  body: TranscodeJobBody;
  state: 'booting' | 'running';
  deadline: number;
}

/** `ctx.exports` is typed from the main module only when the project declares it; this is the one used. */
interface GatewayExports {
  TranscodeGateway(options: { props: TranscodeGatewayProps }): Fetcher;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Reached by the container through `interceptOutboundHttp`, with the bindings of the worker. */
export class TranscodeGateway extends WorkerEntrypoint<Env, TranscodeGatewayProps> {
  override fetch(request: Request): Promise<Response> {
    return handleTranscodeRequest(this.env, this.ctx.props, request, (promise) =>
      this.ctx.waitUntil(promise),
    );
  }
}

export class VideoTranscoder extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // A restarted object starts without inactivity timeout nor monitor: set them again.
    const container = ctx.container;
    if (container?.running === true) {
      void ctx.blockConcurrencyWhile(async () => {
        await container.setInactivityTimeout(INACTIVITY_MS);
        const job = await ctx.storage.get<StoredJob>(JOB_KEY);
        if (job?.state === 'running') this.watch(job);
      });
    }
  }

  /** RPC of `dispatch()`: the job replaces any other of this video; the alarm boots it. */
  async startJob(tenantId: string, body: TranscodeJobBody, kind: VideoKind = 'course'): Promise<void> {
    const job: StoredJob = {
      tenantId,
      kind,
      body,
      state: 'booting',
      deadline: Date.now() + JOB_MAX_MS,
    };
    await this.ctx.storage.put(JOB_KEY, job);
    await this.ctx.storage.setAlarm(Date.now());
  }

  /** Heartbeat seen by the gateway (activity); true while `jobId` is this object's job. */
  async touch(jobId: string): Promise<boolean> {
    return (await this.current())?.body.jobId === jobId;
  }

  /** The video left its slot (deleted, replaced): its container stops now. */
  async cancel(jobId: string): Promise<void> {
    if ((await this.current())?.body.jobId !== jobId) return;
    await this.forget();
    await this.stopContainer();
  }

  override async alarm(): Promise<void> {
    const job = await this.current();
    if (job === undefined) return;
    if (job.state === 'booting') return this.boot(job);
    if (Date.now() < job.deadline) {
      await this.ctx.storage.setAlarm(job.deadline);
      return;
    }
    await this.forget();
    await this.ended(job, 'The processing took longer than 6 hours.', false, true);
  }

  private current(): Promise<StoredJob | undefined> {
    return this.ctx.storage.get<StoredJob>(JOB_KEY);
  }

  private async forget(): Promise<void> {
    await this.ctx.storage.delete(JOB_KEY);
    await this.ctx.storage.deleteAlarm();
  }

  private async stopContainer(): Promise<void> {
    const container = this.ctx.container;
    if (container?.running !== true) return;
    try {
      container.signal(15);
    } catch {
      // Already stopping.
    }
    await container.destroy().catch(() => undefined);
  }

  private async boot(job: StoredJob): Promise<void> {
    const container = this.ctx.container;
    if (container === undefined) {
      await this.forget();
      await this.ended(job, 'Video processing is not available on this installation.', false);
      return;
    }
    const { jobId, videoId } = job.body;
    try {
      await this.stopContainer();
      // Before start: the container must never reach anything but its own gateway.
      const exports = this.ctx.exports as unknown as GatewayExports;
      await container.interceptOutboundHttp(
        TRANSCODE_HOST,
        exports.TranscodeGateway({
          props: { tenantId: job.tenantId, videoId, jobId, kind: job.kind ?? 'course' },
        }),
      );
      container.start({
        enableInternet: false,
        env: { GATEWAY_ORIGIN: `http://${TRANSCODE_HOST}` },
      });
      this.watch(job);
      await this.healthy(container);
      const answer = await container.getTcpPort(PORT).fetch('http://container/transcode', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(job.body),
      });
      if (answer.status !== 202) throw new Error(`the container answered ${String(answer.status)}`);
      await container.setInactivityTimeout(INACTIVITY_MS);
      if ((await this.current())?.body.jobId !== jobId) return;
      await this.ctx.storage.put(JOB_KEY, { ...job, state: 'running' } satisfies StoredJob);
      await this.ctx.storage.setAlarm(job.deadline);
    } catch (error) {
      if ((await this.current())?.body.jobId === jobId) await this.forget();
      await this.ended(job, `The processing did not start: ${message(error)}`, true, true);
    }
  }

  private async healthy(container: Container): Promise<void> {
    const until = Date.now() + HEALTH_TIMEOUT_MS;
    for (;;) {
      try {
        const answer = await container.getTcpPort(PORT).fetch('http://container/health');
        if (answer.ok) return;
      } catch {
        // Not listening yet.
      }
      if (Date.now() >= until) throw new Error('no answer on /health');
      await sleep(HEALTH_POLL_MS);
    }
  }

  /** Exit of the container: the attempt ends unless the gateway already closed it. */
  private watch(job: StoredJob): void {
    const container = this.ctx.container;
    if (container === undefined) return;
    container.monitor().then(
      () => this.exited(job, null),
      (error: unknown) => this.exited(job, error),
    );
  }

  private async exited(job: StoredJob, error: unknown): Promise<void> {
    // Stopped on purpose (replaced, cancelled, failed boot, 6-hour cap): whoever stopped it ends the attempt.
    if ((await this.current())?.body.jobId !== job.body.jobId) return;
    await this.forget();
    const reason =
      error === null
        ? 'The processing stopped before the end.'
        : `The processing stopped: ${message(error)}`;
    await this.ended(job, reason, true).catch((failure: unknown) =>
      console.error(`[videos] exit of ${job.body.videoId}:`, message(failure)),
    );
  }

  /**
   * Ends the attempt (fenced on the job id), then fills the freed slot. With
   * `stop` the container is stopped once the attempt is closed: the `/fail`
   * it sends on SIGTERM then finds no job (409) instead of passing for a
   * rollout shutdown whose attempt is given back.
   */
  private async ended(
    job: StoredJob,
    error: string,
    retriable: boolean,
    stop = false,
  ): Promise<void> {
    let outcome: Awaited<ReturnType<typeof endVideoAttempt>>;
    try {
      outcome = await endVideoAttempt(this.env, {
        tenantId: job.tenantId,
        videoId: job.body.videoId,
        jobId: job.body.jobId,
        error,
        retriable,
        counted: true,
      });
    } finally {
      if (stop) await this.stopContainer();
    }
    if (outcome !== 'stale') await dispatch(this.env);
  }
}
