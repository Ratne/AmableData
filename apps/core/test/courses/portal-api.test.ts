import { createStaticTurnstile } from '@amable/auth';
import { ROLES, type Role } from '@amable/core';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CrmActor } from '../../src/crm/context';
import type { CrmResult } from '../../src/crm/ops';
import { publishingOpenApiDocument } from '../../src/public/mount';
import { USER_ACTOR } from '../crm/helpers';
import {
  addMember,
  createHarness,
  enableSalesWorkspace,
  login,
  seedTenant,
  seedUser,
  type Harness,
  type TestClient,
} from '../helpers/harness';
import { CLIENT, newToken, sha } from './portal-helpers';

/**
 * Admin REST of the student portal (spec §3): settings with courses:read /
 * courses:write, the portal identity of a contact with courses:read +
 * contacts:read (network details only with contacts:read_sensitive), sign
 * out everywhere and reset identity with contacts:write; every write audited.
 */

const BASE = '/api/v2/t/acme';
const TENANT = 't_acme';
let h: Harness;
const clients = {} as Record<Role, TestClient>;
let tagId: string;

async function op<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const stub = h.env.TENANT_DB.get(h.env.TENANT_DB.idFromName(TENANT)) as unknown as {
    crm(op: string, actor: CrmActor, input: unknown): Promise<CrmResult<unknown>>;
  };
  const result = await stub.crm(name, USER_ACTOR, input);
  if (!result.ok) throw new Error(`${name}: ${result.error.message}`);
  return result.value as T;
}

async function forEachRole(fn: (client: TestClient) => Promise<{ status: number }>) {
  const out = {} as Record<Role, number>;
  for (const role of ROLES) out[role] = (await fn(clients[role])).status;
  return out;
}

const only = (allowed: readonly Role[], ok: number) =>
  Object.fromEntries(ROLES.map((role) => [role, allowed.includes(role) ? ok : 403]));

/** A student signed in once through a magic link. */
async function student(email: string): Promise<{ id: string; session: string }> {
  const contact = await op<{ id: string }>('contacts.create', {
    given_name: 'Ada',
    emails: [{ email }],
    tag_ids: [tagId],
  });
  const link = newToken();
  await op('portal.link.issue', { email, token_hash: sha(link) });
  const session = newToken();
  await op('portal.link.consume', {
    token_hash: sha(link),
    session_token_hash: sha(session),
    client: CLIENT,
  });
  return { id: contact.id, session };
}

async function audits(action: string) {
  const rows = await h.env.DB.prepare(
    `SELECT actor_user_id, target, details FROM audit_log WHERE action = ? ORDER BY created_at, rowid`,
  )
    .bind(action)
    .all<{ actor_user_id: string; target: string | null; details: string }>();
  return rows.results.map((r) => ({
    ...r,
    details: JSON.parse(r.details) as Record<string, unknown>,
  }));
}

beforeAll(async () => {
  h = await createHarness();
  const acme = await seedTenant(h, 'acme');
  let ownerId = '';
  let salesId = '';
  for (const role of ROLES) {
    const user = await seedUser(h, { email: `${role}@acme.test`, name: `The ${role}` });
    if (role === 'owner') ownerId = user.id;
    if (role === 'sales') salesId = user.id;
    await addMember(h, user.id, acme.id, role);
    clients[role] = await login(h, user.email);
  }
  await enableSalesWorkspace(h, acme.id, ownerId, [salesId]);
  tagId = (await op<{ id: string }>('tags.create', { name: 'Student' })).id;
  const course = await op<{ id: string }>('courses.create', {
    title: 'C',
    access: { include: [tagId], exclude: [] },
  });
  const module = await op<{ id: string }>('courses.modules.create', {
    course_id: course.id,
    title: 'M',
  });
  const lesson = await op<{ id: string }>('courses.lessons.create', {
    module_id: module.id,
    title: 'L',
  });
  await op('courses.lessons.publish', { id: lesson.id });
  await op('courses.publish', { id: course.id });
});

describe('portal settings REST', () => {
  it('reads with courses:read, replaces with courses:write, validates and audits', async () => {
    expect(await forEachRole((c) => c.get(`${BASE}/portal/settings`))).toEqual(
      only(['owner', 'admin', 'marketer', 'analyst', 'viewer'], 200),
    );
    expect(
      await forEachRole((c) => c.request('PUT', `${BASE}/portal/settings`, { enabled: true })),
    ).toEqual(only(['owner', 'admin', 'marketer'], 200));
    const saved = await clients.marketer.request('PUT', `${BASE}/portal/settings`, {
      enabled: true,
      title: 'Accademia',
      primary_color: '#112233',
      default_locale: 'it',
      completion_threshold: 0.8,
      turnstile: true,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({
      enabled: true,
      title: 'Accademia',
      welcome: null,
      translations: {},
      primary_color: '#112233',
      use_workspace_logo: true,
      default_locale: 'it',
      password_login: true,
      completion_threshold: 0.8,
      turnstile: true,
    });
    expect((await clients.viewer.get(`${BASE}/portal/settings`)).body).toEqual(saved.body);
    for (const bad of [
      { enabled: true, primary_color: 'blue' },
      { enabled: true, completion_threshold: 0.2 },
      { enabled: true, default_locale: 'de' },
      { enabled: true, extra: 1 },
      { title: 'no enabled' },
    ]) {
      expect((await clients.owner.request('PUT', `${BASE}/portal/settings`, bad)).status).toBe(422);
    }
    expect((await audits('portal.settings_updated')).at(-1)?.details).toEqual({
      enabled: true,
      password_login: true,
      turnstile: true,
      completion_threshold: 0.8,
    });
  });
});

describe('portal texts per language', () => {
  it('saves title and welcome per language, checked like the base, blanks dropped', async () => {
    const path = `${BASE}/portal/settings`;
    const saved = await clients.owner.request('PUT', path, {
      enabled: true,
      title: 'Accademia',
      welcome: 'Benvenuti',
      translations: {
        en: { title: '  Academy ', welcome: 'Welcome\nto the courses' },
        es: { title: '', welcome: 'Hola' },
        it: { title: ' ', welcome: null },
      },
    });
    expect(saved.status).toBe(200);
    expect(saved.body['translations']).toEqual({
      en: { title: 'Academy', welcome: 'Welcome\nto the courses' },
      es: { title: null, welcome: 'Hola' },
    });
    expect((await clients.viewer.get(path)).body['translations']).toEqual(
      saved.body['translations'],
    );
    for (const translations of [
      { de: { title: 'Akademie' } },
      { en: { title: 'x'.repeat(101) } },
      { en: { title: 'Two\nlines' } },
      { en: { welcome: 'x'.repeat(2001) } },
      { en: { welcome: 'bell\u0007' } },
      { en: { title: 'A', extra: 1 } },
      { en: 'Academy' },
      [],
    ]) {
      const res = await clients.owner.request('PUT', path, { enabled: true, translations });
      expect(res.status, JSON.stringify(translations)).toBe(422);
    }
    // The PUT replaces everything: without `translations` there are none.
    expect(
      (await clients.owner.request('PUT', path, { enabled: true })).body['translations'],
    ).toEqual({});
  });
});

describe('portal status REST', () => {
  it('shows the portal domain of the workspace, its address and whether Turnstile can work, with courses:read', async () => {
    const path = `${BASE}/portal/status`;
    expect(await forEachRole((c) => c.get(path))).toEqual(
      only(['owner', 'admin', 'marketer', 'analyst', 'viewer'], 200),
    );
    expect((await clients.viewer.get(path)).body).toEqual({
      domain: null,
      url: null,
      turnstile_available: false,
    });
    // The portal domain of another workspace and other kinds of this one are not this portal.
    await seedTenant(h, 'globex');
    const insert = (id: string, tenant: string, hostname: string, kind: string) =>
      h.env.DB.prepare(
        `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at) VALUES (?, ?, ?, ?, 'verified', 1)`,
      )
        .bind(id, tenant, hostname, kind)
        .run();
    await insert('d_other', 't_globex', 'corsi.globex.test', 'portal');
    await insert('d_links', TENANT, 'go.acme.test', 'shortlink');
    expect((await clients.viewer.get(path)).body).toMatchObject({ domain: null, url: null });

    await h.env.DB.prepare(
      `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at) VALUES ('d_portal', ?, 'corsi.acme.test', 'portal', 'pending', 2)`,
    )
      .bind(TENANT)
      .run();
    expect((await clients.viewer.get(path)).body).toEqual({
      domain: { hostname: 'corsi.acme.test', status: 'pending', verified_at: null },
      url: null,
      turnstile_available: false,
    });
    await h.env.DB.prepare(
      `UPDATE domains SET status = 'verified', verified_at = ? WHERE id = 'd_portal'`,
    )
      .bind(Date.UTC(2026, 11, 16))
      .run();
    const services = h.services as { turnstile: unknown; turnstileSiteKey: string | null };
    const before = { turnstile: services.turnstile, turnstileSiteKey: services.turnstileSiteKey };
    Object.assign(services, {
      turnstile: createStaticTurnstile({ acceptToken: 'ok' }),
      turnstileSiteKey: 'site-key',
    });
    try {
      expect((await clients.viewer.get(path)).body).toEqual({
        domain: {
          hostname: 'corsi.acme.test',
          status: 'verified',
          verified_at: '2026-12-16T00:00:00.000Z',
        },
        url: 'https://corsi.acme.test',
        turnstile_available: true,
      });
    } finally {
      Object.assign(services, before);
      await h.env.DB.prepare(
        `DELETE FROM domains WHERE id IN ('d_portal', 'd_other', 'd_links')`,
      ).run();
    }
  });
});

describe('contact portal REST', () => {
  it('shows the identity with courses:read and contacts:read, masking network details without read_sensitive', async () => {
    await clients.owner.request('PUT', `${BASE}/portal/settings`, { enabled: true });
    const ada = await student('ada@acme.test');
    const path = `${BASE}/contacts/${ada.id}/portal`;
    expect(await forEachRole((c) => c.get(path))).toEqual(
      only(['owner', 'admin', 'marketer', 'analyst', 'viewer'], 200),
    );
    const full = await clients.analyst.get(path);
    expect(full.body).toMatchObject({
      contact_id: ada.id,
      account: { email: 'ada@acme.test', has_password: false },
      masked: false,
      ambiguous_email: false,
      eligible: true,
      sessions: [
        {
          origin: 'link',
          ip: CLIENT.ip,
          user_agent: CLIENT.user_agent,
          country: 'IT',
          active: true,
        },
      ],
    });
    const masked = await clients.viewer.get(path);
    expect(masked.body).toMatchObject({
      masked: true,
      sessions: [{ ip: null, user_agent: null, country: null }],
    });
    expect(
      (await clients.owner.get(`${BASE}/contacts/01ARZ3NDEKTSV4RRFFQ69G5FAV/portal`)).status,
    ).toBe(404);
  });

  it('signs out everywhere and resets the identity with contacts:write, audited', async () => {
    await clients.owner.request('PUT', `${BASE}/portal/settings`, { enabled: true });
    const bea = await student('bea@acme.test');
    const revoke = `${BASE}/contacts/${bea.id}/portal/revoke-sessions`;
    expect(await forEachRole((c) => c.post(revoke))).toEqual(
      only(['owner', 'admin', 'marketer'], 200),
    );
    const revoked = await audits('portal.sessions_revoked');
    expect(revoked.map((a) => a.details)).toEqual([
      { contact_id: bea.id, revoked: 1 },
      { contact_id: bea.id, revoked: 0 },
      { contact_id: bea.id, revoked: 0 },
    ]);
    // D3: the contact's address as the target, the id in the details; the answer has no email.
    expect(revoked.map((a) => a.target)).toEqual(Array(3).fill('bea@acme.test'));
    expect((await clients.owner.post(revoke)).body).toEqual({ revoked: 0 });
    await expect(op('portal.session.validate', { token_hash: sha(bea.session) })).rejects.toThrow(
      /session_invalid/,
    );

    const reset = `${BASE}/contacts/${bea.id}/portal/reset-identity`;
    expect((await clients.viewer.post(reset)).status).toBe(403);
    const done = await clients.owner.post(reset);
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ unlinked: true, revoked_sessions: 0 });
    expect((await clients.sales.post(reset)).status).toBe(403);
    expect((await audits('portal.identity_changed')).at(-1)).toMatchObject({
      target: 'bea@acme.test',
      details: { contact_id: bea.id, unlinked: true, revoked_sessions: 0 },
    });
    expect(JSON.stringify((await audits('portal.identity_changed')).at(-1)?.details)).not.toContain(
      'acme.test',
    );
    expect((await clients.owner.get(`${BASE}/contacts/${bea.id}/portal`)).body).toMatchObject({
      account: null,
    });
  });

  it('includes the portal account and sessions in the GDPR data request', async () => {
    await clients.owner.request('PUT', `${BASE}/portal/settings`, { enabled: true });
    const cy = await student('cy@acme.test');
    const res = await clients.owner.post(`${BASE}/contacts/${cy.id}/data-request`);
    expect(res.status).toBe(200);
    expect(res.body['portal']).toMatchObject({
      account: { email: 'cy@acme.test', has_password: false },
      sessions: [{ origin: 'link', ip: CLIENT.ip }],
    });
    expect(JSON.stringify(res.body)).not.toContain(sha(cy.session));
  });

  it('documents the routes with their permissions', () => {
    const paths = publishingOpenApiDocument().paths ?? {};
    const permission = (path: string, method: 'get' | 'put' | 'post') =>
      (paths[path]?.[method] as Record<string, unknown> | undefined)?.['x-amable-permission'];
    expect(permission('/portal/settings', 'get')).toBe('courses:read');
    expect(permission('/portal/settings', 'put')).toBe('courses:write');
    expect(permission('/portal/status', 'get')).toBe('courses:read');
    expect(permission('/contacts/{id}/portal', 'get')).toBe('courses:read');
    expect(
      (paths['/contacts/{id}/portal']?.get as Record<string, unknown>)['x-amable-permission-any'],
    ).toEqual(['contacts:read']);
    expect(permission('/contacts/{id}/portal/revoke-sessions', 'post')).toBe('contacts:write');
    expect(permission('/contacts/{id}/portal/reset-identity', 'post')).toBe('contacts:write');
  });
});
