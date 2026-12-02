import type { Migration } from '../types';

/** A NULL timestamp leaves MCP enabled for existing and new workspaces. */
export const m0023McpAccess: Migration = {
  id: 23,
  name: 'mcp_access',
  statements: [`ALTER TABLE tenants ADD COLUMN mcp_disabled_at INTEGER`],
};
