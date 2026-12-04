import { app as edgeApp, type Env as EdgeEnv } from '@amable/app-edge';
import { generateApiKey } from '@amable/auth';
import { expect, it, vi } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { handleEdgeGateway } from '../../src/public/gateway';
import { collectWaits, inspectableTenantDb } from '../forms/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { addMember, createHarness, seedTenant, seedUser } from '../helpers/harness';
import { mcpClient } from './helpers';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

it('authors, publishes and embeds a form, submits through the edge and detects a stale change', async () => {
  const h = await createHarness();
  const tenants = inspectableTenantDb();
  const waits = collectWaits();
  const edgeOrigin = 'https://form-flow.example.test';
  const gatewayFixture = 'local-form-flow-gateway-fixture';
  h.env.TENANT_DB = tenants.namespace;
  h.env.EDIT_SESSION = fakeEditSessions().namespace;
  h.env.EDGE_ORIGIN = edgeOrigin;
  h.env.EDGE_GATEWAY_SECRET = gatewayFixture;
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'forms-flow-owner@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    name: 'Form flow fixture',
    prefix,
    hash,
    scopes: [
      'forms:read',
      'forms:write',
      'forms:submissions_read',
      'pages:read',
      'pages:write',
      'pages:publish',
    ],
    createdBy: creator.id,
    now: h.clock.now,
    kind: 'agent',
    policy: '{"publish":"allow","outbound":"allow"}',
  });
  const edgeEnv = {
    EDGE_GATEWAY_SECRET: gatewayFixture,
    CORE: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        handleEdgeGateway(new Request(input, init), h.env, waits.ctx),
    } as Fetcher,
  } as EdgeEnv;
  const edge = (path: string, init?: RequestInit) =>
    edgeApp.request(new URL(path, edgeOrigin), init, edgeEnv, waits.ctx);
  const { client, connect } = mcpClient(h, key, '2026');
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const first = result.content[0];
    if (first?.type !== 'text') throw new Error(`Missing output of ${name}`);
    return { isError: result.isError, data: JSON.parse(first.text) };
  };
  try {
    await connect();
    const recipes = await call('describe_form_builder', { topic: 'recipes' });
    expect(recipes).toMatchObject({ isError: false, data: { section: 'recipes' } });
    const recipe = recipes.data.details.contact;
    const validated = await call('validate_form', recipe);
    expect(validated).toMatchObject({
      isError: false,
      data: { valid: true, warnings: [], sample: { contact: { given_name: 'Sample' } } },
    });
    const drafted = await call('create_form', {
      name: 'Contact fixture',
      definition: recipe.definition,
    });
    expect(drafted).toMatchObject({ isError: false, data: { status: 'inactive' } });
    const formId = String(drafted.data.id);
    const formPath = `/f/acme/${formId}`;
    expect((await edge(`${formPath}/config`)).status).toBe(404);
    const activated = await call('update_form', {
      formId,
      if_status: 'inactive',
      status: 'active',
      expected_updated_at: drafted.data.updated_at,
    });
    expect(activated).toMatchObject({ isError: false, data: { status: 'active' } });
    const embed = await call('get_form_embed', { formId });
    expect(embed).toMatchObject({
      isError: false,
      data: { hosted_url: `${edgeOrigin}${formPath}`, snippet: expect.stringContaining(formId) },
    });
    expect((await edge(`${formPath}/config`)).status).toBe(200);

    const page = await call('create_page', {
      title: 'Contact fixture page',
      path: '/contact-fixture',
      document: {
        editorKind: 'canvas',
        body: [
          {
            id: 'root',
            type: 'container',
            children: [{ id: 'form', type: 'form', settings: { formId } }],
          },
        ],
      },
    });
    expect(page.isError).toBe(false);
    expect(await call('publish_page', { id: page.data.id })).toMatchObject({
      isError: false,
      data: { page: { status: 'published' } },
    });
    const hosted = await edge('/p/acme/contact-fixture');
    expect(hosted.status).toBe(200);
    expect(await hosted.text()).toContain(`data-amable-form="${formId}" data-amable-tenant="acme"`);

    const submitted = await edge(formPath, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values: recipe.sample_values, meta: { page_id: page.data.id } }),
    });
    expect(submitted.status).toBe(200);
    const { submission_id } = (await submitted.json()) as { submission_id: string };
    await waits.flush();
    const submissions = await call('list_form_submissions', { formId });
    expect(submissions).toMatchObject({
      isError: false,
      data: {
        data: [
          {
            id: submission_id,
            status: 'processed',
            contact_created: true,
            values: recipe.sample_values,
          },
        ],
      },
    });
    const contactId = String(submissions.data.data[0].contact_id);
    expect(tenants.tenant(tenant.id).op('contacts.get', { id: contactId })).toMatchObject(
      validated.data.sample.contact,
    );
    expect(
      await call('update_form', {
        formId,
        name: 'Stale fixture',
        expected_updated_at: drafted.data.updated_at,
      }),
    ).toMatchObject({ isError: true, data: { status: 409 } });
    expect(await call('get_form', { formId })).toMatchObject({
      isError: false,
      data: { name: 'Contact fixture', definition: validated.data.normalized },
    });
  } finally {
    await client.close();
  }
});
