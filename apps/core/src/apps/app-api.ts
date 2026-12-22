import {
  APP_ENTITY_KINDS,
  appTriggerEventType,
  eventReadPermission,
  type AppEntityKind,
} from '@amable/core/apps';
import {
  inboundMessageSchema,
  messageStatusUpdateSchema,
  outboundMessageSchema,
  type Conversation,
  type ConversationMessage,
} from '@amable/api-types';
import type { Permission } from '@amable/core';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { z } from 'zod';
import { getAuthServices } from '../auth/services';
import { CrmError } from '../crm/errors';
import type { AppEnv } from '../middleware';
import type { AuthApp } from '../middleware/context';
import {
  getAuth,
  getTenant,
  requirePermission,
  requireStepUpForSession,
} from '../middleware/access';
import { audit } from '../middleware/audit';
import {
  fattureInCloudConfigSchema,
  type FattureInCloudDocumentJob,
} from '../commerce/fattureincloud';
import { AppError } from './errors';
import { replayAppEvents } from './events';
import { installById } from './store';
import { collectAppData, eraseContactEverywhere } from './privacy';
import { appActor, tenantOp } from './tenant';
import type { AppDataEntry, AppEntityValue } from './tenant-ops';

/**
 * REST surface for apps (`/api/v2/t/:slug/apps/*`, app access tokens): the
 * app's own key/value storage, its values on records, timeline entries and
 * the replay log of its events. Plus the workspace-side views of app values
 * and the GDPR routes on contacts that fan out to apps.
 */

export const appApiRoutes = new Hono<AppEnv>();

function appErrorResponse(error: Error, c: Context<AppEnv>) {
  if (error instanceof AppError) {
    return c.json(
      {
        error: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
      error.status,
    );
  }
  if (error instanceof CrmError) {
    return c.json(
      {
        error: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
      error.status as 400,
    );
  }
  throw error;
}

appApiRoutes.onError(appErrorResponse);

function appOf(c: Context<AppEnv>): AuthApp {
  const auth = getAuth(c);
  if (auth.kind !== 'app')
    throw new AppError(403, 'app_token_required', 'this endpoint is for app access tokens');
  return auth.app;
}

const KEY_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const secretAd = (tenantId: string, appId: string, key: string) =>
  `appdata:${tenantId}:${appId}:${key}`;

async function revealEntry(c: Context<AppEnv>, app: AuthApp, entry: AppDataEntry) {
  let value: unknown = null;
  try {
    const raw = entry.secret
      ? await (
          await getAuthServices(c.env)
        ).secretBox.decrypt(entry.value, secretAd(app.tenantId, app.appId, entry.key))
      : entry.value;
    value = JSON.parse(raw) as unknown;
  } catch {
    value = null;
  }
  return { key: entry.key, value, secret: entry.secret, updated_at: entry.updated_at };
}

// ------------------------------------------------------- own key/value data

appApiRoutes.get('/data', async (c) => {
  const app = appOf(c);
  const prefix = c.req.query('prefix') ?? '';
  const entries = await tenantOp<AppDataEntry[]>(c.env, app.tenantId, 'apps.data.list', {
    appId: app.appId,
    prefix,
  });
  return c.json({ data: await Promise.all(entries.map((e) => revealEntry(c, app, e))) });
});

appApiRoutes.get('/data/:key', async (c) => {
  const app = appOf(c);
  const key = c.req.param('key');
  if (!KEY_RE.test(key)) throw new AppError(422, 'validation_failed', 'invalid key');
  const entry = await tenantOp<AppDataEntry>(c.env, app.tenantId, 'apps.data.get', {
    appId: app.appId,
    key,
  });
  return c.json(await revealEntry(c, app, entry));
});

const putSchema = z.strictObject({ value: z.unknown(), secret: z.boolean().optional() });

appApiRoutes.put('/data/:key', async (c) => {
  const app = appOf(c);
  if (app.cleanup)
    throw new AppError(403, 'app_uninstalling', 'only deletions are allowed after an uninstall');
  const key = c.req.param('key');
  if (!KEY_RE.test(key)) throw new AppError(422, 'validation_failed', 'invalid key');
  const body = putSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success || body.data.value === undefined)
    throw new AppError(422, 'validation_failed', 'value is required');
  const secret = body.data.secret === true;
  const raw = JSON.stringify(body.data.value);
  const stored = secret
    ? await (
        await getAuthServices(c.env)
      ).secretBox.encrypt(raw, secretAd(app.tenantId, app.appId, key))
    : raw;
  const entry = await tenantOp<AppDataEntry>(c.env, app.tenantId, 'apps.data.set', {
    appId: app.appId,
    key,
    value: stored,
    secret,
  });
  return c.json(await revealEntry(c, app, entry));
});

appApiRoutes.delete('/data/:key', async (c) => {
  const app = appOf(c);
  const key = c.req.param('key');
  if (!KEY_RE.test(key)) throw new AppError(422, 'validation_failed', 'invalid key');
  return c.json(await tenantOp(c.env, app.tenantId, 'apps.data.delete', { appId: app.appId, key }));
});

// ------------------------------------------ Fatture in Cloud tenant config

const ficConfigBody = z.strictObject({
  revision: z.uuid(),
  company_id: z.number().int().positive(),
  config: fattureInCloudConfigSchema,
});

function fattureInCloudApp(c: Context<AppEnv>): AuthApp {
  const app = appOf(c);
  if (app.appId !== 'fattureincloud' || app.source !== 'catalog')
    throw new AppError(404, 'not_found', 'app endpoint not found');
  return app;
}

appApiRoutes.put('/fattureincloud/config', async (c) => {
  const app = fattureInCloudApp(c);
  if (app.cleanup)
    throw new AppError(403, 'app_uninstalling', 'only deletions are allowed after an uninstall');
  assertCan(c, 'orders:read');
  const body = ficConfigBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success)
    throw new AppError(
      422,
      'validation_failed',
      body.error.issues[0]?.message ?? 'invalid configuration',
    );
  const saved = await tenantOp<{ revision: string }>(
    c.env,
    app.tenantId,
    'fic.config.publish',
    {
      appId: app.appId,
      revision: body.data.revision,
      companyId: body.data.company_id,
      config: body.data.config,
    },
    appActor(app.appId),
  );
  return c.json(saved);
});

appApiRoutes.delete('/fattureincloud/config', async (c) => {
  const app = fattureInCloudApp(c);
  if (!app.cleanup) assertCan(c, 'orders:read');
  return c.json(await tenantOp(c.env, app.tenantId, 'fic.config.disable', {}, appActor(app.appId)));
});

const ficClaimBody = z.strictObject({ limit: z.number().int().min(1).max(10).optional() });
const ficJobLeaseBody = z.strictObject({ leaseToken: z.string().min(1).max(64) });
const ficTaxBody = ficJobLeaseBody.extend({
  viesStatus: z.enum(['not_required', 'valid', 'invalid', 'unavailable']),
  viesCheckedAt: z.number().int().nonnegative().nullable(),
  vatRateBps: z.number().int().min(0).max(10_000).optional(),
  vatTypeId: z.number().int().nonnegative().optional(),
  vatReason: z.string().max(16).optional(),
});
const ficRemoteBody = ficJobLeaseBody.extend({
  companyId: z.number().int().positive(),
  documentId: z.number().int().positive(),
  number: z.string().min(1).max(64),
  numeration: z.string().max(64).nullable().optional(),
  year: z.number().int().min(2000).max(9999),
});
const ficFinishBody = ficJobLeaseBody.extend({
  status: z.enum(['created', 'failed', 'held', 'uncertain']),
  nextAttemptAt: z.number().int().nonnegative(),
  errorCode: z
    .string()
    .regex(/^[a-z0-9_]{1,64}$/)
    .optional(),
  sdiStatus: z.string().max(32).optional(),
});

async function boundedJson(request: Request, maxBytes: number): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new AppError(422, 'validation_failed', 'JSON body is required');
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    length += chunk.value.byteLength;
    if (length > maxBytes) {
      void reader.cancel();
      throw new AppError(413, 'payload_too_large', 'request body is too large');
    }
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new AppError(422, 'validation_failed', 'invalid JSON body');
  }
}

appApiRoutes.post('/fattureincloud/jobs/claim', async (c) => {
  const app = fattureInCloudApp(c);
  if (app.cleanup) throw new AppError(403, 'app_uninstalling', 'app is uninstalling');
  assertCan(c, 'orders:read');
  const body = ficClaimBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new AppError(422, 'validation_failed', 'invalid claim request');
  const jobs = await tenantOp<FattureInCloudDocumentJob[]>(
    c.env,
    app.tenantId,
    'fic.jobs.claim',
    { appId: app.appId, limit: body.data.limit },
    appActor(app.appId),
  );
  const box = (await getAuthServices(c.env)).secretBox;
  const result: Array<
    Omit<FattureInCloudDocumentJob, 'profile'> & {
      profile: { country: string; customer_type: 'private' | 'business' };
      private_data: unknown;
    }
  > = [];
  for (const job of jobs) {
    if (job.document.previous_status === 'created') {
      result.push({
        ...job,
        profile: { country: job.profile.country, customer_type: job.profile.customer_type },
        private_data: {
          billing: {
            customer_type: job.profile.customer_type,
            company_name: '',
            tax_code: '',
            vat_number: '',
            fiscal_id: '',
            delivery_method: 'sdi',
            pec: '',
            sdi_code: '',
          },
          buyer: {
            given_name: '',
            family_name: '',
            email: '',
            company_name: '',
            address: {
              line1: '',
              line2: '',
              city: '',
              postal_code: '',
              region: '',
              country: job.profile.country,
            },
          },
        },
      });
      continue;
    }
    const adKey = job.profile.ad_key;
    const protectedData = job.profile.protected_data;
    if (adKey === null || protectedData === null) {
      await tenantOp(
        c.env,
        app.tenantId,
        'fic.jobs.finish',
        {
          id: job.document.id,
          leaseToken: job.document.lease_token,
          status: 'held',
          nextAttemptAt: Date.now() + 3_600_000,
          errorCode: 'billing_data_unavailable',
        },
        appActor(app.appId),
      );
      continue;
    }
    let privateData: unknown;
    try {
      privateData = JSON.parse(
        await box.decrypt(protectedData, secretAd(app.tenantId, app.appId, adKey)),
      ) as unknown;
    } catch {
      await tenantOp(
        c.env,
        app.tenantId,
        'fic.jobs.finish',
        {
          id: job.document.id,
          leaseToken: job.document.lease_token,
          status: 'held',
          nextAttemptAt: Date.now() + 3_600_000,
          errorCode: 'billing_data_unavailable',
        },
        appActor(app.appId),
      );
      continue;
    }
    result.push({
      ...job,
      profile: { country: job.profile.country, customer_type: job.profile.customer_type },
      private_data: privateData,
    });
  }
  return c.json({ jobs: result });
});

appApiRoutes.post('/fattureincloud/jobs/:id/tax', async (c) => {
  const app = fattureInCloudApp(c);
  if (app.cleanup) throw new AppError(403, 'app_uninstalling', 'app is uninstalling');
  assertCan(c, 'orders:read');
  const body = ficTaxBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new AppError(422, 'validation_failed', 'invalid tax resolution');
  return c.json(
    await tenantOp(
      c.env,
      app.tenantId,
      'fic.jobs.tax',
      {
        id: c.req.param('id'),
        ...body.data,
      },
      appActor(app.appId),
    ),
  );
});

appApiRoutes.post('/fattureincloud/jobs/:id/remote', async (c) => {
  const app = fattureInCloudApp(c);
  if (app.cleanup) throw new AppError(403, 'app_uninstalling', 'app is uninstalling');
  assertCan(c, 'orders:read');
  const body = ficRemoteBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new AppError(422, 'validation_failed', 'invalid remote document');
  return c.json(
    await tenantOp(
      c.env,
      app.tenantId,
      'fic.jobs.link',
      {
        id: c.req.param('id'),
        ...body.data,
      },
      appActor(app.appId),
    ),
  );
});

appApiRoutes.post('/fattureincloud/jobs/:id/create-started', async (c) => {
  const app = fattureInCloudApp(c);
  if (app.cleanup) throw new AppError(403, 'app_uninstalling', 'app is uninstalling');
  assertCan(c, 'orders:read');
  const body = ficJobLeaseBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new AppError(422, 'validation_failed', 'invalid create marker');
  return c.json(
    await tenantOp(
      c.env,
      app.tenantId,
      'fic.jobs.createStarted',
      {
        id: c.req.param('id'),
        ...body.data,
      },
      appActor(app.appId),
    ),
  );
});

appApiRoutes.post('/fattureincloud/jobs/:id/sdi-started', async (c) => {
  const app = fattureInCloudApp(c);
  if (app.cleanup) throw new AppError(403, 'app_uninstalling', 'app is uninstalling');
  assertCan(c, 'orders:read');
  const body = ficJobLeaseBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new AppError(422, 'validation_failed', 'invalid SdI marker');
  return c.json(
    await tenantOp(
      c.env,
      app.tenantId,
      'fic.jobs.sdiStarted',
      {
        id: c.req.param('id'),
        ...body.data,
      },
      appActor(app.appId),
    ),
  );
});

appApiRoutes.post('/fattureincloud/jobs/:id/finish', async (c) => {
  const app = fattureInCloudApp(c);
  if (app.cleanup) throw new AppError(403, 'app_uninstalling', 'app is uninstalling');
  assertCan(c, 'orders:read');
  const body = ficFinishBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new AppError(422, 'validation_failed', 'invalid job result');
  return c.json(
    await tenantOp(
      c.env,
      app.tenantId,
      'fic.jobs.finish',
      {
        id: c.req.param('id'),
        ...body.data,
      },
      appActor(app.appId),
    ),
  );
});

appApiRoutes.post('/fattureincloud/jobs/:id/pdf', async (c) => {
  const app = fattureInCloudApp(c);
  if (app.cleanup) throw new AppError(403, 'app_uninstalling', 'app is uninstalling');
  assertCan(c, 'orders:read');
  const body = z
    .strictObject({
      leaseToken: z.string().min(1).max(64),
      replace_existing: z.boolean().default(false),
      base64_pdf: z
        .string()
        .min(1)
        .max(12_000_000)
        .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
    })
    .safeParse(await boundedJson(c.req.raw, 12_500_000));
  if (!body.success) throw new AppError(422, 'validation_failed', 'invalid PDF payload');
  let binary: string;
  try {
    binary = atob(body.data.base64_pdf);
  } catch {
    throw new AppError(422, 'validation_failed', 'invalid PDF encoding');
  }
  if (!binary.startsWith('%PDF-') || binary.length > 9_000_000) {
    throw new AppError(422, 'validation_failed', 'invalid PDF file');
  }
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const id = c.req.param('id');
  const prefix = `tenants/${app.tenantId}/fattureincloud/${id}/`;
  let key: string;
  if (body.data.replace_existing) {
    const target = await tenantOp<{ key: string | null }>(
      c.env,
      app.tenantId,
      'fic.jobs.pdfTarget',
      { id, leaseToken: body.data.leaseToken },
      appActor(app.appId),
    );
    if (target.key === null || !target.key.startsWith(prefix)) {
      throw new AppError(409, 'conflict', 'there is no private PDF to replace');
    }
    key = target.key;
  } else {
    key = `${prefix}private.pdf`;
  }
  const reservation = await tenantOp<{ key: string | null; erased: boolean }>(
    c.env,
    app.tenantId,
    'fic.jobs.pdfReserve',
    {
      id,
      leaseToken: body.data.leaseToken,
      pdfR2Key: key,
    },
    appActor(app.appId),
  );
  if (reservation.erased || reservation.key === null) {
    return c.json({ attached: false, erased: true });
  }
  key = reservation.key;
  if (!key.startsWith(prefix) || !key.endsWith('.pdf')) {
    throw new AppError(409, 'conflict', 'private PDF reservation escaped its document prefix');
  }
  let current = await c.env.FILES.head(key);
  if (current === null) {
    current = await c.env.FILES.put(key, new TextEncoder().encode(crypto.randomUUID()), {
      onlyIf: { etagDoesNotMatch: '*' },
      customMetadata: { fic_upload_lock: '1' },
    });
    if (current === null) current = await c.env.FILES.head(key);
  }
  if (current === null) {
    throw new AppError(409, 'conflict', 'private PDF changed before upload could start');
  }
  const authorizePdf = () =>
    tenantOp<{ authorized: boolean; erased: boolean }>(
      c.env,
      app.tenantId,
      'fic.jobs.pdfAuthorize',
      {
        id,
        leaseToken: body.data.leaseToken,
        pdfR2Key: key,
      },
      appActor(app.appId),
    );
  let authorization = await authorizePdf();
  if (!authorization.authorized) {
    if (authorization.erased) {
      await c.env.FILES.delete(key);
      await tenantOp(
        c.env,
        app.tenantId,
        'fic.jobs.pdfRelease',
        { id, pdfR2Key: key },
        appActor(app.appId),
      );
      return c.json({ attached: false, erased: true });
    }
    throw new AppError(409, 'conflict', 'private PDF upload is not authorized');
  }
  const uploaded = await c.env.FILES.put(key, bytes, {
    onlyIf: { etagMatches: current.etag },
    httpMetadata: { contentType: 'application/pdf' },
  });
  if (uploaded === null) {
    authorization = await authorizePdf();
    if (!authorization.authorized && authorization.erased) {
      await c.env.FILES.delete(key);
      await tenantOp(
        c.env,
        app.tenantId,
        'fic.jobs.pdfRelease',
        { id, pdfR2Key: key },
        appActor(app.appId),
      );
      return c.json({ attached: false, erased: true });
    }
    throw new AppError(409, 'conflict', 'private PDF changed during upload');
  }
  // The tenant write may commit before its response is lost; keep the object so
  // a retry cannot leave a recorded PDF pointer aimed at an object deleted here.
  const attachPdf = () =>
    tenantOp<{ attached: boolean; erased?: boolean }>(
      c.env,
      app.tenantId,
      'fic.jobs.pdf',
      {
        id,
        leaseToken: body.data.leaseToken,
        pdfR2Key: key,
      },
      appActor(app.appId),
    );
  let result: { attached: boolean; erased?: boolean };
  try {
    result = await attachPdf();
  } catch {
    // The tenant write can commit before its RPC response is lost. Repeating the
    // same lease/key reconciles either the stored attachment or an erased marker.
    result = await attachPdf();
  }
  if (!result.attached) {
    await c.env.FILES.delete(key);
    await tenantOp(
      c.env,
      app.tenantId,
      'fic.jobs.pdfRelease',
      { id, pdfR2Key: key },
      appActor(app.appId),
    );
    return c.json({ attached: false, erased: result.erased === true });
  }
  return c.json({ attached: true });
});

const ficPrivacyBody = z.strictObject({ contact_id: z.string().min(1).max(64) });

appApiRoutes.post('/fattureincloud/privacy/data', async (c) => {
  const app = fattureInCloudApp(c);
  assertCan(c, 'orders:read');
  const body = ficPrivacyBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new AppError(422, 'validation_failed', 'contact_id is required');
  const rows = await tenantOp<
    Array<{
      order_id: string | null;
      subscription_id: string | null;
      ad_key: string;
      protected_data: string;
    }>
  >(
    c.env,
    app.tenantId,
    'fic.privacy.export',
    { contactId: body.data.contact_id },
    appActor(app.appId),
  );
  const box = (await getAuthServices(c.env)).secretBox;
  const data = await Promise.all(
    rows.map(async (row) => {
      try {
        return {
          order_id: row.order_id,
          subscription_id: row.subscription_id,
          billing: JSON.parse(
            await box.decrypt(row.protected_data, secretAd(app.tenantId, app.appId, row.ad_key)),
          ) as unknown,
        };
      } catch {
        throw new AppError(503, 'private_data_unavailable', 'billing profile cannot be decrypted');
      }
    }),
  );
  return c.json({ data: data.length === 0 ? null : data });
});

// ----------------------------------------------------------- record values

const ENTITY_PERMISSIONS: Record<AppEntityKind, { read: Permission; write: Permission }> = {
  contact: { read: 'contacts:read', write: 'contacts:write' },
  company: { read: 'contacts:read', write: 'contacts:write' },
  opportunity: { read: 'opportunities:read', write: 'opportunities:write' },
  order: { read: 'orders:read', write: 'orders:write' },
};

function entityParam(c: Context<AppEnv>): AppEntityKind {
  const entity = c.req.param('entity') as AppEntityKind;
  if (!APP_ENTITY_KINDS.includes(entity)) throw new AppError(404, 'not_found', 'unknown entity');
  return entity;
}

function assertCan(c: Context<AppEnv>, permission: Permission): void {
  if (!getTenant(c).can(permission)) throw new AppError(403, 'forbidden', `missing ${permission}`);
}

/**
 * Values on a record. Apps read and write their own; members (UI, API keys)
 * read every app's values on the record.
 */
appApiRoutes.get('/entities/:entity/:id', async (c) => {
  const entity = entityParam(c);
  assertCan(c, ENTITY_PERMISSIONS[entity].read);
  const auth = getAuth(c);
  const values = await tenantOp<AppEntityValue[]>(
    c.env,
    getTenant(c).tenant.id,
    'apps.entity.get',
    {
      ...(auth.kind === 'app' ? { appId: auth.app.appId } : {}),
      entity,
      entityId: c.req.param('id'),
    },
  );
  return c.json({ data: values });
});

const patchValuesSchema = z.strictObject({
  values: z
    .record(z.string().regex(KEY_RE), z.unknown())
    .refine((v) => Object.keys(v).length <= 50, 'at most 50 keys'),
});

appApiRoutes.patch('/entities/:entity/:id', async (c) => {
  const app = appOf(c);
  if (app.cleanup)
    throw new AppError(403, 'app_uninstalling', 'only deletions are allowed after an uninstall');
  const entity = entityParam(c);
  assertCan(c, ENTITY_PERMISSIONS[entity].write);
  const body = patchValuesSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success)
    throw new AppError(422, 'validation_failed', body.error.issues[0]?.message ?? 'invalid body');
  const values = await tenantOp<AppEntityValue[]>(
    c.env,
    app.tenantId,
    'apps.entity.set',
    { appId: app.appId, entity, entityId: c.req.param('id'), values: body.data.values },
    appActor(app.appId),
  );
  return c.json({ data: values });
});

// ----------------------------------------------------------------- timeline

const timelineSchema = z.strictObject({
  contact_id: z.string().min(1).max(64),
  title: z.string().min(1).max(200),
  body: z.string().max(2000).optional(),
  icon: z.enum(['message', 'mail', 'phone', 'check', 'warning', 'info', 'app']).optional(),
  url: z.string().url().max(2000).startsWith('https://').optional(),
  occurred_at: z.string().datetime().optional(),
});

appApiRoutes.post('/timeline', async (c) => {
  const app = appOf(c);
  assertCan(c, 'contacts:write');
  const body = timelineSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success)
    throw new AppError(422, 'validation_failed', body.error.issues[0]?.message ?? 'invalid body');
  const { occurred_at, ...rest } = body.data;
  const created = await tenantOp(
    c.env,
    app.tenantId,
    'apps.timeline.add',
    {
      appId: app.appId,
      appName: app.appName,
      contactId: rest.contact_id,
      title: rest.title,
      body: rest.body,
      icon: rest.icon,
      url: rest.url,
      ...(occurred_at === undefined ? {} : { occurred_at: Date.parse(occurred_at) }),
    },
    appActor(app.appId),
  );
  return c.json(created, 201);
});

// ------------------------------------------------------------------- replay

/** Events sent to this install after `since` (its `sequence`), oldest first, 30 days. */
appApiRoutes.get('/events', async (c) => {
  const app = appOf(c);
  const since = Math.max(Number(c.req.query('since')) || 0, 0);
  const limit = Math.min(Math.max(Number(c.req.query('limit')) || 100, 1), 500);
  const page = await replayAppEvents(c.env, app.installId, { since, limit });
  // Scopes can shrink after an update: events the app may no longer read are withheld.
  const tenant = getTenant(c);
  return c.json({
    ...page,
    data: page.data.filter((e) => {
      const permission = eventReadPermission(e.type);
      return permission === null || tenant.can(permission);
    }),
  });
});

const triggerSchema = z.strictObject({
  key: z.string().min(1).max(40),
  contact_id: z.string().min(1).max(64),
  /** Same id fires once (dedupe across retries of the app). */
  event_id: z
    .string()
    .regex(/^[A-Za-z0-9._:-]{1,100}$/)
    .optional(),
  data: z
    .record(z.string().max(64), z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]))
    .optional(),
});

/** Fires one of the app's `automation_triggers` for a contact (goal `app_event`). */
appApiRoutes.post('/events', requirePermission('automations:trigger'), async (c) => {
  const app = appOf(c);
  const parsed = triggerSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    throw new AppError(422, 'validation_failed', parsed.error.issues[0]?.message ?? 'invalid body');
  const install = await installById(c.env.DB, app.installId);
  const trigger = install?.manifest.extensions.automation_triggers?.find(
    (t) => t.key === parsed.data.key,
  );
  if (install === null || trigger === undefined) {
    throw new AppError(
      422,
      'unknown_trigger',
      `the manifest declares no trigger ${parsed.data.key}`,
    );
  }
  const tenantId = getTenant(c).tenant.id;
  await tenantOp(
    c.env,
    tenantId,
    'contacts.get',
    { id: parsed.data.contact_id },
    appActor(app.appId),
  );
  const id = `app:${app.appId}:${parsed.data.event_id ?? crypto.randomUUID()}`;
  const name = appTriggerEventType(app.appId, trigger.key);
  const result = await c.env.ENGINE.get(c.env.ENGINE.idFromName(tenantId)).ingest(tenantId, [
    {
      id,
      type: 'app.event',
      occurredAt: new Date().toISOString(),
      payload: {
        contactId: parsed.data.contact_id,
        appId: app.appId,
        key: trigger.key,
        name,
        data: parsed.data.data ?? {},
      },
    },
  ]);
  return c.json({ event_id: id, event: name, matched: result.matched }, 202);
});

// ---------------------------------------------------- conversation channels

async function channelOf(c: Context<AppEnv>, app: AuthApp, key: string) {
  const install = await installById(c.env.DB, app.installId);
  const channel = install?.manifest.extensions.channels?.find((ch) => ch.key === key);
  if (channel === undefined)
    throw new AppError(422, 'unknown_channel', `the manifest declares no channel ${key}`);
  return channel;
}

/** A message the app received from a contact: it lands in the shared inbox. */
appApiRoutes.post('/messages/inbound', async (c) => {
  const app = appOf(c);
  assertCan(c, 'conversations:write');
  const parsed = inboundMessageSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    throw new AppError(422, 'validation_failed', parsed.error.issues[0]?.message ?? 'invalid body');
  const channel = await channelOf(c, app, parsed.data.channel);
  const result = await tenantOp<{
    conversation: Conversation;
    message: ConversationMessage;
    duplicate: boolean;
  }>(
    c.env,
    app.tenantId,
    'conversations.receive',
    { appId: app.appId, addressField: channel.address_field, message: parsed.data },
    appActor(app.appId),
  );
  return c.json(
    {
      conversation_id: result.conversation.id,
      message_id: result.message.id,
      contact_id: result.conversation.contact?.id ?? null,
      duplicate: result.duplicate,
    },
    result.duplicate ? 200 : 201,
  );
});

/**
 * A message the app sent on its own (an automation step, the team's phone app
 * in coexistence): it lands in the thread as sent, without being sent again.
 */
appApiRoutes.post('/messages/outbound', async (c) => {
  const app = appOf(c);
  assertCan(c, 'conversations:write');
  const parsed = outboundMessageSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    throw new AppError(422, 'validation_failed', parsed.error.issues[0]?.message ?? 'invalid body');
  const channel = await channelOf(c, app, parsed.data.channel);
  const result = await tenantOp<{
    conversation: Conversation;
    message: ConversationMessage;
    duplicate: boolean;
  }>(
    c.env,
    app.tenantId,
    'conversations.recordOutbound',
    { appId: app.appId, addressField: channel.address_field, message: parsed.data },
    appActor(app.appId),
  );
  return c.json(
    {
      conversation_id: result.conversation.id,
      message_id: result.message.id,
      contact_id: result.conversation.contact?.id ?? null,
      duplicate: result.duplicate,
    },
    result.duplicate ? 200 : 201,
  );
});

/** Delivery update of a message the CRM sent through the app (by the app's `external_id`). */
appApiRoutes.post('/messages/status', async (c) => {
  const app = appOf(c);
  assertCan(c, 'conversations:write');
  const parsed = messageStatusUpdateSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    throw new AppError(422, 'validation_failed', parsed.error.issues[0]?.message ?? 'invalid body');
  await channelOf(c, app, parsed.data.channel);
  const message = await tenantOp<ConversationMessage | null>(
    c.env,
    app.tenantId,
    'conversations.deliveryByExternalId',
    {
      appId: app.appId,
      channelKey: parsed.data.channel,
      externalId: parsed.data.external_id,
      status: parsed.data.status,
      error: parsed.data.error,
    },
    appActor(app.appId),
  );
  if (message === null) throw new AppError(404, 'not_found', 'no message with this external_id');
  return c.json({ message_id: message.id, status: message.status });
});

// ------------------------------------------------------- GDPR on contacts

export const contactPrivacyRoutes = new Hono<AppEnv>();

contactPrivacyRoutes.onError(appErrorResponse);

/**
 * Right to erasure: irreversible, so a member with write + export rights and a
 * fresh second factor (API keys allowed, apps never).
 */
contactPrivacyRoutes.post(
  '/contacts/:id/erase',
  requirePermission('contacts:write', 'contacts:export'),
  requireStepUpForSession(),
  async (c) => {
    if (getAuth(c).kind === 'app')
      throw new AppError(403, 'forbidden', 'apps cannot erase contacts');
    const result = await eraseContactEverywhere(
      c.env,
      getTenant(c).tenant.id,
      c.req.param('id'),
      c.get('services').now(),
    );
    await audit(c, 'contact.erased', {
      target: c.req.param('id'),
      details: { apps: result.apps.length },
    });
    return c.json({ ok: true, request_id: result.request_id, apps_notified: result.apps });
  },
);

/** Right of access: the contact as stored by the CRM (with its student portal identity) plus what each app holds. */
contactPrivacyRoutes.post(
  '/contacts/:id/data-request',
  requirePermission('contacts:export'),
  async (c) => {
    if (getAuth(c).kind === 'app')
      throw new AppError(403, 'forbidden', 'apps cannot run data requests');
    const tenantId = getTenant(c).tenant.id;
    const id = c.req.param('id');
    const contact = await tenantOp(c.env, tenantId, 'contacts.get', { id });
    // Student portal account and sessions (courses): stored by the CRM itself, not by an app.
    const portal = await tenantOp(c.env, tenantId, 'portal.contact.export', { contactId: id });
    const apps = await collectAppData(c.env, tenantId, id, c.get('services').now());
    await audit(c, 'contact.data_requested', { target: id, details: { apps: apps.apps.length } });
    return c.json({
      contact,
      portal,
      app_values: apps.stored,
      apps: apps.apps,
      request_id: apps.request_id,
    });
  },
);
