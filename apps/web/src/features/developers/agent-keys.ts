import {
  AGENT_FORBIDDEN_SCOPES,
  AGENT_WARNING_SCOPES,
  PERMISSION_GROUPS,
  agentPresetPermissions,
  type AgentPreset,
  type Permission,
} from '@amable/core';
import type { ApiKey } from './api';
import { POLICY_CLASSES, type PolicyClass } from './agent-class-scopes';

export { hasClassScope, POLICY_CLASSES } from './agent-class-scopes';
export type AgentRisk = 'read' | 'write' | PolicyClass | 'secret';
export type AgentPolicy = Partial<Record<PolicyClass, 'allow' | 'deny' | 'confirm'>>;

export const EXPIRY_DAYS = [30, 90, 365] as const;
export type ExpiryDays = (typeof EXPIRY_DAYS)[number];
export const DEFAULT_EXPIRY = 90;

export function allowedAgentScopes(permissions: readonly Permission[]) {
  return permissions.filter((permission) => !AGENT_FORBIDDEN_SCOPES.includes(permission));
}

export function presetScopes(preset: AgentPreset, permissions: readonly Permission[]) {
  return agentPresetPermissions(preset, allowedAgentScopes(permissions));
}

export function agentKeyStatus(key: Pick<ApiKey, 'status' | 'expiresAt'>, now = Date.now()) {
  if (key.status !== 'active' || key.expiresAt === null) return key.status;
  const remaining = key.expiresAt - now;
  if (remaining <= 0) return 'expired';
  return remaining <= 7 * 86_400_000 ? 'expiring' : 'active';
}

export function serverAddress(origin: string, slug: string) {
  return `${origin}/api/mcp/t/${encodeURIComponent(slug)}`;
}

function shellArgument(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function agentConfig(address: string, key = '<AGENT_KEY>') {
  const headers = { Authorization: `Bearer ${key}` };
  return {
    json: JSON.stringify({ mcpServers: { amabledata: { type: 'http', url: address, headers } } }, null, 2),
    cli: [
      `curl ${shellArgument(address)}`,
      `  -H ${shellArgument(`Authorization: ${headers.Authorization}`)}`,
      "  -H 'Content-Type: application/json'",
      "  -H 'Accept: application/json, text/event-stream'",
      `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
    ].join(' \\\n'),
  };
}

export function agentErrorKey(error: unknown) {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
  switch (code) {
    case 'scope_exceeds_role':
    case 'scope_not_allowed_for_agent':
    case 'agent_key_mcp_only':
    case 'api_key_changed':
    case 'api_key_not_found':
    case 'mcp_disabled':
    case 'connection':
    case 'validation_failed':
    case 'step_up_required':
      return `dev.agents.error.${code}` as const;
    default:
      return 'dev.agents.error.generic' as const;
  }
}

export function enabledClasses(key: Pick<ApiKey, 'policy' | 'scopes'>): AgentRisk[] {
  const kinds = Object.values(PERMISSION_GROUPS).flatMap((group) => Object.entries(group));
  const result: AgentRisk[] = [];
  if (
    kinds.some(
      ([scope, kind]) =>
        (kind === 'read' || kind === 'export') && key.scopes.includes(scope as Permission),
    )
  )
    result.push('read');
  if (kinds.some(([scope, kind]) => kind === 'write' && key.scopes.includes(scope as Permission)))
    result.push('write');
  return result.concat(
    POLICY_CLASSES.filter(
      (risk) => key.policy?.[risk] === 'allow' || key.policy?.[risk] === 'confirm',
    ),
  );
}

export function changedScopes(
  previous: readonly Permission[],
  scopes: readonly Permission[],
  checked: boolean,
) {
  return checked
    ? [...new Set([...previous, ...scopes])]
    : previous.filter((scope) => !scopes.includes(scope));
}

export function scopesConfirmed(scopes: readonly Permission[], confirmed: readonly Permission[]) {
  return scopes.every(
    (scope) => !AGENT_WARNING_SCOPES.includes(scope) || confirmed.includes(scope),
  );
}

export async function testAgentConnection(address: string, key: string, signal: AbortSignal) {
  async function rpc(message: object, version?: string) {
    const headers = new Headers({
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${key}`,
    });
    if (version) headers.set('MCP-Protocol-Version', version);
    const response = await fetch(address, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
      credentials: 'omit',
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
      throw { code: body?.error === 'mcp_disabled' ? 'mcp_disabled' : 'connection' };
    }
    if (response.status === 202) return null;
    return (await response.json()) as {
      result?: { protocolVersion?: unknown; tools?: unknown; nextCursor?: unknown };
    };
  }

  const initialization = await rpc({
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'workspace-settings', version: '1' },
    },
  });
  const version = initialization?.result?.protocolVersion;
  if (typeof version !== 'string') throw { code: 'connection' };
  await rpc({ method: 'notifications/initialized' }, version);
  const seen = new Set<string>();
  let cursor: string | undefined;
  let count = 0;
  for (;;) {
    const list = await rpc(
      {
        id: 2 + seen.size,
        method: 'tools/list',
        ...(cursor !== undefined && { params: { cursor } }),
      },
      version,
    );
    if (!Array.isArray(list?.result?.tools)) throw { code: 'connection' };
    count += list.result.tools.length;
    const next = list.result.nextCursor;
    if (next === undefined) return count;
    if (typeof next !== 'string' || seen.has(next) || list.result.tools.length === 0) {
      throw { code: 'connection' };
    }
    seen.add(next);
    cursor = next;
  }
}
