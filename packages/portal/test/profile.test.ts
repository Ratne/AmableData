// @vitest-environment jsdom
import { h, render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PortalApi } from '../src/app/api';
import { App } from '../src/app/App';
import { PORTAL_STRINGS } from '../src/strings';
import type { PortalConfig, PortalMe } from '../src/types';

/**
 * Profilo: the messages of the forms (errors, "saved") are read in the
 * language shown, also when the student changes it after they appeared. The
 * real app and API client run against a fake network.
 */

const CONFIG: PortalConfig = {
  name: 'Accademia',
  welcome: null,
  texts: {},
  color: null,
  logo: false,
  locale: 'it',
  locales: ['it', 'en', 'es'],
  password_login: true,
  turnstile_sitekey: null,
  base: '',
};

let me: PortalMe;
let root: HTMLElement;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  me = {
    first_name: 'Ada',
    email: 'ada@example.test',
    locale: 'it',
    account_locale: null,
    has_password: false,
    password_login: true,
    current_password_required: false,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const path = url.replace(/^\/portal\/api\//, '');
      const method = init?.method ?? 'GET';
      if (path === 'me' && method === 'GET') return Promise.resolve(json(200, me));
      if (path === 'me' && method === 'PATCH') {
        const { locale } = JSON.parse(String(init?.body)) as { locale: 'en' };
        me = { ...me, locale, account_locale: locale };
        return Promise.resolve(json(200, { locale }));
      }
      if (path === 'auth/logout') return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(json(404, { error: 'not_found', message: '' }));
    }),
  );
  history.replaceState(null, '', '/profilo');
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(async () => {
  render(null, root);
  // Preact runs the unmount cleanups after paint: let them run while the DOM still exists.
  await new Promise((resolve) => setTimeout(resolve, 100));
  root.remove();
  vi.unstubAllGlobals();
});

async function until(what: string, ready: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const text = () => root.textContent ?? '';
const button = (label: string) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent === label) ?? null;

function type(selector: string, value: string): void {
  const input = root.querySelector<HTMLInputElement>(selector)!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('portal profile messages', () => {
  it('shows the form errors in the new language after a language change', async () => {
    const it = PORTAL_STRINGS.it;
    const en = PORTAL_STRINGS.en;
    render(h(App, { config: CONFIG, api: new PortalApi(''), linkToken: null }), root);
    await until('the profile', () => button(it.savePassword) !== null);

    type('#pt-pw-password', 'a long enough passphrase');
    type('#pt-pw-confirm', 'another long passphrase');
    // The form reads its state after the render that follows the typing.
    await new Promise((resolve) => setTimeout(resolve, 20));
    button(it.savePassword)?.click();
    await until('the mismatch error', () => text().includes(it.passwordMismatch));
    button(it.signOut)?.click();
    await until('the sign-out error', () => text().includes(it.networkError));

    const select = root.querySelector<HTMLSelectElement>('select')!;
    select.value = 'en';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    button(it.save)?.click();
    await until('the English page', () => text().includes(en.languageSaved));
    expect(text()).toContain(en.passwordMismatch);
    expect(text()).toContain(en.networkError);
    expect(text()).not.toContain(it.passwordMismatch);
    expect(text()).not.toContain(it.networkError);
  });
});

describe('portal texts per language', () => {
  const config: PortalConfig = {
    ...CONFIG,
    welcome: 'Benvenuti',
    texts: {
      it: { name: 'Accademia', welcome: 'Benvenuti' },
      en: { name: 'Academy', welcome: 'Welcome' },
    },
  };
  const header = () => root.querySelector('header')?.textContent ?? '';

  it('shows the title and welcome text in the language of the student, else the page ones', async () => {
    const catalog = { locale: 'it', events: [], courses: [] };
    const answer = vi.fn((url: string) =>
      Promise.resolve(
        url.endsWith('/me') ? json(200, me) : json(200, { ...catalog, locale: me.locale }),
      ),
    );
    vi.stubGlobal('fetch', answer);
    history.replaceState(null, '', '/');
    for (const [locale, name, welcome] of [
      ['en', 'Academy', 'Welcome'],
      ['es', 'Accademia', 'Benvenuti'],
      ['it', 'Accademia', 'Benvenuti'],
    ] as const) {
      me = { ...me, locale };
      render(null, root);
      render(h(App, { config, api: new PortalApi(''), linkToken: null }), root);
      const title = PORTAL_STRINGS[locale].catalogTitle;
      await until(`the ${locale} catalog`, () => root.querySelector('h1')?.textContent === title);
      // Preact runs the effects (the tab title) after paint.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(header(), locale).toContain(name);
      expect(text(), locale).toContain(welcome);
      expect(document.title, locale).toContain(name);
    }
  });

  it('changes them when the student changes language', async () => {
    render(h(App, { config, api: new PortalApi(''), linkToken: null }), root);
    await until('the profile', () => button(PORTAL_STRINGS.it.savePassword) !== null);
    expect(header()).toContain('Accademia');
    const select = root.querySelector<HTMLSelectElement>('select')!;
    select.value = 'en';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    button(PORTAL_STRINGS.it.save)?.click();
    await until('the English page', () => text().includes(PORTAL_STRINGS.en.languageSaved));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(header()).toContain('Academy');
    expect(header()).not.toContain('Accademia');
    expect(document.title).toContain('Academy');
  });
});
