import { generateApiKey } from '@amable/auth';
import type { Permission } from '@amable/core';
import { expect } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { fakeCalendars, fakeEmailQueue, ROME } from '../booking/helpers';
import { inspectableTenantDb } from '../forms/helpers';
import { addMember, createHarness, login, seedTenant, seedUser } from '../helpers/harness';

export const bookingBase = '/api/v2/t/acme';

export async function setupBookingMcp(scopes: Permission[], policy?: string) {
  const h = await createHarness();
  const tenants = inspectableTenantDb(h.env);
  const calendars = fakeCalendars();
  const emails = fakeEmailQueue();
  h.env.TENANT_DB = tenants.namespace;
  h.env.BOOKING_CALENDAR = calendars.namespace;
  h.env.EMAIL_SEND = emails.queue;
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'booking-owner@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    name: 'Booking tool fixture',
    prefix,
    hash,
    scopes,
    createdBy: creator.id,
    now: h.clock.now,
    kind: 'agent',
    policy,
  });
  const owner = await login(h, creator.email);
  const client = h.client();
  const rpc = async (method: string, params = {}) => {
    const response = await client.post(
      '/api/mcp/t/acme',
      { jsonrpc: '2.0', id: 1, method, params },
      { authorization: `Bearer ${key}` },
    );
    expect(response.status).toBe(200);
    return response.body.result;
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await rpc('tools/call', { name, arguments: args })) as {
      isError: boolean;
      content: [{ text: string }];
    };
    return { isError: result.isError, data: JSON.parse(result.content[0].text) };
  };
  const createCalendar = async (hostUserId = creator.id) => {
    const calendar = await owner.post(`${bookingBase}/bookingCalendars`, {
      name: 'Fixture host',
      host_user_id: hostUserId,
      time_zone: ROME,
    });
    expect(calendar.status).toBe(201);
    return String(calendar.body.id);
  };
  return {
    h,
    tenant,
    key,
    owner,
    creator,
    call,
    rpc,
    createCalendar,
    emails,
    calendars,
    db: tenants.tenant(tenant.id).db,
    bookTenant: tenants.tenant(tenant.id),
  };
}
