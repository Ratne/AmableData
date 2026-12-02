import type { Migration } from '../types';

export const m0022McpCalls: Migration = {
  id: 22,
  name: 'mcp_calls',
  statements: [
    `CREATE TABLE mcp_calls (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      api_key_id TEXT NOT NULL,
      tool TEXT NOT NULL,
      operation TEXT,
      risk_class TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'error', 'denied', 'declined')),
      http_status INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      request_id TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      created_at INTEGER NOT NULL
    )`,
    'CREATE INDEX idx_mcp_calls_tenant_key_created ON mcp_calls (tenant_id, api_key_id, created_at, id)',
    'CREATE INDEX idx_mcp_calls_created ON mcp_calls (created_at)',
  ],
};
