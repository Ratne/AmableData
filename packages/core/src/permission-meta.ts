import { APP_FORBIDDEN_SCOPES, APP_SCOPES, APP_SENSITIVE_SCOPES } from './apps/scopes';
import { ROLE_PERMISSIONS, type Permission } from './permissions';

export type PermissionKind =
  'read' | 'export' | 'write' | 'outbound' | 'irreversible' | 'admin' | 'owner';

/** Picker metadata. Operation risk classes are enforced separately by the server. */
export const PERMISSION_GROUPS = {
  crm: {
    'contacts:read': 'read',
    'contacts:write': 'write',
    'contacts:import': 'write',
    'contacts:export': 'export',
    'contacts:merge': 'irreversible',
    'contacts:read_sensitive': 'export',
    'tags:write': 'write',
    'saved_searches:write': 'write',
  },
  sales: {
    'opportunities:read': 'read',
    'opportunities:write': 'write',
    'tasks:read': 'read',
    'tasks:write': 'write',
    'sales:read': 'read',
    'sales:write': 'write',
    'sales:manage': 'admin',
    'sales:report': 'read',
    'sales:recordings:download': 'export',
  },
  marketing: {
    'templates:write': 'write',
    'broadcasts:read': 'read',
    'broadcasts:write': 'write',
    'broadcasts:send': 'outbound',
    'automations:read': 'read',
    'automations:write': 'write',
    'automations:publish': 'outbound',
    'automations:trigger': 'outbound',
    'forms:read': 'read',
    'forms:write': 'write',
    'forms:submissions_read': 'read',
    'forms:connections_manage': 'admin',
  },
  pages: {
    'pages:read': 'read',
    'pages:write': 'write',
    'pages:publish': 'outbound',
  },
  shortlinks: {
    'shortlinks:read': 'read',
    'shortlinks:write': 'write',
  },
  booking: {
    'booking:read': 'read',
    'booking:write': 'write',
    'booking:manage_bookings': 'write',
  },
  esign: {
    'esign:read': 'read',
    'esign:write': 'outbound',
  },
  courses: {
    'courses:read': 'read',
    'courses:write': 'write',
    'courses:publish': 'outbound',
  },
  videos: {
    'videos:read': 'read',
    'videos:write': 'write',
    'videos:html': 'outbound',
  },
  email: {
    'emails:send_single': 'outbound',
    'conversations:read': 'read',
    'conversations:write': 'outbound',
    'suppressions:write': 'write',
  },
  commerce: {
    'orders:read': 'read',
    'orders:write': 'write',
    'orders:refund': 'irreversible',
    'products:read': 'read',
    'products:write': 'write',
    'subscriptions:read': 'read',
    'subscriptions:write': 'write',
    'checkouts:read': 'read',
    'checkouts:write': 'write',
  },
  analytics: {
    'analytics:read': 'read',
    'analytics:configure': 'admin',
    'analytics:journey_read': 'read',
    'tracking:ingest': 'outbound',
    'tracking:erase': 'irreversible',
  },
  reports: {
    'reports:read': 'read',
    'reports:sales_read': 'read',
    'reports:create': 'write',
    'reports:export': 'export',
  },
  administration: {
    'settings:manage': 'admin',
    'users:manage': 'admin',
    'domains:manage': 'admin',
    'api_keys:manage': 'admin',
    'webhooks:manage': 'admin',
    'integrations:manage': 'admin',
    'apps:install': 'admin',
    'apps:manage': 'admin',
    'audit:read': 'export',
    'data:bulk_delete': 'irreversible',
    'data:export_full': 'export',
  },
  owner: {
    'tenant:billing': 'owner',
    'tenant:transfer': 'owner',
    'tenant:delete': 'owner',
  },
} as const satisfies Record<string, Partial<Record<Permission, PermissionKind>>>;

export type PermissionGroup = keyof typeof PERMISSION_GROUPS;

export const AGENT_FORBIDDEN_SCOPES = APP_FORBIDDEN_SCOPES;

export const AGENT_WARNING_SCOPES: readonly Permission[] = [
  ...APP_SENSITIVE_SCOPES,
  'contacts:export',
  'forms:submissions_read',
  'tracking:erase',
];

/** Candidate scopes and opt-in risk classes for each preset. Warnings apply to all presets. */
export const AGENT_PRESETS = {
  read: { permissions: ROLE_PERMISSIONS.viewer, classes: [] },
  analyst: {
    permissions: [
      ...ROLE_PERMISSIONS.viewer,
      'reports:create',
      'reports:export',
      'saved_searches:write',
    ],
    classes: [],
  },
  drafts: {
    permissions: [
      ...ROLE_PERMISSIONS.viewer,
      'contacts:write',
      'contacts:import',
      'tags:write',
      'saved_searches:write',
      'templates:write',
      'broadcasts:write',
      'automations:write',
      'forms:write',
      'pages:write',
      'courses:write',
      'videos:write',
      'checkouts:write',
    ],
    classes: [],
  },
  marketing: { permissions: ROLE_PERMISSIONS.marketer, classes: ['publish', 'outbound'] },
  sales: { permissions: ROLE_PERMISSIONS.sales, classes: ['outbound'] },
  full: { permissions: APP_SCOPES, classes: [] },
  custom: { permissions: [], classes: [] },
} as const satisfies Record<
  string,
  {
    readonly permissions: readonly Permission[];
    readonly classes: readonly ('publish' | 'outbound')[];
  }
>;

export type AgentPreset = keyof typeof AGENT_PRESETS;

/** Resolve the initial selection within the creator's current permissions. */
export function agentPresetPermissions(
  preset: AgentPreset,
  creatorPermissions: readonly Permission[],
): Permission[] {
  return AGENT_PRESETS[preset].permissions.filter((permission) =>
    creatorPermissions.includes(permission),
  );
}
