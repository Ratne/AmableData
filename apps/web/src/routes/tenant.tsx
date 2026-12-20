import type { Permission } from '@amable/core';
import { AppShell, useTenantBranding, type DashboardShellNavSection } from '@amable/ui';
import {
  createRoute,
  Outlet,
  useMatches,
  useNavigate,
  useParams,
  useRouterState,
} from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useMemo } from 'react';
import { AppWindow } from 'lucide-react';
import { text as localized, useAppScreens } from '../features/apps/api';
import { OutboundHoldBanner } from '../features/developers/outbound-hold-banner';
import { EmailLiquidHelperProvider } from '../features/email/liquid/provider';
import { GlobalSearch } from '../features/search/command-palette';
import { SupportSessionBanner } from '../features/support/banner';
import { UpdateBanner } from '../features/updates/banner';
import { useWorkspaceProfile } from '../features/workspace/api';
import { useI18n } from '../i18n';
import { useMe } from '../lib/api';
import {
  ALL_MODULES,
  DEV_MODULES,
  NAV_GROUPS,
  SECONDARY_MODULES,
  sortNavigation,
  type ModuleDef,
} from '../navigation';
import { TenantSwitcher, UserMenu } from '../shell/header-actions';
import { ShellLink } from '../shell/shell-link';
import { rootRoute } from './root';

const SalesTasksPrompt = lazy(() =>
  import('../features/crm/pages/sales-tasks').then((module) => ({
    default: module.SalesTasksPrompt,
  })),
);

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    /** Full-window page (e.g. the landing canvas editor): rendered without the app sidebar and header. */
    immersive?: boolean;
  }
}

function useActiveModuleId(tenant: string): string {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  return useMemo(() => {
    const relative = pathname.slice(`/t/${tenant}/`.length);
    let best: ModuleDef | null = null;
    for (const module of [...ALL_MODULES, ...DEV_MODULES]) {
      const matches = relative === module.path || relative.startsWith(`${module.path}/`);
      if (matches && (best === null || module.path.length > best.path.length)) best = module;
    }
    return best?.id ?? '';
  }, [pathname, tenant]);
}

/** The workspace layout: Dashboard Shell with the module navigation, workspace switcher and user menu. */
function TenantLayout() {
  const { tenant } = useParams({ from: tenantRoute.id });
  const navigate = useNavigate();
  const { t, locale } = useI18n();
  const me = useMe();
  const membership = me.data?.memberships.find((candidate) => candidate.slug === tenant);
  // Until the session is known (or in UI-only dev without the API) everything is shown; the server enforces access anyway.
  const allowed = (module: ModuleDef) => {
    if (module.permission === undefined || !membership) return true;
    const needed: readonly Permission[] =
      typeof module.permission === 'string' ? [module.permission] : module.permission;
    return needed.some((permission) => membership.permissions.includes(permission));
  };
  const profile = useWorkspaceProfile(tenant);
  const branding = useTenantBranding({
    name: profile.data?.name ?? membership?.name ?? tenant,
    logoUrl: profile.data?.logo_url ?? null,
    primaryColor: profile.data?.primary_color ?? null,
  });
  const moduleItemId = useActiveModuleId(tenant);
  const appPages = useAppScreens('app.page');
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const salesperson = membership?.role === 'sales';
  const canSeeMyTasks =
    membership?.permissions.some(
      (permission) => permission === 'sales:read' || permission === 'tasks:read',
    ) ?? false;
  useEffect(() => {
    if (salesperson && !pathname.startsWith(`/t/${tenant}/sales`)) {
      void navigate({ to: '/t/$tenant/sales', params: { tenant }, replace: true });
    }
  }, [navigate, pathname, salesperson, tenant]);
  const activeApp = appPages.find(
    ({ app, ui }) => pathname === `/t/${tenant}/apps/${app.app_id}/${ui.key}`,
  );
  const activeItemId =
    activeApp === undefined ? moduleItemId : `app:${activeApp.app.app_id}:${activeApp.ui.key}`;
  const immersive = useMatches({
    select: (matches) => matches.some((m) => m.staticData.immersive === true),
  });

  const toItem = (module: ModuleDef) => ({
    id: module.id,
    label: t(module.labelKey),
    icon: module.icon,
    href: `/t/${tenant}/${module.path}`,
  });

  const toAppItem = ({ app, ui }: (typeof appPages)[number]) => ({
    id: `app:${app.app_id}:${ui.key}`,
    label: localized(ui.title, locale),
    icon: AppWindow,
    href: `/t/${tenant}/apps/${app.app_id}/${ui.key}`,
  });
  const groupIds = new Set(NAV_GROUPS.map((group) => group.id));
  const groupedApps = appPages.filter(
    ({ ui }) => ui.nav_group !== undefined && groupIds.has(ui.nav_group),
  );
  const ungroupedApps = appPages.filter((page) => !groupedApps.includes(page));
  const visibleGroups = salesperson
    ? NAV_GROUPS.filter((group) => group.id === 'sales')
    : NAV_GROUPS;

  const navigation: DashboardShellNavSection[] = sortNavigation(
    [
      ...visibleGroups
        .map((group) => ({
          id: group.id,
          title: t(group.titleKey),
          items: [
            ...group.modules.filter(allowed).map(toItem),
            ...groupedApps.filter(({ ui }) => ui.nav_group === group.id).map(toAppItem),
          ],
        }))
        .filter((section) => section.items.length > 0),
      ...(salesperson || ungroupedApps.length === 0
        ? []
        : [{ id: 'apps', title: t('nav.group.apps'), items: ungroupedApps.map(toAppItem) }]),
    ],
    locale,
  );
  if (import.meta.env.DEV && !salesperson)
    navigation.push({ id: 'dev', title: 'Dev', items: DEV_MODULES.map(toItem) });

  if (immersive) {
    return (
      <div className="flex h-dvh flex-col bg-background text-foreground">
        <SupportSessionBanner tenant={tenant} />
        <Outlet />
      </div>
    );
  }

  return (
    <AppShell
      brand={{ name: branding.name, description: t('common.appName'), logo: branding.logo }}
      navigation={navigation}
      secondaryNavigation={salesperson ? [] : SECONDARY_MODULES.map(toItem)}
      activeItemId={activeItemId}
      navigationLabel={t('nav.label')}
      linkComponent={ShellLink}
      headerActions={
        <>
          {canSeeMyTasks ? (
            <Suspense fallback={null}>
              <SalesTasksPrompt salesperson={salesperson} />
            </Suspense>
          ) : null}
          {salesperson ? null : <GlobalSearch tenant={tenant} />}
          <TenantSwitcher me={me.data} tenantSlug={tenant} />
          <UserMenu me={me.data} />
        </>
      }
    >
      <UpdateBanner />
      <OutboundHoldBanner />
      <SupportSessionBanner tenant={tenant} />
      <EmailLiquidHelperProvider>
        <Outlet />
      </EmailLiquidHelperProvider>
    </AppShell>
  );
}

export const tenantRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/t/$tenant',
  component: TenantLayout,
});
