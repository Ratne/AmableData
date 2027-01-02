import type { Permission } from '@amable/core';
import type { MessageKey } from '@amable/i18n';
import {
  Activity,
  AppWindow,
  Bot,
  AtSign,
  BarChart3,
  BookOpen,
  Building2,
  CalendarCheck,
  CalendarDays,
  Code2,
  CreditCard,
  Clapperboard,
  Coins,
  DatabaseBackup,
  Eye,
  FileText,
  Filter,
  Footprints,
  FolderUp,
  FormInput,
  GraduationCap,
  Gauge,
  Globe,
  Grid3x3,
  KeyRound,
  Layers,
  LayoutDashboard,
  LayoutTemplate,
  Lightbulb,
  LifeBuoy,
  Inbox,
  ListChecks,
  Mail,
  MailX,
  Megaphone,
  MessagesSquare,
  Package,
  PenLine,
  Percent,
  Plug,
  Receipt,
  Repeat,
  ScrollText,
  Search,
  Send,
  Settings,
  Signature,
  ShoppingCart,
  SlidersHorizontal,
  Store,
  Tag,
  Target,
  TrendingUp,
  Users,
  Wallet,
  Waypoints,
  Webhook,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';

/**
 * Every module of the product, grouped as in the sidebar. Paths are relative
 * to `/t/$tenant`; pages without a real implementation render the placeholder.
 * `permission` hides the item when the active membership lacks it (any of
 * them, for a list); the server still enforces access on every route.
 */

export interface ModuleDef {
  readonly id: string;
  readonly path: string;
  readonly labelKey: MessageKey;
  readonly icon: LucideIcon;
  readonly permission?: Permission | readonly Permission[];
}

export interface NavGroupDef {
  readonly id: string;
  readonly titleKey: MessageKey;
  readonly modules: readonly ModuleDef[];
}

export const NAV_GROUPS: readonly NavGroupDef[] = [
  {
    id: 'crm',
    titleKey: 'nav.group.crm',
    modules: [
      { id: 'dashboard', path: 'dashboard', labelKey: 'nav.dashboard', icon: LayoutDashboard },
      {
        id: 'conversations',
        path: 'conversations',
        labelKey: 'nav.conversations',
        icon: MessagesSquare,
        permission: 'conversations:read',
      },
      {
        id: 'contacts',
        path: 'contacts',
        labelKey: 'nav.contacts',
        icon: Users,
        permission: 'contacts:read',
      },
      {
        id: 'companies',
        path: 'companies',
        labelKey: 'nav.companies',
        icon: Building2,
        permission: 'contacts:read',
      },
      {
        id: 'deals',
        path: 'deals',
        labelKey: 'nav.deals',
        icon: Target,
        permission: 'opportunities:read',
      },
      {
        id: 'tasks',
        path: 'tasks',
        labelKey: 'nav.tasks',
        icon: CalendarCheck,
        permission: 'tasks:read',
      },
      { id: 'tags', path: 'tags', labelKey: 'nav.tags', icon: Tag, permission: 'contacts:read' },
      {
        id: 'searches',
        path: 'searches',
        labelKey: 'nav.searches',
        icon: Search,
        permission: 'contacts:read',
      },
    ],
  },
  {
    id: 'sales',
    titleKey: 'nav.group.sales',
    modules: [
      {
        id: 'sales',
        path: 'sales',
        labelKey: 'nav.sales',
        icon: ListChecks,
        permission: 'sales:read',
      },
      {
        id: 'sales-tasks',
        path: 'sales/tasks',
        labelKey: 'nav.salesTasks',
        icon: CalendarCheck,
        permission: 'sales:read',
      },
      {
        id: 'sales-pool',
        path: 'sales/pool',
        labelKey: 'nav.salesPool',
        icon: Inbox,
        permission: 'sales:write',
      },
      {
        id: 'sales-settings',
        path: 'sales/settings',
        labelKey: 'nav.salesSettings',
        icon: SlidersHorizontal,
        permission: 'sales:write',
      },
      {
        id: 'sales-analytics',
        path: 'sales/analytics',
        labelKey: 'nav.salesAnalytics',
        icon: BarChart3,
        permission: 'sales:report',
      },
    ],
  },
  {
    id: 'marketing',
    titleKey: 'nav.group.marketing',
    modules: [
      {
        id: 'broadcasts',
        path: 'broadcasts',
        labelKey: 'nav.broadcasts',
        icon: Send,
        permission: 'broadcasts:read',
      },
      {
        id: 'automations',
        path: 'automations',
        labelKey: 'nav.automations',
        icon: Workflow,
        permission: 'automations:read',
      },
      {
        id: 'templates',
        path: 'templates',
        labelKey: 'nav.templates',
        icon: Mail,
        permission: 'broadcasts:read',
      },
      {
        id: 'suppressions',
        path: 'suppressions',
        labelKey: 'nav.suppressions',
        icon: MailX,
        permission: 'broadcasts:read',
      },
      {
        id: 'forms',
        path: 'forms',
        labelKey: 'nav.forms',
        icon: FormInput,
        permission: 'forms:read',
      },
      {
        id: 'landing-pages',
        path: 'landing-pages',
        labelKey: 'nav.landingPages',
        icon: LayoutTemplate,
        permission: 'pages:read',
      },
      {
        id: 'files',
        path: 'files',
        labelKey: 'nav.files',
        icon: FolderUp,
        permission: 'pages:read',
      },
      {
        id: 'shortlinks',
        path: 'shortlinks',
        labelKey: 'nav.shortlinks',
        icon: Waypoints,
        permission: 'shortlinks:read',
      },
      {
        id: 'bookings',
        path: 'bookings',
        labelKey: 'nav.bookings',
        icon: CalendarDays,
        permission: 'booking:read',
      },
      {
        id: 'signatures',
        path: 'signatures',
        labelKey: 'nav.signatures',
        icon: Signature,
        permission: 'esign:read',
      },
      {
        id: 'courses',
        path: 'courses',
        labelKey: 'nav.courses',
        icon: GraduationCap,
        permission: 'courses:read',
      },
      {
        id: 'videos',
        path: 'videos',
        labelKey: 'nav.videos',
        icon: Clapperboard,
        permission: 'videos:read',
      },
    ],
  },
  {
    id: 'ecommerce',
    titleKey: 'nav.group.ecommerce',
    modules: [
      {
        id: 'orders',
        path: 'orders',
        labelKey: 'nav.orders',
        icon: ShoppingCart,
        permission: 'orders:read',
      },
      {
        id: 'products',
        path: 'products',
        labelKey: 'nav.products',
        icon: Package,
        permission: 'products:read',
      },
      {
        id: 'checkouts',
        path: 'checkouts',
        labelKey: 'nav.checkouts',
        icon: CreditCard,
        permission: 'checkouts:read',
      },
      {
        id: 'subscriptions',
        path: 'subscriptions',
        labelKey: 'nav.subscriptions',
        icon: Repeat,
        permission: 'subscriptions:read',
      },
      {
        id: 'promotions',
        path: 'promotions',
        labelKey: 'nav.promotions',
        icon: Percent,
        permission: 'products:read',
      },
      {
        id: 'payments',
        path: 'payments',
        labelKey: 'nav.payments',
        icon: Receipt,
        permission: 'orders:read',
      },
      {
        id: 'invoices',
        path: 'invoices',
        labelKey: 'nav.invoices',
        icon: FileText,
        permission: 'orders:read',
      },
    ],
  },
  {
    id: 'analytics',
    titleKey: 'nav.group.analytics',
    modules: [
      {
        id: 'analytics',
        path: 'analytics',
        labelKey: 'nav.analytics',
        icon: Gauge,
        permission: 'analytics:read',
      },
      {
        id: 'realtime',
        path: 'analytics/realtime',
        labelKey: 'nav.realtime',
        icon: Activity,
        permission: 'analytics:read',
      },
      {
        id: 'insights',
        path: 'analytics/insights',
        labelKey: 'nav.insights',
        icon: Lightbulb,
        permission: 'analytics:read',
      },
      {
        id: 'visitors',
        path: 'analytics/visitors',
        labelKey: 'nav.visitors',
        icon: Eye,
        permission: 'analytics:read',
      },
      {
        id: 'funnels',
        path: 'analytics/funnels',
        labelKey: 'nav.funnels',
        icon: Filter,
        permission: 'analytics:read',
      },
      {
        id: 'conversions',
        path: 'analytics/conversions',
        labelKey: 'analytics.conversions.title',
        icon: Target,
        permission: 'analytics:read',
      },
      {
        id: 'speed',
        path: 'analytics/speed',
        labelKey: 'analytics.tabs.speed',
        icon: Zap,
        permission: 'analytics:read',
      },
      {
        id: 'funnels-v2',
        path: 'analytics/funnels-v2',
        labelKey: 'analytics.funnelsV2.title',
        icon: Workflow,
        permission: 'analytics:read',
      },
      {
        id: 'performance',
        path: 'analytics/performance',
        labelKey: 'analytics.performance.title',
        icon: TrendingUp,
        permission: 'analytics:read',
      },
      {
        id: 'ltv',
        path: 'analytics/ltv',
        labelKey: 'analytics.ltv.title',
        icon: Coins,
        permission: 'analytics:read',
      },
      {
        id: 'cohorts',
        path: 'analytics/cohorts',
        labelKey: 'analytics.cohorts.title',
        icon: Grid3x3,
        permission: 'analytics:read',
      },
      {
        id: 'journeys',
        path: 'analytics/journeys',
        labelKey: 'analytics.journeys.title',
        icon: Footprints,
        permission: 'analytics:read',
      },
      {
        id: 'traffic-sources',
        path: 'analytics/sources',
        labelKey: 'analytics.sources.title',
        icon: Megaphone,
        permission: 'analytics:read',
      },
    ],
  },
  {
    id: 'reports',
    titleKey: 'nav.group.reports',
    modules: [
      {
        id: 'reports',
        path: 'reports',
        labelKey: 'nav.reports',
        icon: BarChart3,
        permission: ['reports:read', 'reports:sales_read'],
      },
      {
        id: 'report-dashboards',
        path: 'reports/dashboards',
        labelKey: 'nav.reportDashboards',
        icon: Layers,
        permission: ['reports:read', 'reports:sales_read'],
      },
    ],
  },
  {
    id: 'settings',
    titleKey: 'nav.group.settings',
    modules: [
      {
        id: 'settings',
        path: 'settings',
        labelKey: 'nav.settingsGeneral',
        icon: Settings,
        permission: 'settings:manage',
      },
      {
        id: 'members',
        path: 'settings/members',
        labelKey: 'nav.members',
        icon: Users,
        permission: 'users:manage',
      },
      {
        id: 'domains',
        path: 'settings/domains',
        labelKey: 'nav.domains',
        icon: Globe,
        permission: 'domains:manage',
      },
      {
        id: 'custom-fields',
        path: 'settings/custom-fields',
        labelKey: 'nav.customFields',
        icon: SlidersHorizontal,
        permission: 'settings:manage',
      },
      {
        id: 'pipelines',
        path: 'settings/pipelines',
        labelKey: 'nav.pipelines',
        icon: ListChecks,
        permission: 'settings:manage',
      },
      {
        id: 'email-settings',
        path: 'settings/email',
        labelKey: 'nav.emailSettings',
        icon: AtSign,
        permission: 'broadcasts:read',
      },
      {
        id: 'commerce-settings',
        path: 'settings/commerce',
        labelKey: 'nav.commerceSettings',
        icon: Store,
        permission: 'settings:manage',
      },
      {
        id: 'integrations',
        path: 'settings/integrations',
        labelKey: 'nav.integrations',
        icon: Plug,
        permission: 'integrations:manage',
      },
      {
        id: 'apps',
        path: 'settings/apps',
        labelKey: 'nav.apps',
        icon: AppWindow,
        permission: 'apps:install',
      },
      {
        id: 'api-keys',
        path: 'settings/api-keys',
        labelKey: 'nav.apiKeys',
        icon: KeyRound,
        permission: 'api_keys:manage',
      },
      {
        id: 'agents',
        path: 'settings/agents',
        labelKey: 'nav.agents',
        icon: Bot,
        permission: 'api_keys:manage',
      },
      {
        id: 'webhooks',
        path: 'settings/webhooks',
        labelKey: 'nav.webhooks',
        icon: Webhook,
        permission: 'webhooks:manage',
      },
      {
        id: 'api-docs',
        path: 'settings/api-docs',
        labelKey: 'nav.apiDocs',
        icon: BookOpen,
      },
      {
        id: 'audit-log',
        path: 'settings/audit-log',
        labelKey: 'nav.auditLog',
        icon: ScrollText,
        permission: 'audit:read',
      },
      {
        id: 'backups',
        path: 'settings/backups',
        labelKey: 'nav.backups',
        icon: DatabaseBackup,
        permission: 'tenant:transfer',
      },
      {
        id: 'operations',
        path: 'settings/operations',
        labelKey: 'nav.operations',
        icon: Activity,
        permission: 'settings:manage',
      },
      {
        id: 'billing',
        path: 'settings/billing',
        labelKey: 'nav.billing',
        icon: Wallet,
        permission: 'tenant:billing',
      },
    ],
  },
];

export const SECONDARY_MODULES: readonly ModuleDef[] = [
  { id: 'support', path: 'support', labelKey: 'nav.support', icon: LifeBuoy },
  { id: 'ideas', path: 'ideas', labelKey: 'nav.ideas', icon: BookOpen },
];

/** Only in `vite dev` builds. */
export const DEV_MODULES: readonly ModuleDef[] = [
  { id: 'dev-editor', path: 'dev/editor', labelKey: 'nav.devEditor', icon: PenLine },
  { id: 'dev-ui-kit', path: 'dev/ui-kit', labelKey: 'nav.devUiKit', icon: Code2 },
];

/** Always first in its section, whatever the alphabet says. */
const PINNED_FIRST_ITEM = 'dashboard';
/** Always the last section. */
const PINNED_LAST_SECTION = 'settings';

/**
 * Sidebar sections and the items of each section in alphabetical order of their
 * translated labels, as the user reads them (accents, case and numbers compared
 * like words). Dashboard stays first in its section and Settings the last section.
 */
export function sortNavigation<
  S extends { readonly id: string; readonly title?: string; readonly items: readonly I[] },
  I extends { readonly id: string; readonly label: string },
>(sections: readonly S[], locale: string): S[] {
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  const rank = (pinned: boolean) => (pinned ? 1 : 0);
  return sections
    .map((section) => ({
      ...section,
      items: [...section.items].sort(
        (a, b) =>
          rank(b.id === PINNED_FIRST_ITEM) - rank(a.id === PINNED_FIRST_ITEM) ||
          collator.compare(a.label, b.label),
      ),
    }))
    .sort(
      (a, b) =>
        rank(a.id === PINNED_LAST_SECTION) - rank(b.id === PINNED_LAST_SECTION) ||
        collator.compare(a.title ?? '', b.title ?? ''),
    );
}

export const ALL_MODULES: readonly ModuleDef[] = [
  ...NAV_GROUPS.flatMap((group) => group.modules),
  ...SECONDARY_MODULES,
];
