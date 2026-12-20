import type { Migration } from '../types';

/** Recording policy is explicitly off until the workspace records its legal basis. */
export const t0060SalesRecordings: Migration = {
  id: 60,
  name: 'sales_recordings',
  statements: [
    `ALTER TABLE crm_sales_settings ADD COLUMN recordings_enabled INTEGER NOT NULL DEFAULT 0 CHECK (recordings_enabled IN (0, 1))`,
    `ALTER TABLE crm_sales_settings ADD COLUMN recordings_policy_reference TEXT`,
    `ALTER TABLE crm_sales_settings ADD COLUMN recordings_retention_days INTEGER NOT NULL DEFAULT 30 CHECK (recordings_retention_days BETWEEN 1 AND 365)`,
    `CREATE TABLE crm_sales_recordings (
      id TEXT PRIMARY KEY,
      call_id TEXT NOT NULL UNIQUE REFERENCES crm_sales_calls (id),
      contact_id TEXT NOT NULL REFERENCES crm_contacts (id),
      seller_id TEXT NOT NULL,
      object_key TEXT NOT NULL UNIQUE,
      content_type TEXT NOT NULL CHECK (content_type IN ('audio/mpeg', 'audio/mp4', 'audio/wav')),
      size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 26214400),
      sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
      state TEXT NOT NULL CHECK (state IN ('pending', 'ready', 'archived')),
      expires_at INTEGER NOT NULL,
      archived_at INTEGER,
      purged_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      CHECK ((state = 'pending' AND sha256 IS NULL) OR (state IN ('ready', 'archived') AND sha256 IS NOT NULL))
    )`,
    `CREATE INDEX crm_sales_recordings_contact ON crm_sales_recordings (contact_id, created_at DESC)`,
    `CREATE INDEX crm_sales_recordings_expiry ON crm_sales_recordings (expires_at, archived_at, purged_at)`,
  ],
};
