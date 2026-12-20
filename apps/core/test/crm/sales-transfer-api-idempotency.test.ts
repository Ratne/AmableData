import { describe, expect, it } from 'vitest';
import { app } from '../../src/app';
import { runCrmOp } from '../../src/crm/ops';
import type { Env } from '../../src/env';
import { createTestTenant } from './helpers';
import { addMember, createHarness, login, seedTenant, seedUser } from '../helpers/harness';

const BASE = '/api/v2/t/acme';

describe('sales transfer API idempotency authorization', () => {
  it('rechecks group scope before replaying single and batch transfer responses', async () => {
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
    const ownerUser = await seedUser(h, { email: 'transfer-idem-owner@example.test' });
    const managerUser = await seedUser(h, { email: 'transfer-idem-manager@example.test' });
    const sourceUser = await seedUser(h, { email: 'transfer-idem-source@example.test' });
    const targetUser = await seedUser(h, { email: 'transfer-idem-target@example.test' });
    await addMember(h, ownerUser.id, workspace.id, 'owner');
    await addMember(h, managerUser.id, workspace.id, 'sales');
    await addMember(h, sourceUser.id, workspace.id, 'sales');
    await addMember(h, targetUser.id, workspace.id, 'sales');
    const owner = await login(h, 'transfer-idem-owner@example.test');
    const manager = await login(h, 'transfer-idem-manager@example.test');

    const group = await owner.post(`${BASE}/sales/groups`, {
      name: 'Transfer replay group',
      mode: 'round_robin',
      members: [
        {
          user_id: managerUser.id,
          member_role: 'manager',
          active: true,
          round_robin: false,
          position: 0,
        },
        {
          user_id: sourceUser.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
        {
          user_id: targetUser.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 2,
        },
      ],
    });
    expect(group.status, JSON.stringify(group.body)).toBe(201);
    const groupId = String(group.body['id']);
    const enabled = await owner.patch(`${BASE}/sales/settings`, {
      enabled: true,
      default_group_id: groupId,
      version: 0,
    });
    expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);

    const singleContact = await owner.post(`${BASE}/contacts`, {
      given_name: 'Single transfer replay',
      owner_id: sourceUser.id,
    });
    const batchContact = await owner.post(`${BASE}/contacts`, {
      given_name: 'Batch transfer replay',
      owner_id: sourceUser.id,
    });
    expect(singleContact.status).toBe(201);
    expect(batchContact.status).toBe(201);

    const singlePath = `${BASE}/sales/contacts/${String(singleContact.body['id'])}/transfer`;
    const singleBody = {
      transfer_key: 'api-transfer-single-replay',
      expected_owner_id: sourceUser.id,
      new_owner_id: targetUser.id,
      group_id: groupId,
      reason: 'Coverage update',
    };
    const singleHeaders = { 'idempotency-key': 'api-transfer-single-http-replay' };
    const singleFirst = await manager.post(singlePath, singleBody, singleHeaders);
    expect(singleFirst.status, JSON.stringify(singleFirst.body)).toBe(200);
    expect(singleFirst.body['replayed']).toBe(false);

    const batchPath = `${BASE}/sales/transfers/batch`;
    const batchBody = {
      batch_key: 'api-transfer-batch-replay',
      new_owner_id: targetUser.id,
      group_id: groupId,
      rows: [
        {
          contact_id: String(batchContact.body['id']),
          expected_owner_id: sourceUser.id,
          reason: 'Coverage update',
        },
      ],
    };
    const batchHeaders = { 'idempotency-key': 'api-transfer-batch-http-replay' };
    const batchFirst = await manager.post(batchPath, batchBody, batchHeaders);
    expect(batchFirst.status, JSON.stringify(batchFirst.body)).toBe(200);
    expect(batchFirst.body['transferred']).toBe(1);

    const removedManager = await owner.patch(`${BASE}/sales/groups/${groupId}`, {
      version: group.body['version'],
      members: [
        {
          user_id: sourceUser.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
        {
          user_id: targetUser.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
      ],
    });
    expect(removedManager.status, JSON.stringify(removedManager.body)).toBe(200);

    const singleReplay = await manager.post(singlePath, singleBody, singleHeaders);
    expect(singleReplay.status).toBe(404);
    expect(singleReplay.headers.get('idempotent-replayed')).toBeNull();
    const batchReplay = await manager.post(batchPath, batchBody, batchHeaders);
    expect(batchReplay.status).toBe(200);
    expect(batchReplay.headers.get('idempotent-replayed')).toBeNull();
    expect(batchReplay.body['data']).toEqual([
      expect.objectContaining({ status: 'failed', code: 'not_found', replayed: false }),
    ]);
  });
});
