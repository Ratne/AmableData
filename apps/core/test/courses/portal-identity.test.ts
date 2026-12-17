import { updatePortalSettingsSchema } from '@amable/api-types';
import { AUTH_POLICY } from '@amable/auth';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestTenant, VIEWER_ACTOR, type TestTenant } from '../crm/helpers';
import { addSecondaryEmail } from '../../src/crm/contacts';
import { leadDefinition } from '../forms/helpers';
import {
  CLIENT,
  enablePortal,
  failure,
  login,
  newToken,
  seedContact,
  seedCourse,
  sha,
} from './portal-helpers';

/**
 * Student portal identity in the TenantDb (spec §5.4): settings, DC-1,
 * first binding and its refusals, single-use links, sessions (sliding and
 * absolute expiry), password state and rotation, admin views and resets.
 */

const MINUTE = 60_000;
const DAY = 86_400_000;

let t: TestTenant;
let tagId: string;

beforeEach(() => {
  t = createTestTenant();
  tagId = seedCourse(t).tagId;
  enablePortal(t);
});

const tokens = () =>
  t.db.all<{
    token_hash: string;
    contact_id: string;
    email_normalized: string;
    expires_at: number;
    used_at: number | null;
  }>(`SELECT token_hash, contact_id, email_normalized, expires_at, used_at FROM portal_tokens`);
const account = (contactId: string) =>
  t.db.all<{ email_normalized: string; locale: string | null }>(
    `SELECT email_normalized, locale FROM portal_accounts WHERE contact_id = ?`,
    contactId,
  )[0];
const issue = (email: string, token = newToken()) =>
  t.op('portal.link.issue', { email, token_hash: sha(token) });
const consume = (link: string, session = newToken(), previous: string | null = null) =>
  t.op('portal.link.consume', {
    token_hash: sha(link),
    session_token_hash: sha(session),
    previous_session_hash: previous === null ? null : sha(previous),
    client: CLIENT,
  });
const validate = (session: string, access = true) =>
  t.op('portal.session.validate', { token_hash: sha(session), access });

describe('portal settings', () => {
  it('starts disabled with the defaults and replaces every field on update', () => {
    const fresh = createTestTenant();
    expect(fresh.op('portal.settings.get', {})).toEqual({
      enabled: false,
      title: null,
      welcome: null,
      translations: {},
      primary_color: null,
      use_workspace_logo: true,
      default_locale: null,
      password_login: true,
      completion_threshold: 0.9,
      turnstile: false,
    });
    const saved = fresh.op(
      'portal.settings.update',
      updatePortalSettingsSchema.parse({
        enabled: true,
        title: '  Accademia  ',
        welcome: 'Benvenuti!\nBuona visione.',
        primary_color: '#AA00ff',
        default_locale: 'it',
        password_login: false,
        completion_threshold: 0.75,
        turnstile: true,
      }),
    );
    expect(saved).toMatchObject({
      enabled: true,
      title: 'Accademia',
      welcome: 'Benvenuti!\nBuona visione.',
      primary_color: '#aa00ff',
      default_locale: 'it',
      password_login: false,
      completion_threshold: 0.75,
      turnstile: true,
    });
    // A PUT without the optional fields clears them and restores the defaults.
    expect(
      fresh.op('portal.settings.update', updatePortalSettingsSchema.parse({ enabled: false })),
    ).toEqual(fresh.op('portal.settings.get', {}));
    expect(fresh.op('portal.settings.get', {})).toMatchObject({
      title: null,
      completion_threshold: 0.9,
      turnstile: false,
    });
  });

  it('validates colour, threshold, language and plain texts', () => {
    const bad = (input: Record<string, unknown>) =>
      updatePortalSettingsSchema.safeParse({ enabled: true, ...input }).success;
    expect(bad({ primary_color: '#abc' })).toBe(false);
    expect(bad({ primary_color: 'red' })).toBe(false);
    expect(bad({ completion_threshold: 0.49 })).toBe(false);
    expect(bad({ completion_threshold: 1.01 })).toBe(false);
    expect(bad({ completion_threshold: 0.5 })).toBe(true);
    expect(bad({ default_locale: 'fr' })).toBe(false);
    expect(bad({ title: 'x'.repeat(101) })).toBe(false);
    expect(bad({ title: 'Two\nlines' })).toBe(false);
    expect(bad({ welcome: 'x'.repeat(2001) })).toBe(false);
    expect(bad({ welcome: 'Line one\nLine two' })).toBe(true);
    expect(bad({ welcome: 'bell\u0007' })).toBe(false);
    expect(bad({ unknown: true })).toBe(false);
    expect(updatePortalSettingsSchema.safeParse({}).success).toBe(false);
  });

  it('falls back to the default for a stored value of the wrong shape', () => {
    t.db.run(`UPDATE tenant_meta SET value = '"maybe"' WHERE key = 'portal.enabled'`);
    t.db.run(`UPDATE tenant_meta SET value = '3' WHERE key = 'portal.completion_threshold'`);
    t.db.run(`UPDATE tenant_meta SET value = 'not json' WHERE key = 'portal.turnstile'`);
    expect(t.op('portal.settings.get', {})).toMatchObject({
      enabled: false,
      completion_threshold: 0.9,
      turnstile: false,
    });
  });

  it('reads settings saved before the texts per language, and only the valid stored ones', () => {
    const fresh = createTestTenant();
    fresh.op('portal.settings.update', updatePortalSettingsSchema.parse({ enabled: true }));
    // Settings saved by an older version have no row for the translations.
    fresh.db.run(`DELETE FROM tenant_meta WHERE key = 'portal.translations'`);
    expect(fresh.op('portal.settings.get', {}).translations).toEqual({});
    const stored = (value: string) => {
      fresh.db.run(
        `INSERT INTO tenant_meta (key, value) VALUES ('portal.translations', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        value,
      );
      return fresh.op('portal.settings.get', {}).translations;
    };
    for (const wrong of ['not json', '"en"', '[]', 'null', '3']) expect(stored(wrong)).toEqual({});
    expect(
      stored(
        JSON.stringify({
          en: { title: ' Academy ', welcome: 7 },
          es: 'Hola',
          it: { title: '', welcome: '' },
          de: { title: 'Akademie' },
          fr: null,
        }),
      ),
    ).toEqual({ en: { title: 'Academy', welcome: null } });
  });
});

describe('magic link issue (DC-1 and first binding)', () => {
  it('issues a 15-minute token, stored only as a hash, for the one eligible holder of a primary email', () => {
    const contact = seedContact(t, { email: 'Ada@Example.test', tagId, locale: 'it-IT' });
    const link = newToken();
    const issued = issue('  ADA@example.test ', link);
    expect(issued).toEqual({
      outcome: 'issued',
      contact_id: contact.id,
      email: 'ada@example.test',
      locale: 'it',
      first_name: 'Ada',
      expires_at: expect.any(Number),
    });
    const [row] = tokens();
    expect(row).toMatchObject({
      token_hash: sha(link),
      contact_id: contact.id,
      email_normalized: 'ada@example.test',
      used_at: null,
    });
    expect(row!.expires_at - t.clock.now).toBeGreaterThan(AUTH_POLICY.magicLinkTtlMs - 1000);
    expect(row!.expires_at - t.clock.now).toBeLessThanOrEqual(AUTH_POLICY.magicLinkTtlMs);
    expect(JSON.stringify(t.db.all(`SELECT * FROM portal_tokens`))).not.toContain(link);
    // No account until the link is consumed.
    expect(account(contact.id)).toBeUndefined();
  });

  it('sends nothing for unknown, ineligible, deleted, merged, secondary-only and disabled cases', () => {
    expect(issue('nobody@example.test')).toEqual({ outcome: 'unknown', contact_id: null });
    const untagged = seedContact(t, { email: 'untagged@example.test' });
    expect(issue('untagged@example.test')).toEqual({
      outcome: 'ineligible',
      contact_id: untagged.id,
    });
    const gone = seedContact(t, { email: 'gone@example.test', tagId });
    t.op('contacts.delete', { id: gone.id });
    expect(issue('gone@example.test')).toEqual({ outcome: 'unknown', contact_id: null });
    const target = seedContact(t, { email: 'target@example.test', tagId });
    const source = seedContact(t, { email: 'source@example.test', tagId });
    t.op('contacts.merge', { targetId: target.id, sourceIds: [source.id] });
    // The source address now belongs to the target, but as a secondary one.
    expect(issue('source@example.test')).toEqual({ outcome: 'unknown', contact_id: null });
    const secondary = t.op('contacts.create', {
      given_name: 'Bo',
      emails: [{ email: 'bo@example.test' }, { email: 'bo.alt@example.test' }],
      tag_ids: [tagId],
    });
    expect(issue('bo.alt@example.test')).toEqual({ outcome: 'unknown', contact_id: null });
    expect(issue('bo@example.test')).toMatchObject({ outcome: 'issued', contact_id: secondary.id });
    t.op('portal.settings.update', updatePortalSettingsSchema.parse({ enabled: false }));
    expect(issue('bo@example.test')).toEqual({ outcome: 'disabled', contact_id: null });
    expect(tokens()).toHaveLength(1);
  });

  it('refuses an ambiguous address (two contacts) and flags it to the admin', () => {
    const a = seedContact(t, { email: 'twin@example.test', tagId, name: 'A' });
    const b = seedContact(t, { email: 'twin@example.test', tagId, name: 'B' });
    expect(issue('twin@example.test')).toEqual({ outcome: 'ambiguous', contact_id: null });
    expect(tokens()).toHaveLength(0);
    expect(t.op('portal.contact.get', { contact_id: a.id }).ambiguous_email).toBe(true);
    expect(t.op('portal.contact.get', { contact_id: b.id }).ambiguous_email).toBe(true);
    // Fixed by the admin: the other contact gets another address.
    t.op('contacts.update', { id: b.id, data: { emails: [{ email: 'b@example.test' }] } });
    expect(t.op('portal.contact.get', { contact_id: a.id }).ambiguous_email).toBe(false);
    expect(issue('twin@example.test')).toMatchObject({ outcome: 'issued', contact_id: a.id });
  });

  it('logs in through the account address only: CRM email changes do not move a bound account', () => {
    const contact = seedContact(t, { email: 'old@example.test', tagId });
    login(t, 'old@example.test');
    t.op('contacts.update', { id: contact.id, data: { emails: [{ email: 'new@example.test' }] } });
    expect(issue('new@example.test')).toEqual({
      outcome: 'bound_elsewhere',
      contact_id: contact.id,
    });
    expect(issue('old@example.test')).toMatchObject({
      outcome: 'issued',
      contact_id: contact.id,
      email: 'old@example.test',
    });
    // An account keeps working while its contact may log in, wherever the CRM address went.
    t.op('contacts.removeTag', { id: contact.id, tagId });
    expect(issue('old@example.test')).toEqual({ outcome: 'ineligible', contact_id: contact.id });
  });

  it('writes the email in the account language, else the contact, portal default and workspace language', () => {
    const contact = seedContact(t, { email: 'lang@example.test', tagId });
    expect(issue('lang@example.test')).toMatchObject({ locale: 'en' });
    t.op('workspace.settings.update', { language: 'es' });
    expect(issue('lang@example.test')).toMatchObject({ locale: 'es' });
    enablePortal(t, { default_locale: 'it' });
    expect(issue('lang@example.test')).toMatchObject({ locale: 'it' });
    t.op('contacts.update', { id: contact.id, data: { preferred_locale: 'es-MX' } });
    expect(issue('lang@example.test')).toMatchObject({ locale: 'es' });
    const { session } = login(t, 'lang@example.test');
    t.op('portal.me.locale', { token_hash: sha(session), locale: 'en' });
    expect(issue('lang@example.test')).toMatchObject({ locale: 'en' });
  });
});

describe('magic link consume', () => {
  it('binds the account at the first use and is single use', () => {
    const contact = seedContact(t, { email: 'ada@example.test', tagId });
    const link = newToken();
    issue('ada@example.test', link);
    const session = newToken();
    const started = consume(link, session);
    expect(started).toMatchObject({ contact_id: contact.id, origin: 'link', bound: true });
    expect(started.absolute_expires_at - started.expires_at).toBe(
      AUTH_POLICY.sessionAbsoluteMs - AUTH_POLICY.sessionIdleMs,
    );
    expect(account(contact.id)).toEqual({ email_normalized: 'ada@example.test', locale: null });
    expect(tokens()[0]?.used_at).not.toBeNull();
    expect(failure(() => consume(link))).toMatchObject({ status: 401, code: 'unauthorized' });
    // The second link of a bound account logs in without binding again.
    expect(login(t, 'ada@example.test').started.bound).toBe(false);
    const stored = t.db.all<{
      token_hash: string;
      ip: string;
      user_agent: string;
      country: string;
    }>(
      `SELECT token_hash, ip, user_agent, country FROM portal_sessions WHERE contact_id = ? ORDER BY created_at LIMIT 1`,
      contact.id,
    )[0];
    expect(stored).toEqual({
      token_hash: sha(session),
      ip: CLIENT.ip,
      user_agent: CLIENT.user_agent,
      country: 'IT',
    });
  });

  it('refuses expired, unknown and malformed links the same way', () => {
    seedContact(t, { email: 'ada@example.test', tagId });
    const link = newToken();
    issue('ada@example.test', link);
    t.clock.now += AUTH_POLICY.magicLinkTtlMs;
    expect(failure(() => consume(link))).toMatchObject({
      status: 401,
      message: 'invalid or expired link',
    });
    expect(failure(() => consume(newToken()))).toMatchObject({
      status: 401,
      message: 'invalid or expired link',
    });
    expect(
      failure(() =>
        t.op('portal.link.consume', {
          token_hash: 'x',
          session_token_hash: sha('s'),
          client: CLIENT,
        }),
      ).status,
    ).toBe(400);
  });

  it('refuses a link when access, the address or the binding changed after it left', () => {
    const contact = seedContact(t, { email: 'ada@example.test', tagId });
    const lost = newToken();
    issue('ada@example.test', lost);
    t.op('contacts.removeTag', { id: contact.id, tagId });
    expect(failure(() => consume(lost)).status).toBe(401);
    t.op('contacts.applyTags', { id: contact.id, data: { tag_ids: [tagId] } });

    const moved = newToken();
    issue('ada@example.test', moved);
    t.op('contacts.update', {
      id: contact.id,
      data: { emails: [{ email: 'other@example.test' }] },
    });
    expect(failure(() => consume(moved)).status).toBe(401);
    expect(account(contact.id)).toBeUndefined();

    t.op('contacts.update', { id: contact.id, data: { emails: [{ email: 'ada@example.test' }] } });
    const twin = newToken();
    issue('ada@example.test', twin);
    const other = seedContact(t, { email: 'ada@example.test', tagId, name: 'Twin' });
    expect(failure(() => consume(twin)).status).toBe(401);
    t.op('contacts.delete', { id: other.id });

    // Deleting the contact drops its pending links: restoring it does not revive them.
    const beforeDelete = newToken();
    issue('ada@example.test', beforeDelete);
    t.op('contacts.delete', { id: contact.id });
    t.op('contacts.restore', { id: contact.id });
    expect(tokens().map((r) => r.token_hash)).not.toContain(sha(beforeDelete));
    expect(failure(() => consume(beforeDelete)).status).toBe(401);

    const beforeReset = newToken();
    issue('ada@example.test', beforeReset);
    login(t, 'ada@example.test');
    t.op('portal.contact.resetIdentity', { contact_id: contact.id });
    expect(failure(() => consume(beforeReset)).status).toBe(401);
  });

  it('ends the session the browser had and starts a new one', () => {
    seedContact(t, { email: 'ada@example.test', tagId });
    const first = login(t, 'ada@example.test');
    expect(validate(first.session).origin).toBe('link');
    const second = login(t, 'ada@example.test', first.session);
    expect(failure(() => validate(first.session)).status).toBe(401);
    expect(validate(second.session).session_id).toBe(second.started.session_id);
  });

  it('keeps the attacker of the "victim phone + attacker email" form out of the portal', () => {
    // The victim may log in (tag) and has no email: only a phone.
    const victim = seedContact(t, { phone: '+39 333 123 4567', tagId, name: 'Victim' });
    const form = t.op('forms.create', {
      name: 'Lead',
      definition: { ...leadDefinition(), crm: { update_policy: 'overwrite' } },
    });
    for (const [n, email] of ['attacker@example.test', 'attacker2@example.test'].entries()) {
      t.op('forms.storeSubmission', {
        id: `sub_attack_${n}`,
        formId: form.id,
        ciphertext: 'v1.opaque.opaque',
        visitorId: 'vis_12345678',
        country: 'IT',
        source: {
          utm_source: null,
          utm_medium: null,
          utm_campaign: null,
          utm_term: null,
          utm_content: null,
          referrer: '',
          page_url: 'https://www.example.com/',
          page_id: null,
        },
      });
      const applied = t.op('forms.applySubmission', {
        id: `sub_attack_${n}`,
        values: { first_name: 'Mallory', email, phone: '+39 333 123 4567' },
        tracking: {},
        meta: {
          page_url: '',
          referrer: '',
          landing_url: '',
          first_referrer: '',
          page_id: '',
          visitor_id: 'vis_12345678',
          locale: 'it',
          time_zone: 'Europe/Rome',
          viewport: '',
          fbp: '',
          fbc: '',
          ttp: '',
          ip: '',
          user_agent: '',
        },
      });
      expect(applied.contactId).toBe(victim.id);
    }
    const stored = t.op('contacts.get', { id: victim.id });
    expect(stored.emails.map((e) => [e.email, e.is_primary])).toEqual([
      ['attacker@example.test', false],
      ['attacker2@example.test', false],
    ]);
    // No link; the outcome (audited) tells the admin the address is only a secondary one.
    expect(issue('attacker@example.test')).toEqual({
      outcome: 'not_primary',
      contact_id: victim.id,
    });
    expect(issue('attacker2@example.test')).toEqual({
      outcome: 'not_primary',
      contact_id: victim.id,
    });
    expect(tokens()).toHaveLength(0);
    // Merged with a contact that has a primary address: that one leads, the attacker's stay secondary.
    const real = seedContact(t, { email: 'victim@example.test', name: 'Victim' });
    t.op('contacts.merge', { targetId: victim.id, sourceIds: [real.id] });
    expect(
      t.op('contacts.get', { id: victim.id }).emails.map((e) => [e.email, e.is_primary]),
    ).toEqual([
      ['victim@example.test', true],
      ['attacker@example.test', false],
      ['attacker2@example.test', false],
    ]);
    expect(issue('attacker@example.test')).toEqual({ outcome: 'unknown', contact_id: null });
    expect(issue('victim@example.test')).toMatchObject({
      outcome: 'issued',
      contact_id: victim.id,
    });
  });
});

describe('addresses kept secondary after a phone match (spec §5.4)', () => {
  const emails = (id: string) =>
    t.op('contacts.get', { id }).emails.map((e) => [e.email, e.is_primary]);
  const primaryEmail = (id: string) =>
    t.db.all<{ primary_email: string | null }>(
      `SELECT primary_email FROM crm_contacts WHERE id = ?`,
      id,
    )[0]?.primary_email;
  /** An eligible phone-only contact holding `addresses` as a form phone match leaves them. */
  const phoneMatched = (phone: string, ...addresses: string[]) => {
    const contact = seedContact(t, { phone, tagId, name: 'Victim' });
    t.db.transaction(() => {
      for (const address of addresses) addSecondaryEmail(t.ctx(), contact.id, address);
    });
    return contact;
  };
  const identify = (input: {
    email: string | null;
    phone?: string;
    visitor?: string;
    linked?: Record<string, string>;
  }) =>
    t.op('analytics.registerIdentities', {
      entries: [
        {
          v: 1,
          eid: newToken(),
          tenantId: 'tenant_1',
          siteId: 'st_aaaaaaaaaaaaaaaaaaaa',
          visitorId: input.visitor ?? null,
          ts: t.clock.now,
          source: 'identify',
          email: input.email,
          phone: input.phone ?? null,
          userId: null,
          profile: {},
        },
      ],
      ...(input.linked === undefined ? {} : { linked: input.linked }),
    });

  it('no CRM rewrite promotes them: an address added after, a new label, a removal', () => {
    const victim = phoneMatched('+39 333 000 0001', 'attacker@example.test');
    expect(t.op('portal.contact.get', { contact_id: victim.id }).link_blocked).toBe(
      'no_primary_email',
    );
    // What the contact page sends when the admin adds the student's own address at the end.
    t.op('contacts.update', {
      id: victim.id,
      data: { emails: [{ email: 'attacker@example.test' }, { email: 'victim@example.test' }] },
    });
    expect(emails(victim.id)).toEqual([
      ['victim@example.test', true],
      ['attacker@example.test', false],
    ]);
    expect(primaryEmail(victim.id)).toBe('victim@example.test');
    expect(issue('attacker@example.test')).toEqual({ outcome: 'unknown', contact_id: null });
    expect(issue('victim@example.test')).toMatchObject({
      outcome: 'issued',
      contact_id: victim.id,
    });
    expect(t.op('portal.contact.get', { contact_id: victim.id }).link_blocked).toBeNull();

    const relabelled = phoneMatched('+39 333 000 0002', 'mallory@example.test');
    t.op('contacts.update', {
      id: relabelled.id,
      data: { emails: [{ email: 'mallory@example.test', label: 'work' }] },
    });
    expect(emails(relabelled.id)).toEqual([['mallory@example.test', false]]);
    expect(primaryEmail(relabelled.id)).toBeNull();
    expect(issue('mallory@example.test')).toEqual({
      outcome: 'not_primary',
      contact_id: relabelled.id,
    });

    const trimmed = phoneMatched('+39 333 000 0003', 'eve@example.test', 'eve2@example.test');
    t.op('contacts.update', { id: trimmed.id, data: { emails: [{ email: 'eve@example.test' }] } });
    expect(emails(trimmed.id)).toEqual([['eve@example.test', false]]);
    expect(issue('eve@example.test')).toMatchObject({ outcome: 'not_primary' });
    expect(tokens().filter((row) => row.contact_id !== victim.id)).toHaveLength(0);
  });

  it('becomes primary only when the admin marks it so', () => {
    const student = phoneMatched('+39 333 000 0004', 'own@example.test');
    t.op('contacts.update', {
      id: student.id,
      data: { emails: [{ email: 'own@example.test', is_primary: true }] },
    });
    expect(emails(student.id)).toEqual([['own@example.test', true]]);
    expect(primaryEmail(student.id)).toBe('own@example.test');
    expect(issue('own@example.test')).toMatchObject({ outcome: 'issued', contact_id: student.id });
    // Marking a later address primary puts it first, also on a contact with a primary one.
    t.op('contacts.update', {
      id: student.id,
      data: {
        emails: [{ email: 'own@example.test' }, { email: 'alt@example.test', is_primary: true }],
      },
    });
    expect(emails(student.id)).toEqual([
      ['alt@example.test', true],
      ['own@example.test', false],
    ]);
  });

  it('merge: a primary of a source stays primary, a secondary never becomes one', () => {
    const target = phoneMatched('+39 333 000 0005', 'anna@example.test');
    const source = seedContact(t, { email: 'anna@example.test', tagId, name: 'Anna' });
    expect(issue('anna@example.test')).toMatchObject({ outcome: 'issued', contact_id: source.id });
    t.op('contacts.merge', { targetId: target.id, sourceIds: [source.id] });
    expect(emails(target.id)).toEqual([['anna@example.test', true]]);
    expect(primaryEmail(target.id)).toBe('anna@example.test');
    expect(issue('anna@example.test')).toMatchObject({ outcome: 'issued', contact_id: target.id });

    const a = phoneMatched('+39 333 000 0006', 'attacker@example.test');
    const b = phoneMatched('+39 333 000 0007', 'other@example.test');
    t.op('contacts.merge', { targetId: a.id, sourceIds: [b.id] });
    expect(emails(a.id)).toEqual([
      ['attacker@example.test', false],
      ['other@example.test', false],
    ]);
    expect(primaryEmail(a.id)).toBeNull();
    expect(issue('attacker@example.test')).toEqual({ outcome: 'not_primary', contact_id: a.id });
    expect(issue('other@example.test')).toEqual({ outcome: 'not_primary', contact_id: a.id });
  });

  it('keeps the tracker identify (by phone or linked visitor) out of the portal', () => {
    const victim = seedContact(t, { phone: '+39 333 000 0008', tagId, name: 'Victim' });
    const [byPhone] = identify({ email: 'attacker@example.test', phone: '+39 333 000 0008' });
    expect(byPhone?.contactId).toBe(victim.id);
    expect(emails(victim.id)).toEqual([['attacker@example.test', false]]);
    expect(issue('attacker@example.test')).toEqual({
      outcome: 'not_primary',
      contact_id: victim.id,
    });

    const linked = seedContact(t, { phone: '+39 333 000 0009', tagId, name: 'Linked' });
    const [byVisitor] = identify({
      email: 'mallory@example.test',
      visitor: 'vis_attacker',
      linked: { vis_attacker: linked.id },
    });
    expect(byVisitor?.contactId).toBe(linked.id);
    expect(emails(linked.id)).toEqual([['mallory@example.test', false]]);
    expect(issue('mallory@example.test')).toMatchObject({ outcome: 'not_primary' });

    // Form first, then an identify with another address: neither becomes primary.
    const chained = phoneMatched('+39 333 000 0010', 'first@example.test');
    identify({ email: 'second@example.test', phone: '+39 333 000 0010' });
    expect(emails(chained.id)).toEqual([
      ['first@example.test', false],
      ['second@example.test', false],
    ]);
    expect(issue('first@example.test')).toMatchObject({ outcome: 'not_primary' });
    expect(tokens()).toHaveLength(0);
  });
});

describe('accounts of deleted contacts', () => {
  it('a new contact with the address of a deleted one can sign in; the stale account goes', () => {
    const old = seedContact(t, { email: 'anna@example.test', tagId, name: 'Anna' });
    const first = login(t, 'anna@example.test');
    t.op('portal.password.set', {
      token_hash: sha(first.session),
      expected_hash: null,
      new_hash: '$argon2id$old-contact-hash-value',
      new_session_token_hash: sha(newToken()),
    });
    t.op('contacts.delete', { id: old.id });
    const again = seedContact(t, { email: 'anna@example.test', tagId, name: 'Anna' });
    expect(t.op('portal.contact.get', { contact_id: again.id })).toMatchObject({
      account: null,
      link_blocked: null,
    });
    // The account of the deleted contact no longer answers for the address.
    expect(t.op('portal.password.lookup', { email: 'anna@example.test' })).toEqual({
      contact_id: null,
      password_hash: null,
      allowed: false,
    });
    const { started } = login(t, 'anna@example.test');
    expect(started).toMatchObject({ contact_id: again.id, bound: true });
    expect(account(again.id)?.email_normalized).toBe('anna@example.test');
    expect(account(old.id)).toBeUndefined();
    expect(
      t.db.all(`SELECT contact_id FROM portal_credentials WHERE contact_id = ?`, old.id),
    ).toHaveLength(0);
    // Restored, the old contact has no account: its address is now ambiguous for the admin.
    t.op('contacts.restore', { id: old.id });
    expect(t.op('portal.contact.get', { contact_id: old.id })).toMatchObject({
      account: null,
      ambiguous_email: true,
    });
  });

  it('flags a contact whose primary email signs in to another live account', () => {
    const bound = seedContact(t, { email: 'old@example.test', tagId, name: 'A' });
    login(t, 'old@example.test');
    t.op('contacts.update', { id: bound.id, data: { emails: [{ email: 'new@example.test' }] } });
    const other = seedContact(t, { email: 'old@example.test', tagId, name: 'B' });
    expect(t.op('portal.contact.get', { contact_id: other.id })).toMatchObject({
      account: null,
      ambiguous_email: false,
      link_blocked: 'email_in_use',
    });
  });
});

describe('sessions', () => {
  it('slides the idle expiry at most once a minute and returns the account and contact', () => {
    const contact = seedContact(t, { email: 'ada@example.test', tagId, locale: 'es' });
    const { session, started } = login(t, 'ada@example.test');
    const info = validate(session);
    expect(info).toMatchObject({
      session_id: started.session_id,
      contact_id: contact.id,
      origin: 'link',
      account: { email: 'ada@example.test', locale: null, has_password: false },
      contact: { first_name: 'Ada', locale: 'es' },
    });
    const seen = () =>
      t.db.all<{ last_seen_at: number; expires_at: number }>(
        `SELECT last_seen_at, expires_at FROM portal_sessions WHERE id = ?`,
        started.session_id,
      )[0]!;
    const before = seen();
    t.clock.now += 30_000;
    validate(session);
    expect(seen()).toEqual(before);
    t.clock.now += MINUTE;
    validate(session);
    expect(seen().last_seen_at).toBeGreaterThan(before.last_seen_at);
    expect(seen().expires_at).toBeGreaterThan(before.expires_at);
  });

  it('expires after 7 idle days and after 30 days in any case', () => {
    seedContact(t, { email: 'ada@example.test', tagId });
    const idle = login(t, 'ada@example.test').session;
    const busy = login(t, 'ada@example.test').session;
    for (let day = 1; day <= 6; day += 1) {
      t.clock.now += DAY;
      validate(busy);
    }
    t.clock.now += DAY;
    expect(failure(() => validate(idle))).toMatchObject({
      status: 401,
      message: 'session_invalid',
    });
    // Used every day: still valid on day 29, refused once 30 days have passed since the login.
    for (let day = 8; day <= 30; day += 1) {
      expect(validate(busy).absolute_expires_at - t.clock.now).toBeGreaterThan(0);
      t.clock.now += DAY;
    }
    expect(failure(() => validate(busy))).toMatchObject({ status: 401 });
  });

  it('answers 403 when access is gone (401 once the contact is deleted) and when the portal is off', () => {
    const contact = seedContact(t, { email: 'ada@example.test', tagId });
    const { session } = login(t, 'ada@example.test');
    t.op('contacts.removeTag', { id: contact.id, tagId });
    expect(failure(() => validate(session))).toMatchObject({ status: 403, message: 'no_access' });
    // Ops of a single lesson check their own chain instead.
    expect(validate(session, false).contact_id).toBe(contact.id);
    enablePortal(t, { enabled: false });
    expect(failure(() => validate(session, false))).toMatchObject({
      status: 403,
      message: 'portal_disabled',
    });
    enablePortal(t);
    t.op('contacts.delete', { id: contact.id });
    expect(failure(() => validate(session, false)).status).toBe(401);
    expect(
      t.db.all(
        `SELECT 1 FROM portal_sessions WHERE contact_id = ? AND revoked_at IS NULL`,
        contact.id,
      ),
    ).toHaveLength(0);
    // Restoring the contact does not bring the sessions back.
    t.op('contacts.restore', { id: contact.id });
    expect(failure(() => validate(session, false)).status).toBe(401);
  });

  it('logs out one session and stores the language of the account', () => {
    const contact = seedContact(t, { email: 'ada@example.test', tagId });
    const a = login(t, 'ada@example.test').session;
    const b = login(t, 'ada@example.test').session;
    expect(t.op('portal.session.logout', { token_hash: sha(a) })).toEqual({
      contact_id: contact.id,
      email: 'ada@example.test',
    });
    expect(t.op('portal.session.logout', { token_hash: sha(a) })).toEqual({
      contact_id: null,
      email: null,
    });
    expect(failure(() => validate(a)).status).toBe(401);
    expect(t.op('portal.me.locale', { token_hash: sha(b), locale: 'it' })).toEqual({
      locale: 'it',
    });
    expect(account(contact.id)?.locale).toBe('it');
    expect(validate(b).account.locale).toBe('it');
    expect(
      failure(() => t.op('portal.me.locale', { token_hash: sha(b), locale: 'fr' as 'it' })).status,
    ).toBe(422);
    t.op('portal.me.locale', { token_hash: sha(b), locale: null });
    expect(account(contact.id)?.locale).toBeNull();
  });
});

describe('password', () => {
  const setPassword = (
    session: string,
    expected: string | null,
    hash: string,
    next = newToken(),
  ) => ({
    next,
    result: t.op('portal.password.set', {
      token_hash: sha(session),
      expected_hash: expected,
      new_hash: hash,
      new_session_token_hash: sha(next),
    }),
  });

  it('needs the current password unless none exists or the link session is younger than 15 minutes', () => {
    seedContact(t, { email: 'ada@example.test', tagId });
    const { session } = login(t, 'ada@example.test');
    const state = () => t.op('portal.password.state', { token_hash: sha(session) });
    expect(state()).toMatchObject({
      password_hash: null,
      current_required: false,
      password_login: true,
    });
    const { next } = setPassword(session, null, '$argon2id$v=19$m=256,t=1,p=1$first-hash');
    const fresh = () => t.op('portal.password.state', { token_hash: sha(next) });
    expect(fresh()).toMatchObject({
      password_hash: '$argon2id$v=19$m=256,t=1,p=1$first-hash',
      current_required: false,
    });
    t.clock.now += 15 * MINUTE;
    expect(fresh().current_required).toBe(true);
    // A password session always needs it.
    const pw = newToken();
    const lookup = t.op('portal.password.lookup', { email: 'ada@example.test' });
    t.op('portal.password.login', {
      email: 'ada@example.test',
      contact_id: lookup.contact_id!,
      password_hash: lookup.password_hash!,
      session_token_hash: sha(pw),
      client: CLIENT,
    });
    expect(t.op('portal.password.state', { token_hash: sha(pw) }).current_required).toBe(true);
  });

  it('rotates the session token, ends the other sessions and refuses a stale expected hash', () => {
    const contact = seedContact(t, { email: 'ada@example.test', tagId, locale: 'it' });
    const mine = login(t, 'ada@example.test');
    const other = login(t, 'ada@example.test');
    expect(
      failure(() =>
        setPassword(
          mine.session,
          '$argon2id$stale-hash-value-xx',
          '$argon2id$new-hash-value-xxxxx',
        ),
      ).status,
    ).toBe(409);
    const { next, result } = setPassword(mine.session, null, '$argon2id$new-hash-value-xxxxx');
    expect(result).toMatchObject({
      contact_id: contact.id,
      email: 'ada@example.test',
      locale: 'it',
      first_name: 'Ada',
      had_password: false,
      revoked_sessions: 1,
    });
    expect(failure(() => validate(mine.session)).status).toBe(401);
    expect(failure(() => validate(other.session)).status).toBe(401);
    expect(validate(next)).toMatchObject({
      session_id: mine.started.session_id,
      account: { has_password: true },
    });
    expect(
      setPassword(next, '$argon2id$new-hash-value-xxxxx', '$argon2id$third-hash-value-xx').result
        .had_password,
    ).toBe(true);
  });

  it('looks up the stored hash and whether the contact may log in, uniformly for unknown addresses', () => {
    const contact = seedContact(t, { email: 'ada@example.test', tagId });
    expect(t.op('portal.password.lookup', { email: 'nobody@example.test' })).toEqual({
      contact_id: null,
      password_hash: null,
      allowed: false,
    });
    const { session } = login(t, 'ada@example.test');
    expect(t.op('portal.password.lookup', { email: 'ADA@example.test' })).toEqual({
      contact_id: contact.id,
      password_hash: null,
      allowed: true,
    });
    setPassword(session, null, '$argon2id$stored-hash-value-xx');
    t.op('contacts.removeTag', { id: contact.id, tagId });
    // The lookup does not look at access (it would take longer than for an unknown address):
    // the hash comes back, the login below refuses.
    expect(t.op('portal.password.lookup', { email: 'ada@example.test' })).toEqual({
      contact_id: contact.id,
      password_hash: '$argon2id$stored-hash-value-xx',
      allowed: true,
    });
    const attempt = () =>
      t.op('portal.password.login', {
        email: 'ada@example.test',
        contact_id: contact.id,
        password_hash: '$argon2id$stored-hash-value-xx',
        session_token_hash: sha(newToken()),
        client: CLIENT,
      });
    expect(failure(attempt)).toMatchObject({ status: 401, message: 'invalid credentials' });
    t.op('contacts.applyTags', { id: contact.id, data: { tag_ids: [tagId] } });
    expect(attempt().origin).toBe('password');
    enablePortal(t, { password_login: false });
    expect(t.op('portal.password.lookup', { email: 'ada@example.test' }).allowed).toBe(false);
    expect(failure(attempt).status).toBe(401);
    expect(
      failure(() => t.op('portal.password.state', { token_hash: sha(newToken()) })).status,
    ).toBe(401);
  });

  it('refuses a new password when password sign-in is off', () => {
    seedContact(t, { email: 'ada@example.test', tagId });
    const { session } = login(t, 'ada@example.test');
    enablePortal(t, { password_login: false });
    expect(t.op('portal.password.state', { token_hash: sha(session) }).password_login).toBe(false);
    expect(
      failure(() => setPassword(session, null, '$argon2id$some-hash-value-xxx')),
    ).toMatchObject({
      status: 403,
      message: 'password_login_disabled',
    });
  });
});

describe('admin view and resets', () => {
  it('shows the account and sessions, network details only with contacts:read_sensitive', () => {
    const contact = seedContact(t, { email: 'ada@example.test', tagId });
    expect(t.op('portal.contact.get', { contact_id: contact.id })).toEqual({
      contact_id: contact.id,
      account: null,
      sessions: [],
      masked: false,
      ambiguous_email: false,
      eligible: true,
      link_blocked: null,
    });
    const { started } = login(t, 'ada@example.test');
    const full = t.op('portal.contact.get', { contact_id: contact.id });
    expect(full.account).toMatchObject({
      email: 'ada@example.test',
      has_password: false,
      locale: null,
    });
    expect(full.sessions).toEqual([
      expect.objectContaining({
        id: started.session_id,
        origin: 'link',
        device: 'Chrome on macOS',
        ip: CLIENT.ip,
        user_agent: CLIENT.user_agent,
        country: 'IT',
        revoked_at: null,
        active: true,
      }),
    ]);
    const masked = t.op('portal.contact.get', { contact_id: contact.id }, VIEWER_ACTOR);
    expect(masked.masked).toBe(true);
    expect(masked.sessions[0]).toMatchObject({
      ip: null,
      user_agent: null,
      country: null,
      device: 'Chrome on macOS',
    });
    expect(JSON.stringify(full)).not.toContain('token_hash');
    expect(failure(() => t.op('portal.contact.get', { contact_id: 'nope' })).status).toBe(404);
  });

  it('revokes every session and resets the identity so the next link binds again', () => {
    const contact = seedContact(t, { email: 'ada@example.test', tagId });
    const a = login(t, 'ada@example.test');
    login(t, 'ada@example.test');
    expect(t.op('portal.contact.revokeSessions', { contact_id: contact.id })).toEqual({
      revoked: 2,
      email: 'ada@example.test',
    });
    expect(t.op('portal.contact.revokeSessions', { contact_id: contact.id })).toEqual({
      revoked: 0,
      email: 'ada@example.test',
    });
    expect(failure(() => validate(a.session)).status).toBe(401);
    const b = login(t, 'ada@example.test');
    t.op('portal.password.set', {
      token_hash: sha(b.session),
      expected_hash: null,
      new_hash: '$argon2id$stored-hash-value-xx',
      new_session_token_hash: sha(newToken()),
    });
    issue('ada@example.test');
    t.op('contacts.update', {
      id: contact.id,
      data: { emails: [{ email: 'moved@example.test' }] },
    });
    // The audit address (D3): the unlinked sign-in address, not the new primary one.
    expect(t.op('portal.contact.resetIdentity', { contact_id: contact.id })).toEqual({
      unlinked: true,
      revoked_sessions: 1,
      email: 'ada@example.test',
    });
    for (const table of ['portal_accounts', 'portal_credentials', 'portal_tokens']) {
      expect(t.db.all(`SELECT 1 FROM ${table} WHERE contact_id = ?`, contact.id)).toHaveLength(0);
    }
    // Without an account: the primary email.
    expect(t.op('portal.contact.resetIdentity', { contact_id: contact.id })).toEqual({
      unlinked: false,
      revoked_sessions: 0,
      email: 'moved@example.test',
    });
    // The next binding follows the current primary email.
    expect(issue('ada@example.test')).toEqual({ outcome: 'unknown', contact_id: null });
    expect(login(t, 'moved@example.test').started.bound).toBe(true);
    expect(account(contact.id)?.email_normalized).toBe('moved@example.test');
    // No account and no email: nothing to show but the id in the details.
    const bare = t.op('contacts.create', { given_name: 'Bare' });
    expect(t.op('portal.contact.revokeSessions', { contact_id: bare.id })).toEqual({
      revoked: 0,
      email: null,
    });
  });
});

describe('contact lifecycle (GDPR)', () => {
  it('erases every portal row of the contact', () => {
    const contact = seedContact(t, { email: 'ada@example.test', tagId });
    const { session } = login(t, 'ada@example.test');
    t.op('portal.password.set', {
      token_hash: sha(session),
      expected_hash: null,
      new_hash: '$argon2id$stored-hash-value-xx',
      new_session_token_hash: sha(newToken()),
    });
    issue('ada@example.test');
    t.op('contacts.erase', { contactId: contact.id });
    for (const table of [
      'portal_accounts',
      'portal_credentials',
      'portal_tokens',
      'portal_sessions',
    ]) {
      expect(t.db.all(`SELECT 1 FROM ${table} WHERE contact_id = ?`, contact.id)).toHaveLength(0);
    }
  });

  it('moves the account to a merge target without one, otherwise drops the source account', () => {
    const target = seedContact(t, { email: 'target@example.test', tagId, name: 'Target' });
    const source = seedContact(t, { email: 'source@example.test', tagId, name: 'Source' });
    const s = login(t, 'source@example.test');
    t.op('portal.password.set', {
      token_hash: sha(s.session),
      expected_hash: null,
      new_hash: '$argon2id$source-hash-value-xx',
      new_session_token_hash: sha(newToken()),
    });
    issue('source@example.test');
    t.op('contacts.merge', { targetId: target.id, sourceIds: [source.id] });
    expect(account(target.id)?.email_normalized).toBe('source@example.test');
    expect(
      t.db.all(`SELECT password_hash FROM portal_credentials WHERE contact_id = ?`, target.id),
    ).toEqual([{ password_hash: '$argon2id$source-hash-value-xx' }]);
    for (const table of [
      'portal_accounts',
      'portal_credentials',
      'portal_tokens',
      'portal_sessions',
    ]) {
      expect(t.db.all(`SELECT 1 FROM ${table} WHERE contact_id = ?`, source.id)).toHaveLength(0);
    }
    // The moved account logs the target in.
    expect(login(t, 'source@example.test').started.contact_id).toBe(target.id);

    const other = seedContact(t, { email: 'other@example.test', tagId, name: 'Other' });
    login(t, 'other@example.test');
    t.op('contacts.merge', { targetId: target.id, sourceIds: [other.id] });
    expect(account(target.id)?.email_normalized).toBe('source@example.test');
    expect(
      t.db.all(`SELECT 1 FROM portal_accounts WHERE email_normalized = 'other@example.test'`),
    ).toHaveLength(0);
    expect(t.db.all(`SELECT 1 FROM portal_sessions WHERE contact_id = ?`, other.id)).toHaveLength(
      0,
    );
  });

  it('exports the account and sessions without hashes', () => {
    const contact = seedContact(t, { email: 'ada@example.test', tagId });
    const { session } = login(t, 'ada@example.test');
    const data = t.op('portal.contact.export', { contactId: contact.id });
    expect(data).toMatchObject({
      account: { email: 'ada@example.test', has_password: false, locale: null },
      sessions: [{ origin: 'link', ip: CLIENT.ip, country: 'IT', revoked_at: null }],
    });
    expect(JSON.stringify(data)).not.toContain(sha(session));
    expect(JSON.stringify(data)).not.toContain('token_hash');
    expect(t.op('portal.contact.export', { contactId: 'nope' })).toEqual({
      account: null,
      sessions: [],
      progress: { enrollments: [], lessons: [] },
    });
  });
});
