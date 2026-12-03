import type { Permission } from '@amable/core';

export const POLICY_CLASSES = ['publish', 'outbound', 'irreversible', 'money', 'admin'] as const;
export type PolicyClass = (typeof POLICY_CLASSES)[number];

// Keep the wizard hints in sync with the agent-accessible MCP catalog.
const CLASS_SCOPES: Record<PolicyClass, readonly Permission[]> = {
  publish: [
    'analytics:configure',
    'automations:publish',
    'booking:write',
    'checkouts:write',
    'esign:write',
    'forms:write',
    'pages:publish',
    'pages:write',
    'products:write',
    'shortlinks:write',
  ],
  outbound: [
    'analytics:configure',
    'automations:trigger',
    'automations:write',
    'booking:manage_bookings',
    'booking:read',
    'booking:write',
    'broadcasts:send',
    'broadcasts:write',
    'checkouts:write',
    'contacts:write',
    'conversations:write',
    'domains:manage',
    'emails:send_single',
    'esign:write',
    'forms:connections_manage',
    'forms:write',
    'orders:refund',
    'saved_searches:write',
    'settings:manage',
    'subscriptions:write',
    'suppressions:write',
    'tasks:write',
    'templates:write',
    'webhooks:manage',
  ],
  irreversible: [
    'analytics:configure',
    'analytics:read',
    'automations:write',
    'booking:write',
    'broadcasts:send',
    'broadcasts:write',
    'checkouts:write',
    'contacts:import',
    'contacts:merge',
    'contacts:write',
    'esign:write',
    'forms:write',
    'orders:write',
    'pages:write',
    'products:write',
    'reports:create',
    'saved_searches:write',
    'settings:manage',
    'shortlinks:write',
    'templates:write',
  ],
  money: ['orders:refund', 'subscriptions:write'],
  admin: [
    'analytics:configure',
    'analytics:read',
    'booking:write',
    'checkouts:write',
    'domains:manage',
    'forms:connections_manage',
    'reports:create',
    'settings:manage',
    'webhooks:manage',
  ],
};

export function hasClassScope(risk: PolicyClass, scopes: readonly Permission[]) {
  return CLASS_SCOPES[risk].some((scope) => scopes.includes(scope));
}
