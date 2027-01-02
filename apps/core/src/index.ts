import { httpsRedirect } from '@amable/app-edge/https';
import { runScheduledAdsSync } from './analytics/ads-sync';
import { runScheduledTrackingDomains } from './analytics/routes-tracking-domains';
import { consumeRegistry } from './analytics/registry';
import { runScheduledAnalytics } from './analytics/runtime';
import type { RegistryMessage } from '@amable/app-edge/analytics';
import { app } from './app';
import { runAppsCron } from './apps/cron';
import { archiveDeps, runScheduledArchive } from './archive/scheduler';
import { DISCOVERY_PATH, handleWellKnown, JWKS_PATH } from './apps/well-known';
import { backupDeps, runScheduledBackups } from './backup/service';
import { handleEmailSendBatch } from './email/consumer';
import { handleSalesEmailReply } from './email/sales-replies';
import { EMAIL_PUBLIC_PREFIXES, emailPublicApp } from './email/public';
import type { Env } from './env';
import { runTranscodeCron } from './courses/transcode/dispatch';
import { consumeEsignSeal } from './esign/queue';
import { ESIGN_SEAL_QUEUE } from './esign/runner';
import { consumeFormSubmissions, FORM_SUBMISSIONS_QUEUE } from './forms/queue';
import { serveSpa } from './middleware/spa';
import { consumeVideoEvents, EVENTS_ROLLUP_QUEUE } from './videos/consumer';
import { parkRegistryDeadLetters } from './ops/registry-dlq';
import { platformScheduled } from './platform/mount';
import { withErrorReporting } from './platform/telemetry';
import { runUpdateCheck } from './platform/updates';
import { runTelemetryPing } from './platform/usage-telemetry';
import { handleGoogleOAuthCallback } from './providers/oauth-callback';
import { GOOGLE_OAUTH_CALLBACK_PATH } from './providers/select';
import { runRetention } from './platform/retention';
import { forwardToDevEdge, isDevEdgeRequest } from './public/dev-edge';
import { EDGE_GATEWAY_PREFIX, handleEdgeGateway } from './public/gateway';
import { consumeWebhooks, webhookService, WEBHOOKS_QUEUE } from './webhooks/runtime';

export { Engine } from './do/engine';
export { TenantDb } from './do/tenant-db';
export { MailDb } from './email/mail-db';
export { BookingCalendar } from './booking/calendar-do';
export { EditSession } from './edit-lock/session';
export {
  AutomationPackageBuilder,
  AutomationPackageRegistry,
} from './automation/javascript-policy/package-builder';
export { TranscodeGateway, VideoTranscoder } from './courses/transcode/transcoder';
export { CourseImporter } from './courses/importer';

const handler = {
  email(message, env) {
    return handleSalesEmailReply(message, env);
  },

  // /api/* is handled by Hono. Documents (run_worker_first, everything except
  // hashed /assets/*) go through serveSpa: CSP nonce + preferences before first paint.
  fetch(request, env, ctx) {
    // Dev only: requests on the edge port (scripts/dev.mjs proxy) belong to the edge worker.
    if (isDevEdgeRequest(request, env)) return forwardToDevEdge(request, env);
    const insecure = httpsRedirect(request, env.ENVIRONMENT);
    if (insecure !== null) return insecure;
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) return app.fetch(request, env, ctx);
    // Signed calls of the edge worker (hosted forms, booking pages, landing SSR).
    if (pathname.startsWith(EDGE_GATEWAY_PREFIX)) return handleEdgeGateway(request, env, ctx);
    if (EMAIL_PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
      return emailPublicApp.fetch(request, env, ctx);
    }
    if (pathname === GOOGLE_OAUTH_CALLBACK_PATH) return handleGoogleOAuthCallback(request, env);
    // Marketplace apps: discovery document and the installation's public keys.
    if (pathname === DISCOVERY_PATH || pathname === JWKS_PATH)
      return handleWellKnown(request, env, pathname);
    return serveSpa(request, env);
  },

  // Queue consumers: email-send (apps/core/src/email), webhooks-out
  // (apps/core/src/webhooks), events-rollup (viewing events of the videos, apps/core/src/videos).
  // Failures are reported to the fleet monitor (no personal data), then rethrown for retry.
  async queue(batch: MessageBatch<unknown>, env: Env, ctx: ExecutionContext): Promise<void> {
    // The managed installer prefixes queue names (`amable-email-send`) so they cannot clash
    // with other projects on a shared Cloudflare account.
    const queue = batch.queue.replace(/^amable-/, '');
    return withErrorReporting(
      env,
      'queue',
      queue,
      async () => {
        if (queue === 'email-send') return handleEmailSendBatch(batch, env);
        if (queue === FORM_SUBMISSIONS_QUEUE) return consumeFormSubmissions(batch, env);
        if (queue === WEBHOOKS_QUEUE) return consumeWebhooks(batch, env);
        if (queue === ESIGN_SEAL_QUEUE) return consumeEsignSeal(batch, env);
        if (queue === EVENTS_ROLLUP_QUEUE) return consumeVideoEvents(batch, env);
        // Parked in R2, replayed from the operations page of the workspace.
        if (queue === 'registry-dlq')
          return parkRegistryDeadLetters(batch as MessageBatch<RegistryMessage>, env);
        if (queue === 'registry')
          return consumeRegistry(batch as MessageBatch<RegistryMessage>, env);
        console.log(`[queue:${batch.queue}] received ${batch.messages.length} message(s) — stub`);
        batch.ackAll();
      },
      (promise) => ctx.waitUntil(promise),
    );
  },

  // Cron: platform link (heartbeat, usage blocks, error outbox, grant expiry), then
  // the scheduled jobs; their failures are reported to the fleet monitor.
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    await platformScheduled(env, controller.scheduledTime);
    // Each job runs on its own: one that throws is reported and the next ones still run.
    const job = <R>(name: string, fn: () => Promise<R>): Promise<R | null> =>
      withErrorReporting(env, 'cron', `${controller.cron} ${name}`, fn, (promise) =>
        ctx.waitUntil(promise),
      ).catch(() => null);
    // Web analytics: registry → analytics sync of every tenant, daily ad / search integrations.
    await job('analytics', () => runScheduledAnalytics(env));
    // Ad platforms: hourly spend of the current day, daily reconciliation, token refresh.
    await job('ads', () => runScheduledAdsSync(env));
    // Tracking domains: status of the pending ones, removals left by deleted sites.
    await job('tracking-domains', () => runScheduledTrackingDomains(env, controller.scheduledTime));
    // Outgoing webhooks: delivery log retention.
    await job('webhooks', () => webhookService(env).prune());
    // Expired sessions/auth rows and reported usage meters, once an hour.
    if (new Date(controller.scheduledTime).getUTCMinutes() === 0)
      await job('retention', () => runRetention(env, controller.scheduledTime));
    // R2 backups: installation D1 + each tenant's DOs, once a day, a few per tick.
    const backups = await job('backups', () => runScheduledBackups(backupDeps(env)));
    // Event archive: rows past the retention window to R2, once a day per tenant.
    // Skipped on ticks that ran backups, so one tick never does both heavy jobs.
    if (backups?.status !== 'ran')
      await job('archive', () => runScheduledArchive(archiveDeps(env)));
    // Self-hosted: latest public release, once a day.
    await job('update-check', () => runUpdateCheck(env, controller.scheduledTime));
    // Anonymous usage statistics (opt-out), once a day.
    await job('usage-telemetry', () => runTelemetryPing(env, controller.scheduledTime));
    // Marketplace apps: catalog sync (every 6 hours), uninstall cleanup, metrics retention.
    await job('apps', () => runAppsCron(env, controller.scheduledTime));
    // Videos: jobs without heartbeat for 10 minutes, then free transcoding slots.
    await job('videos', () => runTranscodeCron(env));
  },
} satisfies ExportedHandler<Env>;

export default handler;
