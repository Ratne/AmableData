import { describe, expect, it } from 'vitest';
import type { Contact } from '@amable/api-types/crm';
import {
  choosePrimary,
  emailVerificationState,
  makePrimary,
  removeEmail,
  toEmailInputs,
  withExplicitPrimary,
} from '../src/features/crm/pages/contact-detail/emails-phones';

describe('emailVerificationState', () => {
  it('reads the status a verification app wrote', () => {
    for (const status of ['deliverable', 'risky', 'unknown', 'undeliverable'] as const) {
      expect(
        emailVerificationState({ custom_fields: { app_emailable_email_status: status } }),
      ).toBe(status);
    }
    expect(emailVerificationState({ custom_fields: { app_other_app_email_status: 'risky' } })).toBe(
      'risky',
    );
  });

  it('ignores missing, unknown and user-owned values', () => {
    expect(emailVerificationState({ custom_fields: {} })).toBeNull();
    expect(
      emailVerificationState({ custom_fields: { app_emailable_email_status: 'valid' } }),
    ).toBeNull();
    expect(
      emailVerificationState({ custom_fields: { app_emailable_email_status: null } }),
    ).toBeNull();
    expect(emailVerificationState({ custom_fields: { email_status: 'deliverable' } })).toBeNull();
  });
});

describe('primary email in the editor', () => {
  const emails = (list: Contact['emails']) => ({ emails: list }) as Contact;

  it('marks only the stored primary, none when the addresses were kept secondary', () => {
    expect(
      toEmailInputs(
        emails([
          { email: 'a@example.test', label: 'work', is_primary: true },
          { email: 'b@example.test', label: null, is_primary: false },
        ]),
      ),
    ).toEqual([
      { email: 'a@example.test', label: 'work', is_primary: true },
      { email: 'b@example.test' },
    ]);
    expect(
      toEmailInputs(emails([{ email: 'x@example.test', label: null, is_primary: false }])),
    ).toEqual([{ email: 'x@example.test' }]);
  });

  it('moves the chosen address first as the only explicit primary', () => {
    const list = [
      { email: 'a@example.test', is_primary: true },
      { email: 'b@example.test', label: 'personal' as const },
    ];
    expect(makePrimary(list, 1)).toEqual([
      { email: 'b@example.test', label: 'personal', is_primary: true },
      { email: 'a@example.test' },
    ]);
    expect(makePrimary([{ email: 'x@example.test' }], 0)).toEqual([
      { email: 'x@example.test', is_primary: true },
    ]);
  });
});

describe('removing the primary email (courses D4)', () => {
  const stored = [
    { email: 'p@example.test', is_primary: true },
    { email: 's@example.test', label: 'other' as const },
  ];

  it('asks only when the primary goes and another address remains', () => {
    expect(removeEmail(stored, 0)).toEqual({
      rest: [{ email: 's@example.test', label: 'other' }],
      ask: true,
    });
    expect(removeEmail(stored, 1)).toEqual({
      rest: [{ email: 'p@example.test', is_primary: true }],
      ask: false,
    });
    // Only an empty new row left, or nothing at all: nothing to choose.
    expect(removeEmail([stored[0]!, { email: '  ' }], 0).ask).toBe(false);
    expect(removeEmail([stored[0]!], 0)).toEqual({ rest: [], ask: false });
    // A secondary kept by a phone match on a contact without a primary: no question.
    expect(removeEmail([{ email: 'x@example.test' }, { email: 'y@example.test' }], 0).ask).toBe(
      false,
    );
  });

  it('applies the answer: the chosen address first as primary, or none at all', () => {
    const rest = [
      { email: 's@example.test', label: 'other' as const },
      { email: 't@example.test' },
    ];
    expect(choosePrimary(rest, 1)).toEqual([
      { email: 't@example.test', is_primary: true },
      { email: 's@example.test', label: 'other' },
    ]);
    expect(choosePrimary(rest, null)).toEqual([
      { email: 's@example.test', label: 'other', is_primary: false },
      { email: 't@example.test', is_primary: false },
    ]);
  });

  it('saves an explicit is_primary on every address, true at most once', () => {
    // "None" after removing the primary: the phone-matched secondary is not promoted.
    expect(withExplicitPrimary(choosePrimary(removeEmail(stored, 0).rest, null), stored)).toEqual([
      { email: 's@example.test', label: 'other', is_primary: false },
    ]);
    // The chosen one.
    expect(withExplicitPrimary(choosePrimary(removeEmail(stored, 0).rest, 0), stored)).toEqual([
      { email: 's@example.test', label: 'other', is_primary: true },
    ]);
    // Unchanged list: the stored primary stays, the other explicitly secondary.
    expect(withExplicitPrimary(stored, stored)).toEqual([
      { email: 'p@example.test', is_primary: true },
      { email: 's@example.test', label: 'other', is_primary: false },
    ]);
    // The only address replaced by a new one (no question): the new one is primary.
    expect(withExplicitPrimary([{ email: 'n@example.test' }], [stored[0]!])).toEqual([
      { email: 'n@example.test', is_primary: true },
    ]);
    // First address of a contact without any.
    expect(withExplicitPrimary([{ email: 'n@example.test' }], [])).toEqual([
      { email: 'n@example.test', is_primary: true },
    ]);
  });

  it('keeps the addresses of a contact without a primary secondary, as the core does', () => {
    const kept = [{ email: 'X@example.test' }];
    expect(withExplicitPrimary([{ email: ' x@example.test ' }], kept)).toEqual([
      { email: ' x@example.test ', is_primary: false },
    ]);
    // An address the admin adds becomes primary; the kept one does not.
    expect(withExplicitPrimary([...kept, { email: 'new@example.test' }], kept)).toEqual([
      { email: 'X@example.test', is_primary: false },
      { email: 'new@example.test', is_primary: true },
    ]);
    // The star wins.
    expect(withExplicitPrimary(makePrimary(kept, 0), kept)).toEqual([
      { email: 'X@example.test', is_primary: true },
    ]);
  });
});
