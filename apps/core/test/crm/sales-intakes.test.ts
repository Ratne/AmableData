import { describe, expect, it } from 'vitest';
import { runCrmOp } from '../../src/crm/ops';
import { createTestTenant, USER_ACTOR } from './helpers';

const intake = (contactId: string, overrides: Record<string, unknown> = {}) => ({
  source_key: `form:${contactId}:course-one`,
  source_type: 'form' as const,
  source_label: 'Richiesta form',
  contact_id: contactId,
  interest_key: 'course-one',
  opportunity_title: 'Corso uno',
  ...overrides,
});

describe('sales intake', () => {
  it('assigns round-robin atomically, reuses an open interest and keeps one contact owner', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Consulenza',
      mode: 'round_robin',
      members: [
        {
          user_id: 'seller-a',
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
        {
          user_id: 'seller-b',
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
      ],
    });
    tenant.op('sales.settings.update', {
      version: 0,
      enabled: true,
      default_group_id: group.id,
    });
    const pipeline = tenant.op('pipelines.create', { name: 'Sales intake' });
    const contact = tenant.op('contacts.create', {
      given_name: 'Elena',
      owner_id: null,
    });

    const first = tenant.op('sales.intake.create', intake(contact.id));
    expect(first).toMatchObject({ state: 'assigned', assigned_to: 'seller-a', existing: false });
    expect(first.task_id).toBeTruthy();
    expect(tenant.op('contacts.get', { id: contact.id }).owner_id).toBe('seller-a');
    expect(tenant.op('opportunities.get', { id: first.opportunity_id }).owner_id).toBe('seller-a');

    const replay = tenant.op('sales.intake.create', intake(contact.id));
    expect(replay).toMatchObject({
      opportunity_id: first.opportunity_id,
      assignment_request_id: first.assignment_request_id,
      task_id: first.task_id,
      existing: true,
    });

    const secondProduct = tenant.op(
      'sales.intake.create',
      intake(contact.id, {
        source_key: 'form:elena:course-two',
        interest_key: 'course-two',
        opportunity_title: 'Corso due',
        pipeline_id: pipeline.id,
      }),
    );
    expect(secondProduct.assigned_to).toBe('seller-a');
    expect(secondProduct.opportunity_id).not.toBe(first.opportunity_id);

    const repeatedInterest = tenant.op(
      'sales.intake.create',
      intake(contact.id, { source_key: 'tag:elena:course-one' }),
    );
    expect(repeatedInterest).toMatchObject({
      opportunity_id: first.opportunity_id,
      task_id: first.task_id,
      existing: true,
    });
    expect(
      tenant.db.all<{ count: number }>(
        'SELECT COUNT(*) AS count FROM crm_opportunities WHERE contact_id = ?',
        contact.id,
      )[0]?.count,
    ).toBe(2);
    expect(
      tenant.db.all<{ count: number }>(
        'SELECT COUNT(*) AS count FROM crm_tasks WHERE contact_id = ? AND deleted_at IS NULL',
        contact.id,
      )[0]?.count,
    ).toBe(2);

    const invalidStageContact = tenant.op('contacts.create', {
      given_name: 'Second lead',
      owner_id: null,
    });
    const wonStage = pipeline.stages.find(({ kind }) => kind === 'won');
    expect(wonStage).toBeDefined();
    const failed = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      USER_ACTOR,
      'sales.intake.create',
      intake(invalidStageContact.id, {
        pipeline_id: pipeline.id,
        stage_id: wonStage?.id,
      }),
    );
    expect(failed).toMatchObject({ ok: false, error: { code: 'validation_failed' } });

    const next = tenant.op(
      'sales.intake.create',
      intake(invalidStageContact.id, { pipeline_id: pipeline.id }),
    );
    expect(next.assigned_to).toBe('seller-b');
  });

  it('creates a hidden, unassigned queue item without a personal task', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Da assegnare',
      mode: 'queue',
      members: [
        {
          user_id: 'seller-a',
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
      ],
    });
    tenant.op('sales.settings.update', {
      version: 0,
      enabled: true,
      default_group_id: group.id,
    });
    const pipeline = tenant.op('pipelines.create', { name: 'Queue' });
    const contact = tenant.op('contacts.create', { given_name: 'Irene', owner_id: null });
    const created = tenant.op(
      'sales.intake.create',
      intake(contact.id, { pipeline_id: pipeline.id }),
    );

    expect(created).toMatchObject({ state: 'waiting', assigned_to: null, task_id: null });
    expect(tenant.op('contacts.get', { id: contact.id }).owner_id).toBeNull();
    expect(
      tenant.db.all<{ state: string; assigned_to: string | null }>(
        'SELECT state, assigned_to FROM crm_sales_assignment_requests WHERE id = ?',
        created.assignment_request_id,
      )[0],
    ).toEqual({ state: 'waiting', assigned_to: null });
    expect(
      tenant.db.all<{ count: number }>(
        'SELECT COUNT(*) AS count FROM crm_tasks WHERE contact_id = ?',
        contact.id,
      )[0]?.count,
    ).toBe(0);
  });

  it('rejects reusing a source key for a different product', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Direct',
      mode: 'round_robin',
      members: [
        {
          user_id: 'seller-a',
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
      ],
    });
    tenant.op('sales.settings.update', {
      version: 0,
      enabled: true,
      default_group_id: group.id,
    });
    tenant.op('pipelines.create', { name: 'Sales' });
    const contact = tenant.op('contacts.create', { given_name: 'Source', owner_id: null });
    const body = intake(contact.id);
    tenant.op('sales.intake.create', body);
    const conflicting = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      USER_ACTOR,
      'sales.intake.create',
      { ...body, interest_key: 'course-two' },
    );
    expect(conflicting).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
});
