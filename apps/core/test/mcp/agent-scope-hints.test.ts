import { AGENT_FORBIDDEN_SCOPES, PERMISSIONS, type Permission } from '@amable/core';
import { expect, it } from 'vitest';
import {
  POLICY_CLASSES,
  hasClassScope,
  type PolicyClass,
} from '../../../web/src/features/developers/agent-class-scopes';
import { catalog, isAvailable } from '../../src/mcp/catalog';
import { operationDenial, riskOf } from '../../src/mcp/risk';

it.each(POLICY_CLASSES)(
  'matches the agent permission hints for the %s class to the catalog',
  (risk) => {
    const registry = catalog();
    const permissions = PERMISSIONS.filter((scope) => !AGENT_FORBIDDEN_SCOPES.includes(scope));
    const granted = new Set(permissions);
    const allow = Object.fromEntries(POLICY_CLASSES.map((item) => [item, 'allow'])) as Record<
      PolicyClass,
      'allow'
    >;
    const denied = { ...allow, [risk]: 'deny' } as const;
    const expected = new Set<Permission>();
    for (const op of registry.operations) {
      if (op.stepUp === true || op.transport === 'websocket' || !isAvailable(op, granted)) continue;
      const entry = riskOf(op.id, registry);
      if (!entry) continue;
      const classes = [entry.class, ...(entry.when ?? []).map((rule) => rule.class)];
      const usesClass = classes.some(
        (kind) =>
          operationDenial(op, entry, granted, allow, kind) === null &&
          operationDenial(op, entry, granted, denied, kind)?.class === risk,
      );
      if (!usesClass) continue;
      for (const scope of [op.permission, ...(op.permissionAny ?? [])]) {
        if (scope !== null && granted.has(scope)) expected.add(scope);
      }
    }

    expect(PERMISSIONS.filter((scope) => hasClassScope(risk, [scope])).sort()).toEqual(
      [...expected].sort(),
    );
  },
);
