import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  folderCodeInputSchema,
  folderIdParamSchema,
  pageFolderCodeSchema,
} from '@amable/api-types';
import { callCrm, crmRoute, json, jsonBody } from '../../crm/api/core';
import { audit, type AppEnv } from '../../middleware';

const tags = ['Landing page folders'];

export function registerFolderCodeRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('pages:read', {
      method: 'get',
      path: '/pageFolders/{id}/code',
      tags,
      summary: 'CSS and head/footer HTML of a folder, with what it inherits from its parents',
      request: { params: folderIdParamSchema },
      responses: { 200: json(pageFolderCodeSchema, 'The folder code') },
    }),
    async (c) => c.json(await callCrm(c, 'pages.folders.getCode', c.req.valid('param')), 200),
  );
  // pages:publish, not pages:write: it changes live pages at once.
  router.openapi(
    crmRoute('pages:publish', {
      method: 'patch',
      path: '/pageFolders/{id}/code',
      tags,
      summary:
        'Change the CSS and head/footer HTML of a folder. Live pages of the folder and its subfolders change at once, without publishing',
      request: { params: folderIdParamSchema, body: jsonBody(folderCodeInputSchema) },
      responses: { 200: json(pageFolderCodeSchema, 'The folder code') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const data = c.req.valid('json');
      const result = await callCrm(c, 'pages.folders.setCode', { id, data });
      await audit(c, 'pages.folder_code_updated', {
        target: id,
        details: {
          fields: Object.keys(data).join(', '),
          css_length: result.css.length,
          head_length: result.head.length,
          footer_length: result.footer.length,
        },
      });
      return c.json(result, 200);
    },
  );
}
