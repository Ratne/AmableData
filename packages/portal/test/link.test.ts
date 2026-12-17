// @vitest-environment jsdom
import { h, render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PortalApi } from '../src/app/api';
import { App } from '../src/app/App';
import { PORTAL_STRINGS } from '../src/strings';
import type { PortalConfig, PortalMe } from '../src/types';

/**
 * The magic link is used only when the student presses Continue, never when
 * the page loads (mail scanners open links and run their scripts). With a
 * session already on the device (maybe another student's), the page names
 * that account: Continue switches, the second button keeps it and leaves the
 * link unused. A failure that leaves the link valid keeps it for another try.
 * The real app and API client run against a fake network.
 */

const s = PORTAL_STRINGS.it;
const TOKEN = 'A'.repeat(42) + '_';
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
const ME: PortalMe = {
  first_name: 'Ada',
  email: 'ada@example.test',
  locale: 'it',
  account_locale: null,
  has_password: false,
  password_login: true,
  current_password_required: false,
};

let signedIn: boolean;
/** Answer of `auth/consume`: 200, an HTTP error status, or 0 for a network failure. */
let consumeStatus: number;
let calls: string[];
let root: HTMLElement;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  signedIn = false;
  consumeStatus = 200;
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const path = url.replace(/^\/portal\/api\//, '');
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === 'me') {
        return Promise.resolve(
          signedIn
            ? json(200, ME)
            : json(401, { error: 'unauthorized', message: 'session_invalid' }),
        );
      }
      if (path === 'auth/consume') {
        if (consumeStatus === 0) return Promise.reject(new TypeError('Failed to fetch'));
        if (consumeStatus !== 200) {
          return Promise.resolve(json(consumeStatus, { error: 'x', message: '' }));
        }
        signedIn = true;
        return Promise.resolve(json(200, { ok: true, bound: true }));
      }
      if (path === 'catalog') return Promise.resolve(json(200, { events: [], courses: [] }));
      return Promise.resolve(json(404, { error: 'not_found', message: '' }));
    }),
  );
  history.replaceState(null, '', '/accesso');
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

const heading = () => root.querySelector('h1')?.textContent ?? null;
const button = (text: string) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent === text) ?? null;
const continueButton = () => button(s.linkContinue);
const stayButton = () => button(s.linkStay.replace('{email}', ME.email));
const text = () => root.textContent ?? '';

describe('portal magic link', () => {
  it('waits for Continue before using the link, then signs in', async () => {
    render(h(App, { config: CONFIG, api: new PortalApi(''), linkToken: TOKEN }), root);
    await until('the Continue page', () => continueButton() !== null);
    expect(heading()).toBe(s.linkContinueTitle);
    expect(location.pathname).toBe('/accesso');
    // Opening the page used the session check only: the link is untouched.
    expect(calls).toEqual(['GET me']);
    // Enter works too: the focused submit button of the form.
    const button = continueButton();
    await until('the focus on Continue', () => document.activeElement === button);
    expect(button?.type).toBe('submit');

    button?.click();
    await until('the catalog', () => heading() === s.catalogTitle);
    expect(calls.filter((call) => call === 'POST auth/consume')).toHaveLength(1);
    expect(location.pathname).toBe('/');
    const consume = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/consume'));
    expect(JSON.parse(String(consume?.[1]?.body))).toEqual({ token: TOKEN });
  });

  it('names the account already signed in; staying keeps it and leaves the link unused', async () => {
    signedIn = true;
    render(h(App, { config: CONFIG, api: new PortalApi(''), linkToken: TOKEN }), root);
    await until('the Continue page', () => continueButton() !== null);
    expect(text()).toContain(s.linkSwitchText.replace('{email}', ME.email));
    expect(calls).toEqual(['GET me']);
    stayButton()?.click();
    await until('the catalog', () => heading() === s.catalogTitle);
    expect(calls).not.toContain('POST auth/consume');
    expect(location.pathname).toBe('/');
  });

  it('switches to the account of the link when a student signed in presses Continue', async () => {
    signedIn = true;
    render(h(App, { config: CONFIG, api: new PortalApi(''), linkToken: TOKEN }), root);
    await until('the Continue page', () => continueButton() !== null);
    continueButton()?.click();
    await until('the catalog', () => heading() === s.catalogTitle);
    expect(calls.filter((call) => call === 'POST auth/consume')).toHaveLength(1);
  });

  it('keeps the link after a network error or a limit, and says why under the button', async () => {
    consumeStatus = 0;
    render(h(App, { config: CONFIG, api: new PortalApi(''), linkToken: TOKEN }), root);
    await until('the Continue page', () => continueButton() !== null);
    continueButton()?.click();
    await until('the network error', () => text().includes(s.networkError));
    expect(continueButton()).not.toBeNull();
    consumeStatus = 429;
    continueButton()?.click();
    await until('the limit error', () => text().includes(s.rateLimited));
    consumeStatus = 200;
    continueButton()?.click();
    await until('the catalog', () => heading() === s.catalogTitle);
    const tokens = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith('/consume'))
      .map(([, init]) => JSON.parse(String(init?.body)).token);
    expect(tokens).toEqual([TOKEN, TOKEN, TOKEN]);
  });

  it('says a used link did not work even when a session is still on the device', async () => {
    signedIn = true;
    consumeStatus = 401;
    render(h(App, { config: CONFIG, api: new PortalApi(''), linkToken: TOKEN }), root);
    await until('the Continue page', () => continueButton() !== null);
    continueButton()?.click();
    await until('the notice', () => text().includes(s.linkInvalid));
    expect(heading()).toBe(s.signInTitle);
    expect(continueButton()).toBeNull();
  });

  it('treats a link pasted into an open tab the same way and clears the address', async () => {
    render(h(App, { config: CONFIG, api: new PortalApi(''), linkToken: null }), root);
    await until('the sign-in page', () => heading() === s.signInTitle);
    location.hash = `#token=${TOKEN}`;
    await until('the Continue page', () => continueButton() !== null);
    expect(location.hash).toBe('');
    expect(calls).not.toContain('POST auth/consume');

    continueButton()?.click();
    await until('the catalog', () => heading() === s.catalogTitle);
    expect(calls.filter((call) => call === 'POST auth/consume')).toHaveLength(1);
  });
});
