import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  contactPortalSchema,
  idParamSchema,
  portalIdentityResetSchema,
  portalSessionsRevokedSchema,
  portalSettingsSchema,
  portalStatusSchema,
  updatePortalSettingsSchema,
} from '@amable/api-types';
import { getAuthServices } from '../../auth/services';
import { callCrm, crmRoute, json, jsonBody } from '../../crm/api/core';
import { toIso } from '../../crm/util';
import { audit, getTenant, type AppEnv } from '../../middleware';
import { portalOrigin } from './auth';

const portalTag = ['Student portal'];

/** Admin REST v2 routes of the student portal (relative to `/api/v2/t/{slug}`). */
export function registerPortalRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/portal/settings',
      tags: portalTag,
      summary: 'Get the student portal settings',
      responses: { 200: json(portalSettingsSchema, 'The settings') },
    }),
    async (c) => c.json(await callCrm(c, 'portal.settings.get', {}), 200),
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'put',
      path: '/portal/settings',
      tags: portalTag,
      summary: 'Replace the student portal settings',
      description:
        'An omitted field takes its default: no title, welcome text, translations, color or default language, workspace logo on, password sign-in on, `completion_threshold` 0.9 (0.5 to 1), Turnstile off. `translations` holds `{title?, welcome?}` per supported language, checked like the base texts: a student in that language sees them, a blank one shows the base text, a language with neither is dropped. Turnstile works once the portal hostname is added to the installation widget.',
      request: { body: jsonBody(updatePortalSettingsSchema) },
      responses: { 200: json(portalSettingsSchema, 'The new settings') },
    }),
    async (c) => {
      const settings = await callCrm(c, 'portal.settings.update', c.req.valid('json'));
      await audit(c, 'portal.settings_updated', {
        details: {
          enabled: settings.enabled,
          password_login: settings.password_login,
          turnstile: settings.turnstile,
          completion_threshold: settings.completion_threshold,
        },
      });
      return c.json(settings, 200);
    },
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/portal/status',
      tags: portalTag,
      summary: 'Where the student portal is reachable',
      description:
        'The `portal` domain of the workspace with its verification state (connected under Settings > Domains, which needs `domains:manage`), the portal address (the verified domain; in local development also the edge mirror) and whether the installation has the Turnstile keys the `turnstile` setting needs.',
      responses: { 200: json(portalStatusSchema, 'The status') },
    }),
    async (c) => {
      const { tenant } = getTenant(c);
      const [domain, url, services] = await Promise.all([
        c.env.DB.prepare(
          `SELECT hostname, status, verified_at FROM domains WHERE tenant_id = ? AND kind = 'portal'
           ORDER BY created_at LIMIT 1`,
        )
          .bind(tenant.id)
          .first<{
            hostname: string;
            status: 'pending' | 'verified' | 'failed';
            verified_at: number | null;
          }>(),
        portalOrigin(c.env, tenant),
        getAuthServices(c.env),
      ]);
      return c.json(
        {
          domain:
            domain === null
              ? null
              : {
                  hostname: domain.hostname,
                  status: domain.status,
                  verified_at: toIso(domain.verified_at),
                },
          url,
          turnstile_available: services.turnstile.enabled && services.turnstileSiteKey !== null,
        },
        200,
      );
    },
  );
  router.openapi(
    crmRoute(
      'courses:read',
      {
        method: 'get',
        path: '/contacts/{id}/portal',
        tags: portalTag,
        summary: 'Student portal identity of a contact',
        description:
          'Account (sign-in address, language, password set or not), the last 50 sessions and whether the contact may sign in. IP address, user agent and country only with `contacts:read_sensitive` (`masked` otherwise). `ambiguous_email`: the primary email is shared with another contact, so no sign-in link is sent until that is fixed. `link_blocked`: no link can reach a contact without an account (`no_primary_email`, `email_in_use`). Also needs `contacts:read`.',
        request: { params: idParamSchema },
        responses: { 200: json(contactPortalSchema, 'The portal identity') },
      },
      { anyOf: ['contacts:read'] },
    ),
    async (c) =>
      c.json(await callCrm(c, 'portal.contact.get', { contact_id: c.req.valid('param').id }), 200),
  );
  router.openapi(
    crmRoute('contacts:write', {
      method: 'post',
      path: '/contacts/{id}/portal/revoke-sessions',
      tags: portalTag,
      summary: 'Sign the contact out of the student portal everywhere',
      request: { params: idParamSchema },
      responses: { 200: json(portalSessionsRevokedSchema, 'Sessions ended') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const { email, ...result } = await callCrm(c, 'portal.contact.revokeSessions', {
        contact_id: id,
      });
      // D3: the audit shows the contact's address; the id stays in the details.
      await audit(c, 'portal.sessions_revoked', {
        target: email,
        details: { contact_id: id, revoked: result.revoked },
      });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('contacts:write', {
      method: 'post',
      path: '/contacts/{id}/portal/reset-identity',
      tags: portalTag,
      summary: 'Unlink the student portal account of the contact',
      description:
        'Ends every session, deletes pending sign-in links and the password, and unlinks the sign-in address: the next link request binds the contact again from its primary email. Use it when the address of a student changes.',
      request: { params: idParamSchema },
      responses: { 200: json(portalIdentityResetSchema, 'Identity reset') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const { email, ...result } = await callCrm(c, 'portal.contact.resetIdentity', {
        contact_id: id,
      });
      await audit(c, 'portal.identity_changed', {
        target: email,
        details: { contact_id: id, ...result },
      });
      return c.json(result, 200);
    },
  );
}
