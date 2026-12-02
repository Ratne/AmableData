import { generateApiKey } from '@amable/auth';
import type { Activity, ContactJourney, EmailMessage } from '@amable/api-types';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeAnalyticsNamespace } from '../../../edge/test/helpers';
import { archiveTenant, type ArchiveDoStub } from '../../src/archive/scheduler';
import { insertApiKey } from '../../src/auth/store';
import type { Env } from '../../src/env';
import { FakeR2 } from '../backup/helpers';
import { fakeMailDbNamespace } from '../email/helpers';
import { inspectableTenantDb } from '../forms/helpers';
import { addMember, createHarness, login, seedTenant, seedUser } from '../helpers/harness';

const base = '/api/v2/t/acme';
const subject = 'Synthetic private rendered subject';
const messageId = 'synthetic-mail';
const eventId = 'synthetic-event';
const link = 'https://example.test/receipt';

type Page<T> = { data: T[] };

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('External fetch is forbidden in email read tests');
    }),
  );
});

afterEach(() => {
  try {
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

async function setup() {
  const h = await createHarness();
  const tenants = inspectableTenantDb();
  const mail = fakeMailDbNamespace();
  const r2 = new FakeR2();
  h.env.TENANT_DB = tenants.namespace;
  h.env.MAIL_DB = mail.namespace;
  h.env.FILES = r2.asBucket();
  h.env.ANALYTICS = new FakeAnalyticsNamespace(() => h.clock.now) as unknown as Env['ANALYTICS'];
  const tenant = await seedTenant(h, 'acme');
  const user = await seedUser(h, { email: 'owner@example.test' });
  await addMember(h, user.id, tenant.id, 'owner');
  const owner = await login(h, user.email);
  const contact = await owner.post(`${base}/contacts`, {
    given_name: 'Fixture',
    emails: [{ email: 'contact@example.test' }],
  });
  expect(contact.status).toBe(201);
  const contactId = String(contact.body.id);
  const crm = tenants.tenant(tenant.id);
  expect(
    crm.op('mail.recordEvents', {
      events: [
        {
          id: eventId,
          type: 'email.link_clicked',
          occurredAt: Date.UTC(2023, 5, 1),
          contactId,
          payload: { messageId, url: link },
          timeline: { subject },
        },
      ],
    }),
  ).toMatchObject({ recorded: 1 });
  mail.namespace.get(mail.namespace.idFromName(tenant.id));
  const world = mail.worlds.get(tenant.id)!;
  world.deps.db.run(
    `INSERT INTO mail_messages (id, request_id, contact_id, email, subject, status, source_type,
                                provider_message_id, attempts, click_count, sent_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'sent', 'single', ?, 1, 3, ?, ?, ?)`,
    messageId,
    'synthetic-request',
    contactId,
    'contact@example.test',
    subject,
    'synthetic-provider',
    h.clock.now,
    h.clock.now,
    h.clock.now,
  );
  const headers = async (canReadSensitive: boolean) => {
    const { key, hash, prefix } = await generateApiKey();
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      name: 'Email reading fixture',
      prefix,
      hash,
      scopes: [
        'contacts:read',
        'analytics:journey_read',
        ...(canReadSensitive ? ['contacts:read_sensitive' as const] : []),
      ],
      createdBy: user.id,
      now: h.clock.now,
    });
    return { authorization: `Bearer ${key}` };
  };
  const limited = await headers(false);
  const authorized = await headers(true);
  const operation = async <T>(
    id: string,
    path_params: Record<string, string>,
    sensitive = false,
  ): Promise<T> => {
    const res = await h.client().post(
      '/api/mcp/t/acme',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'call_operation', arguments: { id, path_params } },
      },
      sensitive ? authorized : limited,
    );
    expect(res.status).toBe(200);
    expect(res.body.result).toMatchObject({ isError: false });
    return JSON.parse((res.body.result as { content: [{ text: string }] }).content[0].text) as T;
  };
  const rest = async <T>(path: string): Promise<T> => {
    const res = await h.client().get(`${base}${path}`, limited);
    expect(res.status).toBe(200);
    return res.body as T;
  };
  const archive = async () => {
    const result = await archiveTenant(
      {
        bucket: r2.asBucket(),
        db: h.env.DB,
        stub: (id, database) =>
          database === 'tenant_db'
            ? (h.env.TENANT_DB.get(h.env.TENANT_DB.idFromName(id)) as unknown as ArchiveDoStub)
            : {
                archive: (op) =>
                  Promise.resolve({
                    ok: true as const,
                    value: op === 'purgeOutbox' ? { deleted: 0 } : [],
                  }),
              },
        now: () => h.clock.now,
      },
      tenant.id,
      h.clock.now + 30_000,
    );
    expect(result.complete).toBe(true);
  };
  return { contactId, operation, rest, archive };
}

it('withholds the rendered subject from MCP message list and detail only when permission is absent', async () => {
  const { contactId, operation, rest } = await setup();
  const list = await operation<Page<EmailMessage>>('email.get_contacts_id_emails', {
    id: contactId,
  });
  const detail = await operation<EmailMessage>('email.get_email_messages_id', { id: messageId });
  const visible = await rest<EmailMessage>(`/emailMessages/${messageId}`);
  expect(visible).toMatchObject({
    id: messageId,
    contact_id: contactId,
    status: 'sent',
    click_count: 3,
    subject,
  });
  expect(detail).toEqual({ ...visible, subject: null });
  expect(list.data).toEqual([detail]);
  expect(
    await operation<EmailMessage>('email.get_email_messages_id', { id: messageId }, true),
  ).toEqual(visible);
  expect(
    (await operation<Page<EmailMessage>>('email.get_contacts_id_emails', { id: contactId }, true))
      .data,
  ).toEqual([visible]);
  expect((await rest<Page<EmailMessage>>(`/contacts/${contactId}/emails`)).data).toEqual([visible]);
});

it.each(['', '/archive'] as const)(
  'withholds only the subject of email activities in MCP timeline%s',
  async (suffix) => {
    const { contactId, operation, rest, archive } = await setup();
    if (suffix === '/archive') await archive();
    const find = (page: Page<Activity>) => page.data.find((item) => item.id === eventId);
    const visible = find(await rest<Page<Activity>>(`/contacts/${contactId}/timeline${suffix}`));
    expect(visible?.data).toEqual({ subject, messageId, url: link, contactId });
    const id = `crm.get_contacts_id_timeline${suffix === '' ? '' : '_archive'}`;
    expect(find(await operation<Page<Activity>>(id, { id: contactId }))).toEqual({
      ...visible,
      data: { messageId, url: link, contactId },
    });
    expect(find(await operation<Page<Activity>>(id, { id: contactId }, true))).toEqual(visible);
  },
);

it('withholds the subject in the MCP analytics journey and keeps the link', async () => {
  const { contactId, operation, rest } = await setup();
  const operationId = 'analytics.get_analytics_contacts_contact_id_journey';
  const path = `/analytics/contacts/${contactId}/journey`;
  const item = (journey: ContactJourney) => journey.items.find(({ ref }) => ref === messageId);
  const visible = item(await rest<ContactJourney>(path));
  expect(visible).toMatchObject({ kind: 'email', title: 'link_clicked', detail: subject });
  expect(item(await operation<ContactJourney>(operationId, { contactId }))).toEqual({
    ...visible,
    detail: link,
  });
  expect(item(await operation<ContactJourney>(operationId, { contactId }, true))).toEqual(visible);
});
