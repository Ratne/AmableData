import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { tenantRoute } from '../../routes/tenant';

/*
 * CRM pages under /t/$tenant, each in its own lazily loaded chunk. Paths
 * matching a module of navigation.ts replace its placeholder.
 */

/** `?saved=<id>` opens a saved search, `?tag=<id>` filters by one tag. */
interface RecordListSearch {
  saved?: string;
  tag?: string;
}

function recordListSearch(search: Record<string, unknown>): RecordListSearch {
  return {
    ...(typeof search['saved'] === 'string' ? { saved: search['saved'] } : {}),
    ...(typeof search['tag'] === 'string' ? { tag: search['tag'] } : {}),
  };
}

const contactsRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'contacts',
  validateSearch: recordListSearch,
  component: lazyRouteComponent(() => import('./pages/contacts-list'), 'ContactsListPage'),
});

const salesWorkspaceRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'sales',
  component: lazyRouteComponent(() => import('./pages/sales'), 'SalesWorkspacePage'),
});

const salesContactRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'sales/contacts/$contactId',
  validateSearch: (search: Record<string, unknown>) => ({
    ...(typeof search['task_id'] === 'string' ? { task_id: search['task_id'] } : {}),
    ...(typeof search['opportunity_id'] === 'string'
      ? { opportunity_id: search['opportunity_id'] }
      : {}),
  }),
  component: lazyRouteComponent(() => import('./pages/sales'), 'SalesContactDetailPage'),
});

const salesTasksRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'sales/tasks',
  component: lazyRouteComponent(() => import('./pages/sales-tasks'), 'SalesTasksPage'),
});

const salesPoolRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'sales/pool',
  component: lazyRouteComponent(() => import('./pages/sales-pool'), 'SalesPoolPage'),
});

const salesSettingsRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'sales/settings',
  component: lazyRouteComponent(() => import('./pages/sales-settings'), 'SalesSettingsPage'),
});

const salesAnalyticsRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'sales/analytics',
  component: lazyRouteComponent(() => import('./pages/sales-analytics'), 'SalesAnalyticsPage'),
});

const contactImportRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'contacts/import',
  component: lazyRouteComponent(() => import('./pages/import-wizard'), 'ImportWizardPage'),
});

/** Tabs of the contact page, in display order; `?tab=` keeps the open one. */
export const CONTACT_TABS = [
  'activity',
  'tags',
  'notes',
  'tasks',
  'appointments',
  'deals',
  'orders',
  'signatures',
  'courses',
  'submissions',
  'emails',
  'automations',
  'journey',
  'marketing',
] as const;
export type FixedContactTab = (typeof CONTACT_TABS)[number];
/** Custom field layout tabs: `cf:<tab id>`, `cf:other` for the ungrouped fields. */
export type CustomFieldContactTab = `cf:${string}`;
export type ContactTab = FixedContactTab | CustomFieldContactTab;

export interface ContactDetailSearch {
  tab?: ContactTab;
}

export const isCustomFieldTab = (value: string): value is CustomFieldContactTab =>
  /^cf:[A-Za-z0-9_-]{1,64}$/.test(value);

function contactDetailSearch(search: Record<string, unknown>): ContactDetailSearch {
  const tab = search['tab'];
  if (typeof tab !== 'string') return {};
  const fixed = CONTACT_TABS.find((value) => value === tab);
  if (fixed !== undefined) return { tab: fixed };
  return isCustomFieldTab(tab) ? { tab } : {};
}

const contactDetailRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'contacts/$contactId',
  validateSearch: contactDetailSearch,
  component: lazyRouteComponent(() => import('./pages/contact-detail'), 'ContactDetailPage'),
});

const companiesRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'companies',
  validateSearch: recordListSearch,
  component: lazyRouteComponent(() => import('./pages/companies'), 'CompaniesListPage'),
});

const companyDetailRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'companies/$companyId',
  component: lazyRouteComponent(() => import('./pages/companies'), 'CompanyDetailPage'),
});

const dealsRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'deals',
  component: lazyRouteComponent(() => import('./pages/deals'), 'DealsPage'),
});

const dealDetailRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'deals/$dealId',
  component: lazyRouteComponent(() => import('./pages/deal-detail'), 'DealDetailPage'),
});

const tasksRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'tasks',
  component: lazyRouteComponent(() => import('./pages/tasks'), 'TasksPage'),
});

const tagsRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'tags',
  component: lazyRouteComponent(() => import('./pages/tags'), 'TagsPage'),
});

const searchesRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'searches',
  component: lazyRouteComponent(() => import('../search/searches-page'), 'SavedSearchesPage'),
});

const customFieldsSettingsRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'settings/custom-fields',
  component: lazyRouteComponent(
    () => import('./pages/custom-fields-settings'),
    'CustomFieldsSettingsPage',
  ),
});

const pipelinesSettingsRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'settings/pipelines',
  component: lazyRouteComponent(
    () => import('./pages/pipelines-settings'),
    'PipelinesSettingsPage',
  ),
});

/** Every CRM route, for `featureRoutes` in the app router. */
export const crmRoutes = [
  salesWorkspaceRoute,
  salesContactRoute,
  salesTasksRoute,
  salesPoolRoute,
  salesSettingsRoute,
  salesAnalyticsRoute,
  contactsRoute,
  contactImportRoute,
  contactDetailRoute,
  companiesRoute,
  companyDetailRoute,
  dealsRoute,
  dealDetailRoute,
  tasksRoute,
  tagsRoute,
  searchesRoute,
  customFieldsSettingsRoute,
  pipelinesSettingsRoute,
] as const;
