import { generateApiKey } from '@amable/auth';
import { expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { createShimD1 } from '../helpers/d1-shim';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp } from '../helpers/harness';
import { inspectableTenantDb } from './helpers';

const path = '/api/t/acme/forms/sensitive-mapping-estimate';
const action = 'forms.sensitive_mapping_estimate';
const below = 'meno di 5';

it('returns only grouped counts from SQLite, with a single audit entry and no session writes', async () => {
  const h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  const tenant = await seedTenant(h, 'acme');
  const other = await seedTenant(h, 'elsewhere');
  const owner = await seedUser(h, { email: 'owner@example.test' });
  await addMember(h, owner.id, tenant.id, 'owner');
  const browser = await login(h, owner.email);
  await stepUp(h, browser);
  const workspace = tenants.tenant(tenant.id);
  for (let i = 0; i < 6; i += 1) {
    workspace.op('customFields.create', {
      entity: 'contact',
      data: { key: `ordinary_${i}`, label: 'Synthetic ordinary target', type: 'TEXT' },
    });
    const definition = {
      fields: [
        { map_to: 'given_name', sensitive: true },
        { map_to: 'family_name', sensitive: true },
        { map_to: `custom.ordinary_${i}`, sensitive: true },
      ],
    };
    workspace.db.run(
      'INSERT INTO form_forms (id, name, definition, created_at, updated_at, archived_at) VALUES (?, ?, ?, 1, 200, ?)',
      `fixture-form-${i}`,
      'Synthetic old form',
      JSON.stringify(definition),
      i === 5 ? 210 : null,
    );
    for (const [kind, status, contactId, processedAt] of [
      ['before', 'processed', `synthetic-contact-${i}`, 100],
      ['since', 'processed', `synthetic-contact-${i}`, 200],
      ['pending', 'pending', `synthetic-contact-${i}`, 300],
      ['no-contact', 'processed', null, 300],
    ] as const) {
      workspace.db.run(
        `INSERT INTO form_submissions
          (id, form_id, status, ciphertext, contact_id, created_at, processed_at)
          VALUES (?, ?, ?, 'not-valid-ciphertext', ?, 10, ?)`,
        `${kind}-${i}`,
        `fixture-form-${i}`,
        status,
        contactId,
        processedAt,
      );
    }
  }
  workspace.op('customFields.create', {
    entity: 'contact',
    data: { key: 'vault', label: 'Synthetic sensitive target', type: 'TEXT', sensitive: true },
  });
  workspace.db.run(
    "INSERT INTO form_forms (id, name, definition, created_at, updated_at) VALUES ('safe', 'Safe form', ?, 1, 200)",
    JSON.stringify({
      fields: [
        { map_to: 'custom.vault', sensitive: true },
        { map_to: 'email', sensitive: false },
      ],
    }),
  );
  workspace.db.run(
    "INSERT INTO form_forms (id, name, definition, created_at, updated_at) VALUES ('old', 'Malformed old form', '{', 1, 200)",
  );
  for (let i = 0; i < 6; i += 1) {
    tenants
      .tenant(other.id)
      .db.run(
        "INSERT INTO form_forms (id, name, definition, created_at, updated_at) VALUES (?, 'Other form', ?, 1, 200)",
        `other-${i}`,
        JSON.stringify({ fields: [{ map_to: 'phone', sensitive: true }] }),
      );
  }
  await h.env.DB.prepare('UPDATE users SET last_tenant_id = ? WHERE id = ?')
    .bind(other.id, owner.id)
    .run();
  const oldSeenAt = h.clock.now - 15 * 60_000;
  await h.env.DB.prepare('UPDATE sessions SET last_seen_at = ? WHERE user_id = ?')
    .bind(oldSeenAt, owner.id)
    .run();
  const auditCount = () =>
    h.env.DB.prepare('SELECT COUNT(*) AS n FROM audit_log').first<number>('n');
  const before = await auditCount();

  const response = await browser.post(path);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.body).toEqual({
    destinations: [
      {
        destination: 'custom',
        forms: 6,
        submissions_before_last_edit: 6,
        submissions_since_last_edit: 6,
        distinct_contacts: 6,
        ordinary_custom_fields: 6,
      },
      {
        destination: 'standard',
        forms: 6,
        submissions_before_last_edit: 6,
        submissions_since_last_edit: 6,
        distinct_contacts: 6,
        ordinary_custom_fields: below,
      },
    ],
  });
  expect(await auditCount()).toBe((before ?? 0) + 1);
  expect(
    await h.env.DB.prepare(
      'SELECT tenant_id, actor_user_id, created_at, target, details FROM audit_log WHERE action = ?',
    )
      .bind(action)
      .first(),
  ).toMatchObject({
    tenant_id: tenant.id,
    actor_user_id: owner.id,
    created_at: h.clock.now,
    target: null,
    details: null,
  });
  expect(
    await h.env.DB.prepare('SELECT last_seen_at FROM sessions WHERE user_id = ?')
      .bind(owner.id)
      .first('last_seen_at'),
  ).toBe(oldSeenAt);
  expect(
    await h.env.DB.prepare('SELECT last_tenant_id FROM users WHERE id = ?')
      .bind(owner.id)
      .first('last_tenant_id'),
  ).toBe(other.id);
  expect((await browser.post(path.replace('acme', 'elsewhere'))).status).toBe(404);
});

it('masks empty groups and requires a recently stepped-up owner session', async () => {
  const h = await createHarness();
  h.env.TENANT_DB = inspectableTenantDb().namespace;
  const tenant = await seedTenant(h, 'acme');
  const owner = await seedUser(h, { email: 'owner@example.test' });
  await addMember(h, owner.id, tenant.id, 'owner');
  const browser = await login(h, owner.email);
  expect((await h.client().post(path)).status).toBe(401);
  expect(await browser.post(path)).toMatchObject({
    status: 403,
    body: { error: 'step_up_required' },
  });
  const adminUser = await seedUser(h, { email: 'admin@example.test' });
  await addMember(h, adminUser.id, tenant.id, 'admin');
  const admin = await login(h, adminUser.email);
  await stepUp(h, admin);
  expect((await admin.post(path)).status).toBe(403);
  const { key, hash, prefix } = await generateApiKey();
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    createdBy: owner.id,
    name: 'Synthetic settings key',
    hash,
    prefix,
    scopes: ['settings:manage'],
    now: h.clock.now,
  });
  expect((await h.client().post(path, undefined, { authorization: `Bearer ${key}` })).status).toBe(
    401,
  );
  expect(
    await h.env.DB.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?')
      .bind(action)
      .first('n'),
  ).toBe(0);
  await stepUp(h, browser);
  expect((await browser.post(path)).body).toEqual({
    destinations: ['custom', 'standard'].map((destination) => ({
      destination,
      forms: below,
      submissions_before_last_edit: below,
      submissions_since_last_edit: below,
      distinct_contacts: below,
      ordinary_custom_fields: below,
    })),
  });
});

it('makes no schema writes when the installation has not been initialized', async () => {
  const h = await createHarness();
  const { db, shim } = createShimD1();
  h.env.DB = db;
  expect(await h.client().post(path)).toMatchObject({
    status: 503,
    body: { error: 'estimate_requires_current_installation' },
  });
  expect(shim.sqlite.prepare('SELECT name FROM sqlite_schema').all()).toEqual([]);
});
