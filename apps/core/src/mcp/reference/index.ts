import type { Permission } from '@amable/core';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  canReadEmailReference,
  emailReferenceOverview,
  EMAIL_REFERENCE_TITLE,
  EMAIL_REFERENCE_URI,
} from './email';

import { canReadAutomationReference, registerAutomationResources } from './automation-resources';
import { canReadCoursesReference, registerCoursesResources } from './courses';
import { canReadFormReference, registerFormResources } from './forms';
import { canReadVideosReference, registerVideosResources } from './videos';

export function canReadReferences(permissions: ReadonlySet<Permission>): boolean {
  return (
    canReadEmailReference(permissions) ||
    canReadFormReference(permissions) ||
    canReadAutomationReference(permissions) ||
    canReadCoursesReference(permissions) ||
    canReadVideosReference(permissions)
  );
}

export function registerReferences(server: McpServer, permissions: ReadonlySet<Permission>): void {
  if (canReadEmailReference(permissions)) {
    server.registerResource(
      'email',
      EMAIL_REFERENCE_URI,
      { title: EMAIL_REFERENCE_TITLE, mimeType: 'application/json' },
      async () => ({
        contents: [
          {
            uri: EMAIL_REFERENCE_URI,
            mimeType: 'application/json',
            text: JSON.stringify(emailReferenceOverview),
          },
        ],
      }),
    );
  }
  registerFormResources(server, permissions);
  registerAutomationResources(server, permissions);
  registerCoursesResources(server, permissions);
  registerVideosResources(server, permissions);
}
