import { app as edgeApp, type Env as EdgeEnv } from '@amable/app-edge';
import type { FormDefinitionInput } from '@amable/forms';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { overrideFormsRuntime } from '../../src/forms/runtime';
import { handleEdgeGateway } from '../../src/public/gateway';
import type { TestTenant } from '../crm/helpers';
import {
  addMember,
  createHarness,
  login,
  seedTenant,
  seedUser,
  type Harness,
} from '../helpers/harness';
import { collectWaits, inspectableTenantDb, useFormsFakes } from './helpers';

// The edge entry exports its Durable Object class, which needs the Workers runtime.
vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const SECRET = 'redirect-rules-edge-secret';
const THANKS = 'https://acme.example/thanks';
const CALL = 'https://acme.example/call';
const DEMO = 'https://acme.example/demo';

const definition: FormDefinitionInput = {
  fields: [
    { id: 'f1', kind: 'email', key: 'email', label: 'Email', required: true, map_to: 'email' },
    { id: 'f2', kind: 'checkbox', key: 'wants_call', label: 'Call me' },
    { id: 'f3', kind: 'text', key: 'company', label: 'Company' },
    {
      id: 'f4',
      kind: 'multicheck',
      key: 'interests',
      label: 'Interests',
      options: [
        { label: 'Pricing', value: 'pricing' },
        { label: 'Demo', value: 'demo' },
      ],
    },
  ],
  settings: {
    success_mode: 'redirect',
    redirect_url: THANKS,
    redirect_rules: [
      { when: [], url: 'https://acme.example/no-conditions' },
      {
        when: [
          { field_key: 'wants_call', op: 'equals', value: 'true' },
          { field_key: 'company', op: 'filled' },
        ],
        url: CALL,
      },
      { when: [{ field_key: 'interests', op: 'contains', value: 'demo' }], url: DEMO },
    ],
  },
};

let h: Harness;
let db: TestTenant;
let edgeEnv: EdgeEnv;
let formId = '';
const waits = collectWaits();

function edge(path: string, init: RequestInit = {}) {
  return edgeApp.request(`https://forms.acme.example${path}`, init, edgeEnv, waits.ctx);
}

async function jsonRedirect(id: string, values: Record<string, unknown>): Promise<string> {
  const res = await edge(`/f/acme/${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ values }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { redirect_url: string }).redirect_url;
}

beforeAll(async () => {
  h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  h.env.EDGE_GATEWAY_SECRET = SECRET;
  const acme = await seedTenant(h, 'acme');
  db = tenants.tenant(acme.id);
  useFormsFakes();
  formId = db.op('forms.create', { name: 'Contact us', definition }).id;
  edgeEnv = {
    EDGE_GATEWAY_SECRET: SECRET,
    CORE: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        handleEdgeGateway(
          new Request(input, { ...init, duplex: 'half' } as RequestInit),
          h.env,
          waits.ctx,
        ),
    } as unknown as Fetcher,
  } as EdgeEnv;
});

afterAll(() => overrideFormsRuntime(null));

describe('conditional redirects', () => {
  it('answers the widget with the URL of the first matching rule', async () => {
    expect(
      await jsonRedirect(formId, { email: 'a@example.com', wants_call: true, company: 'Acme' }),
    ).toBe(CALL);
    expect(
      await jsonRedirect(formId, { email: 'a@example.com', wants_call: true, company: '' }),
    ).toBe(THANKS);
    expect(
      await jsonRedirect(formId, { email: 'a@example.com', interests: ['pricing', 'demo'] }),
    ).toBe(DEMO);
    expect(await jsonRedirect(formId, { email: 'a@example.com', interests: ['pricing'] })).toBe(
      THANKS,
    );
    expect(await jsonRedirect(formId, { email: 'a@example.com' })).toBe(THANKS);
    // Both rules hold: order decides.
    expect(
      await jsonRedirect(formId, {
        email: 'a@example.com',
        wants_call: true,
        company: 'Acme',
        interests: ['demo'],
      }),
    ).toBe(CALL);
  });

  it('follows the rules on a plain HTML post with a 303', async () => {
    const post = (body: string) =>
      edge(`/f/acme/${formId}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          referer: 'https://www.acme.example/',
        },
        body,
        redirect: 'manual',
      });
    const call = await post('email=b%40example.com&wants_call=on&company=Acme&company_website=');
    expect(call.status).toBe(303);
    expect(call.headers.get('location')).toBe(CALL);
    const demo = await post(
      'email=b%40example.com&interests=pricing&interests=demo&company_website=',
    );
    expect(demo.status).toBe(303);
    expect(demo.headers.get('location')).toBe(DEMO);
    const plain = await post('email=b%40example.com&wants_call=on&company_website=');
    expect(plain.status).toBe(303);
    expect(plain.headers.get('location')).toBe(THANKS);
  });

  it('never sends the rules to the widget', async () => {
    const config = (await (await edge(`/f/acme/${formId}/config`)).json()) as {
      settings: Record<string, unknown>;
    };
    expect(config.settings).toMatchObject({ success_mode: 'redirect', redirect_url: THANKS });
    expect(config.settings).not.toHaveProperty('redirect_rules');
    const hosted = await (await edge(`/f/acme/${formId}`)).text();
    expect(hosted).not.toContain(CALL);
    expect(hosted).not.toContain('redirect_rules');
  });

  it('keeps forms saved before the rules working as before', async () => {
    const old = db.op('forms.create', {
      name: 'Old',
      definition: { ...definition, settings: { success_mode: 'redirect', redirect_url: THANKS } },
    }).id;
    const stored = JSON.parse(
      db.db.all<{ definition: string }>('SELECT definition FROM form_forms WHERE id = ?', old)[0]!
        .definition,
    ) as {
      settings: Record<string, unknown>;
    };
    delete stored.settings['redirect_rules'];
    db.db.run('UPDATE form_forms SET definition = ? WHERE id = ?', JSON.stringify(stored), old);
    expect(
      await jsonRedirect(old, { email: 'a@example.com', wants_call: true, company: 'Acme' }),
    ).toBe(THANKS);

    const message = db.op('forms.create', {
      name: 'Message',
      definition: { ...definition, settings: { ...definition.settings, success_mode: 'message' } },
    }).id;
    expect(
      await jsonRedirect(message, { email: 'a@example.com', wants_call: true, company: 'Acme' }),
    ).toBe('');
  });

  it('keeps saved rules when an update omits them and removes them with an empty list', async () => {
    const id = db.op('forms.create', { name: 'Keep', definition }).id;
    const rulesOf = () =>
      (db.op('forms.get', { id }).definition as { settings: { redirect_rules: unknown[] } })
        .settings.redirect_rules;
    db.op('forms.update', {
      id,
      data: {
        definition: { ...definition, settings: { success_mode: 'redirect', redirect_url: THANKS } },
      },
    });
    expect(rulesOf()).toHaveLength(3);
    db.op('forms.update', {
      id,
      data: {
        definition: { ...definition, settings: { ...definition.settings, redirect_rules: [] } },
      },
    });
    expect(rulesOf()).toEqual([]);
    expect(() =>
      db.op('forms.update', {
        id,
        data: {
          definition: {
            ...definition,
            settings: {
              ...definition.settings,
              redirect_rules: [
                { when: [{ field_key: 'email', op: 'filled' }], url: 'javascript:alert(1)' },
              ],
            },
          },
        },
      }),
    ).toThrow();
  });

  it('warns about rules that can never apply', async () => {
    const user = await seedUser(h, { email: 'redirect-rules@example.test' });
    await addMember(h, user.id, 't_acme', 'owner');
    const owner = await login(h, user.email);
    const result = await owner.post('/api/v2/t/acme/forms/validate', {
      definition: {
        ...definition,
        settings: {
          success_mode: 'message',
          redirect_rules: [{ when: [], url: '' }],
        },
      },
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      valid: true,
      warnings: expect.arrayContaining(
        [
          'settings.redirect_rules.0',
          'settings.redirect_rules.0.when',
          'settings.redirect_rules.0.url',
        ].map((path) => expect.objectContaining({ path: `definition.${path}` })),
      ),
    });
  });
});
