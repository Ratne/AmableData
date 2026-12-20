import { describe, expect, it } from 'vitest';
import { appTenantOps } from '../../src/apps/tenant-ops';
import type { BookInput } from '../../src/booking/bookings';
import { createTestTenant, outbox } from './helpers';
import { nextMonday, seedBooking, SOURCE } from '../booking/helpers';

const salesActor = (id: string) => ({
  type: 'user' as const,
  id,
  role: 'sales' as const,
  canReadSensitive: false,
});

describe('sales data erasure', () => {
  it('removes private email content and free-text call details but preserves activity counts', () => {
    const tenant = createTestTenant();
    const contact = tenant.op('contacts.create', {
      given_name: 'Ada',
      emails: [{ email: 'ada@example.com' }],
    });
    const tokenHash = 'c'.repeat(64);
    tenant.db.run(
      `INSERT INTO crm_sales_call_intents
        (id, intent_key, contact_id, seller_id, started_at, status, version, record_json, created_at, updated_at)
       VALUES ('intent-1', 'intent-1', ?, 'seller-a', 1, 'recorded', 1, '{"note":"private"}', 1, 1)`,
      contact.id,
    );
    tenant.db.run(
      `INSERT INTO crm_sales_calls
        (id, intent_id, contact_id, seller_id, started_at, recorded_at, outcome, duration_seconds, note, created_at)
       VALUES ('call-1', 'intent-1', ?, 'seller-a', 1, 2, 'answered', 60, 'private call note', 2)`,
      contact.id,
    );
    tenant.db.run(
      `INSERT INTO crm_sales_email_aliases
        (token_hash, request_key, request_id, contact_id, reply_address, expires_at, created_at)
       VALUES (?, 'email-request', 'request-1', ?, 'reply@example.com', 1000, 1)`,
      tokenHash,
      contact.id,
    );
    tenant.db.run(
      `INSERT INTO crm_sales_email_replies
        (id, token_hash, contact_id, from_email, subject, body_text, received_at, created_at)
       VALUES ('reply-1', ?, ?, 'lead@example.com', 'Private subject', 'Private body', 2, 2)`,
      tokenHash,
      contact.id,
    );
    tenant.db.run(
      `INSERT INTO crm_sales_email_drafts
        (id, contact_id, seller_id, subject, body_json, created_at, updated_at)
       VALUES ('draft-1', ?, 'seller-a', 'Private draft', '{"type":"doc"}', 1, 1)`,
      contact.id,
    );
    tenant.db.run(
      `INSERT INTO crm_sales_recordings
        (id, call_id, contact_id, seller_id, object_key, content_type, size_bytes, sha256,
         state, expires_at, created_at, updated_at)
       VALUES ('recording-1', 'call-1', ?, 'seller-a', 'sales-recordings/object-1', 'audio/wav', 48, ?, 'ready', 1000, 1, 1)`,
      contact.id,
      'd'.repeat(64),
    );
    tenant.db.run(
      `INSERT INTO crm_sales_assignment_history
        (id, contact_id, group_id, user_id, source_type, reason, started_at)
       VALUES ('history-erase', ?, NULL, 'seller-a', 'manual', 'private transfer reason', 1)`,
      contact.id,
    );
    tenant.db.run(
      `INSERT INTO crm_sales_assignment_requests
        (id, source_key, source_type, source_label, contact_id, state, received_at, created_at, updated_at,
         first_task_title)
       VALUES ('request-erase', 'erase-1', 'manual', 'private campaign label', ?, 'assigned', 1, 1, 1,
         'private task title')`,
      contact.id,
    );
    tenant.db.run(
      `INSERT INTO crm_tasks (id, title, description_json, contact_id, created_at, updated_at)
       VALUES ('task-erase', 'Follow up', '{"text":"private booking outcome"}', ?, 1, 1)`,
      contact.id,
    );

    appTenantOps['contacts.erase'](tenant.ctx(), { contactId: contact.id } as never);

    expect(tenant.db.all('SELECT request_key FROM crm_sales_email_aliases')).toEqual([]);
    expect(tenant.db.all('SELECT id FROM crm_sales_email_replies')).toEqual([]);
    expect(tenant.db.all('SELECT id FROM crm_sales_email_drafts')).toEqual([]);
    expect(
      tenant.db.all<{ note: string | null; duration_seconds: number }>(
        `SELECT note, duration_seconds FROM crm_sales_calls WHERE id = 'call-1'`,
      ),
    ).toEqual([{ note: null, duration_seconds: 60 }]);
    expect(
      tenant.db.all<{ status: string; record_json: string | null }>(
        `SELECT status, record_json FROM crm_sales_call_intents WHERE id = 'intent-1'`,
      ),
    ).toEqual([{ status: 'recorded', record_json: null }]);
    expect(
      tenant.db.all<{ object_key: string }>(
        `SELECT object_key FROM crm_sales_recordings WHERE id = 'recording-1'`,
      ),
    ).toEqual([{ object_key: 'sales-recordings/object-1' }]);
    expect(
      tenant.db.all<{ reason: string | null }>(
        `SELECT reason FROM crm_sales_assignment_history WHERE id = 'history-erase'`,
      ),
    ).toEqual([{ reason: '[erased]' }]);
    expect(
      tenant.db.all<{ source_label: string; first_task_title: string | null }>(
        `SELECT source_label, first_task_title FROM crm_sales_assignment_requests WHERE id = 'request-erase'`,
      ),
    ).toEqual([{ source_label: '[erased]', first_task_title: null }]);
    expect(
      tenant.db.all<{ title: string; description_json: string | null }>(
        `SELECT title, description_json FROM crm_tasks WHERE id = 'task-erase'`,
      ),
    ).toEqual([{ title: '[erased]', description_json: null }]);

    appTenantOps['contacts.erase'](tenant.ctx(), { contactId: contact.id } as never);
    expect(
      tenant.db.all<{ version: number }>(
        `SELECT version FROM crm_sales_call_intents WHERE id = 'intent-1'`,
      ),
    ).toEqual([{ version: 2 }]);
  });

  it('cancels a pending call intent during erasure', () => {
    const tenant = createTestTenant();
    const contact = tenant.op('contacts.create', { given_name: 'Pending' });
    tenant.db.run(
      `INSERT INTO crm_sales_call_intents
        (id, intent_key, contact_id, seller_id, started_at, status, version, record_json, created_at, updated_at)
       VALUES ('intent-open', 'open-1', ?, 'seller-a', 1, 'open', 1, NULL, 1, 1)`,
      contact.id,
    );

    appTenantOps['contacts.erase'](tenant.ctx(), { contactId: contact.id } as never);

    expect(
      tenant.db.all<{ status: string; version: number }>(
        `SELECT status, version FROM crm_sales_call_intents WHERE id = 'intent-open'`,
      ),
    ).toEqual([{ status: 'cancelled', version: 2 }]);
  });

  it('redacts transfer and host notes before returning the seller task list', () => {
    const tenant = createTestTenant();
    const manager = salesActor('seller-manager');
    const sellerA = salesActor('seller-a');
    const sellerB = salesActor('seller-b');
    const group = tenant.op('sales.groups.create', {
      name: 'Erasure team',
      mode: 'round_robin',
      members: [
        {
          user_id: manager.id,
          member_role: 'manager',
          active: true,
          round_robin: false,
          position: 0,
        },
        {
          user_id: sellerA.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
        {
          user_id: sellerB.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 2,
        },
      ],
    });
    tenant.op('sales.settings.update', {
      version: 0,
      enabled: true,
      default_group_id: group.id,
    });
    tenant.op('pipelines.create', { name: 'Erasure pipeline' });
    const { eventType } = seedBooking(tenant, { assignment: 'round_robin' });
    const start = nextMonday(tenant.clock.now, 9);
    const bookingInput: BookInput = {
      eventTypeId: eventType.id,
      start,
      timeZone: 'Europe/Rome',
      locale: 'it',
      invitee: {
        given_name: 'Ada',
        family_name: 'Lovelace',
        email: 'ada@example.test',
        phone: '',
      },
      answers: { topic: 'Sales' },
      source: SOURCE,
      visitorId: null,
      manageTokenHash: `erase-booking-${String(start)}`,
      externalBusy: {},
      channel: 'staff',
    };
    const booked = tenant.op('booking.book', bookingInput);
    const contactId = booked.booking.contact_id;
    if (contactId === null) throw new Error('booking should link a CRM contact');
    tenant.db.run(
      `UPDATE crm_appointments
          SET title = 'Private appointment title', description = 'Private appointment detail',
              location = 'Private location', attendees = '[{"email":"ada@example.test","name":"Ada"}]'
        WHERE id = ?`,
      booked.booking.appointment_id,
    );
    tenant.db.run(
      `UPDATE crm_opportunities SET lost_reason = 'Private lost reason', next_action = 'Private next action',
          next_action_at = 123 WHERE contact_id = ?`,
      contactId,
    );
    tenant.clock.now = start + 60 * 60_000;
    tenant.op(
      'sales.bookings.outcome.record',
      {
        booking_id: booked.booking.id,
        expected_version: 0,
        outcome: 'attended',
        note: 'Private host note',
      },
      salesActor('user_alice'),
    );
    tenant.op(
      'sales.contacts.transfer',
      {
        transfer_key: 'erase-transfer',
        contact_id: contactId,
        expected_owner_id: sellerA.id,
        new_owner_id: sellerB.id,
        group_id: group.id,
        reason: 'Private transfer reason',
      },
      manager,
    );
    const before = tenant.op('sales.tasks.list', { limit: 50 }, sellerB);
    expect(JSON.stringify(before)).toContain('Private host note');

    appTenantOps['contacts.erase'](tenant.ctx(), { contactId } as never);

    expect(
      tenant.db.all<{ reason: string }>(
        `SELECT reason FROM crm_sales_transfers WHERE contact_id = ?`,
        contactId,
      ),
    ).toEqual([{ reason: '[erased]' }]);
    expect(
      tenant.db.all<{ note: string | null }>(
        `SELECT note FROM crm_sales_booking_outcomes WHERE booking_id = ?`,
        booked.booking.id,
      ),
    ).toEqual([{ note: null }]);
    expect(
      tenant.db.all<{
        invitee_name: string;
        invitee_email: string;
        answers: string;
        manage_token_hash: string | null;
        referrer: string | null;
        page_url: string | null;
      }>(
        `SELECT invitee_name, invitee_email, answers, manage_token_hash, referrer, page_url
           FROM booking_bookings WHERE id = ?`,
        booked.booking.id,
      ),
    ).toEqual([
      {
        invitee_name: '',
        invitee_email: '',
        answers: '{}',
        manage_token_hash: null,
        referrer: null,
        page_url: null,
      },
    ]);
    expect(
      tenant.db.all<{
        title: string;
        description: string | null;
        location: string | null;
        attendees: string;
      }>(
        `SELECT title, description, location, attendees FROM crm_appointments WHERE id = ?`,
        booked.booking.appointment_id,
      ),
    ).toEqual([{ title: '[erased]', description: null, location: null, attendees: '[]' }]);
    expect(
      tenant.db.all<{
        lost_reason: string | null;
        next_action: string | null;
        next_action_at: number | null;
      }>(
        `SELECT lost_reason, next_action, next_action_at FROM crm_opportunities WHERE contact_id = ?`,
        contactId,
      ),
    ).toEqual([{ lost_reason: null, next_action: null, next_action_at: null }]);
    expect(JSON.stringify(tenant.op('sales.tasks.list', { limit: 50 }, sellerB))).not.toContain(
      'Private host note',
    );
    expect(JSON.stringify(tenant.op('sales.tasks.list', { limit: 50 }, sellerB))).not.toContain(
      'Private transfer reason',
    );
  });

  it('soft-deletes and restores a contact without removing sales history or sending messages', () => {
    const tenant = createTestTenant();
    const contact = tenant.op('contacts.create', {
      given_name: 'Restorable',
      owner_id: 'seller-a',
    });
    tenant.db.run(
      `INSERT INTO crm_sales_email_drafts
        (id, contact_id, seller_id, subject, body_json, created_at, updated_at)
       VALUES ('draft-restore', ?, 'seller-a', 'Saved draft', '{"type":"doc"}', 1, 1)`,
      contact.id,
    );

    tenant.op('contacts.delete', { id: contact.id });
    expect(() =>
      tenant.op(
        'sales.contacts.get',
        { id: contact.id },
        {
          type: 'user',
          id: 'seller-a',
          role: 'sales',
          canReadSensitive: false,
        },
      ),
    ).toThrow(/not_found/);
    tenant.op('contacts.restore', { id: contact.id });

    expect(tenant.op('contacts.get', { id: contact.id }).owner_id).toBe('seller-a');
    expect(
      tenant.db.all<{ subject: string }>(
        `SELECT subject FROM crm_sales_email_drafts WHERE contact_id = ?`,
        contact.id,
      ),
    ).toEqual([{ subject: 'Saved draft' }]);
    expect(outbox(tenant).map((event) => event.type)).toEqual([
      'contact.created',
      'contact.owner_assigned',
      'contact.deleted',
      'contact.restored',
    ]);
  });
});
