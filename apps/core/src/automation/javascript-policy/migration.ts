import type { Migration } from '@amable/db';

export const automationPolicyMigration: Migration = {
  id: 5,
  name: 'automation_runtime_policy',
  statements: [
    `ALTER TABLE eng_tokens ADD COLUMN effect_path TEXT`,
    `CREATE TABLE eng_http_legacy (
      version_id TEXT NOT NULL, step_id TEXT NOT NULL,
      PRIMARY KEY(version_id, step_id)
    ) WITHOUT ROWID`,
    `INSERT INTO eng_http_legacy
     SELECT v.id, json_extract(s.value, '$.id') FROM eng_versions v,
            json_each(v.graph, '$.nodes') n, json_each(n.value, '$.steps') s
     WHERE json_extract(s.value, '$.type') = 'http_request'`,
    `CREATE TABLE eng_js_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1), enforce_http INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0, daily_limit INTEGER NOT NULL DEFAULT 5000,
      generation INTEGER NOT NULL DEFAULT 1
    )`,
    `INSERT INTO eng_js_settings(id, enforce_http) VALUES (1, NOT EXISTS(SELECT 1 FROM eng_http_legacy))`,
    `CREATE TABLE eng_http_managed_endpoints (url TEXT PRIMARY KEY) WITHOUT ROWID`,
    `CREATE TABLE eng_http_destinations (
      id TEXT PRIMARY KEY, label TEXT NOT NULL, url TEXT NOT NULL,
      methods TEXT NOT NULL, query_keys TEXT NOT NULL, credential_header TEXT,
      sealed_credential TEXT, credential_names TEXT NOT NULL DEFAULT '[]', retry_window_s INTEGER NOT NULL DEFAULT 0,
      timeout_ms INTEGER NOT NULL DEFAULT 10000, requests_per_minute INTEGER NOT NULL DEFAULT 120,
      enabled INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1, archived_at INTEGER
    )`,
    `CREATE UNIQUE INDEX eng_http_destination_url ON eng_http_destinations(url) WHERE archived_at IS NULL`,
    `CREATE TABLE eng_js_libs (
      name TEXT NOT NULL, version TEXT NOT NULL, state TEXT NOT NULL,
      digest TEXT, bytes INTEGER, license TEXT, job_id TEXT NOT NULL,
      last_error TEXT, updated_at INTEGER NOT NULL,
      PRIMARY KEY(name, version)
    ) WITHOUT ROWID`,
    `CREATE TABLE eng_http_calls (
      execution_key TEXT NOT NULL, ordinal INTEGER NOT NULL, contact_id TEXT NOT NULL,
      enrollment_id TEXT NOT NULL, version_id TEXT NOT NULL, step_id TEXT NOT NULL,
      destination_id TEXT, is_write INTEGER NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL,
      sealed_response TEXT, write_etag TEXT, effect_identity TEXT, external_key TEXT, dispatched INTEGER NOT NULL DEFAULT 0, destination_revision INTEGER, started_at INTEGER NOT NULL, retry_before INTEGER NOT NULL,
      claim TEXT NOT NULL, PRIMARY KEY(execution_key, ordinal)
    ) WITHOUT ROWID`,
    `CREATE INDEX eng_http_calls_contact ON eng_http_calls(contact_id)`,
    `CREATE INDEX eng_http_calls_enrollment ON eng_http_calls(enrollment_id)`,
    `CREATE TABLE eng_js_usage (bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  ],
};
