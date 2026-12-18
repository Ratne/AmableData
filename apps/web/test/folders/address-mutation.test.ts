// @vitest-environment jsdom
import type { AddressChanges, FolderKind } from '@amable/api-types';
import { loadCatalog } from '@amable/i18n/client';
import { toast } from '@amable/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderClient } from '../../src/features/folders/api';
import { useAddressMutation } from '../../src/features/folders/components/address-changes';
import { I18nProvider } from '../../src/i18n';

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useParams: () => ({ tenant: 'acme' }),
}));

const addresses = (confirm: string, conflict = false): AddressChanges => ({
  total: 7,
  live: 1,
  changes: Array.from({ length: 7 }, (_, i) => ({
    page_id: `page-${String(i)}`,
    title: `Page ${String(i)}`,
    from: { host: null, path: `/p${String(i)}` },
    to: { host: 'example.com', path: `/p${String(i)}` },
    live: i === 0,
  })),
  conflicts: conflict
    ? [
        {
          page_id: 'page-0',
          title: 'Page 0',
          address: { host: 'example.com', path: '/p0' },
          reason: 'taken',
          taken_by: 'Home',
        },
      ]
    : [],
  warnings: [],
  confirm,
});

interface Move {
  ids: string[];
  folder_id: string | null;
  confirm_address_change?: string;
}

let permissions: string[];
/** Confirm value the server wants (null: no address changes). */
let wanted: string | null;
let conflict: boolean;
let moves: Array<{ url: string; body: Move }>;
/** Answers of the moves wait for this. */
let gate: Promise<void>;
let root: Root | null = null;
let client: QueryClient;
let move: ReturnType<
  typeof useAddressMutation<{ ids: string[]; folderId: string | null }, unknown>
>;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const server = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  if (url.endsWith('/me')) return json(200, { permissions });
  if (url.endsWith('/pageHosts'))
    return json(200, { default_base_url: 'https://pages.example.test/p/acme', data: [] });
  const body = (
    init?.method === 'DELETE'
      ? Object.fromEntries(new URL(url, 'https://app.test').searchParams)
      : JSON.parse(String(init?.body))
  ) as Move;
  moves.push({ url, body });
  await gate;
  if (conflict) {
    const refused = { error: 'conflict', message: 'taken', addresses: addresses('x', true) };
    return json(409, refused);
  }
  if (wanted !== null && body.confirm_address_change !== wanted) {
    const refused = { error: 'address_change', message: 'check', addresses: addresses(wanted) };
    return json(409, refused);
  }
  return json(200, { folder_id: body.folder_id, moved: 1, missing: [] });
};

async function until(done: () => boolean) {
  await vi.waitFor(
    async () => {
      await act(() => new Promise((tick) => setTimeout(tick, 1)));
      expect(done()).toBe(true);
    },
    { interval: 1, timeout: 4000 },
  );
}
/** Every move, the waiting ones too, has its answer. */
const idle = () => until(() => client.isMutating() === 0 && !move.isPending);
const shown = (text: string) => until(() => dialog()?.textContent.includes(text) === true);
/** The server refused the last of `sent` moves and the list can be accepted. */
const asked = (sent: number) =>
  until(() => moves.length >= sent && button('Confirm') !== undefined);

type Send = (
  api: FolderClient,
  input: { ids: string[]; folderId: string | null },
  confirm?: string,
) => Promise<unknown>;

async function mount(
  kind: FolderKind,
  send: Send = (api, input, confirm) => api.moveItems(input.ids, input.folderId, confirm),
) {
  function Probe() {
    move = useAddressMutation(kind, ['items'], send, () => 'moved');
    return move.dialog;
  }
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(document.createElement('div'));
  act(() =>
    root?.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(I18nProvider, null, createElement(Probe)),
      ),
    ),
  );
  await until(() => move !== undefined);
}

const dialog = () => document.querySelector('[role=dialog]');
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find(
    (b) => b.textContent === name,
  );
const click = (name: string, detail = 1) =>
  act(() => {
    button(name)!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
  });

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await loadCatalog('en');
});

beforeEach(() => {
  permissions = ['pages:write', 'pages:publish'];
  wanted = 'v1';
  conflict = false;
  moves = [];
  gate = Promise.resolve();
  vi.stubGlobal('fetch', vi.fn(server));
  vi.spyOn(toast, 'success').mockReturnValue(1);
  vi.spyOn(toast, 'error').mockReturnValue(1);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('moving published pages to another address', () => {
  const drop = (id: string) => move.mutate({ ids: [id], folderId: 'f' });
  const sent = () =>
    moves.map(({ body }) => [...body.ids, body.confirm_address_change ?? 'unconfirmed']);

  it('shows the new addresses and sends the confirm value only once accepted', async () => {
    await mount('page');
    act(() => drop('a'));
    await asked(1);
    await shown('pages.example.test/p/acme/p0');
    const text = dialog()?.textContent ?? '';
    expect(text).toContain('7 pages change address');
    expect(text).toContain('example.com/p4');
    expect(text).not.toContain('example.com/p5');
    expect(text).toContain('+2 more');
    expect(text).toContain('Old links keep working.');
    expect(sent()).toEqual([['a', 'unconfirmed']]);
    expect(move.isPending).toBe(true);

    click('Confirm');
    await idle();
    expect(sent()).toEqual([
      ['a', 'unconfirmed'],
      ['a', 'v1'],
    ]);
    expect(dialog()).toBeNull();
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('moved');
  });

  it('accepts the new addresses of a deleted folder the same way', async () => {
    await mount('page', (api, _, confirm) => api.remove('f', 'move_to_parent', confirm));
    act(() => drop('a'));
    await asked(1);
    click('Confirm');
    await idle();
    expect(moves.map(({ body }) => body)).toEqual([
      { mode: 'move_to_parent' },
      { mode: 'move_to_parent', confirm_address_change: 'v1' },
    ]);
  });

  it('asks again when the pages changed meanwhile', async () => {
    await mount('page');
    act(() => drop('a'));
    await asked(1);
    wanted = 'v2';
    click('Confirm');
    await asked(2);
    click('Confirm');
    await idle();
    expect(sent()).toEqual([
      ['a', 'unconfirmed'],
      ['a', 'v1'],
      ['a', 'v2'],
    ]);
    expect(dialog()).toBeNull();
  });

  it('changes nothing and shows no error when cancelled', async () => {
    await mount('page');
    act(() => drop('a'));
    await asked(1);
    click('Cancel');
    await idle();
    expect(moves).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('does not take the second click of a double click for a yes', async () => {
    await mount('page');
    act(() => drop('a'));
    await asked(1);
    click('Confirm', 2);
    expect(dialog()).not.toBeNull();
    expect(moves).toHaveLength(1);
  });

  it('sends a repeated drop once, and another one after the answer to the first', async () => {
    await mount('page');
    act(() => {
      drop('a');
      drop('a');
      drop('b');
    });
    await asked(1);
    expect(sent()).toEqual([['a', 'unconfirmed']]);
    click('Confirm');
    await asked(3);
    expect(sent()).toEqual([
      ['a', 'unconfirmed'],
      ['a', 'v1'],
      ['b', 'unconfirmed'],
    ]);
    click('Cancel');
    await idle();
    // The same drop again, once the first one is over.
    act(() => drop('b'));
    await asked(4);
    expect(sent()[3]).toEqual(['b', 'unconfirmed']);
  });

  it('lets the next move go when the page is left without an answer', async () => {
    await mount('page');
    act(() => drop('a'));
    await asked(1);
    act(() => root?.unmount());
    await until(() => client.isMutating() === 0);
    expect(moves).toHaveLength(1);
  });

  it('says that nothing moved when the answer comes after the list was left', async () => {
    let open = () => {};
    gate = new Promise((done) => (open = done));
    await mount('page');
    act(() => drop('a'));
    await until(() => moves.length === 1);
    act(() => root?.unmount());
    open();
    await until(() => client.isMutating() === 0);
    expect(moves).toHaveLength(1);
    expect(toast.error).toHaveBeenCalledWith(
      'Change not applied: check the addresses of the pages',
    );
  });

  it('only lists the conflicts of a move that cannot be done', async () => {
    conflict = true;
    await mount('page');
    act(() => drop('a'));
    await shown('“Page 0”: example.com/p0 is already used by “Home”');
    expect(button('Confirm')).toBeUndefined();
  });

  it('offers no confirmation without the permission to publish', async () => {
    permissions = ['pages:write'];
    await mount('page');
    act(() => drop('a'));
    await shown('permission to publish pages');
    expect(button('Confirm')).toBeUndefined();
  });

  it('sends the moves of the other folders at once, the repeated ones too', async () => {
    wanted = null;
    let open = () => {};
    gate = new Promise((done) => (open = done));
    await mount('automation');
    act(() => {
      drop('a');
      drop('a');
    });
    await until(() => moves.length === 2);
    open();
    await idle();
    expect(moves[0]?.url).toBe('/api/v2/t/acme/automationFolders/moveItems');
    expect(moves[0]?.body).toEqual({ ids: ['a'], folder_id: 'f' });
    expect(dialog()).toBeNull();
  });
});
