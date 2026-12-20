import { describe, expect, it } from 'vitest';
import { runCrmOp } from '../../src/crm/ops';
import { createTestTenant } from './helpers';

describe('sales conversation scope', () => {
  it('scopes managers without exceeding D1 parameters in a full group', () => {
    const tenant = createTestTenant();
    const members = [
      {
        user_id: 'manager-100',
        member_role: 'manager' as const,
        active: true,
        round_robin: false,
        position: 0,
      },
      ...Array.from({ length: 99 }, (_, index) => ({
        user_id: `seller-${index}`,
        member_role: 'seller' as const,
        active: true,
        round_robin: true,
        position: index + 1,
      })),
    ];
    const group = tenant.op('sales.groups.create', {
      name: 'Maximum membership',
      mode: 'round_robin',
      members,
    });
    tenant.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    for (let index = 0; index < 99; index += 1) {
      const contact = tenant.op('contacts.create', {
        given_name: `Lead ${index}`,
        owner_id: `seller-${index}`,
      });
      tenant.db.run(
        `INSERT INTO conv_conversations
          (id, channel, app_id, channel_key, address, contact_id, status, assigned_to, unread,
           last_message_at, last_message_preview, last_direction, created_at, updated_at)
         VALUES (?, 'app:sms', 'app', 'sms', ?, ?, 'open', NULL, 1, 100, 'Hello', 'in', 100, 100)`,
        `conversation-${index}`,
        `+100000${index}`,
        contact.id,
      );
    }
    const manager = {
      type: 'user' as const,
      id: 'manager-100',
      role: 'sales' as const,
      canReadSensitive: false,
    };
    const services = { db: tenant.db, searchMode: tenant.mode, now: () => tenant.clock.now };

    const list = runCrmOp(services, manager, 'conversations.list', { limit: 200, me: manager.id });
    const counts = runCrmOp(services, manager, 'conversations.counts', { me: manager.id });

    expect(list.ok).toBe(true);
    expect(counts).toMatchObject({ ok: true, value: { open: 99, unread: 99 } });
    if (list.ok) expect((list.value as { data: unknown[] }).data).toHaveLength(99);
  });

  it('limits conversation lists, direct reads and new messages to owned contacts', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Sellers',
      mode: 'manual',
      members: [
        {
          user_id: 'seller-a',
          member_role: 'seller',
          active: true,
          round_robin: false,
          position: 0,
        },
        {
          user_id: 'seller-b',
          member_role: 'seller',
          active: true,
          round_robin: false,
          position: 1,
        },
        {
          user_id: 'manager',
          member_role: 'manager',
          active: true,
          round_robin: false,
          position: 2,
        },
      ],
    });
    tenant.op('sales.settings.update', {
      version: 0,
      enabled: true,
      default_group_id: group.id,
    });
    const own = tenant.op('contacts.create', {
      given_name: 'Own',
      owner_id: 'seller-a',
      emails: [{ email: 'own@example.test' }],
    });
    const other = tenant.op('contacts.create', {
      given_name: 'Other',
      owner_id: 'seller-b',
      emails: [{ email: 'other@example.test' }],
    });
    const insertConversation = (id: string, contactId: string, address: string) =>
      tenant.db.run(
        `INSERT INTO conv_conversations
          (id, channel, app_id, channel_key, address, contact_id, status, assigned_to, unread,
           last_message_at, last_message_preview, last_direction, created_at, updated_at)
         VALUES (?, 'app:email', 'app', 'email', ?, ?, 'open', NULL, 1, 100, 'Hello', 'in', 100, 100)`,
        id,
        address,
        contactId,
      );
    insertConversation('conversation-own', own.id, 'own@example.test');
    insertConversation('conversation-other', other.id, 'other@example.test');
    const seller = {
      type: 'user' as const,
      id: 'seller-a',
      role: 'sales' as const,
      canReadSensitive: false,
    };
    const manager = { ...seller, id: 'manager' };
    const services = { db: tenant.db, searchMode: tenant.mode, now: () => tenant.clock.now };

    const ownList = runCrmOp(services, seller, 'conversations.list', { limit: 50, me: 'seller-a' });
    expect(ownList).toMatchObject({ ok: true, value: { data: [{ id: 'conversation-own' }] } });
    expect(
      runCrmOp(services, seller, 'conversations.get', { id: 'conversation-other' }),
    ).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    expect(
      runCrmOp(services, seller, 'conversations.start', {
        appId: 'app',
        channelKey: 'email',
        addressField: 'email',
        contactId: other.id,
        text: 'Not for my contact',
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });

    const managerList = runCrmOp(services, manager, 'conversations.list', {
      limit: 50,
      me: 'manager',
    });
    expect(managerList).toMatchObject({
      ok: true,
      value: { data: [{ id: 'conversation-own' }, { id: 'conversation-other' }] },
    });
  });
});
