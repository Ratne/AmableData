import { app as edgeApp, type Env as EdgeEnv } from '@amable/app-edge';
import { generateApiKey } from '@amable/auth';
import { agentPresetPermissions, ROLE_PERMISSIONS, type Permission } from '@amable/core';
import { expect, it, vi } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import type { AutomationEngine } from '../../src/automation/engine';
import { handleEdgeGateway } from '../../src/public/gateway';
import { edge, fakeEngineNamespace, goal, graph, seq, tagStep } from '../automation/helpers';
import { configureSender, fakeMailDbNamespace, sampleDoc } from '../email/helpers';
import { collectWaits, inspectableTenantDb } from '../forms/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { addMember, createHarness, seedTenant, seedUser } from '../helpers/harness';
import { mcpClient } from './helpers';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const scopes = [
  'forms:read',
  'forms:write',
  'forms:submissions_read',
  'pages:read',
  'pages:write',
  'pages:publish',
  'templates:write',
  'automations:read',
  'automations:write',
  'automations:publish',
  'contacts:read',
  'tags:write',
] as const satisfies readonly Permission[];

it.each([false, true])(
  'builds the whole campaign via MCP (prepare only: %s)',
  async (prepareOnly) => {
    const h = await createHarness();
    const tenants = inspectableTenantDb();
    const mail = fakeMailDbNamespace(tenants.tenant);
    const waits = collectWaits();
    const pageSlug = prepareOnly ? 'campaign-draft' : 'campaign-signup';
    const edgeOrigin = 'https://' + pageSlug + '.example.test';
    const gatewayFixture = 'local-campaign-gateway-fixture';
    h.env.TENANT_DB = tenants.namespace;
    h.env.MAIL_DB = mail.namespace;
    h.env.EDIT_SESSION = fakeEditSessions().namespace;
    h.env.EDGE_ORIGIN = edgeOrigin;
    h.env.EDGE_GATEWAY_SECRET = gatewayFixture;
    const tenant = await seedTenant(h, 'acme');
    const creator = await seedUser(h, { email: 'campaign-owner@example.test' });
    await addMember(h, creator.id, tenant.id, 'owner');
    mail.namespace.get(mail.namespace.idFromName(tenant.id));
    const world = mail.worlds.get(tenant.id);
    if (!world) throw new Error('Expected campaign mail fixture');
    await configureSender(world);
    let engine: AutomationEngine | undefined;
    h.env.ENGINE = fakeEngineNamespace(tenants.namespace, h.clock, (instance) => {
      engine = instance;
      instance.ports.email.send = (message) => {
        world.queue.push(message);
        return Promise.resolve();
      };
    });

    const { key, hash, prefix } = await generateApiKey('agent');
    const mode = prepareOnly ? 'deny' : 'allow';
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      name: 'Campaign fixture',
      prefix,
      hash,
      scopes: prepareOnly ? agentPresetPermissions('drafts', ROLE_PERMISSIONS.owner) : scopes,
      createdBy: creator.id,
      now: h.clock.now,
      kind: 'agent',
      policy: JSON.stringify({ publish: mode, outbound: mode }),
    });
    const edgeEnv = {
      EDGE_GATEWAY_SECRET: gatewayFixture,
      ANALYTICS: {
        idFromName: (name: string) => name,
        get: () => ({ indexList: async () => [] }),
      } as unknown as EdgeEnv['ANALYTICS'],
      CORE: {
        fetch: (input: RequestInfo | URL, init?: RequestInit) =>
          handleEdgeGateway(new Request(input, init), h.env, waits.ctx),
      } as Fetcher,
    } as EdgeEnv;
    const publicPage = (path: string, init?: RequestInit) =>
      edgeApp.request(new URL(path, edgeOrigin), init, edgeEnv, waits.ctx);
    const { client, connect } = mcpClient(h, key, '2026');
    const call = async (name: string, args: Record<string, unknown>, isError = false) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, name).toBe(isError);
      const first = result.content[0];
      if (first?.type !== 'text') throw new Error('Expected MCP text for ' + name);
      return JSON.parse(first.text);
    };

    try {
      await connect();
      const recipes = await call('describe_form_builder', { topic: 'recipes' });
      const form = await call('create_form', {
        name: 'Campaign signup',
        definition: recipes.details.contact.definition,
      });
      expect(form.status).toBe('inactive');
      const template = await call('create_email_template', {
        body: {
          name: 'Campaign welcome',
          subject: 'Welcome {{ contact.first_name }}',
          body: sampleDoc(),
        },
      });
      expect(template.id).toEqual(expect.any(String));
      const tag = await call('call_operation', {
        id: 'crm.post_tags',
        body: { name: 'Campaign registered' },
      });
      const flow = await call('create_automation', {
        name: 'Campaign welcome workflow',
        graph: graph(
          [
            goal('signup', [{ type: 'form_submitted', form_ids: [form.id] }]),
            seq('welcome', [
              tagStep('registered', tag.id),
              { id: 'email', type: 'send_email', template_id: template.id },
            ]),
          ],
          [edge('signup', 'welcome')],
        ),
      });
      expect(await call('validate_automation', { id: flow.id })).toMatchObject({ valid: true });
      const document = {
        editorKind: 'canvas',
        body: [
          {
            id: 'root',
            type: 'container',
            children: [{ id: 'signup', type: 'form', settings: { formId: form.id } }],
          },
        ],
      };
      const page = await call('create_page', {
        title: 'Campaign signup',
        path: '/' + pageSlug,
        document,
      });
      const activate = {
        formId: form.id,
        status: 'active',
        if_status: 'inactive',
        expected_updated_at: form.updated_at,
      };
      const publishPage = { id: page.id, base_revision: page.draft_revision };
      const publishFlow = { id: flow.id, expected_revision: flow.draft_revision };
      const formPath = '/f/acme/' + form.id;
      const pagePath = '/p/acme/' + pageSlug;

      if (prepareOnly) {
        expect(await call('update_form', activate, true)).toMatchObject({
          error: 'risk_class_disabled',
          class: 'publish',
        });
        expect(await call('publish_page', publishPage, true)).toMatchObject({
          status: 403,
          error: 'forbidden',
          missing: ['pages:publish'],
          hint: expect.stringContaining('pages:publish'),
        });
        expect(await call('publish_automation', publishFlow, true)).toMatchObject({
          status: 403,
          error: 'forbidden',
          missing: ['automations:publish'],
          hint: expect.stringContaining('automations:publish'),
        });
        expect(await call('get_automation', { id: flow.id, fields: 'metadata' })).toMatchObject({
          status: 'draft',
          published_version: null,
        });
        expect(await call('get_page', { id: page.id, draft: 'none' })).toMatchObject({
          status: 'draft',
        });
        expect((await publicPage(formPath + '/config')).status).toBe(404);
        expect((await publicPage(pagePath)).status).toBe(404);
        expect(world.queue).toHaveLength(0);
        expect(world.provider.sent).toHaveLength(0);
        return;
      }

      expect(await call('publish_page', publishPage)).toMatchObject({
        warnings: expect.arrayContaining([
          expect.objectContaining({ message: 'The linked form is missing or inactive.' }),
        ]),
      });
      expect(await call('update_form', activate)).toMatchObject({ status: 'active' });
      expect(await call('publish_automation', publishFlow)).toMatchObject({
        automation: { status: 'active' },
      });
      const published = await call('publish_page', publishPage);
      expect(published.warnings ?? []).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ message: 'The linked form is missing or inactive.' }),
        ]),
      );
      expect((await publicPage(formPath + '/config')).status).toBe(200);
      const hosted = await publicPage(pagePath);
      expect(hosted.status).toBe(200);
      expect(await hosted.text()).toContain(
        `data-amable-form="${form.id}" data-amable-tenant="acme"`,
      );

      const response = await publicPage(formPath, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          values: recipes.details.contact.sample_values,
          meta: { page_id: page.id },
        }),
      });
      expect(response.status).toBe(200);
      const receipt = await response.json<{ submission_id: string }>();
      await waits.flush();
      if (!engine) throw new Error('Expected campaign engine fixture');
      await engine.drainOutbox();
      await engine.runDue();
      const submissions = await call('list_form_submissions', { formId: form.id });
      const [submission] = submissions.data;
      expect(submission).toMatchObject({
        id: receipt.submission_id,
        status: 'processed',
        contact_created: true,
      });
      const id = String(submission.contact_id);
      const contact = await call('get_contact', { id });
      expect(contact.tag_ids).toContain(tag.id);
      expect(world.queue).toMatchObject([
        { contactId: id, content: { templateId: template.id }, source: { type: 'automation' } },
      ]);
      await world.drain();
      expect(world.provider.sent).toMatchObject([
        { to: contact.emails[0].email, subject: 'Welcome ' + contact.given_name },
      ]);
      const timeline = await call('get_contact_timeline', { id });
      expect(timeline.data).toEqual(
        expect.arrayContaining([expect.objectContaining({ type: 'form.submitted' })]),
      );
    } finally {
      await client.close();
    }
  },
);
