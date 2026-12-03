import { generateApiKey } from '@amable/auth';
import type { Permission } from '@amable/core';
import { expect } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { configureSender, fakeMailDbNamespace } from '../email/helpers';
import { fakeEngineNamespace } from '../automation/helpers';
import { inspectableTenantDb } from '../forms/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { addMember, createHarness, seedTenant, seedUser } from '../helpers/harness';

type TestPolicy = Partial<Record<'admin' | 'outbound' | 'irreversible', 'allow' | 'deny' | 'confirm'>>;

export async function createEmailMcpHarness() {
  const h = await createHarness();
  const tenants = inspectableTenantDb();
  const mail = fakeMailDbNamespace(tenants.tenant);
  const sessions = fakeEditSessions();
  h.env.MAIL_DB = mail.namespace;
  h.env.TENANT_DB = tenants.namespace;
  h.env.ENGINE = fakeEngineNamespace(tenants.namespace, h.clock);
  h.env.EDIT_SESSION = sessions.namespace;

  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'creator@acme.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  mail.namespace.get(mail.namespace.idFromName(tenant.id));
  const world = mail.worlds.get(tenant.id);
  if (world === undefined) throw new Error('mail world missing');
  world.members.push({ id: creator.id, email: creator.email, name: 'Key creator' });
  await configureSender(world);

  async function connect(scopes: readonly Permission[], policy: boolean | TestPolicy = false) {
    const { key, hash, prefix } = await generateApiKey('agent');
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      name: 'Email agent fixture',
      prefix,
      hash,
      scopes,
      createdBy: creator.id,
      now: h.clock.now,
      kind: 'agent',
      policy: JSON.stringify(
        typeof policy === 'boolean' ? { outbound: policy ? 'allow' : 'deny' } : policy,
      ),
    });
    const client = h.client();
    return async (name: string, args: Record<string, unknown> = {}) => {
      const response = await client.post(
        '/api/mcp/t/acme',
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        },
        { authorization: `Bearer ${key}` },
      );
      expect(response.status).toBe(200);
      const result = response.body.result as { isError: boolean; content: [{ text: string }] };
      return {
        isError: result.isError,
        data: JSON.parse(result.content[0].text) as Record<string, unknown>,
      };
    };
  }

  return { h, tenant, creator, world, sessions, connect };
}
