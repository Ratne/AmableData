import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  errorResponseSchema,
  pagePreviewSchema,
  savePageDraftResponseSchema,
  savePageDraftSchema,
  updatePageDraftResponseSchema,
  updatePageDraftSchema,
  validatePageResponseSchema,
  validatePageSchema,
} from '@amable/api-types';
import { callCrm, crmRoute, json, jsonBody } from '../../crm/api/core';
import { assertEditable, LOCKED_RESPONSE } from '../../edit-lock/routes';
import { getTenant, type AppEnv } from '../../middleware';
import { edgeOrigin } from '../../env';
import { errorJson, pageMetadataWarnings, pagesTag, pageIdParam, renderDraft, restrictPreviewAssets, withTemplates, workspaceMediaBase, type Ctx } from './shared';

const staleDraftSchema = errorResponseSchema.extend({ draft_revision: z.number().int() });

function staleDraft(c: Ctx, revision: number) {
  return c.json({
    error: 'stale_draft',
    message: `The draft is at revision ${revision}.`,
    draft_revision: revision,
  }, 409);
}

export function registerDraftRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('pages:read', {
      method: 'post',
      path: '/pages/validate',
      tags: pagesTag,
      summary: 'Check a supplied page document or a saved draft without saving it',
      request: {
        body: jsonBody(validatePageSchema, {
          document: {
            editorKind: 'canvas',
            tokens: { fontHeading: '', fontBody: '' },
            body: [{ id: 'hero', type: 'heading', settings: { title: 'Welcome', htmlTag: 'h1' } }],
          },
        }),
      },
      responses: {
        200: json(validatePageResponseSchema, 'Validation errors, authoring warnings and document statistics', {
          valid: true,
          errors: [],
          warnings: [],
          stats: { nodes: 1, depth: 1, bytes: 412, fonts: [], embeds: [], has_raw_html: false },
        }),
        404: errorJson('Page not found'),
        422: errorJson('Supply exactly one of document and page_id'),
      },
    }),
    async (c) => {
      const { page, ...result } = await callCrm(c, 'pages.validate', {
        ...c.req.valid('json'),
        workspaceMediaBase: workspaceMediaBase(c),
      });
      const metadata = page === null ? [] : await pageMetadataWarnings(c, page);
      return c.json({ ...result, warnings: [...result.warnings, ...metadata] }, 200);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'put',
      path: '/pages/{id}/draft',
      tags: pagesTag,
      summary: 'Save the draft at base_revision when the edit lock permits the write',
      request: { params: pageIdParam, body: jsonBody(savePageDraftSchema) },
      responses: {
        200: json(savePageDraftResponseSchema, 'New draft revision'),
        409: json(staleDraftSchema, 'The draft moved on (`stale_draft`)'),
        ...LOCKED_RESPONSE,
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      await assertEditable(c, 'pages', id);
      const result = await callCrm(c, 'pages.saveDraft', {
        id,
        document: body.document,
        base_revision: body.base_revision,
        workspaceMediaBase: workspaceMediaBase(c),
        restrictPreviewAssets: restrictPreviewAssets(c),
      });
      if (!result.ok) return staleDraft(c, result.draft_revision);
      const { ok: _, ...saved } = result;
      return c.json(saved, 200);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'post',
      path: '/pages/{id}/draft/ops',
      tags: pagesTag,
      summary: 'Apply node operations to a canvas draft as one revision',
      request: {
        params: pageIdParam,
        body: jsonBody(updatePageDraftSchema, {
          base_revision: 3,
          ops: [{ kind: 'update_node', node_id: 'hero', settings: { title: 'Welcome back' } }],
        }),
      },
      responses: {
        200: json(updatePageDraftResponseSchema, 'New draft revision and authoring warnings', {
          draft_revision: 4,
          warnings: [],
        }),
        409: json(staleDraftSchema, 'The draft moved on (`stale_draft`)'),
        422: errorJson('Invalid operation. See the ops index in the error path.'),
        ...LOCKED_RESPONSE,
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await assertEditable(c, 'pages', id);
      const result = await callCrm(c, 'pages.applyDraftOps', {
        id,
        ...c.req.valid('json'),
        workspaceMediaBase: workspaceMediaBase(c),
        restrictPreviewAssets: restrictPreviewAssets(c),
      });
      if (!result.ok) return staleDraft(c, result.draft_revision);
      const { ok: _, ...receipt } = result;
      return c.json(receipt, 200);
    },
  );
  router.openapi(
    crmRoute('pages:read', {
      method: 'get',
      path: '/pages/{id}/preview',
      tags: pagesTag,
      summary: 'Draft rendered as the public page (show it in a sandboxed iframe)',
      request: { params: pageIdParam },
      responses: { 200: json(pagePreviewSchema, 'Rendered HTML') },
    }),
    async (c) => {
      const page = await callCrm(c, 'pages.get', { id: c.req.valid('param').id });
      const slug = getTenant(c).tenant.slug;
      const folderCode = await callCrm(c, 'pages.folders.effectiveCode', { id: page.folder_id });
      const draft = await withTemplates(c, page.draft);
      return c.json(
        { html: renderDraft({ ...page, draft }, slug, edgeOrigin(c.env), folderCode, restrictPreviewAssets(c)) },
        200,
      );
    },
  );
}
