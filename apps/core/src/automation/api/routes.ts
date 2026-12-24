import { sha256HexSync } from '@amable/app-edge/analytics';
import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  automationContactParamSchema,
  automationDetailSchema,
  automationEnrollmentParamSchema,
  automationIdParamSchema,
  automationSchema,
  automationSimulationResultSchema,
  automationStatsSchema,
  automationVersionParamSchema,
  automationVersionSchema,
  automationVersionSummarySchema,
  callNameParamSchema,
  contactEnrollmentSchema,
  createAutomationSchema,
  deletedResponseSchema,
  draftValidationResultSchema,
  engineSettingsSchema,
  enrollContactSchema,
  enrollmentDetailSchema,
  enrollmentSchema,
  getAutomationQuerySchema,
  idParamSchema,
  listAutomationsQuerySchema,
  listContactEnrollmentsQuerySchema,
  listEnrollmentsQuerySchema,
  pageOf,
  publishAutomationSchema,
  publishResultSchema,
  removeContactResultSchema,
  saveDraftSchema,
  saveAutomationDraftQuerySchema,
  saveAutomationDraftResultSchema,
  signingSecretSchema,
  simulateAutomationSchema,
  triggerApiGoalResultSchema,
  triggerApiGoalSchema,
  updateAutomationSchema,
  updateEngineSettingsSchema,
  validateAutomationGraphSchema,
  validationResultSchema,
  type AutomationGraph,
} from '@amable/api-types';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { appActionCatalog } from '../../apps/actions';
import { getAuth, getTenant, type AppEnv } from '../../middleware';
import { callCrm, CrmHttpError, crmRoute, json, jsonBody } from '../../crm/api/core';
import { CrmError } from '../../crm/errors';
import { agentPolicy } from '../../mcp/policy';
import type { CatalogInput } from '../engine';
import { assertPublicationFilters, inspectAutomationGraph } from '../references';
import { simulateAutomation } from '../simulate';
import { assertEditable, LOCKED_RESPONSE, registerEditLockRoutes } from '../../edit-lock/routes';
import { registerFolderRoutes } from '../../folders/routes';
import { callEngine, engineStub } from './engine-client';
import { registerRuntimeRoutes } from './runtime';
import { isReadOnlyPreviewPost } from '../../crm/api/read-only-post';

export { callEngine } from './engine-client';

/**
 * Mounts the engine pieces outside the REST router (which registers its
 * routes through `registerAutomationRoutes`): the outbox kick around every v2
 * tenant request, and the dev-only seed route.
 */
export function mountAutomationApi(app: Hono<AppEnv>): void {
  app.use('/v2/t/:slug/*', automationKick());

  // Dev-only (ENVIRONMENT=dev, used by `pnpm seed`): two demo automations in the demo tenant.
  app.post('/dev/seed-automations', async (c) => {
    if (c.env.ENVIRONMENT !== 'dev') return c.notFound();
    const slug = c.req.query('tenant') ?? 'demo';
    const tenant = await c.env.DB.prepare(`SELECT id FROM tenants WHERE slug = ?`)
      .bind(slug)
      .first<{ id: string }>();
    if (tenant === null) {
      return c.json({ error: 'tenant_not_found', message: 'run the base seed first' }, 404);
    }
    const summary = await engineStub(c.env, tenant.id).devSeed(tenant.id);
    return c.json({ ok: true, tenant: slug, automations: summary });
  });

  app.get('/dev/engine', async (c) => {
    if (c.env.ENVIRONMENT !== 'dev') return c.notFound();
    const tenant = await c.env.DB.prepare(`SELECT id FROM tenants WHERE slug = ?`)
      .bind(c.req.query('tenant') ?? 'demo')
      .first<{ id: string }>();
    if (tenant === null) return c.json({ error: 'tenant_not_found' }, 404);
    return c.json(await engineStub(c.env, tenant.id).devInspect());
  });
}

/** Installed app actions and signature templates, checked by publish validation. */
async function publishCatalogs(c: Context<AppEnv>, graph: AutomationGraph, readableOnly = false): Promise<CatalogInput> {
  const tenant = getTenant(c);
  const [apps, esignTemplates, additionalIssues] = await Promise.all([
    !readableOnly || tenant.can('apps:manage') ? appActionCatalog(c.env, tenant.tenant.id) : undefined,
    !readableOnly || tenant.can('esign:read') ? callCrm(c, 'esign.templates.catalog', {}) : undefined,
    inspectAutomationGraph(c, graph),
  ]);
  return {
    ...(apps === undefined ? {} : { apps }),
    ...(esignTemplates === undefined ? {} : { esignTemplates }),
    additionalIssues,
  };
}

/**
 * After a successful mutating tenant request, asks the Engine DO to drain the
 * TenantDb outbox (fire-and-forget). Registered before the guards so it wraps
 * every v2 route, CRM included.
 */
function automationKick(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    if (c.req.method === 'GET' || c.req.method === 'HEAD' || c.res.status >= 400) return;
    if (isReadOnlyPreviewPost(c.req.method, c.req.path)) return;
    const tenant = c.get('tenant');
    if (tenant === undefined) return;
    try {
      c.executionCtx.waitUntil(
        engineStub(c.env, tenant.tenant.id)
          .kick(tenant.tenant.id)
          .catch((error: unknown) => console.error(`[engine] kick failed: ${String(error)}`)),
      );
    } catch {
      // No execution context or engine binding (tests): the periodic poll picks events up.
    }
  };
}

export function registerAutomationRoutes(app: OpenAPIHono<AppEnv>): void {
  registerRuntimeRoutes(app);
  const tags = ['Automations'];

  app.openapi(
    crmRoute('automations:read', {
      method: 'get',
      path: '/automations',
      tags,
      summary: 'List automations',
      description:
        'Cursor-paginated, newest first. `status` and the folder filter narrow the list; `q` keeps names containing it (case-insensitive, `%` and `_` match literally).',
      request: { query: listAutomationsQuerySchema },
      responses: { 200: json(pageOf(automationSchema), 'A page of automations, newest first') },
    }),
    async (c) => c.json(await callEngine(c, 'automations.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute('automations:write', {
      method: 'post',
      path: '/automations',
      tags,
      summary: 'Create an automation (draft)',
      request: { body: jsonBody(createAutomationSchema) },
      responses: { 201: json(automationDetailSchema, 'The automation with its draft graph') },
    }),
    async (c) => c.json(await callEngine(c, 'automations.create', c.req.valid('json')), 201),
  );
  app.openapi(
    crmRoute('automations:read', {
      method: 'get',
      path: '/automations/{id}',
      tags,
      summary: 'Get an automation with its draft graph',
      request: { params: automationIdParamSchema, query: getAutomationQuerySchema },
      responses: { 200: json(z.union([automationDetailSchema, automationSchema]), 'The automation, optionally without the graph') },
    }),
    async (c) => c.json(
      c.req.valid('query').fields === 'metadata'
        ? await callEngine(c, 'automations.metadata', c.req.valid('param'))
        : await callEngine(c, 'automations.get', c.req.valid('param')),
      200,
    ),
  );
  app.openapi(
    crmRoute('automations:write', {
      method: 'patch',
      path: '/automations/{id}',
      tags,
      summary: 'Update name, description or settings',
      request: { params: automationIdParamSchema, body: jsonBody(updateAutomationSchema) },
      responses: { 200: json(automationDetailSchema, 'The automation'), ...LOCKED_RESPONSE },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await assertEditable(c, 'automations', id);
      return c.json(await callEngine(c, 'automations.update', { id, data: c.req.valid('json') }), 200);
    },
  );
  app.openapi(
    crmRoute('automations:write', {
      method: 'delete',
      path: '/automations/{id}',
      tags,
      summary: 'Delete an unpublished automation (active enrollments are removed)',
      request: { params: automationIdParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted'), ...LOCKED_RESPONSE },
    }),
    async (c) => {
      await assertEditable(c, 'automations', c.req.valid('param').id);
      return c.json(await callEngine(c, 'automations.delete', c.req.valid('param')), 200);
    },
  );
  app.openapi(
    crmRoute('automations:write', {
      method: 'put',
      path: '/automations/{id}/draft',
      tags,
      summary: 'Save the draft graph (optimistic lock on `revision`)',
      request: { params: automationIdParamSchema, body: jsonBody(saveDraftSchema), query: saveAutomationDraftQuerySchema },
      responses: {
        200: json(z.union([automationDetailSchema, saveAutomationDraftResultSchema]), 'The saved draft or its validation summary'),
        ...LOCKED_RESPONSE,
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await assertEditable(c, 'automations', id);
      const data = c.req.valid('json');
      if (c.req.valid('query').fields === 'validation') {
        const summary = await callEngine(c, 'automations.saveDraftSummary', {
          id, data, ...(await publishCatalogs(c, data.graph, true)),
        });
        const slug = getTenant(c).tenant.slug;
        return c.json({ ...summary, editor_url: `/t/${encodeURIComponent(slug)}/automations/${encodeURIComponent(id)}` }, 200);
      }
      return c.json(await callEngine(c, 'automations.saveDraft', { id, data }), 200);
    },
  );
  app.openapi(
    crmRoute('automations:read', {
      method: 'post',
      path: '/automations/validate',
      tags,
      summary: 'Validate an inline automation graph and list its effects without saving',
      request: { body: jsonBody(validateAutomationGraphSchema) },
      responses: { 200: json(validationResultSchema, 'Validation issues and predicted effects') },
    }),
    async (c) => {
      const input = c.req.valid('json');
      return c.json(await callEngine(c, 'automations.validateCandidate', {
        ...input,
        ...(await publishCatalogs(c, input.graph, true)),
      }), 200);
    },
  );
  app.openapi(
    crmRoute('automations:read', {
      method: 'post',
      path: '/automations/{id}/validate',
      tags,
      summary: 'Validate the draft graph (publish rules)',
      request: { params: automationIdParamSchema },
      responses: { 200: json(draftValidationResultSchema, 'Validation issues, predicted effects and the checked draft revision') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const draft = await callEngine(c, 'automations.get', { id });
      return c.json(
        await callEngine(c, 'automations.validate', {
          id,
          ...(await publishCatalogs(c, draft.draft_graph, true)),
          expected_revision: draft.draft_revision,
        }),
        200,
      );
    },
  );
  app.openapi(
    crmRoute(
      'automations:read',
      {
        method: 'post',
        path: '/automations/{id}/simulate',
        tags,
        summary: 'Predict a contact’s path without running any steps',
        description:
          'Reads a draft or an inline candidate graph and checks decision branches with the caller’s CRM permissions.',
        request: {
          params: automationIdParamSchema,
          body: jsonBody(simulateAutomationSchema, { contact_id: 'contact-demo' }),
        },
        responses: {
          200: json(
            automationSimulationResultSchema,
            'Predicted positions, action times, and the stopping reason',
            {
              path: [{ position_id: 1, node_id: 'start', action: 'Start at goal', at: '2026-12-03T10:00:00.000Z' }],
              stopped_reason: 'completed',
              limitations: 'Reads the contact and predicts the graph. Reads that depend on parallel writes are not evaluated. External outcomes, future events, and planned CRM changes other than score and time zone are not applied.',
            },
          ),
        },
      },
      { anyOf: ['contacts:read'] },
    ),
    async (c) => {
      const { id } = c.req.valid('param');
      const data = c.req.valid('json');
      const [draft, contact, settings] = await Promise.all([
        callEngine(c, 'automations.get', { id }),
        callCrm(c, 'contacts.get', { id: data.contact_id }),
        callEngine(c, 'settings.get', {}),
      ]);
      const graph = data.graph ?? draft.draft_graph;
      const hasCustomDates = graph.nodes.some(
        (node) =>
          node.type === 'sequence' &&
          node.steps.some(
            (step) => step.type === 'field_timer' && step.field.startsWith('custom.'),
          ),
      );
      const access = hasCustomDates
        ? await callCrm(c, 'automation.validationData', {
            references: {},
            filters: [],
            protectedDates: true,
          })
        : undefined;
      return c.json(
        await simulateAutomation({
          ...data,
          graph,
          settings: draft.settings,
          contact,
          tenantTimeZone: settings.time_zone,
          now: c.get('services').now(),
          protectedDates: new Set(access?.protectedDates),
          async match(filter, score) {
            const checked = await callCrm(c, 'automation.validationData', {
              references: {},
              filters: [],
              match: {
                filter,
                contact_id: data.contact_id,
                ...(score === undefined ? {} : { score }),
              },
            });
            return checked.match ?? 'not_evaluated';
          },
        }),
        200,
      );
    },
  );
  app.openapi(
    crmRoute('automations:publish', {
      method: 'post',
      path: '/automations/{id}/publish',
      tags,
      summary: 'Publish the draft as a new immutable version and activate the automation',
      description:
        'Running enrollments stay on their version. Pass expected_revision to reject a changed draft with 409. Validation errors return 422 and blocked agent effects return 403 with details.',
      request: {
        params: automationIdParamSchema,
        body: { ...jsonBody(publishAutomationSchema), required: false },
      },
      responses: { 200: json(publishResultSchema, 'The published version'), ...LOCKED_RESPONSE },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await assertEditable(c, 'automations', id);
      const candidate = await callEngine(c, 'automations.publicationCandidate', { id });
      const expectedRevision = c.req.valid('json')?.expected_revision;
      if (expectedRevision !== undefined && expectedRevision !== candidate.draftRevision) {
        throw new CrmError(
          'conflict',
          `draft revision is ${candidate.draftRevision}: reload and reapply changes`,
        );
      }
      const policy = agentPolicy(getAuth(c));
      await assertPublicationFilters(c, candidate.historicalFilters);
      try {
        return c.json(
          await callEngine(c, 'automations.publish', {
            id,
            ...(await publishCatalogs(c, candidate.graph)),
            expected_revision: candidate.draftRevision,
            expectedPublication: candidate.state,
            ...(policy === null ? {} : { publishPolicy: policy }),
          }),
          200,
        );
      } catch (error) {
        if (!(error instanceof CrmHttpError) || error.shape.code !== 'forbidden') throw error;
        const slug = getTenant(c).tenant.slug;
        const editor = `/t/${encodeURIComponent(slug)}/automations/${encodeURIComponent(id)}`;
        throw new CrmHttpError({
          ...error.shape,
          message: `${error.message} Ask a workspace user to review and publish in the editor: ${editor}`,
        });
      }
    },
  );
  app.openapi(
    crmRoute('automations:publish', {
      method: 'post',
      path: '/automations/{id}/unpublish',
      tags,
      summary: 'Stop the automation: no new entries, running positions are suspended',
      request: { params: automationIdParamSchema },
      responses: { 200: json(automationSchema, 'The automation'), ...LOCKED_RESPONSE },
    }),
    async (c) => {
      await assertEditable(c, 'automations', c.req.valid('param').id);
      return c.json(await callEngine(c, 'automations.unpublish', c.req.valid('param')), 200);
    },
  );
  app.openapi(
    crmRoute('automations:read', {
      method: 'get',
      path: '/automations/{id}/versions',
      tags,
      summary: 'List published versions',
      request: { params: automationIdParamSchema },
      responses: {
        200: json(
          z.object({ data: z.array(automationVersionSummarySchema) }),
          'Versions, newest first',
        ),
      },
    }),
    async (c) =>
      c.json({ data: await callEngine(c, 'automations.versions', c.req.valid('param')) }, 200),
  );
  app.openapi(
    crmRoute('automations:read', {
      method: 'get',
      path: '/automations/{id}/versions/{versionId}',
      tags,
      summary: 'Get a published version with its graph',
      request: { params: automationVersionParamSchema },
      responses: { 200: json(automationVersionSchema, 'The version') },
    }),
    async (c) => c.json(await callEngine(c, 'automations.version', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('automations:write', {
      method: 'post',
      path: '/automations/{id}/versions/{versionId}/restore',
      tags,
      summary: 'Copy a published version into the draft',
      request: { params: automationVersionParamSchema },
      responses: { 200: json(automationDetailSchema, 'The automation with the restored draft'), ...LOCKED_RESPONSE },
    }),
    async (c) => {
      await assertEditable(c, 'automations', c.req.valid('param').id);
      return c.json(await callEngine(c, 'automations.restoreVersion', c.req.valid('param')), 200);
    },
  );
  registerEditLockRoutes(app, {
    kind: 'automations',
    basePath: '/automations',
    tag: 'Automation edit lock',
    write: 'automations:write',
    read: 'automations:read',
    takeover: 'automations:publish',
    exists: (c, id) => callEngine(c, 'automations.get', { id }),
  });
  app.openapi(
    crmRoute('automations:read', {
      method: 'get',
      path: '/automations/{id}/enrollments',
      tags,
      summary: 'List enrollments (contacts that entered the automation)',
      request: { params: automationIdParamSchema, query: listEnrollmentsQuerySchema },
      responses: { 200: json(pageOf(enrollmentSchema), 'A page of enrollments, newest first') },
    }),
    async (c) =>
      c.json(
        await callEngine(c, 'automations.enrollments', {
          id: c.req.valid('param').id,
          query: c.req.valid('query'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute('automations:read', {
      method: 'get',
      path: '/automations/{id}/enrollments/{enrollmentId}',
      tags,
      summary: 'Get an enrollment with its positions and execution log',
      request: { params: automationEnrollmentParamSchema },
      responses: { 200: json(enrollmentDetailSchema, 'The enrollment') },
    }),
    async (c) => c.json(await callEngine(c, 'automations.enrollment', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('automations:write', {
      method: 'post',
      path: '/automations/{id}/enrollments',
      tags,
      summary: 'Enroll a contact manually (at a goal or a sequence)',
      request: { params: automationIdParamSchema, body: jsonBody(enrollContactSchema) },
      responses: { 201: json(enrollmentSchema, 'The new enrollment') },
    }),
    async (c) => {
      const header = c.req.header('idempotency-key');
      const auth = getAuth(c);
      const actor =
        auth.kind === 'api_key'
          ? ['key', auth.apiKey.id]
          : auth.kind === 'app'
            ? ['app', auth.app.installId]
            : ['user', auth.user.id];
      const input = {
        id: c.req.valid('param').id,
        data: c.req.valid('json'),
        ...(header ? { idempotencyDigest: sha256HexSync(JSON.stringify([...actor, header])) } : {}),
      };
      return c.json(await callEngine(c, 'automations.enroll', input), 201);
    },
  );
  app.openapi(
    crmRoute('automations:write', {
      method: 'delete',
      path: '/automations/{id}/contacts/{contactId}',
      tags,
      summary: 'Remove a contact from the automation',
      request: { params: automationContactParamSchema },
      responses: {
        200: json(removeContactResultSchema, 'Whether an active enrollment was removed'),
      },
    }),
    async (c) =>
      c.json(await callEngine(c, 'automations.removeContact', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('automations:read', {
      method: 'get',
      path: '/contacts/{id}/automations',
      tags,
      summary: 'Automations of a contact (current enrollments or history)',
      description:
        '`scope=current` lists active enrollments with their current node, step and next action; `scope=history` lists completed, removed and failed ones with the outcome. Newest first, cursor-paginated. Remove with `DELETE /automations/{id}/contacts/{contactId}`, add with `POST /automations/{id}/enrollments`.',
      request: { params: idParamSchema, query: listContactEnrollmentsQuerySchema },
      responses: {
        200: json(pageOf(contactEnrollmentSchema), 'A page of enrollments, newest first'),
      },
    }),
    async (c) =>
      c.json(
        await callEngine(c, 'contacts.enrollments', {
          contactId: c.req.valid('param').id,
          query: c.req.valid('query'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute('automations:read', {
      method: 'get',
      path: '/automations/{id}/stats',
      tags,
      summary: 'Per-node and per-step counters (entered, active, completed, errors)',
      request: { params: automationIdParamSchema },
      responses: { 200: json(automationStatsSchema, 'Counters') },
    }),
    async (c) => c.json(await callEngine(c, 'automations.stats', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('automations:publish', {
      method: 'get',
      path: '/automations/{id}/signing-secret',
      tags,
      summary: 'HMAC secret used to sign the HTTP steps of this automation',
      request: { params: automationIdParamSchema },
      responses: { 200: json(signingSecretSchema, 'The secret') },
    }, { stepUp: true }),
    async (c) =>
      c.json(await callEngine(c, 'automations.signingSecret', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('automations:publish', {
      method: 'post',
      path: '/automations/{id}/signing-secret/rotate',
      tags,
      summary: 'Rotate the HTTP signing secret',
      request: { params: automationIdParamSchema },
      responses: { 200: json(signingSecretSchema, 'The new secret') },
    }, { stepUp: true }),
    async (c) =>
      c.json(await callEngine(c, 'automations.rotateSigningSecret', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('automations:trigger', {
      method: 'post',
      path: '/automationGoals/{callName}/trigger',
      tags,
      summary: 'Fire every published API goal with this call name for a contact',
      request: { params: callNameParamSchema, body: jsonBody(triggerApiGoalSchema) },
      responses: { 200: json(triggerApiGoalResultSchema, 'Goals achieved by the call') },
    }),
    async (c) =>
      c.json(
        await callEngine(c, 'goals.triggerApi', {
          callName: c.req.valid('param').callName,
          data: c.req.valid('json'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute('automations:read', {
      method: 'get',
      path: '/automationSettings',
      tags,
      summary: 'Engine settings (tenant time zone)',
      responses: { 200: json(engineSettingsSchema, 'Settings') },
    }),
    async (c) => c.json(await callEngine(c, 'settings.get', {}), 200),
  );
  app.openapi(
    crmRoute('settings:manage', {
      method: 'put',
      path: '/automationSettings',
      tags,
      summary: 'Set the tenant time zone used when a contact has none',
      request: { body: jsonBody(updateEngineSettingsSchema) },
      responses: { 200: json(engineSettingsSchema, 'Settings') },
    }),
    async (c) => c.json(await callEngine(c, 'settings.update', c.req.valid('json')), 200),
  );

  registerFolderRoutes(app, {
    path: '/automationFolders',
    tag: 'Automation folders',
    items: 'automations',
    read: 'automations:read',
    write: 'automations:write',
    backend: {
      list: (c) => callEngine(c, 'folders.list', {}),
      get: (c, input) => callEngine(c, 'folders.get', input),
      create: (c, input) => callEngine(c, 'folders.create', input),
      update: (c, input) => callEngine(c, 'folders.update', input),
      delete: (c, input) => callEngine(c, 'folders.delete', input),
      moveItems: (c, input) => callEngine(c, 'folders.moveItems', input),
    },
  });
}
