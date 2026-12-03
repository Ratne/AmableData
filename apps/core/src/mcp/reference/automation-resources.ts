import { GOAL_TRIGGER_TYPES, STEP_TYPES } from '@amable/api-types';
import { PERMISSIONS, type Permission } from '@amable/core';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  automationOverview,
  automationStepReference,
  automationTopicReference,
  automationTopics,
  automationTriggerReference,
} from './automations';

const automationPermissions = PERMISSIONS.filter((permission) =>
  permission.startsWith('automations:'),
);
export function canReadAutomationReference(granted: ReadonlySet<Permission>): boolean {
  return automationPermissions.some((permission) => granted.has(permission));
}


export function registerAutomationResources(
  server: McpServer,
  granted: ReadonlySet<Permission>,
): void {
  if (!canReadAutomationReference(granted)) return;
  const register = (path: string, title: string, render: () => unknown) => {
    const url = 'amable://reference/automations' + path;
    server.registerResource(
      'automations' + path,
      url,
      { title, mimeType: 'application/json' },
      (uri) => ({
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(render()) }],
      }),
    );
  };
  register('', 'Automation builder', automationOverview);
  for (const topic of automationTopics)
    register('/topics/' + topic, topic, () => automationTopicReference(topic));
  for (const trigger of GOAL_TRIGGER_TYPES)
    register('/triggers/' + trigger, trigger, () => automationTriggerReference(trigger));
  for (const step of STEP_TYPES)
    register('/steps/' + step, step, () => automationStepReference(step));
}
