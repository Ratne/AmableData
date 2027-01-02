import type { AnalyticsNamespace } from '@amable/app-edge/analytics';
import { monotonicFactory } from 'ulid';
import { describe, expect, it } from 'vitest';
import { ev, FakeAnalyticsNamespace, siteInit, T0 } from '../../../edge/test/helpers';
import { syncTenant, type SyncPorts } from '../../src/analytics/sync';
import type { CrmOpName } from '../../src/crm/ops';
import { createTestTenant } from '../crm/helpers';

const TENANT = 'tenant_1';
const SITE = 'st_aaaaaaaaaaaaaaaaaaaa';
const MIN = 60_000;
const DAY = 86_400_000;

describe('CRM → analytics identity keys', () => {
  it('sends the emails and phones of linked contacts, merging the visitor with an earlier device', async () => {
    const clock = { now: T0 + 3 * DAY };
    const ns = new FakeAnalyticsNamespace(() => clock.now);
    const t = createTestTenant();
    const nextId = monotonicFactory();
    const site = ns.store(`site:${SITE}`);
    site.initSite(siteInit());
    ns.store(`tenant:${TENANT}`).indexAdd(SITE);
    const ports: SyncPorts = {
      ns: ns as unknown as AnalyticsNamespace,
      crm: <T>(op: string, input: unknown) =>
        Promise.resolve(structuredClone(t.op(op as CrmOpName, input as never)) as T),
      engine: null,
      contactTokenSecrets: [],
      deliverAlert: () => Promise.resolve([]),
      now: () => clock.now,
    };

    // Day 0: anonymous click and phone opt-in on the phone browser.
    site.ingest([ev({ vid: 'v-mobile', sid: 's-m', ts: T0, firstSeen: T0 })], []);
    site.recordTouch({
      id: 'hit_1',
      ts: T0,
      visitor_id: 'v-mobile',
      session_id: 's-m',
      funnel_id: 'fg_1',
      node_id: 'n1',
      traffic_source_id: 'ts_paid',
      kind: 'entrance',
    });
    site.ingest(
      [
        ev({
          vid: 'v-mobile',
          sid: 's-m',
          ts: T0 + MIN,
          type: 'identify',
          identity: {
            userId: null,
            email: null,
            name: null,
            traits: { phone: '+39 333 123 4567' },
          },
        }),
      ],
      [],
    );
    // Day 3: the desktop visitor submits a form; the CRM contact holds the same phone.
    site.ingest([ev({ vid: 'v-desktop', sid: 's-d', ts: clock.now, firstSeen: clock.now })], []);
    const contact = t.op('contacts.create', {
      given_name: 'Mario',
      emails: [{ email: 'Mario@Example.com' }],
      phones: [{ number: '+39 333 1234567' }],
    });
    t.db.run(
      `INSERT INTO crm_outbox (id, type, payload, actor_type, actor_id, occurred_at) VALUES (?, 'form.submitted', ?, 'system', NULL, ?)`,
      nextId(clock.now),
      JSON.stringify({
        formId: 'f1',
        submissionId: 'sub1',
        contactId: contact.id,
        visitorId: 'v-desktop',
        fields: {},
        source: {},
        contactCreated: true,
      }),
      clock.now,
    );

    // The form links the desktop; the phone hash of the mobile identify resolves to the same contact.
    expect(await syncTenant(ports, TENANT)).toMatchObject({ linked: 2 });
    expect(
      site
        .findVisitorsByKey('phone', '+393331234567')
        .map((k) => k.visitor_id)
        .sort(),
    ).toEqual(['v-desktop', 'v-mobile']);
    expect(
      site
        .findVisitorsByKey('email', 'mario@example.com')
        .map((k) => k.visitor_id)
        .sort(),
    ).toEqual(['v-desktop', 'v-mobile']);
    expect(JSON.stringify(site.listIdentityKeys('v-desktop'))).not.toContain('mario@');
    expect(site.resolveVisitorGroup('v-desktop')).toEqual(['v-mobile', 'v-desktop']);
    expect(
      site
        .listTouchesByVisitor(site.resolveVisitorGroup('v-desktop'))
        .map((x) => x.traffic_source_id),
    ).toEqual(['ts_paid']);
    const journey = site.contactActivity(contact.id, 50);
    // Both devices are linked to the contact directly (none only through the merge).
    expect([...(journey?.visitor_ids ?? [])].sort()).toEqual(['v-desktop', 'v-mobile']);
    expect(journey?.merged_visitor_ids).toEqual([]);
    expect(journey?.funnel_touches?.map((x) => x.id)).toEqual(['hit_1']);
  });

  it('a form sent after the tracker read its email proves who the visitor is', async () => {
    const clock = { now: T0 + 3 * DAY };
    const ns = new FakeAnalyticsNamespace(() => clock.now);
    const t = createTestTenant();
    const nextId = monotonicFactory();
    const site = ns.store(`site:${SITE}`);
    site.initSite(siteInit());
    const registry = ns.store(`tenant:${TENANT}`);
    registry.indexAdd(SITE);
    const ports: SyncPorts = {
      ns: ns as unknown as AnalyticsNamespace,
      crm: <T>(op: string, input: unknown) =>
        Promise.resolve(structuredClone(t.op(op as CrmOpName, input as never)) as T),
      engine: null,
      contactTokenSecrets: [],
      deliverAlert: () => Promise.resolve([]),
      now: () => clock.now,
    };
    const contact = t.op('contacts.create', {
      given_name: 'Ada',
      emails: [{ email: 'ada@example.com' }],
    });
    const linked = () =>
      t.db.all(
        `SELECT 1 FROM crm_activities WHERE type = 'web.linked' AND contact_id = ?`,
        contact.id,
      ).length;
    const visit = ev({ vid: 'v1', sid: 's1', ts: clock.now, firstSeen: clock.now });
    site.ingest([visit], []);
    site.ingest(
      [
        ev({
          vid: 'v1',
          sid: 's1',
          ts: clock.now + 1000,
          type: 'identify',
          identity: { userId: null, email: 'ada@example.com', name: null, traits: null },
        }),
      ],
      [],
    );
    await syncTenant(ports, TENANT);
    expect(registry.contactsOfVisitors(['v1'])).toMatchObject([
      { contactId: contact.id, source: 'identify' },
    ]);
    expect(linked()).toBe(1);

    clock.now += MIN;
    t.db.run(
      `INSERT INTO crm_outbox (id, type, payload, actor_type, actor_id, occurred_at) VALUES (?, 'form.submitted', ?, 'system', NULL, ?)`,
      nextId(clock.now),
      JSON.stringify({
        formId: 'f1',
        submissionId: 'sub1',
        contactId: contact.id,
        visitorId: 'v1',
        fields: {},
        source: {},
        contactCreated: false,
      }),
      clock.now,
    );
    // The visitor is not new: only its proof changes, and the timeline says nothing twice.
    expect(await syncTenant(ports, TENANT)).toMatchObject({ outboxEvents: 1, linked: 0 });
    expect(registry.contactsOfVisitors(['v1'])).toMatchObject([
      { contactId: contact.id, source: 'form' },
    ]);
    expect(linked()).toBe(1);
  });
});
