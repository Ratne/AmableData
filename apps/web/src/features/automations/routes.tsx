import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { tenantRoute } from '../../routes/tenant';

/* Automation builder pages under /t/$tenant, each in its own lazily loaded chunk. */

const automationsRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'automations',
  component: lazyRouteComponent(() => import('./pages/automations-list'), 'AutomationsListPage'),
});

const automationEditorRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'automations/$automationId',
  staticData: { immersive: true },
  component: lazyRouteComponent(() => import('./pages/automation-editor'), 'AutomationEditorPage'),
});

/** Every automation route, for `featureRoutes` in the app router. */
const runtimeSettingsRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'automations/runtime',
  component: lazyRouteComponent(() => import('./pages/runtime-settings'), 'RuntimeSettingsPage'),
});
export const automationRoutes = [
  automationsRoute,
  runtimeSettingsRoute,
  automationEditorRoute,
] as const;
