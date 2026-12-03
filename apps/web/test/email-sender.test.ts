import { describe, expect, it } from 'vitest';
import { effectiveSender } from '../src/features/email/sender';

const settings = { from_name: 'Studio', from_email: 'hi@example.com', reply_to: 'risposte@example.com' };

describe('effectiveSender', () => {
  it('uses the sender of the email settings when nothing else is set', () => {
    const used = { name: 'Studio', email: 'hi@example.com', replyTo: 'risposte@example.com' };
    expect(effectiveSender({}, undefined, settings)).toEqual(used);
    expect(effectiveSender({ from_name: '', reply_to: '' }, { from_name: null, reply_to: null }, settings)).toEqual(used);
  });

  it('lets the template, and then the email itself, change one part at a time', () => {
    const template = { from_name: 'Corsi', reply_to: 'corsi@example.com' };
    expect(effectiveSender({}, template, settings)).toMatchObject({ name: 'Corsi', replyTo: 'corsi@example.com' });
    expect(effectiveSender({ from_name: 'Ada' }, template, settings)).toEqual({
      name: 'Ada', email: 'hi@example.com', replyTo: 'corsi@example.com',
    });
  });
});
