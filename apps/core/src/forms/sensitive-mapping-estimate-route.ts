import { installationMigrations } from '@amable/db';
import type { Hono } from 'hono';
import { callCrm } from '../crm/api/core';
import {
  audit,
  authServices,
  csrfProtection,
  getTenant,
  jsonError,
  requireAuth,
  requireStepUp,
  requireTenant,
  type AppEnv,
} from '../middleware';

/** Session-only operations route, outside REST v2 and the MCP catalog. */
export function mountSensitiveMappingEstimate(app: Hono<AppEnv>): void {
  app.post(
    '/t/:slug/forms/sensitive-mapping-estimate',
    csrfProtection(),
    authServices(),
    async (c, next) => {
      let installed: number | null;
      try {
        installed = await c.env.DB.prepare(
          'SELECT id FROM d1_migrations ORDER BY id DESC LIMIT 1',
        ).first<number>('id');
      } catch {
        installed = null;
      }
      if (installed === null || installed < (installationMigrations.at(-1)?.id ?? 0)) {
        return jsonError(c, 503, 'estimate_requires_current_installation');
      }
      return next();
    },
    requireAuth({ readOnlySession: true }),
    requireTenant({ rememberSelection: false }),
    requireStepUp(),
    async (c) => {
      if (getTenant(c).role !== 'owner') return jsonError(c, 403, 'forbidden');
      await audit(c, 'forms.sensitive_mapping_estimate');
      const result = await callCrm(c, 'forms.estimateSensitiveMappings', {});
      c.header('Cache-Control', 'no-store');
      return c.json(result);
    },
  );
}
