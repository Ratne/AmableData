import { createStaticTurnstile, type TurnstileVerifier } from '@amable/auth';
import type { GatewayClientInfo } from '@amable/api-types';
import type { EmailSendRequest } from '@amable/core';
import { describe, expect, it } from 'vitest';
import {
  changePortalPassword,
  consumePortalLink,
  enforcePortalProgressRate,
  portalLinkWork,
  portalLogout,
  portalPasswordLogin,
  portalSession,
  requestPortalLink,
  setPortalLocale,
} from '../../src/courses/portal/auth';
import type { CrmActor } from '../../src/crm/context';
import type { CrmResult } from '../../src/crm/ops';
import type { Env } from '../../src/env';
import { createGatewayContext, GatewayError } from '../../src/public/context';
import { fakeEmailQueue } from '../booking/helpers';
import { USER_ACTOR } from '../crm/helpers';
import { CLIENT as GATEWAY_CLIENT, collectWaits } from '../forms/helpers';
import { createHarness, seedTenant } from '../helpers/harness';
import { sha } from './portal-helpers';

/**
 * Worker side of the portal sign-in (spec §5.4), with the real TenantDb ops,
 * the D1 rate limiter, Argon2id and the email queue: uniform answers,
 * limits, Turnstile, tokens only as hashes, password policy and rotation.
 */

const PASSWORD = 'a long enough passphrase';
const MINUTE = 60_000;

async function setup(
  options: { turnstile?: TurnstileVerifier; domain?: boolean; env?: Partial<Env> } = {},
) {
  const h = await createHarness(
    options.turnstile === undefined ? {} : { turnstile: options.turnstile },
  );
  const tenant = await seedTenant(h, 'acme');
  const emails = fakeEmailQueue();
  h.env.EMAIL_SEND = emails.queue;
  Object.assign(h.env, options.env ?? {});
  if (options.domain !== false) {
    await h.env.DB.prepare(
      `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at) VALUES ('dom_portal', ?, 'learn.acme.test', 'portal', 'verified', ?)`,
    )
      .bind(tenant.id, h.clock.now)
      .run();
  }
  const waits = collectWaits();
  const stub = h.env.TENANT_DB.get(h.env.TENANT_DB.idFromName(tenant.id)) as unknown as {
    crm(op: string, actor: CrmActor, input: unknown): Promise<CrmResult<unknown>>;
  };
  const op = async <T = Record<string, unknown>>(name: string, input: unknown): Promise<T> => {
    const result = await stub.crm(name, USER_ACTOR, input);
    if (!result.ok) throw new Error(`${name}: ${result.error.message}`);
    return result.value as T;
  };
  const tag = await op<{ id: string }>('tags.create', { name: 'Student' });
  const course = await op<{ id: string }>('courses.create', {
    title: 'Photography',
    access: { include: [tag.id], exclude: [] },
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
  await op('portal.settings.update', {
    enabled: true,
    use_workspace_logo: true,
    password_login: true,
    completion_threshold: 0.9,
    turnstile: true,
  });
  const ctx = (client: Partial<GatewayClientInfo> = {}) =>
    createGatewayContext({
      env: h.env,
      executionCtx: waits.ctx,
      tenant: { id: tenant.id, slug: tenant.slug, name: 'Acme Academy' },
      client: { ...GATEWAY_CLIENT, ...client },
    });
  const contact = async (email: string, tagged = true) =>
    op<{ id: string }>('contacts.create', {
      given_name: 'Ada',
      emails: [{ email }],
      ...(tagged ? { tag_ids: [tag.id] } : {}),
    });
  return { h, tenant, emails, waits, op, ctx, contact, tagId: tag.id };
}

type World = Awaited<ReturnType<typeof setup>>;

async function gatewayError(
  promise: Promise<unknown>,
): Promise<{ status: number; code: string; details?: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof GatewayError)
      return { status: error.status, code: error.code, details: error.details };
    throw error;
  }
  throw new Error('expected a gateway error');
}

function linkOf(message: EmailSendRequest | undefined): string {
  const match = /accesso#token=([A-Za-z0-9_-]{43})/.exec(
    JSON.stringify(message?.content.body ?? {}),
  );
  if (match === null) throw new Error('no link in the email');
  return match[1]!;
}

/** Link request + consume: the session token of the new login. */
async function signIn(w: World, email: string): Promise<string> {
  await requestPortalLink(w.ctx(), { email });
  await w.waits.flush();
  const login = await consumePortalLink(w.ctx(), { token: linkOf(w.emails.messages.at(-1)) }, null);
  return login.session_token;
}

describe('portal link request', () => {
  it('answers the same at once for unknown, ineligible and valid addresses; only the valid one gets an email', async () => {
    const w = await setup();
    const ada = await w.contact('ada@example.test');
    const untagged = await w.contact('untagged@example.test', false);
    const answers = [];
    for (const email of ['nobody@example.test', 'untagged@example.test', 'ADA@example.test']) {
      answers.push(await requestPortalLink(w.ctx(), { email, turnstile: 'token' }));
    }
    expect(answers).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    // The lookup, the token and the email happen after the answer.
    expect(w.emails.messages).toHaveLength(0);
    expect(await w.op<unknown[]>('portal.contact.get', { contact_id: ada.id })).toMatchObject({
      account: null,
    });
    await w.waits.flush();
    expect(w.emails.messages).toHaveLength(1);
    const [message] = w.emails.messages;
    expect(message).toMatchObject({
      contactId: ada.id,
      toEmail: 'ada@example.test',
      source: { type: 'transactional', purpose: 'portal', referenceId: ada.id },
      content: { subject: 'Your link to sign in to Acme Academy', lang: 'en' },
    });
    const token = linkOf(message);
    expect(JSON.stringify(message?.content.body)).toContain(
      `https://learn.acme.test/accesso#token=${token}`,
    );
    expect(Date.parse(message!.notAfter!) - w.h.clock.now).toBe(15 * MINUTE);
    const audits = await w.h.env.DB.prepare(
      `SELECT action, target, details FROM audit_log WHERE action = 'portal.link_requested' ORDER BY created_at, rowid`,
    ).all<{ action: string; target: string; details: string }>();
    // The background parts run concurrently: compare without order. D3: the requested
    // address (normalized) is the target, the id stays in the details, an unknown address
    // leaves no trace.
    expect(
      audits.results
        .map((r) => [r.target, JSON.parse(r.details)])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ['ada@example.test', { contact_id: ada.id, outcome: 'issued' }],
      ['untagged@example.test', { contact_id: untagged.id, outcome: 'ineligible' }],
    ]);
    expect(JSON.stringify(audits.results)).not.toContain('nobody@');
  });

  it('sends nothing to an address kept secondary after a phone match, but audits the request', async () => {
    const w = await setup();
    const victim = await w.op<{ id: string }>('contacts.create', {
      given_name: 'Vera',
      phones: [{ number: '+39 333 000 0011' }],
      tag_ids: [w.tagId],
    });
    // The site tracker identify: attacker address with the student's phone.
    await w.op('analytics.registerIdentities', {
      entries: [
        {
          v: 1,
          eid: 'ev_attack_1',
          tenantId: w.tenant.id,
          siteId: 'st_aaaaaaaaaaaaaaaaaaaa',
          visitorId: null,
          ts: w.h.clock.now,
          source: 'identify',
          email: 'mallory@example.test',
          phone: '+39 333 000 0011',
          userId: null,
          profile: {},
        },
      ],
    });
    expect(
      await requestPortalLink(w.ctx(), { email: 'mallory@example.test', turnstile: 'token' }),
    ).toEqual({ ok: true });
    await w.waits.flush();
    expect(w.emails.messages).toHaveLength(0);
    const audits = await w.h.env.DB.prepare(
      `SELECT target, details FROM audit_log WHERE action = 'portal.link_requested'`,
    ).all<{ target: string; details: string }>();
    expect(audits.results.map((r) => [r.target, JSON.parse(r.details)])).toEqual([
      ['mallory@example.test', { contact_id: victim.id, outcome: 'not_primary' }],
    ]);
  });

  it('names the portal in the student language in the link and password emails, else the base title (L3)', async () => {
    const w = await setup();
    await w.contact('ada@example.test');
    await w.op('portal.settings.update', {
      enabled: true,
      title: 'Accademia Acme',
      translations: { en: { title: 'Acme School' }, es: { welcome: 'Hola' } },
      use_workspace_logo: true,
      password_login: true,
      completion_threshold: 0.9,
      turnstile: false,
    });
    const session = await signIn(w, 'ada@example.test');
    expect(w.emails.messages.at(-1)?.content).toMatchObject({
      subject: 'Your link to sign in to Acme School',
      lang: 'en',
    });
    const changed = await changePortalPassword(w.ctx(), { password: PASSWORD }, session);
    await w.waits.flush();
    expect(w.emails.messages.at(-1)?.content.subject).toBe('Your Acme School password was updated');
    // Spanish has no title of its own: the base one.
    await setPortalLocale(w.ctx(), { locale: 'es' }, changed.session_token);
    await requestPortalLink(w.ctx(), { email: 'ada@example.test' });
    await w.waits.flush();
    expect(w.emails.messages.at(-1)?.content.lang).toBe('es');
    expect(w.emails.messages.at(-1)?.content.subject).toContain('Accademia Acme');
    expect(w.emails.messages.at(-1)?.content.subject).not.toContain('Acme School');
  });

  it('takes the link origin from the database, never from the request; dev falls back to the edge path', async () => {
    const none = await setup({ domain: false });
    await none.contact('ada@example.test');
    expect(await portalLinkWork(none.ctx(), 'ada@example.test')).toEqual({ outcome: 'no_domain' });
    expect(none.emails.messages).toHaveLength(0);

    const dev = await setup({
      domain: false,
      env: { ENVIRONMENT: 'dev', EDGE_ORIGIN: 'http://127.0.0.1:8906/' },
    });
    await dev.contact('ada@example.test');
    const sent = await portalLinkWork(
      dev.ctx({ referer: 'https://evil.test/' }),
      'ada@example.test',
    );
    expect(sent.url).toMatch(
      /^http:\/\/127\.0\.0\.1:8906\/_portal\/acme\/accesso#token=[A-Za-z0-9_-]{43}$/,
    );
  });

  it('limits 20 requests an hour per IP (429) and 5 emails an hour per address (silently)', async () => {
    const w = await setup();
    await w.contact('ada@example.test');
    for (let i = 0; i < 6; i += 1) await requestPortalLink(w.ctx(), { email: 'ada@example.test' });
    await w.waits.flush();
    expect(w.emails.messages).toHaveLength(5);
    for (let i = 6; i < 20; i += 1)
      await requestPortalLink(w.ctx(), { email: `x${i}@example.test` });
    expect(
      await gatewayError(requestPortalLink(w.ctx(), { email: 'ada@example.test' })),
    ).toMatchObject({
      status: 429,
      code: 'rate_limited',
    });
    // Another IP is not affected; the address limit resets after the hour.
    w.h.clock.advance(60 * MINUTE);
    await requestPortalLink(w.ctx({ ip: '203.0.113.99' }), { email: 'ada@example.test' });
    await w.waits.flush();
    expect(w.emails.messages).toHaveLength(6);
  });

  it('requires Turnstile when the portal setting is on and the installation verifies it', async () => {
    const w = await setup({ turnstile: createStaticTurnstile({ acceptToken: 'human' }) });
    await w.contact('ada@example.test');
    expect(
      await gatewayError(requestPortalLink(w.ctx(), { email: 'ada@example.test' })),
    ).toMatchObject({
      status: 403,
      code: 'turnstile_required',
    });
    expect(
      await requestPortalLink(w.ctx(), { email: 'ada@example.test', turnstile: 'human' }),
    ).toEqual({ ok: true });
    await w.op('portal.settings.update', {
      enabled: true,
      use_workspace_logo: true,
      password_login: true,
      completion_threshold: 0.9,
      turnstile: false,
    });
    expect(await requestPortalLink(w.ctx(), { email: 'ada@example.test' })).toEqual({ ok: true });
    expect(await gatewayError(requestPortalLink(w.ctx(), { email: 'not an email' }))).toMatchObject(
      { status: 422 },
    );
  });
});

describe('portal sessions from the worker', () => {
  it('consumes a link once, stores only hashes and audits the login', async () => {
    const w = await setup();
    const ada = await w.contact('ada@example.test');
    await requestPortalLink(w.ctx(), { email: 'ada@example.test' });
    await w.waits.flush();
    const token = linkOf(w.emails.messages[0]);
    const login = await consumePortalLink(w.ctx(), { token }, null);
    expect(login).toMatchObject({ contact_id: ada.id, origin: 'link', bound: true });
    expect(login.session_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await gatewayError(consumePortalLink(w.ctx(), { token }, null))).toMatchObject({
      status: 401,
    });
    expect(await gatewayError(consumePortalLink(w.ctx(), { token: 'short' }, null))).toMatchObject({
      status: 422,
    });
    const portal = await w.op('portal.contact.get', { contact_id: ada.id });
    expect(JSON.stringify(portal)).not.toContain(login.session_token);
    const info = await portalSession(w.ctx(), login.session_token);
    expect(info).toMatchObject({ contact_id: ada.id, account: { email: 'ada@example.test' } });
    // The new login ends the session of the cookie.
    const again = await signIn(w, 'ada@example.test');
    await expect(portalSession(w.ctx(), again)).resolves.toMatchObject({ contact_id: ada.id });
    const third = await consumePortalLink(
      w.ctx(),
      {
        token: await (async () => {
          await requestPortalLink(w.ctx(), { email: 'ada@example.test' });
          await w.waits.flush();
          return linkOf(w.emails.messages.at(-1));
        })(),
      },
      again,
    );
    expect(await gatewayError(portalSession(w.ctx(), again))).toMatchObject({ status: 401 });
    expect(sha(third.session_token)).toMatch(/^[0-9a-f]{64}$/);
    const logins = await w.h.env.DB.prepare(
      `SELECT target, details FROM audit_log WHERE action = 'portal.login'`,
    ).all<{ target: string; details: string }>();
    expect(logins.results.map((r) => [r.target, JSON.parse(r.details)])).toEqual([
      ['ada@example.test', { contact_id: ada.id, method: 'link', bound: true }],
      ['ada@example.test', { contact_id: ada.id, method: 'link', bound: false }],
      ['ada@example.test', { contact_id: ada.id, method: 'link', bound: false }],
    ]);
  });

  it('treats a missing or malformed cookie as no session and logs out idempotently', async () => {
    const w = await setup();
    const ada = await w.contact('ada@example.test');
    expect(await gatewayError(portalSession(w.ctx(), null))).toMatchObject({ status: 401 });
    expect(await gatewayError(portalSession(w.ctx(), 'garbage'))).toMatchObject({ status: 401 });
    const session = await signIn(w, 'ada@example.test');
    expect(await setPortalLocale(w.ctx(), { locale: 'es' }, session)).toEqual({ locale: 'es' });
    expect(await gatewayError(setPortalLocale(w.ctx(), { locale: 'fr' }, session))).toMatchObject({
      status: 422,
    });
    expect(await portalLogout(w.ctx(), session)).toEqual({ ok: true });
    expect(await portalLogout(w.ctx(), session)).toEqual({ ok: true });
    expect(await portalLogout(w.ctx(), null)).toEqual({ ok: true });
    expect(await gatewayError(portalSession(w.ctx(), session))).toMatchObject({ status: 401 });
    const logouts = await w.h.env.DB.prepare(
      `SELECT target, details FROM audit_log WHERE action = 'portal.logout'`,
    ).all<{ target: string; details: string }>();
    expect(logouts.results.map((r) => [r.target, JSON.parse(r.details)])).toEqual([
      ['ada@example.test', { contact_id: ada.id }],
    ]);
  });
});

describe('portal password', () => {
  it('applies the policy, needs the current password outside the 15-minute link window, rotates and notifies', async () => {
    const w = await setup();
    const ada = await w.contact('ada@example.test');
    const session = await signIn(w, 'ada@example.test');
    const other = await signIn(w, 'ada@example.test');
    expect(
      await gatewayError(changePortalPassword(w.ctx(), { password: 'short' }, other)),
    ).toMatchObject({
      status: 422,
      details: [{ path: 'password', message: 'password_too_short' }],
    });
    expect(
      await gatewayError(
        changePortalPassword(w.ctx(), { password: 'correct horse battery' }, other),
      ),
    ).toMatchObject({
      details: [{ path: 'password', message: 'password_breached' }],
    });
    const changed = await changePortalPassword(w.ctx(), { password: PASSWORD }, other);
    expect(changed.session_token).not.toBe(other);
    expect(await gatewayError(portalSession(w.ctx(), other))).toMatchObject({ status: 401 });
    expect(await gatewayError(portalSession(w.ctx(), session))).toMatchObject({ status: 401 });
    await expect(portalSession(w.ctx(), changed.session_token)).resolves.toMatchObject({
      account: { has_password: true },
    });
    await w.waits.flush();
    expect(w.emails.messages.at(-1)).toMatchObject({
      toEmail: 'ada@example.test',
      source: { purpose: 'portal', referenceId: ada.id },
      content: { subject: 'Your Acme Academy password was updated' },
      notAfter: null,
    });
    const audit = await w.h.env.DB.prepare(
      `SELECT target, details FROM audit_log WHERE action = 'portal.password_set'`,
    ).first<{ target: string; details: string }>();
    expect(audit?.target).toBe('ada@example.test');
    expect(JSON.parse(audit!.details)).toEqual({
      contact_id: ada.id,
      changed: false,
      revoked_sessions: 1,
    });

    // 15 minutes later the current password is needed.
    w.h.clock.advance(16 * MINUTE);
    const next = 'another long passphrase';
    expect(
      await gatewayError(changePortalPassword(w.ctx(), { password: next }, changed.session_token)),
    ).toMatchObject({
      status: 403,
      code: 'current_password_required',
    });
    expect(
      await gatewayError(
        changePortalPassword(
          w.ctx(),
          { password: next, current: 'wrong one here' },
          changed.session_token,
        ),
      ),
    ).toMatchObject({ status: 403, code: 'invalid_current_password' });
    const again = await changePortalPassword(
      w.ctx(),
      { password: next, current: PASSWORD },
      changed.session_token,
    );
    await expect(portalSession(w.ctx(), again.session_token)).resolves.toMatchObject({
      contact_id: ada.id,
    });
  });

  it('limits password changes to 5 an hour per contact, also in the link window without the current password', async () => {
    const w = await setup();
    await w.contact('ada@example.test');
    let session = await signIn(w, 'ada@example.test');
    let hashes = 0;
    const hash = w.h.services.hasher.hash.bind(w.h.services.hasher);
    w.h.services.hasher.hash = (password) => {
      hashes += 1;
      return hash(password);
    };
    for (let i = 0; i < 5; i += 1) {
      const changed = await changePortalPassword(
        w.ctx(),
        { password: `${PASSWORD} ${i}` },
        session,
      );
      session = changed.session_token;
    }
    await w.waits.flush();
    const sent = w.emails.messages.length;
    expect(hashes).toBe(5);
    // Still inside the link window (no `current` asked), but the sixth is refused before
    // the breach lookup, the hashing and the email.
    expect(
      await gatewayError(changePortalPassword(w.ctx(), { password: `${PASSWORD} 5` }, session)),
    ).toMatchObject({ status: 429, code: 'rate_limited' });
    await w.waits.flush();
    expect(w.emails.messages).toHaveLength(sent);
    expect(hashes).toBe(5);
    // Another student is not affected; after the hour the student can change it again.
    await w.contact('bea@example.test');
    const bea = await signIn(w, 'bea@example.test');
    await expect(changePortalPassword(w.ctx(), { password: PASSWORD }, bea)).resolves.toMatchObject(
      { session_token: expect.any(String) },
    );
    w.h.clock.advance(60 * MINUTE);
    await expect(
      changePortalPassword(
        w.ctx(),
        { password: 'yet another passphrase', current: `${PASSWORD} 4` },
        session,
      ),
    ).resolves.toMatchObject({ session_token: expect.any(String) });
  });

  it('answers the same 401 after the same hashing for unknown, ineligible and wrong-password logins', async () => {
    const w = await setup();
    const ada = await w.contact('ada@example.test');
    const session = await signIn(w, 'ada@example.test');
    await changePortalPassword(w.ctx(), { password: PASSWORD }, session);
    const bea = await w.contact('bea@example.test');
    const beaSession = await signIn(w, 'bea@example.test');
    await changePortalPassword(w.ctx(), { password: PASSWORD }, beaSession);
    await w.op('contacts.removeTag', { id: bea.id, tagId: w.tagId });

    let verifies = 0;
    const verify = w.h.services.hasher.verify.bind(w.h.services.hasher);
    w.h.services.hasher.verify = (stored, password) => {
      verifies += 1;
      return verify(stored, password);
    };
    const attempts = [
      { email: 'nobody@example.test', password: PASSWORD },
      { email: 'bea@example.test', password: PASSWORD },
      { email: 'ada@example.test', password: 'not the password' },
    ];
    const failures = [];
    for (const [i, attempt] of attempts.entries()) {
      failures.push(
        await gatewayError(portalPasswordLogin(w.ctx({ ip: `198.51.100.${i}` }), attempt, null)),
      );
    }
    expect(failures).toEqual([
      { status: 401, code: 'invalid_credentials', details: undefined },
      { status: 401, code: 'invalid_credentials', details: undefined },
      { status: 401, code: 'invalid_credentials', details: undefined },
    ]);
    expect(verifies).toBe(3);
    const ok = await portalPasswordLogin(
      w.ctx(),
      { email: 'ADA@example.test', password: PASSWORD },
      session,
    );
    expect(ok).toMatchObject({ contact_id: ada.id, origin: 'password', bound: false });
    const methods = await w.h.env.DB.prepare(
      `SELECT target, details FROM audit_log WHERE action = 'portal.login'`,
    ).all<{ target: string; details: string }>();
    expect(methods.results.map((r) => JSON.parse(r.details).method)).toContain('password');
    // Signed in as `ADA@…`: the audit shows the account address.
    expect(
      methods.results
        .filter((r) => JSON.parse(r.details).method === 'password')
        .map((r) => [r.target, JSON.parse(r.details)]),
    ).toEqual([['ada@example.test', { contact_id: ada.id, method: 'password' }]]);
  });

  it('asks for Turnstile after 3 failures and limits 10 attempts per address in 15 minutes', async () => {
    const w = await setup({ turnstile: createStaticTurnstile({ acceptToken: 'human' }) });
    await w.contact('ada@example.test');
    const wrong = { email: 'ada@example.test', password: 'not the password' };
    expect((await gatewayError(portalPasswordLogin(w.ctx(), wrong, null))).details).toBeUndefined();
    expect((await gatewayError(portalPasswordLogin(w.ctx(), wrong, null))).details).toBeUndefined();
    expect((await gatewayError(portalPasswordLogin(w.ctx(), wrong, null))).details).toEqual([
      { path: 'turnstile', message: 'required' },
    ]);
    expect(await gatewayError(portalPasswordLogin(w.ctx(), wrong, null))).toMatchObject({
      status: 403,
      code: 'turnstile_required',
    });
    // From another IP the address alone already needs it.
    expect(
      await gatewayError(portalPasswordLogin(w.ctx({ ip: '198.51.100.50' }), wrong, null)),
    ).toMatchObject({
      code: 'turnstile_required',
    });
    for (let i = 0; i < 5; i += 1) {
      expect(
        await gatewayError(
          portalPasswordLogin(
            w.ctx({ ip: `198.51.100.${60 + i}` }),
            { ...wrong, turnstile: 'human' },
            null,
          ),
        ),
      ).toMatchObject({ status: 401 });
    }
    expect(
      await gatewayError(
        portalPasswordLogin(w.ctx({ ip: '198.51.100.99' }), { ...wrong, turnstile: 'human' }, null),
      ),
    ).toMatchObject({ status: 429, code: 'rate_limited' });
    // An unknown address hits the same limit after as many attempts.
    for (let i = 0; i < 10; i += 1) {
      await gatewayError(
        portalPasswordLogin(
          w.ctx({ ip: `192.0.2.${i}` }),
          { email: 'ghost@example.test', password: 'x', turnstile: 'human' },
          null,
        ),
      );
    }
    expect(
      await gatewayError(
        portalPasswordLogin(
          w.ctx({ ip: '192.0.2.200' }),
          { email: 'ghost@example.test', password: 'x', turnstile: 'human' },
          null,
        ),
      ),
    ).toMatchObject({ status: 429 });
  });

  it('refuses password sign-in when the portal turns it off', async () => {
    const w = await setup();
    await w.contact('ada@example.test');
    await w.op('portal.settings.update', {
      enabled: true,
      use_workspace_logo: true,
      password_login: false,
      completion_threshold: 0.9,
      turnstile: false,
    });
    expect(
      await gatewayError(
        portalPasswordLogin(w.ctx(), { email: 'ada@example.test', password: PASSWORD }, null),
      ),
    ).toMatchObject({ status: 403, code: 'password_login_disabled' });
    const session = await signIn(w, 'ada@example.test');
    expect(
      await gatewayError(changePortalPassword(w.ctx(), { password: PASSWORD }, session)),
    ).toMatchObject({
      status: 403,
      code: 'password_login_disabled',
    });
  });
});

describe('portal progress limit', () => {
  it('allows 120 calls a minute per contact, then a neutral 429', async () => {
    const w = await setup();
    for (let i = 0; i < 120; i += 1) await enforcePortalProgressRate(w.ctx(), 'contact_a');
    expect(await gatewayError(enforcePortalProgressRate(w.ctx(), 'contact_a'))).toMatchObject({
      status: 429,
      code: 'rate_limited',
    });
    await enforcePortalProgressRate(w.ctx(), 'contact_b');
    w.h.clock.advance(MINUTE);
    await enforcePortalProgressRate(w.ctx(), 'contact_a');
  });
});
