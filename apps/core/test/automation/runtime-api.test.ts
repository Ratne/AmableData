import { describe, expect, it } from 'vitest';
import { createSecretBox } from '@amable/auth/security';
import { app } from '../../src/app';
import { TenantJavaScript } from '../../src/automation/javascript-policy/service';
import {
  executeRuntimeCommand,
  type RuntimeCommand,
} from '../../src/automation/javascript-policy/command';
import { FakeR2 } from '../backup/helpers';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp } from '../helpers/harness';
import { createEngineHarness, TEST_ENCRYPTION_KEY } from './helpers';

describe('automation runtime REST permissions', () => {
  it('lets Marketing read available resources while only a stepped-up administrator can store credentials', async () => {
    const h = await createHarness();
    const tenant = await seedTenant(h, 'runtime');
    const users = await Promise.all(
      ['owner', 'marketing'].map((role) => seedUser(h, { email: role + '@example.com' })),
    );
    await addMember(h, users[0]!.id, tenant.id, 'owner');
    await addMember(h, users[1]!.id, tenant.id, 'marketer');
    const engine = createEngineHarness(),
      box = () => createSecretBox(TEST_ENCRYPTION_KEY);
    const runtime = new TenantJavaScript(engine.db, h.env, tenant.id, box);
    Object.assign(h.env, {
      FILES: new FakeR2().asBucket(),
      ENGINE: {
        idFromName: (id: string) => id,
        get: (id: string) => ({
          kick: async () => {},
          runtimeCommand: (bound: string, cmd: RuntimeCommand) => {
            expect(id).toBe(tenant.id);
            expect(bound).toBe(tenant.id);
            return executeRuntimeCommand(engine.db, h.env, bound, runtime, engine.engine, box, cmd);
          },
        }),
      },
    });
    const owner = await login(h, users[0]!.email),
      marketing = await login(h, users[1]!.email);
    const path = '/api/v2/t/runtime/automationRuntime';
    const dest = {
      label: 'Weather',
      url: 'https://weather.example/rome',
      methods: ['GET'],
      query_keys: [],
      retry_window_s: 0,
      timeout_ms: 1000,
      requests_per_minute: 60,
      enabled: true,
      expected_revision: 0,
      credential: { header: 'Authorization', value: 'synthetic-secret' },
    };
    expect((await marketing.get(path + '/catalog')).status).toBe(200);
    expect((await marketing.request('PUT', path + '/destinations/weather', dest)).status).toBe(403);
    expect((await marketing.get(path + '/holds')).status).toBe(403);
    expect((await owner.request('PUT', path + '/destinations/weather', dest)).status).toBe(403);
    await stepUp(h, owner);
    const saved = await owner.request('PUT', path + '/destinations/weather', dest);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ revision: 1, credential_header: 'authorization' });
    expect((await owner.request('PUT', path + '/destinations/weather', dest)).status).toBe(409);
    const available = await marketing.get(path + '/catalog');
    expect(available.body).toMatchObject({ destinations: [{ id: 'weather' }] });
    expect(JSON.stringify(available.body)).not.toContain('synthetic-secret');
    const audit = await h.env.DB.prepare(
      "SELECT details FROM audit_log WHERE action='automation.runtime_destination'",
    ).all();
    expect(audit.results).toHaveLength(1);
    expect(JSON.stringify(audit.results)).not.toContain('synthetic-secret');
  });
});
