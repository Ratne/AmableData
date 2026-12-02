import type { OpenAPIHono } from '@hono/zod-openapi';
import { ROLES, type Role } from '@amable/core';
import { membersQuerySchema, membersResponseSchema } from '@amable/api-types';
import { getTenant, type AppEnv } from '../../middleware';
import { decodeCursor, paginate } from '../util';
import { crmRoute, json } from './core';

export function registerMemberRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(
    crmRoute('contacts:read', {
      method: 'get',
      path: '/members',
      tags: ['Members'],
      summary: 'List workspace members',
      description:
        'Resolve a member ID for an assignment. Email is only included with users:manage.',
      request: { query: membersQuerySchema },
      responses: { 200: json(membersResponseSchema, 'Workspace members') },
    }),
    async (c) => {
      const { limit, cursor } = c.req.valid('query');
      const tenant = getTenant(c);
      const canManageUsers = tenant.can('users:manage');
      const after = cursor === undefined ? '' : decodeCursor(cursor).id;
      const { results } = await c.env.DB.prepare(
        `SELECT u.id, u.name, m.role${canManageUsers ? ', u.email' : ''}
         FROM memberships m JOIN users u ON u.id = m.user_id
         WHERE m.tenant_id = ? AND m.user_id > ?
           AND m.role IN (${ROLES.map(() => '?').join(', ')})
         ORDER BY m.user_id LIMIT ?`,
      )
        .bind(tenant.tenant.id, after, ...ROLES, limit + 1)
        .all<{ id: string; name: string | null; role: Role; email?: string }>();
      const page = paginate(results, limit, ({ id }) => ({ id, v: null }));
      return c.json({ data: page.rows, next_cursor: page.nextCursor }, 200);
    },
  );
}
