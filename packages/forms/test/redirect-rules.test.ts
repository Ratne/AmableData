import { describe, expect, it } from 'vitest';
import {
  formDefinitionSchema,
  pickRedirectUrl,
  validateSubmission,
  type FormDefinitionInput,
  type RedirectRule,
} from '../src/index';

const FALLBACK = 'https://acme.example/thanks';

const input: FormDefinitionInput = {
  fields: [
    { id: 'f1', kind: 'email', key: 'email', label: 'Email', required: true },
    { id: 'f2', kind: 'checkbox', key: 'wants_call', label: 'Call me' },
    { id: 'f3', kind: 'text', key: 'company', label: 'Company' },
    {
      id: 'f4',
      kind: 'multicheck',
      key: 'interests',
      label: 'Interests',
      options: [
        { label: 'Pricing', value: 'pricing' },
        { label: 'Demo', value: 'demo' },
      ],
    },
  ],
  settings: {
    success_mode: 'redirect',
    redirect_url: FALLBACK,
    redirect_rules: [
      { when: [], url: 'https://acme.example/no-conditions' },
      { when: [{ field_key: 'wants_call', op: 'filled' }], url: '' },
      {
        when: [
          { field_key: 'wants_call', op: 'equals', value: 'true' },
          { field_key: 'company', op: 'filled' },
        ],
        url: 'https://acme.example/call',
      },
      {
        when: [{ field_key: 'interests', op: 'contains', value: 'demo' }],
        url: 'https://acme.example/demo',
      },
      { when: [{ field_key: 'email', op: 'filled' }], url: 'https://acme.example/any' },
    ],
  },
};
const definition = formDefinitionSchema.parse(input);

/** The values the server sees: validated, as in the gateway. */
function redirectOf(
  raw: Record<string, unknown>,
  rules = definition.settings.redirect_rules,
): string {
  const result = validateSubmission(definition, raw);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return pickRedirectUrl(rules, FALLBACK, result.values);
}

describe('redirect rules', () => {
  it('picks the first rule whose conditions all hold', () => {
    expect(redirectOf({ email: 'a@example.com', wants_call: 'on', company: 'Acme' })).toBe(
      'https://acme.example/call',
    );
    // Checkbox checked but company empty: rule 3 fails, the catch-all rule after it wins.
    expect(redirectOf({ email: 'a@example.com', wants_call: true, company: ' ' })).toBe(
      'https://acme.example/any',
    );
  });

  it('falls back to redirect_url when no rule holds', () => {
    const rules = definition.settings.redirect_rules.slice(0, 4);
    expect(redirectOf({ email: 'a@example.com', wants_call: true }, rules)).toBe(FALLBACK);
    expect(redirectOf({ email: 'a@example.com' }, rules)).toBe(FALLBACK);
    expect(pickRedirectUrl(rules, FALLBACK, {})).toBe(FALLBACK);
  });

  it('matches a multicheck that contains an option', () => {
    expect(redirectOf({ email: 'a@example.com', interests: ['pricing', 'demo'] })).toBe(
      'https://acme.example/demo',
    );
    expect(redirectOf({ email: 'a@example.com', interests: 'demo' })).toBe(
      'https://acme.example/demo',
    );
    expect(
      redirectOf(
        { email: 'a@example.com', interests: ['pricing'] },
        definition.settings.redirect_rules.slice(0, 4),
      ),
    ).toBe(FALLBACK);
  });

  it('ignores rules without conditions, without a URL or with an unsafe URL', () => {
    const always = [{ field_key: 'email', op: 'filled', value: '' }] as RedirectRule['when'];
    const unsafe: RedirectRule[] = [
      { when: always, url: 'javascript:alert(1)' },
      { when: always, url: '//evil.example/x' },
      { when: always, url: '/relative' },
      { when: always, url: 'data:text/html,hi' },
      { when: always, url: 'https:///no-host' },
      { when: [], url: 'https://acme.example/no-conditions' },
      { when: always, url: '' },
    ];
    expect(pickRedirectUrl(unsafe, FALLBACK, { email: 'a@example.com' })).toBe(FALLBACK);
    expect(
      pickRedirectUrl([...unsafe, { when: always, url: 'HTTP://acme.example/ok' }], FALLBACK, {
        email: 'a@example.com',
      }),
    ).toBe('HTTP://acme.example/ok');
  });

  it('refuses unsafe URLs and unknown fields when saving, and reads old forms without rules', () => {
    const save = (rules: unknown) =>
      formDefinitionSchema.safeParse({
        ...input,
        settings: { ...input.settings, redirect_rules: rules },
      });
    for (const url of ['javascript:alert(1)', '//evil.example', '/thanks', 'ftp://acme.example']) {
      expect(save([{ when: [{ field_key: 'email', op: 'filled' }], url }]).success, url).toBe(
        false,
      );
    }
    const unknown = save([{ when: [{ field_key: 'nope', op: 'filled' }], url: FALLBACK }]);
    expect(unknown.success).toBe(false);
    expect(unknown.error?.issues[0]?.path).toEqual([
      'settings',
      'redirect_rules',
      0,
      'when',
      0,
      'field_key',
    ]);
    expect(save(Array.from({ length: 21 }, () => ({ when: [], url: '' }))).success).toBe(false);

    const old = formDefinitionSchema.parse({
      ...input,
      settings: { success_mode: 'redirect', redirect_url: FALLBACK },
    });
    expect(old.settings.redirect_rules).toEqual([]);
    expect(pickRedirectUrl(old.settings.redirect_rules, FALLBACK, { email: 'a@example.com' })).toBe(
      FALLBACK,
    );
  });
});
