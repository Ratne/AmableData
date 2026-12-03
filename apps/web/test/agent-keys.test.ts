import {
  AGENT_FORBIDDEN_SCOPES,
  AGENT_PRESETS,
  ROLE_PERMISSIONS,
  ROLES,
  type AgentPreset,
} from '@amable/core';
import { describe, expect, it, vi } from 'vitest';
import {
  agentConfig,
  agentErrorKey,
  agentKeyStatus,
  changedScopes,
  hasClassScope,
  scopesConfirmed,
  presetScopes,
  serverAddress,
  testAgentConnection,
} from '../src/features/developers/agent-keys';

describe('agent keys', () => {
  it('caps every preset at the role and excludes forbidden scopes', () => {
    for (const role of ROLES) {
      const own = ROLE_PERMISSIONS[role];
      for (const preset of Object.keys(AGENT_PRESETS) as AgentPreset[]) {
        expect(presetScopes(preset, own)).toEqual(
          AGENT_PRESETS[preset].permissions.filter(
            (scope) => own.includes(scope) && !AGENT_FORBIDDEN_SCOPES.includes(scope),
          ),
        );
      }
    }
    expect(presetScopes('drafts', ['contacts:read', 'pages:write', 'broadcasts:send'])).toEqual([
      'contacts:read',
      'pages:write',
    ]);
  });

  it('preserves revoked and inactive states and detects impending and past expiration', () => {
    const now = 100;
    expect(agentKeyStatus({ status: 'revoked', expiresAt: 0 }, now)).toBe('revoked');
    expect(agentKeyStatus({ status: 'creator_inactive', expiresAt: null }, now)).toBe(
      'creator_inactive',
    );
    expect(agentKeyStatus({ status: 'active', expiresAt: null }, now)).toBe('active');
    expect(agentKeyStatus({ status: 'active', expiresAt: now + 1 }, now)).toBe('expiring');
    expect(agentKeyStatus({ status: 'active', expiresAt: now }, now)).toBe('expired');
  });

  it('builds a client configuration with only an authorization header carrying the credential', () => {
    const url = serverAddress('https://workspace.example', 'sample/tenant');
    expect(url).toBe('https://workspace.example/api/mcp/t/sample%2Ftenant');
    const config = agentConfig(url, 'fixture');
    expect(JSON.parse(config.json)).toEqual({
      mcpServers: { amabledata: { type: 'http', url, headers: { Authorization: 'Bearer fixture' } } },
    });
    expect(config.cli).toContain(`curl '${url}'`);
    expect(config.cli).toContain("-H 'Authorization: Bearer fixture'");
    expect(config.cli).toContain('"method":"tools/list"');
    expect(agentConfig(url).json).toContain('Bearer <AGENT_KEY>');
  });

  it('requires explicit consent for warning scopes and deduplicates bulk selections', () => {
    const scopes = changedScopes(
      ['contacts:read'],
      ['contacts:read', 'contacts:read_sensitive'],
      true,
    );
    expect(scopes).toEqual(['contacts:read', 'contacts:read_sensitive']);
    expect(scopesConfirmed(scopes, [])).toBe(false);
    expect(scopesConfirmed(scopes, ['contacts:read_sensitive'])).toBe(true);
    expect(scopesConfirmed(changedScopes(scopes, ['contacts:read_sensitive'], false), [])).toBe(
      true,
    );
    expect(hasClassScope('outbound', ['pages:write'])).toBe(false);
    expect(hasClassScope('outbound', ['esign:write'])).toBe(true);
  });

  it('recognizes the class permissions for booking reads and calendar or type changes', () => {
    expect(hasClassScope('outbound', ['booking:read'])).toBe(true);
    expect(hasClassScope('outbound', ['booking:write'])).toBe(true);
    expect(hasClassScope('publish', ['booking:write'])).toBe(true);
    expect(hasClassScope('admin', ['booking:write'])).toBe(true);
    expect(hasClassScope('irreversible', ['booking:write'])).toBe(true);
    expect(hasClassScope('publish', ['booking:read', 'booking:manage_bookings'])).toBe(false);
  });

  it('maps known codes without passing arbitrary server messages through to the UI', () => {
    expect(agentErrorKey({ code: 'scope_exceeds_role' })).toBe(
      'dev.agents.error.scope_exceeds_role',
    );
    expect(agentErrorKey({ code: 'scope_not_allowed_for_agent' })).toBe(
      'dev.agents.error.scope_not_allowed_for_agent',
    );
    expect(agentErrorKey({ code: 'agent_key_mcp_only' })).toBe(
      'dev.agents.error.agent_key_mcp_only',
    );
    expect(agentErrorKey({ code: 'unrecognized', message: 'private' })).toBe(
      'dev.agents.error.generic',
    );
  });
});

it('counts all tool pages and rejects a repeated continuation', async () => {
  const follow = vi.fn().mockImplementation((_address, options: RequestInit) => {
    const { method, params } = JSON.parse(String(options.body));
    if (method === 'initialize') {
      return Response.json({ result: { protocolVersion: '2025-03-26' } });
    }
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (params?.cursor === undefined) {
      return Response.json({ result: { tools: [{ name: 'first' }], nextCursor: 'page-two' } });
    }
    expect(params.cursor).toBe('page-two');
    return Response.json({ result: { tools: [{ name: 'second' }, { name: 'third' }] } });
  });
  vi.stubGlobal('fetch', follow);
  try {
    const signal = new AbortController().signal;
    await expect(testAgentConnection('/api/mcp/t/sample', 'fixture', signal)).resolves.toBe(3);
    follow.mockImplementation((_, options: RequestInit) => {
      const { method } = JSON.parse(String(options.body));
      if (method === 'initialize')
        return Response.json({ result: { protocolVersion: '2025-03-26' } });
      if (method === 'notifications/initialized') return new Response(null, { status: 202 });
      return Response.json({ result: { tools: [{ name: 'first' }], nextCursor: 'repeated' } });
    });
    await expect(testAgentConnection('/api/mcp/t/sample', 'fixture', signal)).rejects.toEqual({
      code: 'connection',
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
