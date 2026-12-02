import { updateEsignTemplateSchema } from '@amable/api-types';
import { describe, expect, it, vi } from 'vitest';
import { publishingOpenApiDocument } from '../../src/public/mount';
import { addMember, createHarness, login, seedTenant, seedUser } from '../helpers/harness';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));

describe('signature template settings PATCH', () => {
  it('updates the supplied settings and keeps the remaining settings and draft state', async () => {
    const h = await createHarness();
    const tenant = await seedTenant(h, 'acme');
    const user = await seedUser(h, { email: 'owner@acme.test' });
    await addMember(h, user.id, tenant.id, 'owner');
    const owner = await login(h, user.email);
    const collection = '/api/v2/t/acme/esignTemplates';
    const settings = {
      expire_days: null,
      email_subject: 'Original subject',
      email_message: 'Original message',
      locale: 'it',
      reminders: { enabled: false, first_after_days: 5, every_days: 7, max: 2 },
    };
    const created = await owner.post(collection, { name: 'Sample template', settings });
    expect(created.status).toBe(201);
    const path = `${collection}/${String(created.body['id'])}`;

    const subjectPatch = await owner.patch(path, { settings: { email_subject: 'New subject' } });
    expect(subjectPatch.status).toBe(200);
    const expected = { ...settings, require_otp: false, email_subject: 'New subject' };
    expect(subjectPatch.body['settings']).toEqual(expected);

    const reminderPatch = await owner.patch(path, { settings: { reminders: { max: 0 } } });
    expect(reminderPatch.status).toBe(200);
    const persisted = await owner.get(path);
    expect(persisted.status).toBe(200);
    expect(persisted.body).toMatchObject({
      status: 'draft',
      ready: false,
      settings: { ...expected, reminders: { ...settings.reminders, max: 0 } },
    });
  });

  it('validates partial settings without adding omitted keys', () => {
    const patch = { settings: { reminders: { enabled: false } } };
    expect(updateEsignTemplateSchema.parse(patch)).toEqual(patch);
    expect(updateEsignTemplateSchema.parse({ settings: {} })).toEqual({ settings: {} });
    expect(
      updateEsignTemplateSchema.safeParse({ settings: { reminders: { max: 11 } } }).success,
    ).toBe(false);
  });

  it('documents all supported page image upload types as binary bodies', () => {
    const document = publishingOpenApiDocument();
    const body =
      document.paths?.['/esignTemplates/{templateId}/pages/{page}/image']?.put?.requestBody;
    const binary = { schema: { type: 'string', format: 'binary' } };
    expect(body).toEqual({
      required: true,
      content: { 'image/webp': binary, 'image/png': binary, 'image/jpeg': binary },
    });
  });
});
