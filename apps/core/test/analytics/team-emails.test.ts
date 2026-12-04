import type { AnalyticsNamespace } from '@amable/app-edge/analytics';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAnalyticsNamespace } from '../../../edge/test/helpers';
import { adsSyncPorts } from '../../src/analytics/ads-sync';
import { syncPorts } from '../../src/analytics/runtime';
import type { AlertDelivery } from '../../src/analytics/sync';
import { SYSTEM_ACTOR } from '../../src/crm/context';
import { addMember, createHarness, seedTenant, seedUser, type Harness } from '../helpers/harness';

/** Notification emails to the workspace's own team follow the workspace language. */

let h: Harness;
let ns: AnalyticsNamespace;
let tenantId: string;

beforeEach(async () => {
  h = await createHarness();
  ns = new FakeAnalyticsNamespace(() => h.clock.now) as unknown as AnalyticsNamespace;
  tenantId = (await seedTenant(h, 'acme')).id;
  for (const [email, role] of [['owner@example.com', 'owner'], ['admin@example.com', 'admin']] as const) {
    await addMember(h, (await seedUser(h, { email, mfa: null })).id, tenantId, role);
  }
});

const setLanguage = (language: string) =>
  h.env.TENANT_DB.get(h.env.TENANT_DB.idFromName(tenantId)).crm('workspace.settings.update', SYSTEM_ACTOR, { language });

/** Calls of `workspace.settings.get`, optionally failing. */
function watchSettings(fail = false) {
  const reads = vi.fn<() => void>();
  const real = h.env.TENANT_DB;
  h.env.TENANT_DB = {
    idFromName: (name: string) => real.idFromName(name),
    get: (id: DurableObjectId) => ({
      crm: (op: string, ...rest: [never, never]) => {
        if (op === 'workspace.settings.get') {
          reads();
          if (fail) return Promise.reject(new Error('tenant unavailable'));
        }
        return real.get(id).crm(op, ...rest);
      },
    }),
  } as unknown as Harness['env']['TENANT_DB'];
  return reads;
}

const goalAlert = (payload: Partial<AlertDelivery['payload']> = {}) =>
  syncPorts(h.env, ns, tenantId).deliverAlert({
    tenantId,
    site: { id: 'st_1', name: 'Tienda & Co' },
    alert: {
      id: 'al_1',
      name: 'Altas',
      goal: 'signup',
      enabled: true,
      emailRecipients: ['owner@example.com', 'admin@example.com'],
      webhookUrl: null,
      webhookSecret: null,
      lastTriggeredAt: null,
    },
    payload: {
      type: 'analytics.goal_alert',
      alert_id: 'al_1',
      site_id: 'st_1',
      goal: 'signup',
      count: 2,
      first_at: '2026-10-15T12:00:00.000Z',
      last_at: '2026-10-15T12:05:00.000Z',
      visitor_ids: ['v'],
      test: false,
      ...payload,
    },
  });

const adsAlert = () =>
  adsSyncPorts(h.env, ns).notify({
    tenantId,
    site: { id: 'st_1', name: 'Tienda & Co' },
    connection: {
      id: 'adc_1',
      platform: 'meta',
      account_id: 'act_1',
      account_name: 'Cuenta "A"',
      currency: 'EUR',
      status: 'auth_expired',
      last_sync_at: null,
      last_error: null,
      created_at: 0,
    },
    reason: 'auth_expired',
  });

describe('goal alert email', () => {
  it('is in Spanish when the workspace is, read once for every recipient', async () => {
    await setLanguage('es');
    const reads = watchSettings();
    expect(await goalAlert()).toEqual([{ channel: 'email', ok: true }]);
    expect(h.emails.map((e) => e.to)).toEqual(['owner@example.com', 'admin@example.com']);
    expect(reads).toHaveBeenCalledTimes(1);
    const email = h.emails[0];
    expect(email).toMatchObject({ locale: 'es', subject: '[amabledata] signup en Tienda & Co' });
    expect(email?.html).toContain('lang="es"');
    expect(email?.html).toContain('Tienda &amp; Co (alerta &quot;Altas&quot;)');
    expect(email?.text).toContain('El objetivo "signup" se completó 2 veces en Tienda & Co (alerta "Altas").');
    expect(email?.text).toContain('Primera vez: 2026-10-15T12:00:00.000Z');
    expect(email?.text).toContain('Abrir amabledata');

    await goalAlert({ count: 1 });
    expect(h.emails.at(-1)?.text).toContain('se completó 1 vez en');
    await goalAlert({ count: 0, test: true });
    expect(h.emails.at(-1)).toMatchObject({ subject: '[amabledata] Prueba: Altas' });
    expect(h.emails.at(-1)?.text).toContain('Alerta de prueba "Altas" para el objetivo "signup" en Tienda & Co.');
  });

  it('is in Italian when the workspace is', async () => {
    await setLanguage('it');
    await goalAlert();
    expect(h.emails[0]).toMatchObject({ locale: 'it', subject: '[amabledata] signup su Tienda & Co' });
    expect(h.emails[0]?.text).toContain('L\'obiettivo "signup" è stato completato 2 volte su Tienda & Co (avviso "Altas").');
  });

  it.each([['not set', false], ['not readable', true]])('is in English when the language is %s', async (_, fail) => {
    if (fail) {
      await setLanguage('es');
      watchSettings(true);
    }
    expect(await goalAlert()).toEqual([{ channel: 'email', ok: true }]);
    expect(h.emails).toHaveLength(2);
    expect(h.emails[0]).toMatchObject({ locale: 'en', subject: '[amabledata] signup on Tienda & Co' });
    expect(h.emails[0]?.html).toContain('lang="en"');
    expect(h.emails[0]?.text).toContain('Goal "signup" was completed 2 times on Tienda & Co (alert "Altas").');
  });
});

describe('ad account email', () => {
  it('is in Spanish when the workspace is, read once for every recipient', async () => {
    await setLanguage('es');
    const reads = watchSettings();
    await adsAlert();
    expect(h.emails).toHaveLength(2);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(h.emails[0]).toMatchObject({
      locale: 'es',
      subject: '[amabledata] Vuelve a conectar la cuenta publicitaria de Meta en Tienda & Co',
    });
    expect(h.emails[0]?.html).toContain('lang="es"');
    expect(h.emails[0]?.html).toContain('&quot;Cuenta &quot;A&quot;&quot;');
    expect(h.emails[0]?.text).toContain('Hay que volver a conectar la cuenta publicitaria de Meta "Cuenta "A"" de Tienda & Co');
  });

  it.each([['not set', false], ['not readable', true]])('is in English when the language is %s', async (_, fail) => {
    if (fail) {
      await setLanguage('es');
      watchSettings(true);
    }
    await adsAlert();
    expect(h.emails).toHaveLength(2);
    expect(h.emails[0]).toMatchObject({ locale: 'en', subject: '[amabledata] Reconnect meta ads on Tienda & Co' });
    expect(h.emails[0]?.text).toContain(
      'The meta ad account "Cuenta "A"" of Tienda & Co needs to be reconnected: its authorization expired or was revoked. Spend sync is paused until then.',
    );
  });
});
