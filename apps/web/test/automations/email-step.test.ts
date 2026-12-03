import { describe, expect, it } from 'vitest';
import { defaultStep, emailFromTemplate } from '../../src/features/automations/lib/defaults';

describe('email step', () => {
  it('starts without a subject, so nothing goes out with a text nobody wrote', () => {
    expect(defaultStep('send_email', 'e')).not.toHaveProperty('subject');
  });

  it('leaves the content written here behind when switching to a template', () => {
    const step = emailFromTemplate({
      id: 'e',
      type: 'send_email',
      subject: 'Written here',
      preheader: 'Also here',
      body: { type: 'doc', content: [{ type: 'paragraph' }] },
      from_name: 'Fixture',
      window: { days: [1], start: '09:00', end: '10:00' },
    });
    expect(step).toEqual({
      id: 'e',
      type: 'send_email',
      template_id: '',
      from_name: 'Fixture',
      window: { days: [1], start: '09:00', end: '10:00' },
    });
  });
});
