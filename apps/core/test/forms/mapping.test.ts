import type { Form } from '@amable/api-types';
import type { FormFieldInput } from '@amable/forms';
import type { SubmissionContent } from '../../src/forms/submissions';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestTenant, outbox, type TestTenant } from '../crm/helpers';
import { leadDefinition } from './helpers';

let t: TestTenant;
let tagId: string;
let leadSourceId: string;
let form: Form;
let seq = 0;

function content(values: SubmissionContent['values'], tracking: Record<string, string> = {}): SubmissionContent {
  return {
    values,
    tracking,
    meta: {
      page_url: 'https://www.example.com/landing?utm_source=google',
      referrer: 'https://google.com/',
      landing_url: '',
      first_referrer: '',
      page_id: '',
      visitor_id: 'vis_12345678',
      locale: 'it',
      time_zone: 'Europe/Rome',
      viewport: '',
      fbp: '',
      fbc: '',
      ttp: '',
      ip: '',
      user_agent: '',
    },
  };
}

/** Stores a pending submission (opaque ciphertext: the DO never decrypts) and applies it. */
function submit(
  values: SubmissionContent['values'],
  tracking: Record<string, string> = {},
  formId = form.id,
  ordinaryValueKeys?: string[],
) {
  seq += 1;
  const id = `sub_${String(seq).padStart(4, '0')}`;
  t.op('forms.storeSubmission', {
    id,
    formId,
    ciphertext: 'v1.opaque.opaque',
    visitorId: 'vis_12345678',
    country: 'IT',
    source: {
      utm_source: tracking['utm_source'] ?? null,
      utm_medium: tracking['utm_medium'] ?? null,
      utm_campaign: tracking['utm_campaign'] ?? null,
      utm_term: null,
      utm_content: null,
      referrer: 'https://google.com/',
      page_url: 'https://www.example.com/landing',
      page_id: null,
    },
  });
  const applied = t.op('forms.applySubmission', {
    id,
    ...content(values, tracking),
    ...(ordinaryValueKeys === undefined ? {} : { ordinaryValueKeys }),
  });
  return { id, ...applied };
}

beforeEach(() => {
  t = createTestTenant();
  seq = 0;
  t.op('customFields.create', { entity: 'contact', data: { key: 'budget', label: 'Budget', type: 'WHOLE_NUMBER' } });
  tagId = t.op('tags.create', { name: 'Webinar lead' }).id;
  leadSourceId = t.op('leadSources.create', { name: 'Website form' }).id;
  form = t.op('forms.create', {
    name: 'Contact us',
    definition: { ...leadDefinition(), crm: { tag_ids: [tagId], lead_source_id: leadSourceId, owner_id: 'user_owner' } },
  });
});

describe('submission → contact mapping', () => {
  it('creates a contact with mapped fields, custom field, tags, lead source, UTM and consent', () => {
    const result = submit(
      {
        first_name: 'Ada',
        last_name: 'Lovelace',
        email: 'Ada@Example.com',
        phone: '+39 333 123 4567',
        company: 'Analytical Engines',
        budget: 5000,
        notes: 'secret plans',
        news: true,
      },
      { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'spring' },
    );
    expect(result.contactCreated).toBe(true);
    const contact = t.op('contacts.get', { id: result.contactId ?? '' });
    expect(contact).toMatchObject({
      given_name: 'Ada',
      family_name: 'Lovelace',
      source_type: 'form',
      lead_source_id: leadSourceId,
      owner_id: 'user_owner',
      marketable_status: 'single_opt_in',
      utm: { source: 'google', medium: 'cpc', campaign: 'spring', term: null, content: null },
      emails: [{ email: 'ada@example.com', is_primary: true }],
      phones: [{ number: '+39 333 123 4567' }],
      custom_fields: { budget: 5000 },
      tag_ids: [tagId],
    });
    expect(contact.company_id).not.toBeNull();
    const submission = t.op('forms.getSubmission', { formId: form.id, id: result.id }).submission;
    expect(submission).toMatchObject({ status: 'processed', contact_id: result.contactId, contact_created: 1 });
  });

  it('emits form.submitted with the documented payload (sensitive fields omitted)', () => {
    const result = submit(
      { first_name: 'Ada', email: 'ada@example.com', notes: 'secret plans', news: true, budget: 10 },
      { utm_source: 'newsletter' },
    );
    const event = outbox(t).find((e) => e.type === 'form.submitted');
    expect(event?.payload).toEqual({
      formId: form.id,
      submissionId: result.id,
      contactId: result.contactId,
      contactCreated: true,
      fields: { first_name: 'Ada', email: 'ada@example.com', budget: '10', news: 'yes' },
      source: {
        utmSource: 'newsletter',
        utmMedium: null,
        utmCampaign: null,
        utmTerm: null,
        utmContent: null,
        referrer: 'https://google.com/',
        pageUrl: 'https://www.example.com/landing',
        pageId: null,
      },
      visitorId: 'vis_12345678',
    });
    const types = outbox(t).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['contact.created', 'contact.tag_applied', 'form.submitted']));
    const timeline = t.op('timeline', { subject: 'contact', id: result.contactId ?? '', limit: 50 });
    expect(timeline.data.map((a) => a.type)).toContain('form.submitted');
  });

  it.each([undefined, ['email', 'budget']])(
    'omits fields with a deleted CRM destination from the event (snapshot %j)',
    (snapshot) => {
      t.db.run("DELETE FROM crm_custom_fields WHERE key = 'budget'");
      const { id } = submit({ email: 'ada@example.test', budget: 10 }, {}, form.id, snapshot);
      const event = outbox(t).find((e) => e.type === 'form.submitted');
      expect(event?.payload).toMatchObject({ submissionId: id, fields: { email: 'ada@example.test' } });
      expect(event?.payload.fields).not.toHaveProperty('budget');
    },
  );

  it('does not turn a sensitive consent into ordinary CRM marketing status', () => {
    const definition = leadDefinition();
    const privateConsent = t.op('forms.create', {
      name: 'Private consent',
      definition: {
        ...definition,
        fields: definition.fields?.map((field) =>
          field.key === 'news' ? { ...field, sensitive: true, map_to: null } : field,
        ),
      },
    });
    const first = submit({ email: 'ada@example.test', news: true }, {}, privateConsent.id);
    expect(t.op('contacts.get', { id: first.contactId ?? '' }).marketable_status).toBe('unknown');
    const second = submit({ email: 'ada@example.test', news: true }, {}, form.id, ['email']);
    expect(t.op('contacts.get', { id: second.contactId ?? '' }).marketable_status).toBe('unknown');
  });

  it('updates the contact found by email without overwriting values (fill_empty)', () => {
    const existing = t.op('contacts.create', {
      given_name: 'Augusta',
      emails: [{ email: 'ada@example.com' }],
      utm: { source: 'first-touch' },
      custom_fields: { budget: 100 },
      marketable_status: 'unsubscribed',
    });
    const result = submit(
      { first_name: 'Ada', last_name: 'Lovelace', email: 'ADA@example.com', phone: '+44 20 7946 0000', budget: 999, news: true },
      { utm_source: 'google', utm_medium: 'cpc' },
    );
    expect(result).toMatchObject({ contactId: existing.id, contactCreated: false });
    const contact = t.op('contacts.get', { id: existing.id });
    expect(contact).toMatchObject({
      given_name: 'Augusta',
      family_name: 'Lovelace',
      utm: { source: 'first-touch', medium: 'cpc' },
      custom_fields: { budget: 100 },
      marketable_status: 'unsubscribed',
      lead_source_id: leadSourceId,
      tag_ids: [tagId],
    });
    expect(contact.phones.map((p) => p.number)).toEqual(['+44 20 7946 0000']);
  });

  it('overwrites mapped values with the overwrite policy and matches by phone when there is no email match', () => {
    const existing = t.op('contacts.create', {
      given_name: 'Old',
      phones: [{ number: '+39 333 123 4567' }],
      custom_fields: { budget: 100 },
    });
    t.op('forms.update', {
      id: form.id,
      data: { definition: { ...leadDefinition(), crm: { update_policy: 'overwrite' } } },
    });
    const result = submit({ first_name: 'New', email: 'new@example.com', phone: '+39 (333) 123-4567', budget: 250 });
    expect(result.contactId).toBe(existing.id);
    const contact = t.op('contacts.get', { id: existing.id });
    expect(contact.given_name).toBe('New');
    expect(contact.custom_fields).toEqual({ budget: 250 });
    expect(contact.emails.map((e) => e.email)).toEqual(['new@example.com']);
  });

  it('never makes an email primary on a contact matched by phone, whatever the update policy', () => {
    // Courses spec §5.4: "victim phone + attacker email" must not take over the victim's primary address.
    const victim = t.op('contacts.create', {
      given_name: 'Victim',
      emails: [{ email: 'victim@example.com' }],
      phones: [{ number: '+39 333 123 4567' }],
    });
    t.op('forms.update', {
      id: form.id,
      data: { definition: { ...leadDefinition(), crm: { update_policy: 'overwrite' } } },
    });
    const updatesBefore = outbox(t).filter((e) => e.type === 'contact.updated').length;
    const result = submit({ first_name: 'Mallory', email: 'attacker@example.com', phone: '+39 333 123 4567' });
    expect(result.contactId).toBe(victim.id);
    // One contact.updated for the whole submission (name and address together).
    expect(outbox(t).filter((e) => e.type === 'contact.updated')).toHaveLength(updatesBefore + 1);
    const contact = t.op('contacts.get', { id: victim.id });
    expect(contact.emails.map((e) => [e.email, e.is_primary])).toEqual([
      ['victim@example.com', true],
      ['attacker@example.com', false],
    ]);
    expect(t.db.all(`SELECT primary_email FROM crm_contacts WHERE id = ?`, victim.id)).toEqual([
      { primary_email: 'victim@example.com' },
    ]);
  });

  it('adds the email of a phone match as a secondary one even when the contact has no email', () => {
    const phoneOnly = t.op('contacts.create', { given_name: 'Phone', phones: [{ number: '+39 333 765 4321' }] });
    expect(submit({ first_name: 'X', email: 'first@example.com', phone: '+39 333 765 4321' }).contactId).toBe(phoneOnly.id);
    expect(submit({ first_name: 'X', email: 'second@example.com', phone: '+39 333 765 4321' }).contactId).toBe(phoneOnly.id);
    const contact = t.op('contacts.get', { id: phoneOnly.id });
    expect(contact.emails.map((e) => [e.email, e.is_primary])).toEqual([
      ['first@example.com', false],
      ['second@example.com', false],
    ]);
    expect(t.db.all(`SELECT primary_email FROM crm_contacts WHERE id = ?`, phoneOnly.id)).toEqual([
      { primary_email: null },
    ]);
    // The address still finds the contact, now by email: nothing changes on a repeat.
    expect(submit({ first_name: 'X', email: 'second@example.com' }).contactId).toBe(phoneOnly.id);
    expect(t.op('contacts.get', { id: phoneOnly.id }).emails).toHaveLength(2);
    // A save that sends the same addresses back (the contact form) does not promote the first one.
    t.op('contacts.update', {
      id: phoneOnly.id,
      data: {
        given_name: 'Edited',
        emails: [{ email: 'first@example.com' }, { email: 'second@example.com' }],
      },
    });
    expect(t.op('contacts.get', { id: phoneOnly.id }).emails.map((e) => e.is_primary)).toEqual([
      false,
      false,
    ]);
    expect(
      outbox(t)
        .filter((e) => e.type === 'contact.updated')
        .at(-1)?.payload,
    ).toMatchObject({
      contactId: phoneOnly.id,
    });
  });

  it('keeps the lead when a custom value is invalid, with a warning', () => {
    const result = submit({ first_name: 'Ada', email: 'ada@example.com', budget: 12.5 });
    const contact = t.op('contacts.get', { id: result.contactId ?? '' });
    expect(contact.custom_fields).toEqual({});
    const submission = t.op('forms.getSubmission', { formId: form.id, id: result.id }).submission;
    expect(JSON.parse(submission.warnings)).toEqual([expect.stringContaining('budget')]);
  });

  it('updates ordinary fields when a submitted sensitive field contains a mask', () => {
    t.op('customFields.create', {
      entity: 'contact',
      data: { key: 'ref', label: 'Reference', type: 'TEXT', sensitive: true },
    });
    const definition = leadDefinition();
    t.op('forms.update', {
      id: form.id,
      data: {
        definition: {
          ...definition,
          fields: [
            ...(definition.fields ?? []),
            {
              id: 'ref',
              kind: 'text',
              key: 'ref',
              label: 'Reference',
              map_to: 'custom.ref',
              sensitive: true,
            },
          ],
          crm: { update_policy: 'overwrite' },
        },
      },
    });
    const email = 'masked-form-fixture@example.test';
    const original = 'Synthetic id 1234';
    const existing = t.op('contacts.create', {
      given_name: 'Before',
      emails: [{ email }],
      custom_fields: { ref: original },
    });

    const result = submit({ first_name: 'After', email, ref: '*************1234' });

    expect(result).toMatchObject({ contactId: existing.id, contactCreated: false });
    expect(t.op('contacts.get', { id: existing.id })).toMatchObject({
      given_name: 'After',
      custom_fields: { ref: original },
    });
    const submission = t.op('forms.getSubmission', { formId: form.id, id: result.id }).submission;
    expect(submission.status).toBe('processed');
    expect(JSON.parse(submission.warnings)).toEqual([
      expect.stringMatching(/^ref: Masked custom field values cannot be written/),
    ]);
  });

  it('records no contact when no email or phone is mapped, and is idempotent', () => {
    const anonymous = t.op('forms.create', {
      name: 'Survey',
      definition: { fields: [{ id: 'q', kind: 'text', key: 'answer', label: 'Answer' }] },
    });
    const result = submit({ answer: 'blue' }, {}, anonymous.id);
    expect(result).toMatchObject({ contactId: null, contactCreated: false, alreadyProcessed: false });
    const again = t.op('forms.applySubmission', { id: result.id, ...content({ answer: 'blue' }) });
    expect(again.alreadyProcessed).toBe(true);
    expect(outbox(t).filter((e) => e.type === 'form.submitted')).toHaveLength(1);
  });

  it('rejects submissions to archived forms and validates definitions', () => {
    t.op('forms.archive', { id: form.id });
    expect(() => submit({ email: 'a@b.co' })).toThrow(/not_found/);
    expect(() =>
      t.op('forms.update', { id: form.id, data: { definition: { crm: { tag_ids: ['missing'] } } } }),
    ).toThrow(/validation_failed/);
    expect(() =>
      t.op('forms.update', { id: form.id, data: { definition: { fields: [{ id: 'a', kind: 'select', key: 'x' }] } } }),
    ).toThrow(/definition\.fields\.0\.options|add at least one option/);
  });
});

describe('sensitive values and ordinary CRM fields', () => {
  const secret = 'Synthetic private value 7788';
  const secretField = (map_to: FormFieldInput['map_to'], over: Partial<FormFieldInput> = {}): FormFieldInput => ({
    id: 'sec',
    kind: 'text',
    key: 'private_note',
    map_to,
    sensitive: true,
    ...over,
  });
  const withField = (...extra: FormFieldInput[]) => ({
    ...leadDefinition(),
    fields: [...(leadDefinition().fields ?? []).filter((f) => !extra.some((e) => e.id === f.id)), ...extra],
  });
  /** A definition saved before the rule existed. */
  const storeHistorical = (definition: unknown) =>
    t.db.run(`UPDATE form_forms SET definition = ? WHERE id = ?`, JSON.stringify(definition), form.id);
  const submissionOf = (id: string) => t.op('forms.getSubmission', { formId: form.id, id }).submission;

  let plainId: string;
  let vaultId: string;
  beforeEach(() => {
    const create = (key: string, sensitive: boolean) =>
      t.op('customFields.create', { entity: 'contact', data: { key, label: key, type: 'TEXT', sensitive } }).id;
    plainId = create('plain', false);
    vaultId = create('vault', true);
  });

  it.each([['job_title'], ['email'], ['company_name'], ['address.line1'], ['custom.plain'], ['custom.missing']] as const)(
    'rejects a new sensitive mapping to %s',
    (target) => {
      const definition = withField(secretField(target)).fields.filter((f) => f.id === 'sec');
      expect(() => t.op('forms.create', { name: 'New', definition: { fields: definition } })).toThrow(
        expect.objectContaining({
          shape: expect.objectContaining({
            code: 'validation_failed',
            details: [
              {
                path: 'definition.fields.0.map_to',
                message: expect.stringMatching(/"private_note" is sensitive/),
              },
            ],
          }),
        }),
      );
    },
  );

  it('accepts sensitive mappings to sensitive custom fields and ordinary mappings anywhere', () => {
    const saved = t.op('forms.update', {
      id: form.id,
      data: { definition: withField(secretField('custom.vault'), { id: 'p', kind: 'text', key: 'p', map_to: 'custom.plain' }) },
    });
    expect(saved.id).toBe(form.id);
    const result = submit({ email: 'a@example.test', private_note: secret, p: 'ordinary' });
    expect(t.op('contacts.get', { id: result.contactId ?? '' }).custom_fields).toEqual({ vault: secret, plain: 'ordinary' });
    expect(JSON.parse(submissionOf(result.id).warnings)).toEqual([]);
  });

  it('keeps unrelated edits of a historical mapping possible, not changes to the mapping itself', () => {
    const historical = withField(secretField('job_title'));
    storeHistorical(historical);
    const save = (definition: unknown) =>
      t.op('forms.update', { id: form.id, data: { definition: definition as typeof historical } });

    expect(t.op('forms.update', { id: form.id, data: { name: 'Renamed' } }).name).toBe('Renamed');
    save({ ...withField(secretField('job_title', { label: 'New label' })), settings: { submit_label: 'Send' } });
    expect(() => save(withField(secretField('website')))).toThrow(/validation_failed/);
    expect(() => save(withField(secretField('job_title', { id: 'other' })))).toThrow(/validation_failed/);
    expect(() => t.op('forms.duplicate', { id: form.id })).toThrow(/validation_failed/);
    save(withField(secretField('custom.vault')));
    // The fixed mapping is the new baseline: the historical one cannot come back.
    expect(() => save(withField(secretField('job_title')))).toThrow(/validation_failed/);
    expect(t.op('forms.duplicate', { id: form.id }).status).toBe('inactive');
  });

  it('rejects marking a field sensitive while it is mapped to an ordinary attribute', () => {
    const open = withField(secretField('job_title', { sensitive: false }));
    t.op('forms.update', { id: form.id, data: { definition: open } });
    expect(() =>
      t.op('forms.update', { id: form.id, data: { definition: withField(secretField('job_title')) } }),
    ).toThrow(/validation_failed/);
  });

  it('skips only the unsafe writes of a historical form and keeps the existing CRM values', () => {
    storeHistorical({
      ...withField(
        secretField('job_title'),
        secretField('custom.plain', { id: 'sec2', key: 'private_two' }),
        secretField('company_name', { id: 'f5', key: 'private_company' }),
      ),
      crm: { update_policy: 'overwrite' },
    });
    const companies = t.db.all(`SELECT id FROM crm_companies`).length;
    const existing = t.op('contacts.create', {
      given_name: 'Before',
      job_title: 'Existing title',
      emails: [{ email: 'a@example.test' }],
      custom_fields: { plain: 'Existing plain' },
    });
    const result = submit({
      first_name: 'After',
      email: 'a@example.test',
      private_note: secret,
      private_two: secret,
      private_company: secret,
    });
    expect(result.contactId).toBe(existing.id);
    expect(t.op('contacts.get', { id: existing.id })).toMatchObject({
      given_name: 'After',
      job_title: 'Existing title',
      company_id: null,
      custom_fields: { plain: 'Existing plain' },
    });
    expect(t.db.all(`SELECT id FROM crm_companies`)).toHaveLength(companies);
    const stored = submissionOf(result.id);
    expect(stored.status).toBe('processed');
    expect(JSON.parse(stored.warnings)).toEqual([
      expect.stringMatching(/^private_note: not saved to job_title/),
      expect.stringMatching(/^private_two: not saved to custom\.plain/),
      expect.stringMatching(/^private_company: not saved to company_name/),
    ]);
    expect(stored.warnings).not.toContain(secret);
    expect(JSON.stringify(outbox(t))).not.toContain(secret);
  });

  it('does not use a sensitive email or phone to find, create or update a contact', () => {
    const owner = t.op('contacts.create', { given_name: 'Owner', emails: [{ email: 'private@example.test' }] });
    const other = t.op('contacts.create', { given_name: 'Other', phones: [{ number: '+39 333 000 1111' }] });
    const sensitiveEmail = withField({ id: 'f3', kind: 'email', key: 'email', sensitive: true, map_to: 'email' });
    storeHistorical({ ...sensitiveEmail, crm: { update_policy: 'overwrite' } });

    const byPhone = submit({ first_name: 'X', email: 'private@example.test', phone: '+39 333 000 1111' });
    expect(byPhone.contactId).toBe(other.id);
    expect(t.op('contacts.get', { id: other.id }).emails).toEqual([]);
    expect(t.op('contacts.get', { id: owner.id }).given_name).toBe('Owner');

    const alone = submit({ first_name: 'X', email: 'private@example.test' });
    expect(alone).toMatchObject({ contactId: null, contactCreated: false });
    expect(submissionOf(alone.id).status).toBe('processed');
    expect(submissionOf(alone.id).warnings).not.toContain('private@example.test');
  });

  it('combines the classification saved at acceptance with the current one', () => {
    // Accepted as sensitive, then the form flag was removed and the field remapped.
    t.op('forms.update', {
      id: form.id,
      data: { definition: withField(secretField('job_title', { sensitive: false })) },
    });
    const keys = ['first_name', 'email'];
    const before = submit({ first_name: 'Ada', email: 'a@example.test', private_note: secret }, {}, form.id, keys);
    expect(t.op('contacts.get', { id: before.contactId ?? '' })).toMatchObject({ given_name: 'Ada', job_title: null });
    expect(JSON.stringify(outbox(t))).not.toContain(secret);

    // Accepted as ordinary, sensitive now.
    storeHistorical(withField(secretField('job_title')));
    const after = submit({ email: 'b@example.test', private_note: secret }, {}, form.id, ['email', 'private_note']);
    expect(t.op('contacts.get', { id: after.contactId ?? '' }).job_title).toBeNull();

    // Ordinary both times, and no snapshot with an ordinary field now.
    storeHistorical(withField(secretField('job_title', { sensitive: false })));
    for (const [email, snapshot] of [['c@example.test', ['email', 'private_note']], ['d@example.test', undefined]] as const) {
      const plain = submit({ email, private_note: 'Engineer' }, {}, form.id, snapshot && [...snapshot]);
      expect(t.op('contacts.get', { id: plain.contactId ?? '' }).job_title).toBe('Engineer');
    }
  });

  it('stops writing when the destination custom field changes classification', () => {
    t.op('forms.update', { id: form.id, data: { definition: withField(secretField('custom.vault')) } });
    t.op('customFields.update', { entity: 'contact', id: vaultId, data: { sensitive: false } });
    const skipped = submit({ email: 'a@example.test', private_note: secret });
    expect(t.op('contacts.get', { id: skipped.contactId ?? '' }).custom_fields).toEqual({});

    storeHistorical(withField(secretField('custom.plain')));
    t.op('customFields.update', { entity: 'contact', id: plainId, data: { sensitive: true } });
    const saved = submit({ email: 'a@example.test', private_note: secret });
    expect(t.op('contacts.get', { id: saved.contactId ?? '' }).custom_fields).toEqual({ plain: secret });
  });

  it('does not quote a value refused by a sensitive custom field', () => {
    t.op('customFields.create', {
      entity: 'contact',
      data: { key: 'grade', label: 'Grade', type: 'DROPDOWN', sensitive: true, options: [{ value: 'a', label: 'A' }] },
    });
    t.op('forms.update', { id: form.id, data: { definition: withField(secretField('custom.grade')) } });
    const result = submit({ email: 'a@example.test', private_note: secret });
    expect(JSON.parse(submissionOf(result.id).warnings)).toEqual(['private_note: not a valid value of "grade"']);
  });
});
