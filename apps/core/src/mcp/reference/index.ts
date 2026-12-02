import type { Permission } from '@amable/core';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  canReadEmailReference,
  emailReferenceOverview,
  EMAIL_REFERENCE_TITLE,
  EMAIL_REFERENCE_URI,
} from './email';

export function registerReferences(server: McpServer, permissions: ReadonlySet<Permission>): void {
  if (!canReadEmailReference(permissions)) return;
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
