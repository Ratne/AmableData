import { generateApiKey } from '@amable/auth';
import { describe, expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import type { CrmActor } from '../../src/crm/context';
import { runCrmOp } from '../../src/crm/ops';
import { inspectableTenantDb } from '../forms/helpers';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp } from '../helpers/harness';
import { createTestTenant, USER_ACTOR } from './helpers';

const restrictedActor: CrmActor = { ...USER_ACTOR, type: 'api_key', suppressOutbound: true };

describe('scheduled outbound workspace hold', () => {
  it('counts only elapsed time outside holds, even if email is first delivered after its deadline', () => {
    let now = Date.parse('2026-12-01T00:00:00Z');
    const tenant = createTestTenant();
    const op = (name: string, input: unknown, actor = USER_ACTOR) => {
      const result = runCrmOp({ db: tenant.db, searchMode: tenant.mode, now: () => now }, actor, name, input);
      expect(result.ok).toBe(true);
      if (result.ok) return result.value;
      throw new Error(result.error.message);
    };
    const hour = 60 * 60_000;
    const created = now;
    const iso = (value: number) => new Date(value).toISOString();
    const expired = (requestedAt = created) =>
      op('workspace.outboundHold.emailExpired', {
        requestedAt: iso(requestedAt),
        notAfter: iso(requestedAt + 24 * hour),
      });
    const hold = () => op('contacts.create', { given_name: 'Fixture' }, restrictedActor);
    const approve = () => op('workspace.outboundHold.approve', {
      generation: tenant.op('workspace.outboundHold.status', {}).generation,
    });

    now += 4 * hour;
    hold();
    now += 4 * hour;
    hold();
    now += 72 * hour;
    expect(expired()).toBe(false);
    expect(expired(created - 22 * hour)).toBe(true);
    const createdDuringHold = created + 12 * hour;
    expect(expired(createdDuringHold)).toBe(false);
    approve();
    now += 10 * hour;
    hold();
    now += 36 * hour;
    expect(expired()).toBe(false);
    approve();
    now += 10 * hour + 1;
    expect(expired()).toBe(true);
    expect(expired(createdDuringHold)).toBe(false);
  });

  it('only advances for successful CRM writes by a restricted actor', () => {
    const tenant = createTestTenant();
    const status = () => tenant.op('workspace.outboundHold.status', {});
    expect(status()).toEqual({ generation: 0, held: false });

    const approved = tenant.op('contacts.create', { given_name: 'Ordinary fixture' });
    expect(tenant.op('contacts.get', { id: approved.id }, restrictedActor)).toEqual(approved);
    expect(() =>
      tenant.op(
        'contacts.update',
        { id: 'missing', data: { given_name: 'Changed' } },
        restrictedActor,
      ),
    ).toThrow('not_found');
    expect(
      tenant.op(
        'idempotency.begin',
        { key: 'local-fixture', requestHash: 'fixture' },
        restrictedActor,
      ),
    ).toMatchObject({ state: 'new' });
    expect(status()).toEqual({ generation: 0, held: false });

    tenant.db.run(`CREATE TRIGGER reject_fixture_event BEFORE INSERT ON crm_outbox
      BEGIN SELECT RAISE(ABORT, 'fixture write rejected'); END`);
    expect(() =>
      tenant.op('contacts.create', { given_name: 'Rolled-back fixture' }, restrictedActor),
    ).toThrow('fixture write rejected');
    expect(tenant.op('contacts.list', { limit: 50 }).data).toEqual([approved]);
    expect(status()).toEqual({ generation: 0, held: false });
    tenant.db.run('DROP TRIGGER reject_fixture_event');

    const contact = tenant.op(
      'contacts.create',
      { given_name: 'Restricted fixture' },
      restrictedActor,
    );
    expect(tenant.op('contacts.get', { id: contact.id }).given_name).toBe('Restricted fixture');
    expect(status()).toEqual({ generation: 1, held: true });
    expect(tenant.op('workspace.outboundHold.approve', { generation: 1 })).toEqual({
      generation: 1,
      held: false,
    });
    tenant.op('contacts.create', { given_name: 'New fixture' }, restrictedActor);
    expect(() => tenant.op('workspace.outboundHold.approve', { generation: 1 })).toThrow(
      'conflict',
    );
    expect(status()).toEqual({ generation: 2, held: true });
  });

  it('keeps scheduled sends running while a restricted actor uploads files and works on page drafts', () => {
    const tenant = createTestTenant();
    const held = () => tenant.op('workspace.outboundHold.status', {}).held;
    const restricted: typeof tenant.op = (name, input) => tenant.op(name, input, restrictedActor);

    const media = restricted('pages.createMedia', {
      id: 'fixture-media', r2_key: 'fixture/key', file: 'fixture.png', filename: 'fixture.png',
      content_type: 'image/png', size: 10, sha256: null,
    });
    const page = restricted('pages.create', { title: 'Fixture', path: '/fixture' });
    const { draft } = tenant.op('pages.get', { id: page.id });
    expect(restricted('pages.saveDraft', { id: page.id, document: draft, base_revision: page.draft_revision }))
      .toMatchObject({ ok: true });
    restricted('pages.update', { id: page.id, data: { title: 'Renamed', path: '/renamed' } });
    restricted('pages.duplicate', { id: page.id });
    expect(tenant.op('pages.get', { id: page.id }).title).toBe('Renamed');
    expect(tenant.op('workspace.outboundHold.status', {})).toEqual({ generation: 0, held: false });

    // A hold that is already there stays, with the generation its owner is about to approve.
    restricted('contacts.create', { given_name: 'Fixture' });
    restricted('pages.update', { id: page.id, data: { title: 'Again' } });
    expect(tenant.op('workspace.outboundHold.approve', { generation: 1 }).held).toBe(false);

    // What visitors or scheduled emails can see still needs the owner.
    tenant.op('pages.publish', { id: page.id });
    restricted('pages.update', { id: page.id, data: { title: 'Draft title of a live page' } });
    expect(held()).toBe(false);
    restricted('pages.update', { id: page.id, data: { path: '/moved' } });
    expect(held()).toBe(true);
    tenant.op('workspace.outboundHold.approve', { generation: 2 });
    restricted('pages.deleteMedia', { id: media.id });
    expect(held()).toBe(true);
  });

  it('checks the scheduling generation before the CRM operation and retains the idempotent result', () => {
    const tenant = createTestTenant();
    const scheduled = {
      key: 'eng:fixture:once',
      op: 'contacts.create',
      input: { given_name: 'Scheduled fixture' },
      outboundHoldGeneration: 0,
    };
    const first = tenant.op('automation.once', scheduled);
    expect(first.replayed).toBe(false);
    tenant.op('contacts.create', { given_name: 'Restricted fixture' }, restrictedActor);

    expect(() => tenant.op('automation.once', { ...scheduled, key: 'eng:fixture:later' })).toThrow(
      'conflict',
    );
    expect(tenant.op('contacts.list', { limit: 50 }).data).toHaveLength(2);
    tenant.op('workspace.outboundHold.approve', { generation: 1 });
    expect(() => tenant.op('automation.once', scheduled)).toThrow('conflict');
    expect(tenant.op('automation.once', { ...scheduled, outboundHoldGeneration: 1 })).toEqual({
      replayed: true,
      value: first.value,
    });
    expect(tenant.op('contacts.list', { limit: 50 }).data).toHaveLength(2);
  });

  it('allows only a stepped-up owner to approve the exact generation and audits authenticated requests', async () => {
    const h = await createHarness();
    const tenants = inspectableTenantDb();
    h.env.TENANT_DB = tenants.namespace;
    const tenant = await seedTenant(h, 'acme');
    const owner = await seedUser(h, { email: 'scheduled-owner@example.test' });
    const admin = await seedUser(h, { email: 'scheduled-admin@example.test' });
    await addMember(h, owner.id, tenant.id, 'owner');
    await addMember(h, admin.id, tenant.id, 'admin');
    const ownerSession = await login(h, owner.email);
    const adminSession = await login(h, admin.email);
    const route = '/api/t/acme/mcp-outbound-hold';
    const workspace = tenants.tenant(tenant.id);
    workspace.op('contacts.create', { given_name: 'First fixture' }, restrictedActor);

    expect((await h.client().get(route)).status).toBe(401);
    const { key, hash, prefix } = await generateApiKey('api');
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      createdBy: owner.id,
      name: 'Scheduled hold fixture',
      hash,
      prefix,
      scopes: ['contacts:read'],
      now: h.clock.now,
    });
    expect(
      (await h.client().post(route, { generation: 1 }, { authorization: `Bearer ${key}` })).status,
    ).toBe(403);
    expect(await ownerSession.get(route)).toMatchObject({ status: 200, body: { generation: 1, held: true } });
    expect((await adminSession.get(route)).status).toBe(403);
    expect((await ownerSession.post(route, { generation: 1 })).body).toMatchObject({ error: 'step_up_required' });
    await stepUp(h, adminSession);
    expect((await adminSession.post(route, { generation: 1 })).status).toBe(403);
    await stepUp(h, ownerSession);

    workspace.op('contacts.create', { given_name: 'New fixture' }, restrictedActor);
    expect(await ownerSession.post(route, { generation: 1 })).toMatchObject({
      status: 409,
      body: { error: 'outbound_hold_generation_changed' },
    });
    expect(await ownerSession.post(route, { generation: 2 })).toMatchObject({
      status: 200,
      body: { generation: 2, held: false },
    });
    const result = await h.env.DB.prepare(
      'SELECT actor_user_id, created_at, details FROM audit_log WHERE tenant_id = ? AND action = ?',
    )
      .bind(tenant.id, 'tenant.mcp_outbound_hold_approval_requested')
      .all<{ actor_user_id: string; created_at: number; details: string }>();
    expect(result.results).toHaveLength(2);
    expect(
      result.results.every((entry) => entry.actor_user_id === owner.id && entry.created_at > 0),
    ).toBe(true);
    expect(result.results.map((entry) => JSON.parse(entry.details))).toEqual(
      expect.arrayContaining([{ generation: 1 }, { generation: 2 }]),
    );
  });
});
