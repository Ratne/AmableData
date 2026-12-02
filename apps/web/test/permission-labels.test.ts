import { AGENT_PRESETS, PERMISSION_GROUPS, PERMISSIONS } from '@amable/core';
import { t, type MessageKey } from '@amable/i18n';
import { describe, expect, it } from 'vitest';
const risks = ['read', 'write', 'publish', 'outbound', 'irreversible', 'money', 'admin', 'secret'];

describe('agent permission labels', () => {
  it.each(['en', 'it'])('covers the backend metadata in %s', (locale) => {
    const keys = [
      ...PERMISSIONS.flatMap((id) => [`perm.${id}.label`, `perm.${id}.desc`]),
      ...Object.keys(PERMISSION_GROUPS).map((id) => `perm.group.${id}`),
      ...Object.values(PERMISSION_GROUPS).flatMap((group) =>
        Object.values(group).map((id) => `perm.kind.${id}`),
      ),
      ...risks.flatMap((id) => [`risk.${id}.label`, `risk.${id}.desc`]),
      ...Object.keys(AGENT_PRESETS).flatMap((id) => [
        `agentPreset.${id}.label`,
        `agentPreset.${id}.desc`,
      ]),
    ];
    for (const key of new Set(keys)) {
      expect(t(locale, key as MessageKey), key).toMatch(/\S/);
    }
  });
});
