import { describe, expect, it } from 'vitest';
import { APP_FORBIDDEN_SCOPES } from '../src/apps/scopes';
import {
  AGENT_FORBIDDEN_SCOPES,
  AGENT_PRESETS,
  AGENT_WARNING_SCOPES,
  PERMISSION_GROUPS,
  PERMISSIONS,
  ROLES,
  ROLE_PERMISSIONS,
  agentPresetPermissions,
  type AgentPreset,
  type PermissionGroup,
  type PermissionKind,
} from '../src';

describe('permission metadata', () => {
  it('classifies every permission exactly once in the 15 groups and seven kinds', () => {
    const groups: PermissionGroup[] = [
      'crm',
      'sales',
      'marketing',
      'pages',
      'shortlinks',
      'booking',
      'esign',
      'courses',
      'videos',
      'email',
      'commerce',
      'analytics',
      'reports',
      'administration',
      'owner',
    ];
    const kinds: PermissionKind[] = [
      'read',
      'export',
      'write',
      'outbound',
      'irreversible',
      'admin',
      'owner',
    ];
    expect(Object.keys(PERMISSION_GROUPS)).toEqual(groups);
    const permissions = Object.values(PERMISSION_GROUPS).flatMap((group) => Object.keys(group));
    expect(permissions.sort()).toEqual([...PERMISSIONS].sort());
    const classifiedKinds = Object.values(PERMISSION_GROUPS).flatMap((group) =>
      Object.values(group),
    );
    expect(new Set(classifiedKinds)).toEqual(new Set(kinds));
    expect(PERMISSION_GROUPS.marketing['forms:submissions_read']).toBe('read');
    expect(PERMISSION_GROUPS.esign['esign:write']).toBe('outbound');
    expect(PERMISSION_GROUPS.commerce['orders:refund']).toBe('irreversible');
  });

  it('shares the marketplace denylist and adds the agent-specific consent warnings', () => {
    expect(AGENT_FORBIDDEN_SCOPES).toEqual(APP_FORBIDDEN_SCOPES);
    expect([...AGENT_FORBIDDEN_SCOPES].sort()).toEqual([
      'api_keys:manage',
      'apps:install',
      'apps:manage',
      'tenant:billing',
      'tenant:delete',
      'tenant:transfer',
      'users:manage',
    ]);
    expect(new Set(AGENT_WARNING_SCOPES)).toEqual(
      new Set([
        'contacts:read_sensitive',
        'contacts:export',
        'forms:submissions_read',
        'orders:refund',
        'data:export_full',
        'data:bulk_delete',
        'tracking:erase',
      ]),
    );
  });
});

describe('agent presets', () => {
  it('mirrors the preset permissions and class defaults of the plan', () => {
    expect(Object.keys(AGENT_PRESETS)).toEqual([
      'read',
      'analyst',
      'drafts',
      'marketing',
      'sales',
      'full',
      'custom',
    ]);
    expect(AGENT_PRESETS.read.permissions).toEqual(ROLE_PERMISSIONS.viewer);
    expect(AGENT_PRESETS.analyst.permissions).toEqual([
      ...ROLE_PERMISSIONS.viewer,
      'reports:create',
      'reports:export',
      'saved_searches:write',
    ]);
    expect(AGENT_PRESETS.marketing.permissions).toEqual(ROLE_PERMISSIONS.marketer);
    expect(AGENT_PRESETS.sales.permissions).toEqual(ROLE_PERMISSIONS.sales);
    expect(AGENT_PRESETS.full.permissions).toEqual(
      PERMISSIONS.filter((permission) => !AGENT_FORBIDDEN_SCOPES.includes(permission)),
    );
    expect(AGENT_PRESETS.custom.permissions).toEqual([]);
    expect(Object.values(AGENT_PRESETS).map(({ classes }) => classes)).toEqual([
      [],
      [],
      [],
      ['publish', 'outbound'],
      ['outbound'],
      [],
      [],
    ]);
  });

  it('permits drafting in the specified modules without including send or publish scopes', () => {
    expect(AGENT_PRESETS.drafts.permissions).toEqual([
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
    ]);
  });

  it('offers only known agent permissions, bounded by the creator for every preset and role', () => {
    for (const [preset, { permissions }] of Object.entries(AGENT_PRESETS)) {
      expect(new Set(permissions).size).toBe(permissions.length);
      for (const permission of permissions) {
        expect(PERMISSIONS).toContain(permission);
        expect(AGENT_FORBIDDEN_SCOPES).not.toContain(permission);
      }
      for (const role of ROLES) {
        const creator = ROLE_PERMISSIONS[role];
        expect(agentPresetPermissions(preset as AgentPreset, creator)).toEqual(
          permissions.filter((permission) => creator.includes(permission)),
        );
      }
    }
    expect(agentPresetPermissions('full', [])).toEqual([]);
  });
});
