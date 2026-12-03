import type { Context } from 'hono';
import { decodeTime, ulid } from 'ulid';
import { defer, clientIp, type AppEnv } from '../middleware';
import { maskCredentialText } from './result';
import type { RiskClass } from './risk';

interface CallDetails {
  operation: string | null;
  riskClass: RiskClass;
  status: number;
  outcome: 'ok' | 'error' | 'denied' | 'declined';
}

export type RecordMcpCall = (tool: string, call: CallDetails, durationMs: number) => Promise<void>;
export type McpCallDetails = Partial<CallDetails>;

interface CallRow {
  id: string;
  tool: string;
  operation: string | null;
  risk_class: RiskClass;
  outcome: CallDetails['outcome'];
  http_status: number;
  duration_ms: number;
  request_id: string;
  ip: string | null;
  user_agent: string | null;
  created_at: number;
}

export function callRecorder(
  c: Context<AppEnv>,
  tenantId: string,
  keyId: string,
  requestId: string,
): RecordMcpCall {
  const { DB } = c.env;
  const { now } = c.get('services');
  const ip = clientIp(c);
  const agent = c.req.header('user-agent');
  const userAgent = agent === undefined ? null : maskCredentialText(agent).slice(0, 200);
  return (tool, { operation, riskClass, status, outcome }, durationMs) =>
    defer(
      c,
      (async () => {
        try {
          const createdAt = now();
          await DB.prepare(
            `INSERT INTO mcp_calls (
          id, tenant_id, api_key_id, tool, operation, risk_class, outcome,
          http_status, duration_ms, request_id, ip, user_agent, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
            .bind(
              ulid(createdAt),
              tenantId,
              keyId,
              tool,
              operation,
              riskClass,
              outcome,
              status,
              durationMs,
              requestId,
              ip,
              userAgent,
              createdAt,
            )
            .run();
        } catch {
          console.error('[mcp] call log write failed');
        }
      })(),
    );
}

export async function listMcpCalls(
  db: D1Database,
  tenantId: string,
  keyId: string,
  cursor: string | null,
  limit: number,
  filters: { outcome?: CallDetails['outcome']; risk_class?: RiskClass } = {},
) {
  const conditions = [
    ...(cursor === null ? [] : ['(created_at, id) < (?, ?)']),
    ...(filters.outcome === undefined ? [] : ['outcome = ?']),
    ...(filters.risk_class === undefined ? [] : ['risk_class = ?']),
  ];
  const bind = [
    ...(cursor === null ? [] : [decodeTime(cursor), cursor]),
    ...(filters.outcome === undefined ? [] : [filters.outcome]),
    ...(filters.risk_class === undefined ? [] : [filters.risk_class]),
  ];
  const result = await db
    .prepare(
      `SELECT id, tool, operation, risk_class, outcome,
    http_status, duration_ms, request_id, ip, user_agent, created_at
    FROM mcp_calls WHERE tenant_id = ? AND api_key_id = ?${conditions.map((condition) => ` AND ${condition}`).join('')}
    ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .bind(tenantId, keyId, ...bind, limit + 1)
    .all<CallRow>();
  const calls = result.results;
  return {
    calls: calls.slice(0, limit),
    next_cursor: calls.length > limit ? calls[limit - 1]!.id : null,
  };
}
