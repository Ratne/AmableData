import { describe, expect, it } from 'vitest';
import { settingsOf } from '../src/esign/model';
import { seedBooking } from './booking/helpers';
import { commerceWorld, failure } from './commerce/helpers';
import { createTestTenant } from './crm/helpers';

// After going back to an older release, the stored language may be one it does not know.
const UNKNOWN = 'zz';

const FORM = {
  fields: [
    { id: 'f1', kind: 'text', key: 'first_name', label: 'Nombre', map_to: 'given_name' },
    { id: 'f2', kind: 'email', key: 'email', label: 'Correo', required: true, map_to: 'email' },
  ],
  settings: { locale: 'it', submit_label: 'Enviar' },
};

const saveUnknown = (db: { run: (sql: string, ...values: string[]) => unknown }, table: string, id: string) =>
  db.run(`UPDATE ${table} SET definition = json_set(definition, '$.settings.locale', ?) WHERE id = ?`, UNKNOWN, id);

describe('documents saved with a language this release does not know', () => {
  it('keeps the fields and settings of a form', () => {
    const t = createTestTenant();
    const { id } = t.op('forms.create', { name: 'Lead', definition: FORM as never });
    saveUnknown(t.db, 'form_forms', id);

    const form = t.op('forms.get', { id });
    expect(form.definition).toMatchObject({ settings: { locale: 'auto', submit_label: 'Enviar' } });
    expect((form.definition as { fields: Array<{ key: string }> }).fields.map((f) => f.key)).toEqual(['first_name', 'email']);
    expect(t.op('forms.list', { limit: 50 }).data[0]).toMatchObject({ id, field_count: 2 });
    expect(t.op('forms.validate', { form_id: id })).toMatchObject({ valid: true, errors: [] });
  });

  it('keeps the items and settings of a checkout', () => {
    const w = commerceWorld();
    const { id } = w.t.op('checkouts.create', {
      name: 'Course',
      status: 'active',
      definition: {
        items: [{ id: 'course', kind: 'product', ref_id: w.course, preselected: true }],
        settings: { locale: 'it', heading: 'Curso' },
      },
    });
    saveUnknown(w.t.db, 'crm_checkouts', id);

    expect(w.t.op('checkouts.get', { id }).definition).toMatchObject({
      items: [{ id: 'course' }],
      settings: { locale: 'auto', heading: 'Curso' },
    });
    const quote = w.t.op('checkout.quote', { checkoutId: id, selection: { items: ['course'] }, promoCode: '', locale: 'en' });
    expect(quote).toMatchObject({ subtotal_minor: 19_900 });
  });

  it('keeps the settings of a signature template', () => {
    const stored = JSON.stringify({ locale: UNKNOWN, require_otp: true, expire_days: 7, email_subject: 'Firma' });
    expect(settingsOf(stored)).toMatchObject({ locale: 'auto', require_otp: true, expire_days: 7, email_subject: 'Firma' });
  });

  it('reads the language of an event type as automatic, so it can be saved again', () => {
    const t = createTestTenant();
    const { eventType } = seedBooking(t);
    t.db.run(`UPDATE booking_event_types SET locale = ? WHERE id = ?`, UNKNOWN, eventType.id);
    expect(t.op('booking.getEventType', { id: eventType.id })).toMatchObject({ title: eventType.title, locale: 'auto' });
  });

  it('still refuses an unknown language on save', () => {
    const t = createTestTenant();
    const definition = { ...FORM, settings: { locale: UNKNOWN } } as never;
    expect(failure(() => t.op('forms.create', { name: 'Lead', definition }))).toMatchObject({
      code: 'validation_failed',
      details: [{ path: 'definition.settings.locale' }],
    });
  });
});
