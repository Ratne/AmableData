import {
  AGENT_FORBIDDEN_SCOPES,
  AGENT_PRESETS,
  ROLE_PERMISSIONS,
  ROLES,
  type AgentPreset,
} from '@amable/core';
import { describe, expect, it } from 'vitest';
import {
  agentConfig,
  agentErrorKey,
  agentKeyStatus,
  presetScopes,
  serverAddress,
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
      mcpServers: { amabledata: { url, headers: { Authorization: 'Bearer fixture' } } },
    });
    expect(config.cli).toContain(`curl '${url}'`);
    expect(config.cli).toContain("-H 'Authorization: Bearer fixture'");
    expect(config.cli).toContain('"method":"tools/list"');
    expect(agentConfig(url).json).toContain('Bearer <AGENT_KEY>');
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
