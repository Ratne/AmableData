import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  errorResponseSchema,
  landingPageDetailSchema,
  pageVersionSchema,
  publishPageResponseSchema,
  publishPageSchema,
  restorePageVersionSchema,
  templateSyncSchema,
  type TemplateSync,
} from '@amable/api-types';
import { HTTPException } from 'hono/http-exception';
import { callCrm, crmRoute, json } from '../../crm/api/core';
import { invalidMany } from '../../crm/errors';
import { assertEditable, LOCKED_RESPONSE } from '../../edit-lock/routes';
import { audit, HttpError, type AppEnv } from '../../middleware';
import { refreshTemplatePages } from '../../public/public-cache';
import { pageMetadataWarnings, pagesTag, pageIdParam, restrictPreviewAssets, versionParam, withUrl, workspaceMediaBase, type Ctx } from './shared';

// Preserve the media types accepted by Hono's automatic JSON parser.
const JSON_CONTENT_TYPE = /^application\/(?:[a-z.-]+\+)?json(?:;\s*[a-z0-9-]+=[^;]+)*$/i;

function optionalJsonBody(schema: z.ZodObject) {
  // Hono's automatic JSON parser returns 400 for malformed JSON. These routes return 422.
  const document = z.toJSONSchema(schema, { target: 'openapi-3.0', io: 'input' }) as {
    type: 'object';
  };
  return {
    required: false,
    content: { 'application/json': { schema: document } },
  };
}

async function readOptionalJson<S extends z.ZodType>(c: Ctx, schema: S): Promise<z.infer<S>> {
  const text = await c.req.text();
  let value: unknown;
  try {
    value = text === '' ? {} : JSON.parse(text);
  } catch {
    throw new HttpError(422, 'invalid_json');
  }
  const result = schema.safeParse(value);
  if (!result.success) {
    throw invalidMany(
      result.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.') || 'json',
        message: issue.message,
      })),
    );
  }
  if (text !== '' && !JSON_CONTENT_TYPE.test(c.req.header('content-type') ?? ''))
    throw new HTTPException(415, { message: 'Unsupported Media Type' });
  return result.data;
}

const STALE_DRAFT_RESPONSE = json(
  errorResponseSchema.extend({ draft_revision: z.number().int() }),
  'The draft moved on (`stale_draft`)',
);

function staleDraft(c: Ctx, draftRevision: number) {
  return c.json(
    {
      error: 'stale_draft',
      message: `the draft is at revision ${draftRevision}`,
      draft_revision: draftRevision,
    },
    409,
  );
}

/**
 * "Update pages": the published pages that show the template get its new
 * version; the outcome lands on the template when the background work ends.
 */
async function updateTemplatePages(c: Ctx, id: string): Promise<TemplateSync> {
  const { data } = await callCrm(c, 'pages.templateUsage', { id });
  const pages = data.filter((p) => p.live).length;
  const at = () => new Date().toISOString();
  const running: TemplateSync = { state: pages === 0 ? 'done' : 'running', at: at(), pages };
  await callCrm(c, 'pages.setTemplateSync', { id, sync: running });
  if (pages === 0) return running;
  refreshTemplatePages(c, { id, pages }, async (outcome) => {
    const sync: TemplateSync = outcome.ok
      ? { state: 'done', at: at(), pages }
      : { state: 'failed', at: at(), pages, error: outcome.error };
    await callCrm(c, 'pages.setTemplateSync', { id, sync });
    await audit(c, 'pages.template_pages_updated', {
      target: id,
      details: { pages, ok: outcome.ok, ...(outcome.ok ? {} : { error: outcome.error }) },
    });
  });
  return running;
}

export function registerPublishingRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('pages:publish', {
      method: 'post',
      path: '/pages/{id}/publish',
      tags: pagesTag,
      summary: 'Publish the current draft as a new version',
      request: {
        params: pageIdParam,
        body: optionalJsonBody(publishPageSchema),
      },
      responses: {
        200: json(publishPageResponseSchema, 'Published page, version and reference warnings'),
        403: json(errorResponseSchema, 'Publishing external resources or native embeds requires outbound'),
        409: STALE_DRAFT_RESPONSE,
        ...LOCKED_RESPONSE,
      },
    }),
    async (c) => {
      const body = await readOptionalJson(c, publishPageSchema);
      const { id } = c.req.valid('param');
      await assertEditable(c, 'pages', id);
      const result = await callCrm(c, 'pages.publish', {
        id,
        ...body,
        ...(restrictPreviewAssets(c) ? { workspaceOnlyMediaBase: workspaceMediaBase(c) } : {}),
      });
      if ('ok' in result) return staleDraft(c, result.draft_revision);
      if (result.page.kind === 'template') {
        const sync = await updateTemplatePages(c, id);
        await audit(c, 'pages.template_published', {
          target: id,
          details: { version: result.version.version, pages: sync.pages },
        });
        return c.json(
          { page: await withUrl(c, { ...result.page, template_sync: sync }), version: result.version, warnings: result.warnings },
          200,
        );
      }
      await audit(c, 'pages.page_published', {
        target: id,
        details: { version: result.version.version },
      });
      const warnings = [...result.warnings, ...(await pageMetadataWarnings(c, result.page))];
      return c.json({ page: await withUrl(c, result.page), version: result.version, warnings }, 200);
    },
  );
  router.openapi(
    crmRoute('pages:publish', {
      method: 'post',
      path: '/pages/{id}/updatePages',
      tags: pagesTag,
      summary: 'Synced template: renew again the published pages that show its published version',
      request: { params: pageIdParam },
      responses: {
        202: json(templateSyncSchema, 'Update started; its outcome lands in template_sync of the template'),
        422: json(errorResponseSchema, 'Not a published template'),
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const page = await callCrm(c, 'pages.get', { id });
      if (page.kind !== 'template' || page.published_version_id === null) {
        throw invalidMany([{ path: 'id', message: 'Only a published template updates pages.' }]);
      }
      return c.json(await updateTemplatePages(c, id), 202);
    },
  );
  router.openapi(
    crmRoute('pages:publish', {
      method: 'post',
      path: '/pages/{id}/unpublish',
      tags: pagesTag,
      summary: 'Take the page offline (versions are kept)',
      request: { params: pageIdParam },
      responses: { 200: json(landingPageDetailSchema, 'The page'), ...LOCKED_RESPONSE },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await assertEditable(c, 'pages', id);
      const page = await callCrm(c, 'pages.unpublish', { id });
      await audit(c, 'pages.page_unpublished', { target: id });
      return c.json((await withUrl(c, page)) as never, 200);
    },
  );
  router.openapi(
    crmRoute('pages:read', {
      method: 'get',
      path: '/pages/{id}/versions',
      tags: pagesTag,
      summary: 'Published versions, newest first',
      request: { params: pageIdParam },
      responses: { 200: json(z.object({ data: z.array(pageVersionSchema) }), 'Versions') },
    }),
    async (c) => c.json(await callCrm(c, 'pages.versions', { id: c.req.valid('param').id }), 200),
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'post',
      path: '/pages/{id}/versions/{versionId}/restore',
      tags: pagesTag,
      summary: 'Replace the draft with a published version (publish again to go live)',
      request: { params: versionParam, body: optionalJsonBody(restorePageVersionSchema) },
      responses: {
        200: json(landingPageDetailSchema, 'The page'),
        409: STALE_DRAFT_RESPONSE,
        ...LOCKED_RESPONSE,
      },
    }),
    async (c) => {
      const { id, versionId } = c.req.valid('param');
      const body = await readOptionalJson(c, restorePageVersionSchema);
      await assertEditable(c, 'pages', id);
      const result = await callCrm(c, 'pages.restoreVersion', { id, versionId, ...body, restrictPreviewAssets: restrictPreviewAssets(c) });
      if ('ok' in result) return staleDraft(c, result.draft_revision);
      return c.json((await withUrl(c, result)) as never, 200);
    },
  );
}
