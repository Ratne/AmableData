import { describe, expect, it } from 'vitest';
import { app } from '../../src/app';
import { runCrmOp } from '../../src/crm/ops';
import type { Env } from '../../src/env';
import { createTestTenant } from './helpers';
import { addMember, createHarness, login, ORIGIN, seedTenant, seedUser } from '../helpers/harness';

const BASE = '/api/v2/t/acme';

describe('sales call CSV permission revocation', () => {
  it('stops streaming before the next page when the seller membership is revoked', async () => {
    const h = await createHarness();
    const crm = createTestTenant();
    h.env.TENANT_DB = {
      idFromName: (name: string) => name,
      get: () => ({
        crm: (op: string, actor: Parameters<typeof runCrmOp>[1], input: unknown) =>
          Promise.resolve(
            structuredClone(
              runCrmOp(
                { db: crm.db, searchMode: crm.mode, now: () => h.clock.now },
                actor,
                op,
                input,
              ),
            ),
          ),
      }),
    } as unknown as Env['TENANT_DB'];

    const workspace = await seedTenant(h, 'acme');
    const ownerUser = await seedUser(h, { email: 'sales-csv-owner@example.test' });
    const sellerUser = await seedUser(h, { email: 'sales-csv-seller@example.test' });
    await addMember(h, ownerUser.id, workspace.id, 'owner');
    await addMember(h, sellerUser.id, workspace.id, 'sales');
    const seller = await login(h, 'sales-csv-seller@example.test');

    const group = crm.op('sales.groups.create', {
      name: 'CSV group',
      mode: 'round_robin',
      members: [
        {
          user_id: sellerUser.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
      ],
    });
    crm.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    const contact = crm.op('contacts.create', {
      given_name: 'CSV lead',
      owner_id: sellerUser.id,
    });
    for (let index = 0; index < 201; index += 1) {
      const id = `csv-call-${String(index).padStart(3, '0')}`;
      const intentId = `csv-intent-${String(index).padStart(3, '0')}`;
      const startedAt = h.clock.now + index;
      crm.db.run(
        `INSERT INTO crm_sales_call_intents
           (id, intent_key, contact_id, seller_id, group_id, started_at, status, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'recorded', 1, ?, ?)`,
        intentId,
        intentId,
        contact.id,
        sellerUser.id,
        group.id,
        startedAt,
        startedAt,
        startedAt,
      );
      crm.db.run(
        `INSERT INTO crm_sales_calls
           (id, intent_id, contact_id, seller_id, group_id, started_at, recorded_at, outcome,
            duration_seconds, version, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'answered', 60, 1, ?)`,
        id,
        intentId,
        contact.id,
        sellerUser.id,
        group.id,
        startedAt,
        startedAt,
        startedAt,
      );
    }

    const query = new URLSearchParams({
      from: '2026-01-01T00:00:00.000Z',
      to: '2027-01-01T00:00:00.000Z',
      page: '1',
      per_page: '200',
    });
    const response = await app.request(
      `${ORIGIN}${BASE}/sales/analytics/calls.csv?${query.toString()}`,
      {
        method: 'GET',
        headers: {
          origin: ORIGIN,
          'x-amable-csrf': '1',
          ...(seller.cookies.size > 0
            ? { cookie: [...seller.cookies].map(([key, value]) => `${key}=${value}`).join('; ') }
            : {}),
        },
      },
      h.env,
    );
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error('CSV stream body missing');
    const header = await reader.read();
    expect(new TextDecoder().decode(header.value)).toContain('duration_seconds_declared');
    const firstPage = await reader.read();
    const firstPageText = new TextDecoder().decode(firstPage.value);
    expect(firstPageText.split('\r\n').filter(Boolean)).toHaveLength(200);

    await h.env.DB.prepare('DELETE FROM memberships WHERE tenant_id = ? AND user_id = ?')
      .bind(workspace.id, sellerUser.id)
      .run();
    await expect(reader.read()).rejects.toMatchObject({
      message: expect.stringContaining('sales report access revoked'),
    });
  });
});
