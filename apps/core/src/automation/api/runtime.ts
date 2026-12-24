import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  destinationInfoSchema,
  destinationWriteSchema,
  libraryInfoSchema,
  libraryRefSchema,
  runtimeAdoptSchema,
  runtimeCatalogSchema,
  runtimeHoldsPageSchema,
  runtimeInventoryPageSchema,
  runtimeLibraryToggleSchema,
  runtimePageQuerySchema,
  runtimePreviewResultSchema,
  runtimePreviewSchema,
  runtimeReconcileSchema,
  runtimeRestoreReviewSchema,
  runtimeSettingsPatchSchema,
  runtimeSettingsSchema,
} from '@amable/api-types';
import type { Context } from 'hono';
import { callCrm, CrmHttpError, crmRoute, json, jsonBody } from '../../crm/api/core';
import type { CrmResult } from '../../crm/ops';
import type { AuditDetails } from '../../middleware/audit';
import { CrmError } from '../../crm/errors';
import { audit, getAuth, getTenant, type AppEnv } from '../../middleware';
import type { RuntimeCommand } from '../javascript-policy/command';
import { engineStub } from './engine-client';

const admin = { sessionOnly: true, stepUp: true, domainIdempotent: true, mcp: false as const };
const session = { sessionOnly: true, domainIdempotent: true, mcp: false as const };
const tags = ['Automation runtime'];
const base = '/automationRuntime';
const resultSchema = z.object({ resumed: z.boolean() });
const approvedSchema = z.object({ approved: z.boolean() });

async function command<S extends z.ZodType>(
  c: Context<AppEnv>,
  cmd: RuntimeCommand,
  schema: S,
): Promise<z.output<S>> {
  const tenant = getTenant(c).tenant.id;
  const result = (await engineStub(c.env, tenant).runtimeCommand(
    tenant,
    cmd,
  )) as CrmResult<unknown>;
  if (!result.ok) throw new CrmHttpError(result.error);
  const target =
    cmd.op === 'destination'
      ? cmd.id
      : cmd.op === 'library' || cmd.op === 'toggle'
        ? cmd.data.name + '@' + cmd.data.version
        : cmd.op === 'adopt'
          ? cmd.data.destination_id
          : cmd.op === 'reconcile'
            ? cmd.data.execution_key
            : null;
  if (!['catalog', 'inventory', 'holds'].includes(cmd.op)) {
    const details: AuditDetails | null =
      cmd.op === 'reconcile'
        ? { outcome: cmd.data.outcome, ordinal: cmd.data.ordinal }
        : cmd.op === 'settings'
          ? { generation: cmd.data.expected_generation }
          : cmd.op === 'toggle'
            ? { enabled: cmd.data.enabled }
            : null;
    await audit(c, 'automation.runtime_' + cmd.op, { target, details });
  }
  c.header('Cache-Control', 'private, no-store');
  return schema.parse(result.value);
}

export function registerRuntimeRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(
    crmRoute(
      'automations:write',
      {
        method: 'get',
        path: base + '/catalog',
        tags,
        summary: 'List the available JavaScript runtime, approved endpoints and package versions',
        responses: { 200: json(runtimeCatalogSchema, 'Installation catalog without credentials') },
      },
      session,
    ),
    async (c) => c.json(await command(c, { op: 'catalog' }, runtimeCatalogSchema), 200),
  );
  app.openapi(
    crmRoute(
      'settings:manage',
      {
        method: 'patch',
        path: base + '/settings',
        tags,
        summary: 'Configure the JavaScript runtime and activate HTTP enforcement',
        request: { body: jsonBody(runtimeSettingsPatchSchema) },
        responses: { 200: json(runtimeSettingsSchema, 'Updated settings') },
      },
      admin,
    ),
    async (c) =>
      c.json(
        await command(c, { op: 'settings', data: c.req.valid('json') }, runtimeSettingsSchema),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'settings:manage',
      {
        method: 'put',
        path: '/automationRuntime/destinations/{id}',
        tags,
        summary: 'Approve or update a precise HTTPS destination',
        request: {
          params: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }),
          body: jsonBody(destinationWriteSchema),
        },
        responses: {
          200: json(destinationInfoSchema, 'Destination with the credential header name only'),
        },
      },
      admin,
    ),
    async (c) =>
      c.json(
        await command(
          c,
          { op: 'destination', id: c.req.valid('param').id, data: c.req.valid('json') },
          destinationInfoSchema,
        ),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'settings:manage',
      {
        method: 'post',
        path: base + '/libraries',
        tags,
        summary: 'Build an exact public npm package version for this installation',
        request: { body: jsonBody(libraryRefSchema) },
        responses: { 200: json(libraryInfoSchema, 'Package build status') },
      },
      admin,
    ),
    async (c) =>
      c.json(
        await command(c, { op: 'library', data: c.req.valid('json') }, libraryInfoSchema),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'settings:manage',
      {
        method: 'patch',
        path: base + '/libraries',
        tags,
        summary: 'Revoke or enable a previously built package',
        request: { body: jsonBody(runtimeLibraryToggleSchema) },
        responses: { 200: json(libraryInfoSchema, 'Updated package state') },
      },
      admin,
    ),
    async (c) =>
      c.json(await command(c, { op: 'toggle', data: c.req.valid('json') }, libraryInfoSchema), 200),
  );
  app.openapi(
    crmRoute(
      'automations:write',
      {
        method: 'post',
        path: base + '/preview',
        tags,
        summary: 'Run the script with sample data and simulated HTTP responses',
        request: { body: jsonBody(runtimePreviewSchema) },
        responses: {
          200: json(runtimePreviewResultSchema, 'Typed JSON result and limited preview console'),
        },
      },
      session,
    ),
    async (c) => {
      const data = c.req.valid('json');
      if (data.contact_id && !getTenant(c).can('contacts:read'))
        throw new CrmHttpError(
          new CrmError('forbidden', 'Contact read permission required.').toShape(),
        );
      const fields = [
        ...new Set(
          Object.values(data.step.inputs).flatMap((source) =>
            source.type === 'contact' ? [source.field] : [],
          ),
        ),
      ];
      const contact =
        data.contact_id && fields.length
          ? await callCrm(c, 'automation.contactInputs', { id: data.contact_id, fields })
          : {};
      return c.json(
        await command(
          c,
          { op: 'preview', data, contact, author: getAuth(c).user.id },
          runtimePreviewResultSchema,
        ),
        200,
      );
    },
  );
  app.openapi(
    crmRoute(
      'settings:manage',
      {
        method: 'get',
        path: base + '/inventory',
        tags,
        summary: 'Inventory HTTP steps before activating the destination policy',
        request: { query: runtimePageQuerySchema },
        responses: {
          200: json(runtimeInventoryPageSchema, 'HTTP usage without header or query values'),
        },
      },
      session,
    ),
    async (c) =>
      c.json(
        await command(c, { op: 'inventory', ...c.req.valid('query') }, runtimeInventoryPageSchema),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'settings:manage',
      {
        method: 'get',
        path: base + '/holds',
        tags,
        summary: 'List HTTP writes awaiting reconciliation and pending restore review',
        request: { query: runtimePageQuerySchema },
        responses: { 200: json(runtimeHoldsPageSchema, 'Operations awaiting review') },
      },
      session,
    ),
    async (c) =>
      c.json(
        await command(c, { op: 'holds', ...c.req.valid('query') }, runtimeHoldsPageSchema),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'settings:manage',
      {
        method: 'post',
        path: base + '/adopt',
        tags,
        summary: 'Move one authorization header from a version to its matching destination',
        request: { body: jsonBody(runtimeAdoptSchema) },
        responses: { 200: json(destinationInfoSchema, 'Updated destination') },
      },
      admin,
    ),
    async (c) =>
      c.json(
        await command(c, { op: 'adopt', data: c.req.valid('json') }, destinationInfoSchema),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'settings:manage',
      {
        method: 'post',
        path: base + '/reconcile',
        tags,
        summary: 'Record the verified outcome of an uncertain external write',
        request: { body: jsonBody(runtimeReconcileSchema) },
        responses: { 200: json(resultSchema, 'Whether the position was resumed') },
      },
      admin,
    ),
    async (c) =>
      c.json(await command(c, { op: 'reconcile', data: c.req.valid('json') }, resultSchema), 200),
  );
  app.openapi(
    crmRoute(
      'settings:manage',
      {
        method: 'post',
        path: base + '/restore-review',
        tags,
        summary: 'Confirm review after restoring tenant data',
        request: { body: jsonBody(runtimeRestoreReviewSchema) },
        responses: { 200: json(approvedSchema, 'Approval recorded') },
      },
      admin,
    ),
    async (c) =>
      c.json(
        await command(c, { op: 'restore', tag: c.req.valid('json').tag }, approvedSchema),
        200,
      ),
  );
}
