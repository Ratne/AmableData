import { isHtmlDocument, type BuilderDocumentInput, type ElementNode, type PageDocument } from '@amable/builder';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestTenant, outbox as allEvents, type TestTenant } from '../crm/helpers';

let t: TestTenant;

beforeEach(() => {
  t = createTestTenant();
});

function doc(title = 'Hello'): BuilderDocumentInput {
  return {
    editorKind: 'canvas',
    body: [
      {
        id: 'root',
        type: 'container',
        children: [
          { id: 'h', type: 'heading', settings: { title } },
          { id: 't', type: 'text', settings: { editor: '<p>Hi</p><script>alert(1)</script><img src=x onerror=alert(1)>' } },
        ],
      },
    ],
  };
}

function body(document: PageDocument | undefined): ElementNode[] {
  if (document === undefined) return [];
  if (isHtmlDocument(document)) throw new Error('expected a canvas document');
  return document.body;
}

function outbox(type: string): Array<Record<string, unknown>> {
  return t.db
    .all<{ payload: string }>(`SELECT payload FROM crm_outbox WHERE type = ? ORDER BY occurred_at`, type)
    .map((r) => JSON.parse(r.payload) as Record<string, unknown>);
}

function errorCode(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return (error as { shape?: { code: string } }).shape?.code ?? 'thrown';
  }
  return 'none';
}

describe('pages ops', () => {
  it('invalidates reviewed publication only when versioned metadata changes', () => {
    const page = t.op('pages.create', { title: 'Reviewed', path: '/reviewed' });
    const update = (data: Parameters<typeof t.op<'pages.update'>>[1]['data']) =>
      t.op('pages.update', { id: page.id, data });
    expect(update({ title: '  Reviewed  ', path: '/renamed', seo: { noindex: false }, settings: { lang: null } }))
      .toMatchObject({ draft_revision: 1, path: '/renamed' });
    expect(update({ title: 'Changed title' }).draft_revision).toBe(2);
    expect(update({ seo: { title: 'Changed SEO' } }).draft_revision).toBe(3);
    expect(update({ settings: { favicon: '/m/workspace/fixture.png' } }).draft_revision).toBe(4);
    expect(update({ seo: { title: 'Changed SEO', description: null } }).draft_revision).toBe(4);

    expect(t.op('pages.publish', { id: page.id, base_revision: 1 })).toEqual({
      ok: false, error: 'stale_draft', draft_revision: 4,
    });
    expect(t.op('pages.get', { id: page.id })).toMatchObject({ status: 'draft', draft_revision: 4 });
    expect(t.op('pages.versions', { id: page.id }).data).toEqual([]);
    expect(outbox('page.published')).toEqual([]);

    expect(t.op('pages.publish', { id: page.id, base_revision: 4 })).toMatchObject({
      page: { title: 'Changed title', status: 'published', seo: { title: 'Changed SEO' } },
      version: { version: 1 },
    });
    expect(outbox('page.published')).toHaveLength(1);
  });

  it('leaves the draft, live version, version history and events unchanged on stale revisions', () => {
    const page = t.op('pages.create', {
      title: 'Revisions',
      path: '/revisions',
      document: doc('First'),
    });
    expect(
      t.op('pages.saveDraft', { id: page.id, document: doc('Second'), base_revision: 1 }),
    ).toEqual({
      ok: true,
      draft_revision: 2,
    });
    expect(t.op('pages.publish', { id: page.id, base_revision: 1 })).toEqual({
      ok: false,
      error: 'stale_draft',
      draft_revision: 2,
    });
    expect(t.op('pages.get', { id: page.id })).toMatchObject({
      status: 'draft',
      draft_revision: 2,
    });
    expect(t.op('pages.versions', { id: page.id }).data).toEqual([]);
    expect(allEvents(t)).toEqual([]);

    const published = t.op('pages.publish', { id: page.id, base_revision: 2 });
    if ('ok' in published) throw new Error('Expected the current draft to be published');
    expect(published.version.version).toBe(1);
    expect(
      t.op('pages.saveDraft', { id: page.id, document: doc('Third'), base_revision: 2 }),
    ).toEqual({
      ok: true,
      draft_revision: 3,
    });
    const afterSave = t.op('pages.get', { id: page.id });
    const events = allEvents(t);
    expect(events.map((event) => event.type)).toEqual(['page.published']);
    expect(
      t.op('pages.restoreVersion', {
        id: page.id,
        versionId: published.version.id,
        base_revision: 2,
      }),
    ).toEqual({
      ok: false,
      error: 'stale_draft',
      draft_revision: 3,
    });
    expect(t.op('pages.get', { id: page.id })).toEqual(afterSave);
    expect(t.op('pages.versions', { id: page.id }).data).toEqual([published.version]);
    expect(allEvents(t)).toEqual(events);
  });

  it('creates pages with a normalized path, unique per host', () => {
    const page = t.op('pages.create', { title: 'Launch', path: 'Promo//Spring/' });
    expect(page).toMatchObject({ path: '/promo/spring', host: null, status: 'draft', draft_revision: 1 });
    expect(body(page.draft)).toHaveLength(1);
    expect(errorCode(() => t.op('pages.create', { title: 'Dup', path: '/promo/spring' }))).toBe('conflict');
    expect(t.op('pages.create', { title: 'Other host', path: '/promo/spring', host: 'www.acme.test' }).host).toBe('www.acme.test');
    expect(errorCode(() => t.op('pages.create', { title: 'Bad', path: '/../x' }))).toBe('validation_failed');
    expect(errorCode(() => t.op('pages.create', { title: 'Reserved', path: '/m/file' }))).toBe('validation_failed');
  });

  it('marks an unreadable stored draft in all page views', () => {
    const page = t.op('pages.create', { title: 'Unreadable', path: '/unreadable' });
    t.db.run(
      'UPDATE page_pages SET draft = ? WHERE id = ?',
      '{"body":[{"id":"x","type":"missing"}]}',
      page.id,
    );
    expect(t.op('pages.getView', { id: page.id, draft: 'full' })).toMatchObject({
      draft_invalid: true,
      draft_revision: 1,
      draft: { editorKind: 'canvas' },
    });
    const summary = t.op('pages.getView', { id: page.id, draft: 'none' });
    expect(summary).toMatchObject({ draft_invalid: true, draft_revision: 1 });
    expect(summary).not.toHaveProperty('draft');
  });

  it('outlines raw HTML as its UTF-8 size and has no selectable canvas node', () => {
    const page = t.op('pages.create', {
      title: 'HTML view',
      path: '/html-view',
      document: { editorKind: 'html', html: '<p>é</p>' },
    });
    expect(t.op('pages.getView', { id: page.id, draft: 'outline' })).toMatchObject({
      draft: { editorKind: 'html', bytes: 9 },
    });
    expect(
      errorCode(() =>
        t.op('pages.getView', {
          id: page.id,
          draft: 'full',
          node_id: 'any',
        }),
      ),
    ).toBe('not_found');
  });

  it('keeps 500 quoted labels within the MCP character cap while preserving long IDs', () => {
    const body = Array.from({ length: 500 }, (_, i) => ({
      id: '"'.repeat(60) + String(i).padStart(4, '0'),
      type: 'heading',
      settings: { title: '"' + 'a"'.repeat(300) },
    }));
    const page = t.op('pages.create', { title: 'Large outline', path: '/large-outline', document: { body } });
    const view = t.op('pages.getView', { id: page.id, draft: 'outline' });
    expect(JSON.stringify(view).length).toBeLessThan(98_000);
    const nodes = (view as { draft: { body: Array<{ id: string }> } }).draft.body;
    expect(nodes.map(({ id }) => id)).toEqual(body.map(({ id }) => id));
    const nodeId = body[499]!.id;
    expect(t.op('pages.getView', { id: page.id, draft: 'full', node_id: nodeId })).toMatchObject({
      draft: body[499],
    });
  });

  it('saves drafts with optimistic revisions and sanitizes rich text', () => {
    const page = t.op('pages.create', { title: 'P', path: '/p1' });
    expect(t.op('pages.saveDraft', { id: page.id, document: doc(), base_revision: 1 })).toEqual({ ok: true, draft_revision: 2 });
    expect(t.op('pages.saveDraft', { id: page.id, document: doc(), base_revision: 1 })).toEqual({
      ok: false,
      error: 'stale_draft',
      draft_revision: 2,
    });
    const stored = t.op('pages.get', { id: page.id });
    const text = body(stored.draft)[0]?.children[1]?.settings['editor'];
    expect(text).toContain('<p>Hi</p>');
    expect(String(text)).not.toMatch(/script|onerror/);
    expect(
      errorCode(() =>
        t.op('pages.saveDraft', { id: page.id, document: { body: [{ id: 'x', type: 'nope' }] }, base_revision: 2 }),
      ),
    ).toBe('validation_failed');
  });

  it('publishes versions, emits page.published / page.unpublished and restores versions', () => {
    const page = t.op('pages.create', { title: 'P', path: '/launch', document: doc('First') });
    const first = t.op('pages.publish', { id: page.id, note: 'v1' });
    if ('ok' in first) throw new Error('Expected the first draft to be published');
    expect(first.version).toMatchObject({ version: 1, note: 'v1', published_by: 'user_1' });
    expect(first.page).toMatchObject({ status: 'published', published_version_id: first.version.id });
    t.op('pages.saveDraft', { id: page.id, document: doc('Second'), base_revision: 1 });
    const second = t.op('pages.publish', { id: page.id });
    if ('ok' in second) throw new Error('Expected the next draft to be published');
    expect(second.version.version).toBe(2);
    expect(outbox('page.published')).toEqual([
      { pageId: page.id, versionId: first.version.id, version: 1, path: '/launch', host: null },
      { pageId: page.id, versionId: second.version.id, version: 2, path: '/launch', host: null },
    ]);
    expect(t.op('pages.versions', { id: page.id }).data.map((v) => v.version)).toEqual([2, 1]);

    const resolved = t.op('pages.resolve', { host: null, path: '/launch/' });
    expect(resolved?.version.id).toBe(second.version.id);
    expect(body(resolved?.document)[0]?.children[0]?.settings['title']).toBe('Second');

    const restored = t.op('pages.restoreVersion', { id: page.id, versionId: first.version.id });
    if ('ok' in restored) throw new Error('Expected the published version to be restored');
    expect(restored.draft_revision).toBe(3);
    expect(body(restored.draft)[0]?.children[0]?.settings['title']).toBe('First');
    // The live page is unchanged until the next publish.
    expect(t.op('pages.resolve', { host: null, path: '/launch' })?.version.version).toBe(2);

    t.op('pages.unpublish', { id: page.id });
    expect(outbox('page.unpublished')).toEqual([{ pageId: page.id, path: '/launch', host: null }]);
    expect(t.op('pages.resolve', { host: null, path: '/launch' })).toBeNull();
  });

  it('serves pages per host, and the sitemap skips noindex pages', () => {
    const a = t.op('pages.create', { title: 'A', path: '/', host: 'www.acme.test' });
    const b = t.op('pages.create', { title: 'B', path: '/hidden', host: 'www.acme.test' });
    t.op('pages.update', { id: b.id, data: { seo: { noindex: true, title: 'Hidden' } } });
    t.op('pages.publish', { id: a.id });
    t.op('pages.publish', { id: b.id });
    expect(t.op('pages.resolve', { host: 'www.acme.test', path: '/' })?.page.id).toBe(a.id);
    expect(t.op('pages.resolve', { host: 'other.test', path: '/' })).toBeNull();
    expect(t.op('pages.resolve', { host: 'www.acme.test', path: '/hidden' })?.seo).toMatchObject({ noindex: true, title: 'Hidden' });
    expect(t.op('pages.sitemap', { host: 'www.acme.test' }).data.map((p) => p.path)).toEqual(['/']);
  });

  it('treats www and the bare domain as one host', () => {
    const bare = t.op('pages.create', { title: 'Bare', path: '/', host: 'acme.test' });
    const www = t.op('pages.create', { title: 'Www', path: '/offer', host: 'www.acme.test' });
    t.op('pages.publish', { id: bare.id });
    t.op('pages.publish', { id: www.id });
    for (const host of ['acme.test', 'www.acme.test']) {
      expect(t.op('pages.resolve', { host, path: '/' })?.page).toMatchObject({ id: bare.id, host: 'acme.test' });
      expect(t.op('pages.resolve', { host, path: '/offer' })?.page).toMatchObject({ id: www.id, host: 'www.acme.test' });
      expect(t.op('pages.sitemap', { host }).data.map((p) => [p.host, p.path])).toEqual([
        ['acme.test', '/'],
        ['www.acme.test', '/offer'],
      ]);
    }
    expect(t.op('pages.resolve', { host: 'shop.acme.test', path: '/' })).toBeNull();
    expect(errorCode(() => t.op('pages.create', { title: 'Dup', path: '/', host: 'www.acme.test' }))).toBe('conflict');
    // Two pages set up before the rule keep their own address.
    const old = t.op('pages.create', { title: 'Old twin', path: '/old', host: 'www.acme.test' });
    t.op('pages.publish', { id: old.id });
    t.db.run(`UPDATE page_pages SET path = '/' WHERE id = ?`, old.id);
    expect(t.op('pages.resolve', { host: 'www.acme.test', path: '/' })?.page.id).toBe(old.id);
    expect(t.op('pages.resolve', { host: 'acme.test', path: '/' })?.page.id).toBe(bare.id);
  });

  it('duplicates, soft-deletes and restores pages', () => {
    const page = t.op('pages.create', { title: 'Offer', path: '/offer', document: doc() });
    t.op('pages.publish', { id: page.id });
    const copy = t.op('pages.duplicate', { id: page.id });
    expect(copy).toMatchObject({ title: 'Offer (copy)', path: '/offer-copy', status: 'draft' });
    expect(t.op('pages.duplicate', { id: page.id }).path).toBe('/offer-copy-2');

    t.op('pages.delete', { id: page.id });
    expect(outbox('page.unpublished')).toHaveLength(1);
    expect(t.op('pages.resolve', { host: null, path: '/offer' })).toBeNull();
    expect(t.op('pages.list', { limit: 50, status: 'deleted' }).data.map((p) => p.id)).toEqual([page.id]);
    t.op('pages.create', { title: 'Taken', path: '/offer' });
    expect(errorCode(() => t.op('pages.restore', { id: page.id }))).toBe('conflict');
  });

  it('lists with search and cursor pagination', () => {
    for (let i = 0; i < 5; i++) t.op('pages.create', { title: `Page ${i}`, path: `/p${i}` });
    const first = t.op('pages.list', { limit: 2 });
    expect(first.data).toHaveLength(2);
    const second = t.op('pages.list', { limit: 2, cursor: first.next_cursor ?? '' });
    expect(second.data.map((p) => p.id)).not.toContain(first.data[0]?.id);
    expect(t.op('pages.list', { limit: 50, q: 'Page 3' }).data).toHaveLength(1);
  });

  it('keeps a personal builder clipboard: per user, newest first, 24h, capped', () => {
    const other = { type: 'user' as const, id: 'usr_other', canReadSensitive: true };
    const node = { id: 'root', type: 'container', children: [{ id: 'h', type: 'heading' }] };
    const first = t.op('pages.clipboard.create', { label: 'Hero', nodes: [node], source_page_name: 'Home' });
    expect(first).toMatchObject({ label: 'Hero', whole_page: false, source_page_name: 'Home' });
    expect(first.nodes[0]?.['id']).toBe('root');
    const page = t.op('pages.clipboard.create', { label: 'Page', nodes: [node, { id: 'x', type: 'text' }], whole_page: true });
    expect(t.op('pages.clipboard.list', {} as never).data.map((i) => i.id)).toEqual([page.id, first.id]);
    expect(t.op('pages.clipboard.list', {} as never, other).data).toHaveLength(0);
    t.op('pages.clipboard.delete', { id: first.id }, other);
    expect(t.op('pages.clipboard.list', {} as never).data).toHaveLength(2);
    expect(errorCode(() => t.op('pages.clipboard.create', { label: 'Bad', nodes: [{ id: 'x', type: 'nope' }] }))).toBe(
      'validation_failed',
    );

    for (let i = 0; i < 25; i++) t.op('pages.clipboard.create', { label: `N${i}`, nodes: [node] });
    const list = t.op('pages.clipboard.list', {} as never).data;
    expect(list).toHaveLength(20);
    expect(list[0]?.label).toBe('N24');

    t.clock.now += 24 * 60 * 60 * 1000 + 1;
    expect(t.op('pages.clipboard.list', {} as never).data).toHaveLength(0);
    t.op('pages.clipboard.create', { label: 'Again', nodes: [node] });
    expect(t.op('pages.clipboard.clear', {} as never)).toEqual({ deleted: 1 });
  });

  it('stores saved sections with fresh ids and media metadata', () => {
    const section = t.op('pages.createSavedSection', {
      name: 'Hero',
      category: 'headers',
      node: { id: 'root', type: 'container', children: [{ id: 'h', type: 'heading' }] },
    });
    expect(section.node['id']).not.toBe('root');
    expect(t.op('pages.listSavedSections', {} as never).data).toHaveLength(1);
    expect(t.op('pages.updateSavedSection', { id: section.id, data: { name: 'Hero 2' } }).name).toBe('Hero 2');
    expect(errorCode(() => t.op('pages.createSavedSection', { name: 'Bad', node: { id: 'x', type: 'nope' } }))).toBe(
      'validation_failed',
    );
    t.op('pages.deleteSavedSection', { id: section.id });
    expect(t.op('pages.listSavedSections', {} as never).data).toHaveLength(0);

    const media = t.op('pages.createMedia', {
      id: '01HXMEDIA00000000000000000',
      r2_key: 'tenants/t/media/01HXMEDIA00000000000000000.png',
      file: '01HXMEDIA00000000000000000.png',
      filename: 'logo.png',
      content_type: 'image/png',
      size: 10,
      sha256: 'abc',
    });
    expect(t.op('pages.mediaByFile', { file: media.file })?.id).toBe(media.id);
    expect(t.op('pages.listMedia', { limit: 10 }).rows).toHaveLength(1);
    t.op('pages.deleteMedia', { id: media.id });
    expect(t.op('pages.mediaByFile', { file: media.file })).toBeNull();
  });
});
