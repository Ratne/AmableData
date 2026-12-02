import type { Migration } from '../types';

export const t0031OutboundHoldPeriods: Migration = {
  id: 31,
  name: 'outbound_hold_periods',
  statements: [
    `CREATE TABLE mcp_outbound_hold_periods (
      generation INTEGER PRIMARY KEY,
      started_at INTEGER NOT NULL,
      ended_at INTEGER
    )`,
    `CREATE INDEX idx_mcp_outbound_hold_periods_end ON mcp_outbound_hold_periods(ended_at)`,
  ],
};
