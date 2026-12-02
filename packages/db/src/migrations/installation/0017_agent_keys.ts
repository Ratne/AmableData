import type { Migration } from '../types';

export const m0017AgentKeys: Migration = {
  id: 17,
  name: 'agent_keys',
  statements: [
    `ALTER TABLE api_keys ADD COLUMN kind TEXT NOT NULL DEFAULT 'api'`,
    `ALTER TABLE api_keys ADD COLUMN description TEXT`,
    `ALTER TABLE api_keys ADD COLUMN expires_at INTEGER`,
    `ALTER TABLE api_keys ADD COLUMN revoked_by TEXT`,
    `ALTER TABLE api_keys ADD COLUMN agent_policy TEXT`,
    `ALTER TABLE audit_log ADD COLUMN actor_key_id TEXT`,
    `CREATE INDEX idx_audit_log_tenant_key_created ON audit_log (tenant_id, actor_key_id, created_at)`,
  ],
};
