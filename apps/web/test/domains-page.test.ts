// @vitest-environment jsdom
import { t as translate } from '@amable/i18n';
import { loadCatalog } from '@amable/i18n/client';
import type { TenantDomain } from '@amable/api-types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorMessage } from '../src/features/developers/api';
import { DomainsPage } from '../src/features/developers/pages/domains';
import { I18nProvider } from '../src/i18n';
import { TenantApiError } from '../src/lib/tenant-api';

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useParams: () => ({ tenant: 'acme' }),
}));

const domain = (
  kind: TenantDomain['kind'],
  hostname: string,
  more: Partial<TenantDomain> = {},
): TenantDomain => ({
  id: hostname,
  hostname,
  kind,
  status: 'verified',
  records: [],
  paths: [],
  routes: [],
  zone_id: null,
  dns_applied_at: null,
  verified_at: null,
  checked_at: null,
  last_error: null,
  www: null,
  dns_changed_at: null,
  created_at: '2026-12-18T00:00:00.000Z',
  ...more,
});

let root: Root;
let domains: TenantDomain[];
let permissions: string[];
let calls: string[];

const en = (key: Parameters<typeof translate>[1], vars?: Parameters<typeof translate>[2]) =>
  translate('en', key, vars);

async function open(): Promise<void> {
  const container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(I18nProvider, null, createElement(DomainsPage)),
      ),
    ),
  );
  await vi.waitFor(() => act(async () => expect(removeButtons()).toHaveLength(domains.length)));
}

const removeButtons = () => [
  ...document.querySelectorAll<HTMLButtonElement>(
    `button[aria-label="${en('dev.domains.remove')}"]`,
  ),
];

/** Opens the confirm dialog of the first domain and waits for its text. */
async function askToRemove(): Promise<HTMLElement> {
  act(() => removeButtons()[0]!.click());
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
  await vi.waitFor(() =>
    act(async () => expect(dialog.textContent).not.toContain(en('common.loading'))),
  );
  return dialog;
}

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await loadCatalog('en');
});

beforeEach(() => {
  permissions = ['domains:manage', 'pages:read'];
  calls = [];
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const path = new URL(input, 'http://localhost').pathname;
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    const body = path.endsWith('/me')
      ? { tenant: { id: 't', slug: 'acme', name: 'Acme' }, role: 'admin', permissions }
      : path.endsWith('/pageFolders')
        ? {
            data: [
              { id: 'f1', name: 'Spring', host: 'www.example.com' },
              { id: 'f2', name: 'Other', host: 'example.org' },
              { id: 'f3', name: 'None', host: null },
            ],
          }
        : path.endsWith('/domains')
          ? { automation: 'cloudflare', edge_hostname: 'edge.example.net', data: domains }
          : { ok: true, state: 'verified' };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  });
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('disconnecting a domain', () => {
  const links = en('dev.domains.removeLinks', { host: 'example.com' });
  const folders = en('dev.domains.removeFolders', { folders: 'Spring' });

  it('says which links stop and which folders use it, and disconnects only after the confirmation', async () => {
    domains = [domain('app', 'example.com')];
    await open();
    const dialog = await askToRemove();
    expect(dialog.textContent).toContain(en('dev.domains.confirmRemove', { host: 'example.com' }));
    expect(dialog.textContent).toContain(`${links} ${folders}`);
    expect(calls.filter((call) => call.startsWith('DELETE'))).toEqual([]);
    const confirm = [...dialog.querySelectorAll('button')].find(
      (b) => b.textContent === en('dev.domains.remove'),
    )!;
    await act(async () => confirm.click());
    expect(calls).toContain('DELETE /api/v2/t/acme/domains/example.com');
  });

  it('warns also when the www twin stays, without the folders for those who cannot read pages', async () => {
    domains = [domain('app', 'example.com'), domain('app', 'www.example.com')];
    await open();
    expect((await askToRemove()).textContent).toContain(`${links} ${folders}`);
    act(() => root.unmount());
    document.body.innerHTML = '';

    permissions = ['domains:manage'];
    calls = [];
    await open();
    const { textContent } = await askToRemove();
    expect(textContent).toContain(links);
    expect(textContent).not.toContain('Spring');
    expect(calls.some((call) => call.endsWith('/pageFolders'))).toBe(false);
  });

  it('says nothing about pages for a domain that does not serve them', async () => {
    domains = [domain('shortlink', 'example.com')];
    await open();
    const { textContent } = await askToRemove();
    expect(textContent).not.toContain(links);
    expect(textContent).not.toContain('Spring');
  });
});

describe('the www. of a first-level domain', () => {
  const card = () => document.querySelector('[data-testid="domain-shortlink"]');
  const www = () => document.querySelector('[data-testid="domain-www"]');

  it('shows its state and the record in the way next to the domain', async () => {
    domains = [
      domain('shortlink', 'example.com', {
        www: { hostname: 'www.example.com', status: 'pending', last_error: 'dns_record_exists' },
      }),
    ];
    await open();
    expect(www()?.textContent).toBe(
      `www.example.com${en('dev.domains.status.pending')}${en('dev.error.dns_record_exists', {
        host: 'www.example.com',
        button: en('dev.domains.apply'),
      })}`,
    );
    expect(card()?.textContent).toContain(en('dev.domains.status.verified'));
  });

  it('stays a choice for a site on some paths only', async () => {
    const button = () =>
      [...document.querySelectorAll('button')].filter(
        (b) => b.textContent === en('dev.domains.addWww'),
      );
    domains = [domain('app', 'example.com', { paths: ['/offers'] })];
    await open();
    expect(button()).toHaveLength(1);
    act(() => root.unmount());
    document.body.innerHTML = '';
    domains = [
      domain('app', 'example.com', {
        www: { hostname: 'www.example.com', status: 'verified', last_error: null },
      }),
    ];
    await open();
    expect(button()).toHaveLength(0);
  });

  it('is not there for the other hostnames', async () => {
    domains = [domain('shortlink', 'go.example.com')];
    await open();
    expect(www()).toBeNull();
  });
});

describe('a DNS record in the way', () => {
  it('names the record and the button to press, on the card and in the failed call', async () => {
    const text = en('dev.error.dns_record_exists', {
      host: 'example.com',
      button: en('dev.domains.apply'),
    });
    const error = new TenantApiError(409, 'dns_record_exists', 'english detail', [
      { path: 'hostname', message: 'example.com' },
    ]);
    expect(errorMessage(en, error)).toBe(text);
    domains = [
      domain('app', 'example.com', { status: 'pending', last_error: 'dns_record_exists' }),
    ];
    await open();
    expect(document.querySelector('[data-testid="domain-app"]')?.textContent).toContain(text);
  });
});
