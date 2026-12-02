import type { Migration } from '../types';

/**
 * One row per function of a hostname: the same hostname can send email and serve
 * the site (`domains.hostname` was unique on its own). SQLite cannot drop the
 * constraint in place, so the table is rebuilt with the same columns and rows;
 * the previous release keeps working on it. Ids 17-19 were reserved by
 * work in progress when this one was released.
 */
export const m0020DomainFunctions: Migration = {
  id: 20,
  name: 'domain_functions',
  statements: [
    `CREATE TABLE domains_by_function (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      hostname TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      records TEXT NOT NULL DEFAULT '[]',
      zone_id TEXT,
      paths TEXT NOT NULL DEFAULT '[]',
      dns_applied_at INTEGER,
      verified_at INTEGER,
      checked_at INTEGER,
      last_error TEXT,
      dns_changed_at INTEGER,
      UNIQUE (hostname, kind)
    )`,
    `INSERT INTO domains_by_function
      (id, tenant_id, hostname, kind, status, created_at, records, zone_id, paths, dns_applied_at, verified_at, checked_at, last_error, dns_changed_at)
     SELECT id, tenant_id, hostname, kind, status, created_at, records, zone_id, paths, dns_applied_at, verified_at, checked_at, last_error, dns_changed_at
       FROM domains`,
    `DROP TABLE domains`,
    `ALTER TABLE domains_by_function RENAME TO domains`,
    `CREATE INDEX idx_domains_tenant ON domains(tenant_id)`,
  ],
};
