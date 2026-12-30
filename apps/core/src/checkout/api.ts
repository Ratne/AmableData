import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  checkoutConnectionParamSchema,
  checkoutConnectionSchema,
  checkoutEmbedSchema,
  checkoutSchema,
  checkoutTestLinkSchema,
  connectionTestResultSchema,
  createCheckoutConnectionSchema,
  checkoutSummarySchema,
  createCheckoutSchema,
  deletedResponseSchema,
  idSchema,
  listCheckoutsQuerySchema,
  pageOf,
  participantsExportQuerySchema,
  updateCheckoutConnectionSchema,
  updateCheckoutSchema,
  type CheckoutConnection,
} from '@amable/api-types';
import { randomToken, sha256Hex } from '@amable/auth';
import { TEST_PARAM } from '@amable/checkout';
import type { Context } from 'hono';
import { ulid } from 'ulid';
import { callCrm, crmRoute, json, jsonBody } from '../crm/api/core';
import { assertEditable, LOCKED_RESPONSE, registerEditLockRoutes } from '../edit-lock/routes';
import { audit, getTenant, jsonError, type AppEnv } from '../middleware';
import { csvDate } from '../courses/stats-api';
import { edgeOrigin } from '../env';
import { CrmError } from '../crm/errors';
import { callMail } from '../email/http';
import { isValidTimeZone } from '../email/settings';
import { touchesConnectionSecrets } from '../forms/api/shared';
import { encryptSecret, secretHint } from '../forms/crypto';
import { formsRuntime } from '../forms/runtime';
import { csvStream } from '../reports/csv';
import { testCheckoutConnection } from './conversions';

const tags = ['Checkouts'];
const connectionTags = ['Checkout integrations'];
const params = z.object({ id: idSchema });

/**
 * Origin of the hosted pages. A site domain serving the whole hostname brands
 * the link (path-only sites do not route /c/).
 */
async function hostedBase(c: Context<AppEnv>): Promise<string> {
  const { id: tenantId, slug } = getTenant(c).tenant;
  const site = await c.env.DB.prepare(
    `SELECT hostname FROM domains WHERE tenant_id = ? AND kind = 'app' AND status = 'verified'
       AND (paths IS NULL OR paths = '[]') ORDER BY created_at LIMIT 1`,
  )
    .bind(tenantId)
    .first<{ hostname: string }>();
  return site === null ? `${edgeOrigin(c.env)}/c/${slug}` : `https://${site.hostname}/c/${slug}`;
}

/** Checkout REST routes, relative to `/api/v2/t/{slug}`. */
export function registerCheckoutRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(
    crmRoute('checkouts:read', {
      method: 'get',
      path: '/checkouts',
      tags,
      summary: 'List checkouts (archived ones with `status=archived`)',
      request: { query: listCheckoutsQuerySchema },
      responses: { 200: json(pageOf(checkoutSummarySchema), 'Checkouts') },
    }),
    async (c) => c.json(await callCrm(c, 'checkouts.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute('checkouts:write', {
      method: 'post',
      path: '/checkouts',
      tags,
      summary: 'Create a checkout (draft unless `status` says otherwise)',
      request: { body: jsonBody(createCheckoutSchema) },
      responses: { 201: json(checkoutSchema, 'The checkout') },
    }),
    async (c) => {
      const checkout = await callCrm(c, 'checkouts.create', c.req.valid('json'));
      await audit(c, 'checkouts.created', { target: checkout.id });
      return c.json(checkout, 201);
    },
  );
  app.openapi(
    crmRoute('checkouts:read', {
      method: 'get',
      path: '/checkouts/{id}',
      tags,
      summary: 'Get a checkout with its definition and sales stats',
      request: { params },
      responses: { 200: json(checkoutSchema, 'The checkout') },
    }),
    async (c) => c.json(await callCrm(c, 'checkouts.get', { id: c.req.valid('param').id }), 200),
  );
  app.openapi(
    crmRoute('checkouts:write', {
      method: 'patch',
      path: '/checkouts/{id}',
      tags,
      summary: 'Update name, status or definition (`revision` guards concurrent edits)',
      request: { params, body: jsonBody(updateCheckoutSchema) },
      responses: { 200: json(checkoutSchema, 'The checkout'), ...LOCKED_RESPONSE },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await assertEditable(c, 'checkouts', id);
      return c.json(await callCrm(c, 'checkouts.update', { id, data: c.req.valid('json') }), 200);
    },
  );
  app.openapi(
    crmRoute('checkouts:write', {
      method: 'delete',
      path: '/checkouts/{id}',
      tags,
      summary: 'Delete a checkout (its orders and sessions are kept)',
      request: { params },
      responses: { 200: json(deletedResponseSchema, 'Deleted'), ...LOCKED_RESPONSE },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await assertEditable(c, 'checkouts', id);
      const result = await callCrm(c, 'checkouts.delete', { id });
      await audit(c, 'checkouts.deleted', { target: id });
      return c.json(result, 200);
    },
  );
  app.openapi(
    crmRoute('checkouts:write', {
      method: 'post',
      path: '/checkouts/{id}/duplicate',
      tags,
      summary: 'Copy a checkout (as a draft)',
      request: { params },
      responses: { 201: json(checkoutSchema, 'The copy') },
    }),
    async (c) => c.json(await callCrm(c, 'checkouts.duplicate', { id: c.req.valid('param').id }), 201),
  );
  app.openapi(
    crmRoute('checkouts:read', {
      method: 'get',
      path: '/checkouts/{id}/embed',
      tags,
      summary: 'Embed snippets (checkout and post-purchase offer block) and hosted page link',
      request: { params },
      responses: { 200: json(checkoutEmbedSchema, 'Embed facts') },
    }),
    async (c) => {
      const checkout = await callCrm(c, 'checkouts.get', { id: c.req.valid('param').id });
      const { slug } = getTenant(c).tenant;
      const script = `${edgeOrigin(c.env)}/checkout.js`;
      const hosted = await hostedBase(c);
      return c.json(
        {
          checkout_id: checkout.id,
          tenant: slug,
          script_url: script,
          hosted_url: `${hosted}/${checkout.id}`,
          snippet: `<div data-amable-checkout="${checkout.id}" data-amable-tenant="${slug}"></div>\n<script src="${script}" async></script>`,
          offer_snippet: `<div data-amable-offer data-amable-tenant="${slug}"></div>\n<script src="${script}" async></script>`,
        },
        200,
      );
    },
  );
  app.openapi(
    crmRoute('checkouts:write', {
      method: 'post',
      path: '/checkouts/{id}/test-link',
      tags,
      summary: 'Create the private test link of a checkout',
      description:
        'Opens the checkout, drafts included, with the Stripe test keys: purchases leave nothing in the CRM. The URL is returned only here; a new link replaces the previous one.',
      request: { params },
      responses: { 200: json(checkoutTestLinkSchema, 'The link') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const token = randomToken(32);
      await callCrm(c, 'checkouts.setTestLink', { id, tokenHash: await sha256Hex(token) });
      await audit(c, 'checkouts.test_link_created', { target: id });
      return c.json({ url: `${await hostedBase(c)}/${id}?${TEST_PARAM}=${token}` }, 200);
    },
  );
  app.openapi(
    crmRoute('checkouts:write', {
      method: 'delete',
      path: '/checkouts/{id}/test-link',
      tags,
      summary: 'Turn off the private test link of a checkout',
      request: { params },
      responses: { 200: json(deletedResponseSchema, 'Turned off') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await callCrm(c, 'checkouts.setTestLink', { id, tokenHash: null });
      await audit(c, 'checkouts.test_link_deleted', { target: id });
      return c.json({ id, deleted: true as const }, 200);
    },
  );
  app.openapi(
    crmRoute(
      'orders:read',
      {
        method: 'get',
        path: '/checkouts/{id}/participants/export',
        tags,
        summary: 'Export the participants of a checkout as CSV',
        description:
          'One row per participant (or per order, when nobody is listed) of the placed orders, oldest first: order, date (DD/MM/YYYY in the workspace time zone), payment status, option, buyer contacts and answers. Streamed as UTF-8 CSV with BOM. Needs `orders:read`, `contacts:read` and `contacts:export` or `reports:export`. Audited as `checkouts.participants_exported`.',
        request: { params, query: participantsExportQuerySchema },
        responses: {
          200: { description: 'CSV file', content: { 'text/csv': { schema: z.string() } } },
        },
      },
      { anyOf: ['contacts:export', 'reports:export'] },
    ),
    async (c) => {
      // Names and emails leave the workspace: reading contacts is needed too.
      if (!getTenant(c).can('contacts:read')) {
        return jsonError(c, 403, 'forbidden', { missing: ['contacts:read'] });
      }
      const scope = { checkoutId: c.req.valid('param').id, filter: c.req.valid('query') };
      const [columns, first, zone] = await Promise.all([
        callCrm(c, 'checkouts.participantColumns', scope),
        callCrm(c, 'checkouts.participantRows', { ...scope, cursor: null }),
        callMail(c, 'settings.timezone', {}).then(
          ({ timezone }) => timezone,
          () => 'UTC',
        ),
      ]);
      const date = csvDate(isValidTimeZone(zone) ? zone : 'UTC');
      await audit(c, 'checkouts.participants_exported', {
        target: scope.checkoutId,
        details: { orders: columns.orders, order_id: scope.filter.order_id ?? null },
      });
      async function* pages(): AsyncGenerator<Array<Array<string | null>>> {
        let page = first;
        for (;;) {
          yield page.rows.map((row) => [
            row.order_number,
            date(row.order_date),
            row.status,
            row.item,
            row.buyer_name,
            row.buyer_email,
            row.buyer_phone,
            ...columns.person.map(({ key }) => row.participant?.[key] ?? null),
            ...columns.order.map(({ key }) => row.answers[key] ?? null),
          ]);
          if (page.next === null) return;
          page = await callCrm(c, 'checkouts.participantRows', { ...scope, cursor: page.next });
        }
      }
      const header = [
        'order_number',
        'order_date',
        'status',
        'option',
        'buyer_name',
        'buyer_email',
        'buyer_phone',
        ...[...columns.person, ...columns.order].map(({ label }) => label),
      ];
      const day = new Date().toISOString().slice(0, 10).split('-').reverse().join('-');
      return c.body(csvStream(header, pages()), 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="participants-${day}.csv"`,
        'cache-control': 'private, no-store',
      });
    },
  );
  registerCheckoutConnectionRoutes(app);
  registerEditLockRoutes(app, {
    kind: 'checkouts',
    basePath: '/checkouts',
    tag: 'Checkout edit lock',
    write: 'checkouts:write',
    read: 'checkouts:read',
    takeover: 'checkouts:write',
    exists: (c, id) => callCrm(c, 'checkouts.get', { id }),
  });
}

/** Config of a checkout connection validated against its type (create and full replacement). */
function checkedConfig(type: CheckoutConnection['type'], name: string, config: unknown): Record<string, unknown> {
  const parsed = createCheckoutConnectionSchema.safeParse({ type, name, secret: 'x', config });
  if (!parsed.success) {
    throw new CrmError(
      'validation_failed',
      'invalid configuration',
      parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return parsed.data.config;
}

function registerCheckoutConnectionRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(
    crmRoute('checkouts:read', {
      method: 'get',
      path: '/checkouts/{id}/connections',
      tags: connectionTags,
      summary: 'List the integrations of a checkout (access tokens are never returned)',
      request: { params },
      responses: { 200: json(z.object({ data: z.array(checkoutConnectionSchema) }), 'Integrations') },
    }),
    async (c) =>
      c.json({ data: await callCrm(c, 'checkoutConnections.list', { checkoutId: c.req.valid('param').id }) }, 200),
  );
  app.openapi(
    crmRoute(
      'checkouts:write',
      {
        method: 'post',
        path: '/checkouts/{id}/connections',
        tags: connectionTags,
        summary: 'Add a server-side conversion integration (Meta Conversions API, TikTok Events API)',
        request: { params, body: jsonBody(createCheckoutConnectionSchema) },
        responses: { 201: json(checkoutConnectionSchema, 'The integration') },
      },
      { stepUp: true },
    ),
    async (c) => {
      const checkoutId = c.req.valid('param').id;
      const body = c.req.valid('json');
      const id = ulid();
      const tenantId = getTenant(c).tenant.id;
      const connection = await callCrm(c, 'checkoutConnections.create', {
        id,
        checkoutId,
        type: body.type,
        name: body.name,
        enabled: body.enabled ?? true,
        config: body.config,
        secretCiphertext: await encryptSecret(c.get('services').secretBox, tenantId, id, body.secret),
        secretHint: secretHint(body.secret),
      });
      await audit(c, 'checkouts.connection_created', { target: id, details: { checkout_id: checkoutId, type: body.type } });
      return c.json(connection, 201);
    },
  );
  app.openapi(
    crmRoute(
      'checkouts:write',
      {
        method: 'patch',
        path: '/checkouts/{id}/connections/{connectionId}',
        tags: connectionTags,
        summary: 'Update an integration (config is replaced and validated against its type)',
        request: { params: checkoutConnectionParamSchema, body: jsonBody(updateCheckoutConnectionSchema) },
        responses: { 200: json(checkoutConnectionSchema, 'The integration') },
      },
      { stepUp: touchesConnectionSecrets },
    ),
    async (c) => {
      const { id: checkoutId, connectionId } = c.req.valid('param');
      const body = c.req.valid('json');
      const current = await callCrm(c, 'checkoutConnections.get', { checkoutId, id: connectionId });
      const tenantId = getTenant(c).tenant.id;
      const connection = await callCrm(c, 'checkoutConnections.update', {
        checkoutId,
        id: connectionId,
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.enabled === undefined ? {} : { enabled: body.enabled }),
        ...(body.config === undefined
          ? {}
          : { config: checkedConfig(current.type, body.name ?? current.name, body.config) }),
        ...(body.secret === undefined
          ? {}
          : {
              secretHint: secretHint(body.secret),
              secretCiphertext: await encryptSecret(c.get('services').secretBox, tenantId, connectionId, body.secret),
            }),
      });
      await audit(c, 'checkouts.connection_updated', {
        target: connectionId,
        details: { checkout_id: checkoutId, secret_changed: body.secret !== undefined },
      });
      return c.json(connection, 200);
    },
  );
  app.openapi(
    crmRoute('checkouts:write', {
      method: 'delete',
      path: '/checkouts/{id}/connections/{connectionId}',
      tags: connectionTags,
      summary: 'Delete an integration',
      request: { params: checkoutConnectionParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const { id: checkoutId, connectionId } = c.req.valid('param');
      const result = await callCrm(c, 'checkoutConnections.delete', { checkoutId, id: connectionId });
      await audit(c, 'checkouts.connection_deleted', { target: connectionId, details: { checkout_id: checkoutId } });
      return c.json(result, 200);
    },
  );
  app.openapi(
    crmRoute('checkouts:write', {
      method: 'post',
      path: '/checkouts/{id}/connections/{connectionId}/test',
      tags: connectionTags,
      summary: 'Check the token, or send a sample Purchase to the Test Events tool when a test events code is set',
      request: { params: checkoutConnectionParamSchema },
      responses: { 200: json(connectionTestResultSchema, 'Test result') },
    }),
    async (c) => {
      const { id: checkoutId, connectionId } = c.req.valid('param');
      const connection = await callCrm(c, 'checkoutConnections.forWorker', { checkoutId, id: connectionId });
      const result = await testCheckoutConnection({
        runtime: await formsRuntime(c.env),
        tenantId: getTenant(c).tenant.id,
        connection,
      });
      await audit(c, 'checkouts.connection_tested', { target: connectionId, details: { checkout_id: checkoutId, status: result.status } });
      return c.json(result, 200);
    },
  );
}
