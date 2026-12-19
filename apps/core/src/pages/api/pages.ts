import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  createPageResponseSchema,
  createPageSchema,
  createTemplateSchema,
  deletedResponseSchema,
  duplicatePageSchema,
  errorResponseSchema,
  getPageQuerySchema,
  getPageResponseSchema,
  landingPageDetailSchema,
  landingPageSchema,
  listPagesQuerySchema,
  pageHostsSchema,
  pageOf,
  templateContentsQuerySchema,
  templateContentsSchema,
  templateUsageSchema,
  updatePageSchema,
} from '@amable/api-types';
import { callCrm, crmRoute, json, jsonBody } from '../../crm/api/core';
import { invalidMany } from '../../crm/errors';
import type { CrmOpOutput } from '../../crm/ops';
import { assertEditable, LOCKED_RESPONSE } from '../../edit-lock/routes';
import { audit, type AppEnv } from '../../middleware';
import { auditAddresses, refused } from './folder-addresses';
import { errorJson, listPageHosts, mayPublish, pagesTag, pageIdParam, pageDomains, restrictPreviewAssets, withUrl, withUrls, workspaceMediaBase, type Ctx } from './shared';

/** Logs the new address of a page that has one, and answers the page alone. */
async function auditMove(c: Ctx, { old_address: from, ...page }: CrmOpOutput<'pages.update'>) {
  if (from !== undefined) {
    await auditAddresses(c, page.id, { total: 1, live: page.status === 'published' ? 1 : 0, changes: [{ from, to: page }] });
  }
  return page;
}

export function registerPageRecordRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('pages:read', {
      method: 'get',
      path: '/pageHosts',
      tags: pagesTag,
      summary: 'List the workspace app domains for landing pages',
      responses: {
        200: json(
          pageHostsSchema,
          'Default base URL and app domains with their verification status and configured paths',
          {
            default_base_url: 'https://pages.example.test/p/demo',
            data: [{ hostname: 'www.example.test', status: 'verified', paths: ['/welcome'] }],
          },
        ),
      },
    }),
    async (c) => c.json(await listPageHosts(c), 200),
  );
  router.openapi(
    crmRoute('pages:read', {
      method: 'get',
      path: '/pages',
      tags: pagesTag,
      summary: 'List landing pages (soft-deleted ones with status=deleted)',
      request: { query: listPagesQuerySchema },
      responses: { 200: json(pageOf(landingPageSchema), 'Pages') },
    }),
    async (c) => {
      const page = await callCrm(c, 'pages.list', c.req.valid('query'));
      return c.json(
        { data: await withUrls(c, page.data), next_cursor: page.next_cursor },
        200,
      );
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'post',
      path: '/pages',
      tags: pagesTag,
      summary: 'Create a draft page (without a document: one empty container)',
      request: { body: jsonBody(createPageSchema) },
      responses: { 201: json(createPageResponseSchema, 'Page with any authoring diagnostics') },
    }),
    async (c) => {
      const page = await callCrm(c, 'pages.create', {
        ...c.req.valid('json'),
        workspaceMediaBase: workspaceMediaBase(c),
        restrictPreviewAssets: restrictPreviewAssets(c),
        domains: await pageDomains(c),
      });
      await audit(c, 'pages.page_created', { target: page.id });
      return c.json((await withUrl(c, page)) as never, 201);
    },
  );
  router.openapi(
    crmRoute('pages:read', {
      method: 'get',
      path: '/pages/{id}',
      tags: pagesTag,
      summary: 'Get a page with its revision and the full draft, outline or requested canvas node',
      request: { params: pageIdParam, query: getPageQuerySchema },
      responses: {
        200: json(getPageResponseSchema, 'Requested page view'),
        400: errorJson('Invalid outline cursor'),
        404: errorJson('Page or node not found'),
        409: json(errorResponseSchema.extend({ draft_revision: z.number().int() }), 'Outline cursor belongs to an older draft'),
        422: errorJson('Invalid outline cursor or query'),
      },
    }),
    async (c) => {
      const result = await callCrm(c, 'pages.getView', {
        id: c.req.valid('param').id,
        ...c.req.valid('query'),
      });
      if ('ok' in result) {
        return c.json({
          error: result.error,
          message: `The draft is at revision ${result.draft_revision}. Restart the outline without a cursor.`,
          draft_revision: result.draft_revision,
        }, 409);
      }
      return c.json(await withUrl(c, result), 200);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'patch',
      path: '/pages/{id}',
      tags: pagesTag,
      summary: 'Update page metadata. Path and host change a live page immediately',
      description:
        'Changing the path or the host of a published page also needs `pages:publish`: without it the request is refused with 403 and nothing is saved. Title, SEO, settings and the address of a page that is not online need `pages:write` only.',
      request: { params: pageIdParam, body: jsonBody(updatePageSchema) },
      responses: {
        200: json(landingPageDetailSchema, 'The page'),
        403: errorJson('A new address for a published page without pages:publish'),
        ...LOCKED_RESPONSE,
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await assertEditable(c, 'pages', id);
      const page = await callCrm(c, 'pages.update', {
        id, data: c.req.valid('json'), restrictPreviewAssets: restrictPreviewAssets(c), domains: await pageDomains(c), mayPublish: mayPublish(c),
      }).catch(refused);
      return c.json((await withUrl(c, await auditMove(c, page))) as never, 200);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'delete',
      path: '/pages/{id}',
      tags: pagesTag,
      summary: 'Soft-delete a page (it stops being served; restorable)',
      description: 'A published page also needs `pages:publish`, like taking it offline: without it the request is refused with 403.',
      request: { params: pageIdParam },
      responses: {
        200: json(deletedResponseSchema, 'Deleted'),
        403: errorJson('A published page without pages:publish'),
        409: errorJson('A synced template still used by pages'),
        ...LOCKED_RESPONSE,
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await assertEditable(c, 'pages', id);
      const result = await callCrm(c, 'pages.delete', { id, mayPublish: mayPublish(c) }).catch(refused);
      await audit(c, 'pages.page_deleted', { target: id });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'post',
      path: '/pages/{id}/restore',
      tags: pagesTag,
      summary: 'Restore a soft-deleted page as a draft',
      request: { params: pageIdParam },
      responses: { 200: json(landingPageDetailSchema, 'The page') },
    }),
    async (c) => {
      const page = await callCrm(c, 'pages.restore', { id: c.req.valid('param').id, domains: await pageDomains(c) });
      return c.json((await withUrl(c, await auditMove(c, page))) as never, 200);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'post',
      path: '/pages/{id}/duplicate',
      tags: pagesTag,
      summary:
        'Copy a page (draft, SEO, settings) into a new draft; path defaults to `<path>-copy`',
      request: {
        params: pageIdParam,
        body: { required: false, content: { 'application/json': { schema: duplicatePageSchema } } },
      },
      responses: { 201: json(landingPageDetailSchema, 'The copy') },
    }),
    async (c) => {
      const raw: unknown = await c.req.json().catch(() => ({}));
      const parsed = duplicatePageSchema.safeParse(raw ?? {});
      if (!parsed.success) {
        throw invalidMany(
          parsed.error.issues.map((i) => ({
            path: i.path.map(String).join('.'),
            message: i.message,
          })),
        );
      }
      const page = await callCrm(c, 'pages.duplicate', {
        id: c.req.valid('param').id,
        ...parsed.data,
        restrictPreviewAssets: restrictPreviewAssets(c),
        domains: await pageDomains(c),
      });
      return c.json((await withUrl(c, page)) as never, 201);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'post',
      path: '/pageTemplates',
      tags: pagesTag,
      summary: 'Create a synced template (a block pages show by reference). It reaches pages once published',
      request: { body: jsonBody(createTemplateSchema) },
      responses: { 201: json(createPageResponseSchema, 'The template, as a page of kind template, with any authoring diagnostics') },
    }),
    async (c) => {
      const template = await callCrm(c, 'pages.createTemplate', {
        ...c.req.valid('json'),
        workspaceMediaBase: workspaceMediaBase(c),
        restrictPreviewAssets: restrictPreviewAssets(c),
      });
      await audit(c, 'pages.template_created', { target: template.id });
      return c.json((await withUrl(c, template)) as never, 201);
    },
  );
  router.openapi(
    crmRoute('pages:read', {
      method: 'get',
      path: '/pageTemplates/contents',
      tags: pagesTag,
      summary: 'Published content of synced templates, as the pages show it',
      request: { query: templateContentsQuerySchema },
      responses: { 200: json(templateContentsSchema, 'Body of each published template') },
    }),
    async (c) => {
      const ids = c.req.valid('query').ids.split(',').map((id) => id.trim()).filter((id) => id !== '');
      return c.json({ data: await callCrm(c, 'pages.templateContents', { ids }) }, 200);
    },
  );
  router.openapi(
    crmRoute('pages:read', {
      method: 'get',
      path: '/pages/{id}/usage',
      tags: pagesTag,
      summary: 'Pages whose draft or published version uses this synced template',
      request: { params: pageIdParam },
      responses: { 200: json(templateUsageSchema, 'Pages using the template') },
    }),
    async (c) => c.json(await callCrm(c, 'pages.templateUsage', { id: c.req.valid('param').id }), 200),
  );
}
