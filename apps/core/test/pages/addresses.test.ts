import { beforeEach, describe, expect, it } from 'vitest';
import type { CrmErrorShape } from '../../src/crm/errors';
import { createTestTenant, type TestTenant } from '../crm/helpers';
import { leadDefinition } from '../forms/helpers';

let t: TestTenant;

beforeEach(() => {
  t = createTestTenant();
});

const HOST = 'diari.example';

function failure(fn: () => unknown): CrmErrorShape {
  try {
    fn();
  } catch (error) {
    const { shape } = error as { shape?: CrmErrorShape };
    if (shape !== undefined) return shape;
    throw error;
  }
  throw new Error('expected a refusal');
}

const folder = (name: string, parent_id: string | null = null) =>
  t.op('pages.folders.create', { name, parent_id }).id;
const page = (path: string, folder_id: string | null = null, host?: string) =>
  t.op('pages.create', { title: path, path, folder_id, ...(host === undefined ? {} : { host }) })
    .id;
const live = (path: string, folder_id: string | null = null, host?: string) => {
  const id = page(path, folder_id, host);
  t.op('pages.publish', { id });
  return id;
};
const address = (id: string) => {
  const { host, path } = t.op('pages.get', { id });
  return `${host ?? ''}${path}`;
};
/** Runs the operation and accepts the changes it asks to confirm. */
function confirmed<T>(run: (confirm?: string) => T): T {
  const refused = failure(() => run());
  expect(refused).toMatchObject({ code: 'address_change', status: 409 });
  return run(refused.addresses!.confirm);
}
const setAddress = (id: string, data: { host?: string | null; slug?: string; dry_run?: boolean }) =>
  t.op('pages.folders.setAddress', { id, data });
const setConfirmed = (id: string, data: { host?: string | null; slug?: string }) =>
  confirmed((confirm) =>
    t.op('pages.folders.setAddress', {
      id,
      data: { ...data, ...(confirm === undefined ? {} : { confirm_address_change: confirm }) },
    }),
  );
const move = (ids: string[], folder_id: string | null, confirm?: string) =>
  t.op('pages.folders.moveItems', {
    ids,
    folder_id,
    ...(confirm === undefined ? {} : { confirm_address_change: confirm }),
  });
/** With every domain of these tests connected. */
const resolve = (host: string | null, path: string) => {
  const domains = { 'a.example': [], 'b.example': [], [HOST]: [] };
  const found = t.op('pages.resolve', { host, path, domains });
  return found === null ? null : { id: found.page.id, moved: found.moved_from !== null };
};

describe('folders with a domain', () => {
  it('gives the domain and the paths of the subfolders to every page inside', () => {
    const site = folder('Diari');
    const inside = folder('Corsi', site);
    const deeper = folder('Estate', inside);
    const ids = [
      page('/quaderni', site),
      page('/uno', inside),
      page('/due', deeper),
      page('/altra'),
    ];

    const { addresses, folder: saved } = setAddress(site, { host: HOST });
    expect(saved).toMatchObject({ host: HOST, slug: '' });
    expect(addresses).toMatchObject({ total: 3, live: 0, conflicts: [] });
    setAddress(inside, { slug: 'corsi' });
    expect(ids.map(address)).toEqual([
      `${HOST}/quaderni`,
      `${HOST}/corsi/uno`,
      `${HOST}/corsi/due`,
      '/altra',
    ]);

    setAddress(deeper, { slug: 'estate' });
    expect(address(ids[2]!)).toBe(`${HOST}/corsi/estate/due`);
    setAddress(inside, { slug: '' });
    expect(ids.slice(1, 3).map(address)).toEqual([`${HOST}/uno`, `${HOST}/estate/due`]);
  });

  it('asks to confirm only when published pages change address, and only the changes shown', () => {
    const site = folder('Diari');
    page('/bozza', site);
    const online = live('/quaderni', site);

    const preview = setAddress(site, { host: HOST, dry_run: true });
    expect(preview).toMatchObject({ applied: false, folder: { host: null } });
    expect(preview.addresses).toMatchObject({ total: 2, live: 1 });
    // Published pages first.
    expect(preview.addresses.changes[0]).toEqual({
      page_id: online,
      title: '/quaderni',
      from: { host: null, path: '/quaderni' },
      to: { host: HOST, path: '/quaderni' },
      live: true,
    });
    expect(address(online)).toBe('/quaderni');

    const refused = failure(() => setAddress(site, { host: HOST }));
    expect(refused.addresses?.confirm).toBe(preview.addresses.confirm);
    // Another page came in meanwhile: what was accepted is not what would happen.
    live('/nuova', site);
    const stale = failure(() =>
      t.op('pages.folders.setAddress', {
        id: site,
        data: { host: HOST, confirm_address_change: preview.addresses.confirm },
      }),
    );
    expect(stale.code).toBe('address_change');
    expect(t.op('pages.folders.get', { id: site }).host).toBeNull();
    expect(address(online)).toBe('/quaderni');

    setConfirmed(site, { host: HOST });
    expect(address(online)).toBe(`${HOST}/quaderni`);
  });

  it('keeps one folder per domain, www included, and never one inside the other', () => {
    const site = folder('Diari');
    const inside = folder('Corsi', site);
    const other = folder('Altro');
    setAddress(site, { host: HOST });
    expect(failure(() => setAddress(other, { host: `www.${HOST}` }))).toMatchObject({
      code: 'conflict',
      details: [{ path: 'host', message: 'already used by the folder "Diari"' }],
    });
    expect(failure(() => setAddress(inside, { host: 'altro.example' })).details?.[0]?.path).toBe(
      'host',
    );
    setAddress(other, { host: 'altro.example' });
    expect(
      failure(() => t.op('pages.folders.update', { id: other, data: { parent_id: inside } })).code,
    ).toBe('validation_failed');
    expect(t.op('pages.folders.get', { id: other }).parent_id).toBeNull();

    const root = folder('Radice');
    const child = folder('Figlia', root);
    setAddress(child, { host: 'figlia.example' });
    expect(failure(() => setAddress(root, { host: 'radice.example' })).details?.[0]?.path).toBe(
      'host',
    );
  });

  it('refuses a path where it would do nothing, and the ones the edge serves itself', () => {
    const site = folder('Diari');
    const inside = folder('Corsi', site);
    expect(failure(() => setAddress(inside, { slug: 'corsi' })).details?.[0]?.path).toBe('slug');
    setAddress(site, { host: HOST });
    expect(failure(() => setAddress(site, { slug: 'diari' })).details?.[0]?.path).toBe('slug');
    for (const slug of ['p', 'm', 'go', 'a', 'sign', 'health']) {
      expect(failure(() => setAddress(inside, { slug })).details?.[0]?.path, slug).toBe('slug');
    }
    setAddress(inside, { slug: 'corsi' });
  });

  it('lists the addresses already taken, saves nothing, and sees the www twin', () => {
    const site = folder('Diari');
    const inside = folder('Corsi', site);
    const taken = page('/quaderni', null, `www.${HOST}`);
    const wanted = page('/quaderni', site);
    const refused = failure(() => setAddress(site, { host: HOST }));
    expect(refused).toMatchObject({ code: 'conflict', status: 409 });
    expect(refused.addresses?.conflicts).toEqual([
      {
        page_id: wanted,
        title: '/quaderni',
        address: { host: HOST, path: '/quaderni' },
        reason: 'taken',
        taken_by: '/quaderni',
      },
    ]);
    expect(t.op('pages.folders.get', { id: site }).host).toBeNull();
    t.op('pages.delete', { id: taken });
    setAddress(site, { host: HOST });
  });

  it('sees two pages of the same operation that end on one address', () => {
    const site = folder('Diari');
    page('/x', folder('Uno', site));
    page('/x', folder('Due', site), 'altro.example');
    const { conflicts } = setAddress(site, { host: HOST, dry_run: true }).addresses;
    expect(conflicts).toMatchObject([
      { reason: 'taken', taken_by: '/x', address: { host: HOST, path: '/x' } },
    ]);
    expect(failure(() => setAddress(site, { host: HOST })).code).toBe('conflict');
  });

  it('shifts pages onto each other: one takes the address another is leaving', () => {
    const site = folder('Diari');
    const outer = folder('Esterna', site);
    const inner = folder('Interna', outer);
    setAddress(site, { host: HOST });
    setAddress(inner, { slug: 'blu' });
    const ids = [page('/', outer), page('/', inner), page('/x', outer), page('/x', inner)];
    expect(ids.map(address)).toEqual([`${HOST}/`, `${HOST}/blu`, `${HOST}/x`, `${HOST}/blu/x`]);
    setAddress(outer, { slug: 'blu' });
    expect(ids.map(address)).toEqual([
      `${HOST}/blu`,
      `${HOST}/blu/blu`,
      `${HOST}/blu/x`,
      `${HOST}/blu/blu/x`,
    ]);
    setAddress(outer, { slug: '' });
    expect(ids.map(address)).toEqual([`${HOST}/`, `${HOST}/blu`, `${HOST}/x`, `${HOST}/blu/x`]);
  });

  it('does not repeat a path somebody had already typed by hand', () => {
    const site = folder('Diari');
    const inside = folder('Corsi', site);
    setAddress(site, { host: HOST });
    const typed = page('/corsi/uno', inside);
    const named = page('/corsi', inside);
    expect(setAddress(inside, { slug: 'corsi' }).addresses.total).toBe(0);
    expect(address(typed)).toBe(`${HOST}/corsi/uno`);
    // The landing of the folder, as for one created after the folder had the path.
    expect(address(named)).toBe(`${HOST}/corsi`);
  });

  it('names the twin of an old pair that shares its address apart from www', () => {
    const site = folder('Diari');
    const inside = page('/x', site, `www.${HOST}`);
    const twin = page('/y', null, HOST);
    // Such pairs are older than the rule that refuses them.
    t.db.run(`UPDATE page_pages SET path = '/x' WHERE id = ?`, twin);
    const refused = failure(() => setAddress(site, { host: HOST }));
    expect(refused.addresses?.conflicts).toMatchObject([
      { page_id: inside, reason: 'taken', taken_by: '/y' },
    ]);
    setAddress(site, { host: `www.${HOST}` });
    t.op('pages.delete', { id: twin });
    setAddress(site, { host: HOST });
    expect(address(inside)).toBe(`${HOST}/x`);
  });

  it('asks again when a page of the preview went online meanwhile', () => {
    const site = folder('Diari');
    live('/uno', site);
    const draft = page('/due', site);
    const { confirm } = setAddress(site, { host: HOST, dry_run: true }).addresses;
    t.op('pages.publish', { id: draft });
    const refused = failure(() =>
      t.op('pages.folders.setAddress', {
        id: site,
        data: { host: HOST, confirm_address_change: confirm },
      }),
    );
    expect(refused).toMatchObject({ code: 'address_change', addresses: { live: 2 } });
  });

  it('counts a page once however many times it is named', () => {
    const site = folder('Diari');
    setAddress(site, { host: HOST });
    const ids = Array.from({ length: 95 }, (_, i) => page(`/n${i}`));
    expect(move([...ids, ids[0]!], site).moved).toBe(95);
  });

  it('leaves synced templates alone', () => {
    const site = folder('Diari');
    const template = t.op('pages.createTemplate', { title: 'Testata', folder_id: site });
    setAddress(site, { host: HOST });
    expect(t.op('pages.get', { id: template.id })).toMatchObject({
      host: null,
      path: template.path,
    });
  });

  it('checks reserved words, length and the paths a domain is limited to on every address', () => {
    const site = folder('Diari');
    const inside = folder('Corsi', site);
    page('/x/y', inside);
    page(`/${'l'.repeat(290)}`, inside);
    setAddress(site, { host: HOST });
    const { conflicts } = setAddress(inside, {
      slug: 'un-percorso-lungo',
      dry_run: true,
    }).addresses;
    expect(conflicts).toMatchObject([{ reason: 'too_long' }]);
    const limited = t.op('pages.folders.setAddress', {
      id: inside,
      data: { slug: 'corsi', dry_run: true },
      domains: { [HOST]: ['/offerte'] },
    });
    expect(limited.addresses.conflicts).toContainEqual(
      expect.objectContaining({
        reason: 'outside_paths',
        address: { host: HOST, path: '/corsi/x/y' },
      }),
    );
  });
});

describe('a domain connected only on some paths', () => {
  const domains = { [HOST]: ['/offerte'] };

  it('is respected by every way into its folder', () => {
    const site = folder('Diari');
    const inside = folder('Corsi', site);
    setAddress(site, { host: HOST });
    const out = page('/fuori');
    const fine = page('/offerte/natale');
    const moved = failure(() =>
      t.op('pages.folders.moveItems', { ids: [out, fine], folder_id: site, domains }),
    );
    expect(moved).toMatchObject({ code: 'conflict', status: 409 });
    expect(moved.addresses!.conflicts).toMatchObject([{ page_id: out, reason: 'outside_paths' }]);
    t.op('pages.folders.moveItems', { ids: [fine], folder_id: site, domains });
    expect(address(fine)).toBe(`${HOST}/offerte/natale`);

    const elsewhere = folder('Altrove');
    page('/altra', elsewhere);
    const reparented = failure(() =>
      t.op('pages.folders.update', { id: elsewhere, data: { parent_id: site }, domains }),
    );
    expect(reparented.addresses!.conflicts).toMatchObject([{ reason: 'outside_paths' }]);

    setAddress(inside, { slug: 'offerte' });
    page('/estate', inside);
    const deleted = failure(() =>
      t.op('pages.folders.delete', { id: inside, mode: 'move_to_parent', domains }),
    );
    expect(deleted.addresses!.conflicts).toMatchObject([
      { address: { host: HOST, path: '/estate' }, reason: 'outside_paths' },
    ]);
  });

  it('refuses pages created, edited, copied or restored outside those paths', () => {
    const site = folder('Diari');
    setAddress(site, { host: HOST });
    const create = (path: string, at: { folder_id?: string; host?: string }) =>
      t.op('pages.create', { title: path, path, ...at, domains }).id;
    const id = create('/offerte/uno', { folder_id: site });
    const refusals = [
      () => create('/fuori', { folder_id: site }),
      () => t.op('pages.update', { id, data: { path: '/fuori' }, domains }),
      () => t.op('pages.duplicate', { id, path: '/fuori', domains }),
    ];
    for (const refused of refusals) {
      expect(failure(refused).details).toEqual([
        { path: 'path', message: `${HOST} serves only /offerte` },
      ]);
    }
    // A host typed by hand, outside every folder; a domain we do not know is not judged.
    const byHand = { ...domains, 'altro.example': ['/offerte'] };
    expect(
      failure(() =>
        t.op('pages.create', { title: 'x', path: '/x', host: 'altro.example', domains: byHand }),
      ).code,
    ).toBe('validation_failed');
    create('/x', { host: 'altro.example' });
    // Only its twin is connected: visitors reach the page there, within the same limits.
    const twin = { [`www.altro.example`]: ['/offerte'] };
    const refusedTwin = failure(() =>
      t.op('pages.create', { title: 'y', path: '/y', host: 'altro.example', domains: twin }),
    );
    expect(refusedTwin.details?.[0]?.message).toBe('altro.example serves only /offerte');
    expect(t.op('pages.update', { id, data: { title: 'Nuovo' }, domains }).title).toBe('Nuovo');

    const trashed = page('/vecchia', site);
    t.op('pages.delete', { id: trashed });
    setAddress(site, { host: null });
    t.op('pages.folders.setAddress', { id: site, data: { host: 'nuovo.example' } });
    expect(
      failure(() =>
        t.op('pages.restore', { id: trashed, domains: { 'nuovo.example': ['/offerte'] } }),
      ).code,
    ).toBe('validation_failed');
  });
});

describe('pages in and out of a folder with a domain', () => {
  it('keeps the address of a page that leaves, whatever the way out', () => {
    const site = folder('Diari');
    const inside = folder('Corsi', site);
    setAddress(site, { host: HOST });
    setAddress(inside, { slug: 'corsi' });
    const id = live('/uno', inside);
    // Out of the folder, then the domain off the folder: nothing to confirm, nothing changes.
    move([id], null);
    expect(address(id)).toBe(`${HOST}/corsi/uno`);
    // Back in: its own part is still `/uno`.
    move([id], inside);
    expect(address(id)).toBe(`${HOST}/corsi/uno`);
    expect(setAddress(site, { host: null }).addresses.total).toBe(0);
    expect(address(id)).toBe(`${HOST}/corsi/uno`);
    // On another domain only that part follows.
    const other = folder('Altro');
    setAddress(other, { host: 'altro.example' });
    confirmed((confirm) => move([id], other, confirm));
    expect(address(id)).toBe('altro.example/uno');
  });

  it('follows the folder on move, reparent and delete, with a confirmation for published pages', () => {
    const site = folder('Diari');
    const inside = folder('Corsi', site);
    const outside = folder('Archivio');
    setAddress(site, { host: HOST });
    setAddress(inside, { slug: 'corsi' });
    const id = live('/uno', outside);
    expect(failure(() => move([id], inside)).code).toBe('address_change');
    expect(t.op('pages.get', { id })).toMatchObject({ folder_id: outside, path: '/uno' });

    confirmed((confirm) =>
      t.op('pages.folders.update', {
        id: outside,
        data: {
          parent_id: inside,
          ...(confirm === undefined ? {} : { confirm_address_change: confirm }),
        },
      }),
    );
    expect(address(id)).toBe(`${HOST}/corsi/uno`);

    confirmed((confirm) =>
      t.op('pages.folders.delete', {
        id: inside,
        mode: 'move_to_parent',
        confirm_address_change: confirm,
      }),
    );
    expect(address(id)).toBe(`${HOST}/uno`);
    // The folder with the domain goes away: its pages keep their address.
    t.op('pages.folders.delete', { id: site, mode: 'move_to_parent' });
    expect(address(id)).toBe(`${HOST}/uno`);
  });

  it('puts new, edited and copied pages under the path of the folder', () => {
    const site = folder('Diari');
    const inside = folder('Corsi', site);
    setAddress(site, { host: HOST });
    setAddress(inside, { slug: 'corsi' });
    const id = page('/uno', inside);
    const update = (data: { path?: string; host?: string | null }) => {
      t.op('pages.update', { id, data });
      return address(id);
    };
    expect(address(id)).toBe(`${HOST}/corsi/uno`);
    expect(address(page('/corsi/due', inside, `www.${HOST}`))).toBe(`${HOST}/corsi/due`);
    expect(address(page('/', inside))).toBe(`${HOST}/corsi`);
    expect(update({ path: '/corsi/uno', host: null })).toBe(`${HOST}/corsi/uno`);
    expect(update({ path: '/tre' })).toBe(`${HOST}/corsi/tre`);
    expect(failure(() => update({ host: 'altro.example' })).details?.[0]?.path).toBe('host');
    expect(failure(() => page('/x', null, HOST)).details?.[0]?.path).toBe('host');

    expect(address(t.op('pages.duplicate', { id }).id)).toBe(`${HOST}/corsi/tre-copy`);
    expect(address(t.op('pages.duplicate', { id, path: '/quattro' }).id)).toBe(
      `${HOST}/corsi/quattro`,
    );
    // The folder changes path: copies and edited pages go with it.
    setAddress(inside, { slug: 'lezioni' });
    expect(address(id)).toBe(`${HOST}/lezioni/tre`);
  });

  it('keeps the paths of the edge from pages on a domain, not from the others', () => {
    // Under `/p/<slug>` nothing else answers there.
    const id = page('/sign/x');
    t.op('pages.update', { id, data: { path: '/s/promo' } });
    expect(address(t.op('pages.duplicate', { id, path: '/go/x' }).id)).toBe('/go/x');
    expect(failure(() => page('/f/x')).details?.[0]?.path).toBe('path');

    for (const refused of [
      () => page('/s/altra', null, 'a.example'),
      () => page('/vd/altra', null, 'a.example'),
      () => page('/video.js', null, 'a.example'),
      () => t.op('pages.update', { id, data: { host: 'a.example' } }),
    ]) {
      expect(failure(refused).details?.[0]?.path).toBe('path');
    }
    const site = folder('Diari');
    setAddress(site, { host: HOST });
    expect(failure(() => move([id], site)).addresses?.conflicts).toMatchObject([
      { page_id: id, reason: 'reserved' },
    ]);
    // On a domain since before the rule: it can be edited, not moved to another one of those.
    t.db.run(`UPDATE page_pages SET host = 'a.example' WHERE id = ?`, id);
    expect(t.op('pages.update', { id, data: { path: '/s/promo', title: 'Nuovo' } }).title).toBe(
      'Nuovo',
    );
    expect(failure(() => t.op('pages.update', { id, data: { path: '/s/y' } })).code).toBe(
      'validation_failed',
    );
  });

  it('gives a page back from the trash the address its folder has now', () => {
    const site = folder('Diari');
    const id = live('/uno', site);
    t.op('pages.delete', { id });
    setAddress(site, { host: HOST });
    page('/uno', site);
    expect(failure(() => t.op('pages.restore', { id })).code).toBe('conflict');
    const other = page('/due', site);
    t.op('pages.delete', { id: other });
    setAddress(site, { host: 'nuovo.example' });
    expect(t.op('pages.restore', { id: other })).toMatchObject({
      host: 'nuovo.example',
      path: '/due',
    });
  });

  it('does not touch the date of pages nobody edited', () => {
    const site = folder('Diari');
    const id = page('/uno', site);
    const { updated_at } = t.op('pages.get', { id });
    setAddress(site, { host: HOST });
    expect(t.op('pages.get', { id }).updated_at).toBe(updated_at);
  });
});

describe('old addresses of published pages', () => {
  it('finds the page at every address it had, without chains', () => {
    const site = folder('Diari');
    const inside = folder('Corsi', site);
    const id = live('/quaderni', inside);
    setConfirmed(site, { host: HOST });
    setConfirmed(inside, { slug: 'corsi' });
    t.op('pages.update', { id, data: { path: '/taccuini' } });
    expect(resolve(HOST, '/corsi/taccuini')).toEqual({ id, moved: false });
    for (const [host, path] of [
      [null, '/quaderni'],
      [HOST, '/quaderni'],
      [`www.${HOST}`, '/Quaderni/'],
      [HOST, '/corsi/quaderni'],
    ] as const) {
      expect(resolve(host, path), `${host} ${path}`).toEqual({ id, moved: true });
    }
    // And back: the first address is the page again, the others lead to it.
    t.op('pages.update', { id, data: { path: '/quaderni' } });
    expect(resolve(HOST, '/corsi/quaderni')).toEqual({ id, moved: false });
    expect(resolve(HOST, '/corsi/taccuini')).toEqual({ id, moved: true });
  });

  it('lets a real page win over an old link, and follows neither drafts nor the trash', () => {
    const id = live('/uno', null, 'a.example');
    t.op('pages.update', { id, data: { path: '/due' } });
    const next = page('/uno', null, 'a.example');
    expect(resolve('a.example', '/uno')).toEqual({ id, moved: true });
    t.op('pages.publish', { id: next });
    expect(resolve('a.example', '/uno')).toEqual({ id: next, moved: false });
    t.op('pages.delete', { id: next });
    expect(resolve('a.example', '/uno')).toEqual({ id, moved: true });
    t.op('pages.unpublish', { id });
    expect(resolve('a.example', '/uno')).toBeNull();
    // A page never published leaves no trace.
    const draft = page('/bozza', null, 'a.example');
    t.op('pages.update', { id: draft, data: { path: '/altra' } });
    t.op('pages.publish', { id: draft });
    expect(resolve('a.example', '/bozza')).toBeNull();
  });

  it('never takes the old link of an online page for one that is not', () => {
    const online = live('/offerta', null, 'a.example');
    t.op('pages.update', { id: online, data: { path: '/nuova' } });
    const other = live('/offerta', null, 'a.example');
    t.op('pages.unpublish', { id: other });
    expect(resolve('a.example', '/offerta')).toEqual({ id: online, moved: true });
    t.op('pages.update', { id: other, data: { path: '/messa-da-parte' } });
    expect(resolve('a.example', '/offerta')).toEqual({ id: online, moved: true });

    // Back from the trash, into a folder that got a path meanwhile.
    const site = folder('A');
    const inside = folder('Corsi', site);
    setAddress(site, { host: 'a.example' });
    const trashed = live('/offerta', inside);
    t.op('pages.delete', { id: trashed });
    setAddress(inside, { slug: 'corsi' });
    t.op('pages.restore', { id: trashed });
    expect(address(trashed)).toBe('a.example/corsi/offerta');
    expect(resolve('a.example', '/offerta')).toEqual({ id: online, moved: true });

    // Once that page is offline too, the last one that was there is found again when it returns.
    t.op('pages.unpublish', { id: online });
    t.op('pages.update', { id: trashed, data: { path: '/corsi/finale' } });
    t.op('pages.publish', { id: trashed });
    expect(resolve('a.example', '/corsi/offerta')).toEqual({ id: trashed, moved: true });
  });

  it('leads the old links of a page back from the trash to where it is now', () => {
    const site = folder('Diari');
    const inside = folder('Corsi', site);
    const id = live('/uno', inside);
    t.op('pages.delete', { id });
    setAddress(site, { host: HOST });
    setAddress(inside, { slug: 'corsi' });
    t.op('pages.restore', { id });
    t.op('pages.publish', { id });
    expect(resolve(HOST, '/corsi/uno')).toEqual({ id, moved: false });
    expect(resolve(null, '/uno')).toEqual({ id, moved: true });
    // Links written without the domain, followed from the new one.
    expect(resolve(HOST, '/uno')).toEqual({ id, moved: true });
  });

  it('remembers the pages of a host with www under both names', () => {
    const id = live('/uno', null, 'www.a.example');
    t.op('pages.update', { id, data: { path: '/due' } });
    expect(resolve('a.example', '/uno')).toEqual({ id, moved: true });
    expect(resolve('www.a.example', '/uno')).toEqual({ id, moved: true });
  });

  it('leads a workspace link to the page that took the place of another on its domain', () => {
    const old = live('/offerta');
    t.op('pages.update', { id: old, data: { host: 'a.example' } });
    t.op('pages.update', { id: old, data: { path: '/offerta-2026' } });
    // The same path on another domain is another page.
    live('/offerta', null, 'b.example');
    expect(resolve(null, '/offerta')).toEqual({ id: old, moved: true });
    const next = live('/offerta', null, 'a.example');
    expect(resolve(null, '/offerta')).toEqual({ id: next, moved: true });
    t.op('pages.unpublish', { id: next });
    expect(resolve(null, '/offerta')).toEqual({ id: old, moved: true });
  });

  it('keeps a workspace link alive when the page it named goes offline', () => {
    const old = live('/offerta');
    t.op('pages.update', { id: old, data: { host: 'b.example' } });
    const elsewhere = live('/offerta', null, 'a.example');
    expect(resolve(null, '/offerta')).toEqual({ id: old, moved: true });
    t.op('pages.delete', { id: old });
    expect(resolve(null, '/offerta')).toEqual({ id: elsewhere, moved: true });
    // Published in its place, on its domain: it comes before the page of the other one.
    const next = live('/offerta', null, 'b.example');
    expect(resolve(null, '/offerta')).toEqual({ id: next, moved: true });
    t.op('pages.unpublish', { id: next });
    t.op('pages.unpublish', { id: elsewhere });
    expect(resolve(null, '/offerta')).toBeNull();
  });

  it('leads a workspace link that two domains can mean to the first one, or to the one not connected', () => {
    const first = live('/x', null, 'a.example');
    expect(resolve(null, '/x')).toEqual({ id: first, moved: true });
    const second = live('/x', null, 'b.example');
    expect(resolve(null, '/x')).toEqual({ id: first, moved: true });
    // One of the domains is not connected: that page has no other address.
    const shown = (domains: Record<string, string[]>) =>
      t.op('pages.resolve', { host: null, path: '/x', domains })?.page.id;
    expect(shown({ 'a.example': [] })).toBe(second);
    // Neither is connected: the first one, rather than none.
    expect(shown({})).toBe(first);
    const own = live('/x');
    expect(resolve(null, '/x')).toEqual({ id: own, moved: false });
    t.op('pages.update', { id: own, data: { path: '/y' } });
    expect(resolve(null, '/x')).toEqual({ id: own, moved: true });
  });
});

describe('what stops working on the new domain', () => {
  const embed = (formId: string) => ({
    editorKind: 'canvas',
    body: [
      {
        id: 'root',
        type: 'container',
        children: [{ id: 'f', type: 'form', settings: { formId } }],
      },
    ],
  });
  const form = (name: string, settings: object) =>
    t.op('forms.create', { name, definition: leadDefinition({ settings }) } as never) as {
      id: string;
    };

  it('names forms and checkouts that refuse it, also inside a template, and only those on the pages', () => {
    const site = folder('Diari');
    const strict = form('Contatti', { allowed_domains: ['t.example'] });
    const fine = form('Newsletter', { allowed_domains: [HOST] });
    const open = form('Aperto', { turnstile_enabled: true });
    const inTemplate = form('Testata', { allowed_domains: ['t.example'] });
    const template = t.op('pages.createTemplate', {
      title: 'Testata',
      document: embed(inTemplate.id),
    });
    t.op('pages.publish', { id: template.id });
    // On a published page that does not move, directly and in a template of its own.
    const footer = t.op('pages.createTemplate', {
      title: 'Piede',
      document: embed(form('Nel piede', { allowed_domains: ['t.example'] }).id),
    });
    t.op('pages.publish', { id: footer.id });
    const elsewhere = embed(form('Altrove', { allowed_domains: ['t.example'] }).id);
    elsewhere.body[0]!.children.push({
      id: 't',
      type: 'templateRef',
      settings: { templateId: footer.id },
    } as never);
    const still = t.op('pages.create', { title: 'Ferma', path: '/ferma', document: elsewhere });
    t.op('pages.publish', { id: still.id });
    const document = {
      editorKind: 'canvas',
      body: [
        {
          id: 'root',
          type: 'container',
          children: [
            ...[strict, fine, open].map((f, i) => ({
              id: `f${i}`,
              type: 'form',
              settings: { formId: f.id },
            })),
            { id: 't', type: 'templateRef', settings: { templateId: template.id } },
          ],
        },
      ],
    };
    const id = t.op('pages.create', {
      title: 'Quaderni',
      path: '/quaderni',
      folder_id: site,
      document,
      seo: { canonical: 'https://t.example/p/acme/quaderni' },
    }).id;
    // A draft has no visitors to warn about.
    expect(setAddress(site, { host: HOST, dry_run: true }).addresses.warnings).toEqual([]);
    t.op('pages.publish', { id });
    const { warnings } = setAddress(site, { host: HOST, dry_run: true }).addresses;
    expect(warnings.map(({ kind, name }) => `${kind} ${name}`).sort()).toEqual([
      'canonical Quaderni',
      'form_domains Contatti',
      'form_domains Testata',
      'form_turnstile Aperto',
    ]);
  });
});

describe('many pages', () => {
  it('finds a form that refuses the new domain on any of them', () => {
    const site = folder('Diari');
    for (let i = 0; i < 100; i += 1) live(`/p-${String(i)}`, site);
    const refusing = t.op('forms.create', {
      name: 'Contatti',
      definition: leadDefinition({ settings: { allowed_domains: ['t.example'] } }),
    } as never) as { id: string };
    // Pages are read by title: this one comes last.
    const { id } = t.op('pages.create', {
      title: 'Zeta',
      path: '/zeta',
      folder_id: site,
      document: {
        editorKind: 'canvas',
        body: [{ id: 'f', type: 'form', settings: { formId: refusing.id } }],
      },
    });
    t.op('pages.publish', { id });
    const { warnings } = setAddress(site, { host: HOST, dry_run: true }).addresses;
    expect(warnings).toMatchObject([{ kind: 'form_domains', name: 'Contatti' }]);
  });
});

describe('search', () => {
  it('finds a title as it is written, accents and capitals included, and a pasted address', () => {
    const id = t.op('pages.create', {
      title: 'È il momento, PERCHÉ IO',
      path: '/momento',
      host: HOST,
    }).id;
    page('/altra');
    for (const q of [
      'È il',
      'PERCHÉ',
      'MOMENTO',
      `https://${HOST}/mom`,
      `https://www.${HOST}/momento/?utm_source=ads`,
      `${HOST.toUpperCase()}/momento`,
    ]) {
      expect(
        t.op('pages.list', { limit: 10, q } as never).data.map((p) => p.id),
        q,
      ).toEqual([id]);
    }
  });
});
