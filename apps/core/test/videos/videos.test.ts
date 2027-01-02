import { VIDEO_MAX_CAPTIONS, VIDEO_PLAYER_DEFAULTS, type VideoCtaInput } from '@amable/api-types';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CrmErrorShape } from '../../src/crm/errors';
import { createTestTenant, type TestTenant } from '../crm/helpers';
import { leadDefinition } from '../forms/helpers';
import { button, html, newVideo, queuedVersion, readyVersion } from './helpers';

const DAY = 86_400_000;
let t: TestTenant;

beforeEach(() => {
  t = createTestTenant();
});

/** Code and details of the error an operation ends with. */
function refused(run: () => unknown): { code: string; paths: string[] } {
  try {
    run();
  } catch (error) {
    const { shape } = error as { shape: CrmErrorShape };
    return { code: shape.code, paths: (shape.details ?? []).map((detail) => detail.path) };
  }
  throw new Error('the operation was accepted');
}

const get = (id: string) => t.op('videos.get', { id });
const list = (query: Partial<Parameters<typeof t.op<'videos.list'>>[1]> = {}) =>
  t.op('videos.list', { page: 1, per_page: 50, ...query });
const names = (query: Parameters<typeof list>[0]) => list(query).data.map((video) => video.name);
const update = (
  id: string,
  data: Parameters<typeof t.op<'videos.update'>>[1]['data'],
  allow_html = false,
) => t.op('videos.update', { id, data, allow_html });

describe('videos', () => {
  it('are created with their settings, a public id and no file', () => {
    const video = newVideo(t, { ctas: [button(3)], playback: { autoplay: 'off' } });
    expect(video).toMatchObject({
      name: 'Launch',
      folder_id: null,
      template_id: null,
      status: 'empty',
      source: null,
      pending: null,
      cta_count: 1,
      plays: 0,
      captions: [],
      warnings: [],
      deleted_at: null,
    });
    expect(video.embed_id).toMatch(/^[A-Za-z0-9]{21}$/);
    expect(video.definition.playback.autoplay).toBe('off');
    expect(video.definition.ctas[0]?.id).toMatch(/^[a-z0-9]{12}$/);
    expect(newVideo(t).embed_id).not.toBe(video.embed_id);
  });

  it('a change merges the settings, keeps the embed id and always moves the version on', () => {
    const video = newVideo(t, { ctas: [button(3)], playback: { autoplay: 'off' } });
    // The version of the public configuration grows even when the clock does not.
    const now = t.clock.now;
    const versions: number[] = [];
    for (const loop of [true, false, true]) {
      t.clock.now = now - 1000;
      update(video.id, { definition: { playback: { loop } } });
      versions.push(t.op('videos.delivery', { embed_id: video.embed_id }).version);
    }
    expect(versions).toEqual([...new Set(versions)].sort((a, b) => a - b));
    const next = update(video.id, { name: 'Renamed' });
    expect(next).toMatchObject({ name: 'Renamed', embed_id: video.embed_id });
    expect(next.definition).toMatchObject({ playback: { autoplay: 'off', loop: true } });
    expect(next.definition.ctas).toEqual(video.definition.ctas);
  });

  it('checks the settings as a whole and changes nothing when they are refused', () => {
    const video = newVideo(t, { ctas: [button(3)] });
    expect(
      refused(() => update(video.id, { name: 'No', definition: { ctas: [button(1), button(2)] } })),
    ).toEqual({ code: 'validation_failed', paths: ['definition.ctas.1.start_s'] });
    expect(get(video.id)).toEqual(video);
    expect(refused(() => newVideo(t, { ctas: [button(5, { end_s: 1 })] }))).toEqual({
      code: 'validation_failed',
      paths: ['definition.ctas.0.end_s'],
    });
    expect(list().total).toBe(1);
  });

  it('forms and checkouts of the calls to action must exist, unless already on the video', () => {
    const form = t.op('forms.create', { name: 'Lead', definition: leadDefinition() });
    const withForm = (form_id: string, start_s = 5): VideoCtaInput => ({
      label: 'Form',
      type: 'form',
      start_s,
      form: { form_id },
    });
    expect(refused(() => newVideo(t, { ctas: [withForm('missing')] }))).toEqual({
      code: 'validation_failed',
      paths: ['definition.ctas.0.form.form_id'],
    });
    expect(
      refused(() =>
        newVideo(t, {
          ctas: [
            {
              label: 'P',
              type: 'product',
              start_s: 1,
              product: { checkout_id: 'no', text: 'Buy' },
            },
          ],
        }),
      ),
    ).toEqual({ code: 'validation_failed', paths: ['definition.ctas.0.product.checkout_id'] });
    const video = newVideo(t, { ctas: [withForm(form.id)] });
    t.op('forms.delete', { id: form.id });
    // The form is gone: the rest of the video can still be edited.
    expect(
      update(video.id, { definition: { ctas: [withForm(form.id, 9)] } }).definition.ctas[0],
    ).toMatchObject({ start_s: 9, form: { form_id: form.id, resume_on_submit: true } });
    expect(refused(() => newVideo(t, { ctas: [withForm(form.id)] })).code).toBe(
      'validation_failed',
    );
  });

  it('go to the trash and come back with the same embed id', () => {
    const video = newVideo(t, { ctas: [button(3)] });
    expect(t.op('videos.delete', { id: video.id })).toMatchObject({
      embed_id: video.embed_id,
      stopped: null,
    });
    expect(get(video.id).deleted_at).not.toBeNull();
    expect(list().data).toEqual([]);
    expect(list({ trash: 'true' }).data.map((v) => v.id)).toEqual([video.id]);
    expect(refused(() => t.op('videos.delivery', { embed_id: video.embed_id })).code).toBe(
      'not_found',
    );
    for (const run of [
      () => update(video.id, { name: 'x' }),
      () => t.op('videos.delete', { id: video.id }),
      () =>
        t.op('videos.captions.put', {
          id: video.id,
          locale: 'it',
          data: { label: 'I', content: SRT },
        }),
    ]) {
      expect(refused(run).code).toBe('not_found');
    }
    const back = t.op('videos.restore', { id: video.id });
    expect(back).toMatchObject({
      deleted_at: null,
      embed_id: video.embed_id,
      definition: video.definition,
    });
    expect(t.op('videos.delivery', { embed_id: video.embed_id }).name).toBe('Launch');
    // Restored twice: nothing changes.
    expect(t.op('videos.restore', { id: video.id })).toEqual(back);
    expect(refused(() => t.op('videos.restore', { id: 'missing' })).code).toBe('not_found');
  });

  it('warn about what starts after the end of the version online', () => {
    const video = newVideo(t, {
      ctas: [button(5, { end_s: 6 }), button(100, { label: 'Late' })],
      moments: [{ name: 'Price', at_s: 101 }],
      chapters: {
        items: [
          { title: 'Outro', start_s: 99 },
          { title: 'Gone', start_s: 300 },
        ],
      },
    });
    expect(video.warnings).toEqual([]);
    readyVersion(t, video.id, { durationS: 100 });
    expect(get(video.id).warnings.map((w) => w.path)).toEqual([
      'ctas.1.start_s',
      'moments.0.at_s',
      'chapters.items.1.start_s',
    ]);
  });
});

describe('list of the videos', () => {
  it('has numbered pages with the real total, newest first', () => {
    for (let i = 1; i <= 5; i += 1) newVideo(t, {}, `Video ${String(i)}`);
    expect(names({ per_page: 2 })).toEqual(['Video 5', 'Video 4']);
    expect(list({ per_page: 2, page: 3 })).toMatchObject({ total: 5, page: 3, per_page: 2 });
    expect(names({ per_page: 2, page: 3 })).toEqual(['Video 1']);
    expect(names({ per_page: 2, page: 4 })).toEqual([]);
  });

  it('searches the name as plain text, and the embed id', () => {
    const sale = newVideo(t, {}, '100% sale_now');
    newVideo(t, {}, '1000 sales');
    expect(names({ q: 'SALE' })).toEqual(['1000 sales', '100% sale_now']);
    expect(list({ q: '100%' })).toMatchObject({ total: 1, data: [{ id: sale.id }] });
    expect(names({ q: 'sale_' })).toEqual(['100% sale_now']);
    expect(names({ q: '\\' })).toEqual([]);
    expect(names({ q: sale.embed_id })).toEqual(['100% sale_now']);
    expect(names({ q: sale.embed_id.slice(0, 10) })).toEqual([]);
  });

  it('filters by folder and by status, and counts the plays of the last 30 days', () => {
    const folder = t.op('videos.folders.create', { name: 'Sales' });
    const ready = newVideo(t, {}, 'Ready');
    readyVersion(t, ready.id, { durationS: 42 });
    const replacing = newVideo(t, {}, 'Replacing');
    readyVersion(t, replacing.id);
    queuedVersion(t, replacing.id);
    const working = newVideo(t, {}, 'Working');
    queuedVersion(t, working.id);
    newVideo(t, {}, 'Empty');
    update(ready.id, { folder_id: folder.id });
    expect(names({ status: 'ready' })).toEqual(['Replacing', 'Ready']);
    expect(list({ status: 'processing' })).toMatchObject({ total: 1, data: [{ name: 'Working' }] });
    expect(names({ status: 'empty' })).toEqual(['Empty']);
    expect(names({ status: 'failed' })).toEqual([]);
    expect(names({ folder_id: folder.id })).toEqual(['Ready']);
    expect(names({ folder_id: 'none' })).toEqual(['Empty', 'Working', 'Replacing']);

    const today = new Date(t.clock.now).toISOString().slice(0, 10);
    const day = (ago: number) => new Date(Date.parse(today) - ago * DAY).toISOString().slice(0, 10);
    for (const [ago, plays] of [
      [0, 3],
      [29, 4],
      [30, 100],
    ] as const) {
      t.db.run(
        `INSERT INTO video_stats_daily (video_id, day, plays, updated_at) VALUES (?, ?, ?, 0)`,
        ready.id,
        day(ago),
        plays,
      );
    }
    expect(list({ folder_id: folder.id }).data[0]).toMatchObject({
      status: 'ready',
      duration_s: 42,
      poster_file: 'poster.jpg',
      plays: 7,
    });
    expect(get(ready.id).plays).toBe(7);
  });
});

describe('custom HTML needs its own permission', () => {
  const forbidden = (path: string) => ({ code: 'forbidden', paths: [path] });
  const withHtml = () =>
    t.op('videos.create', {
      name: 'Launch',
      definition: { ctas: [html('<b>Deal</b>'), button(50, { placement: 'overlay_bottom' })] },
      allow_html: true,
    });

  it('to create a video with it, whatever the type of the call to action', () => {
    expect(refused(() => newVideo(t, { ctas: [html('<b>Deal</b>')] }))).toEqual(
      forbidden('definition.ctas.0.html'),
    );
    expect(
      refused(() =>
        newVideo(t, { ctas: [button(1, { html: { content: '<script>1</script>' } })] }),
      ),
    ).toEqual(forbidden('definition.ctas.0.html'));
    expect(list().total).toBe(0);
    expect(withHtml().definition.ctas[0]?.html).toEqual({
      content: '<b>Deal</b>',
      isolated: false,
    });
  });

  it('who lacks it saves a video whose HTML is unchanged', () => {
    const video = withHtml();
    const ctas = video.definition.ctas;
    expect(update(video.id, { name: 'Renamed' }).definition.ctas).toEqual(ctas);
    expect(update(video.id, { definition: { ctas } }).definition.ctas).toEqual(ctas);
    // Around the code everything can change: time, name, the other calls to action.
    const moved = update(video.id, {
      definition: {
        ctas: [
          {
            ...ctas[0]!,
            start_s: 20,
            label: 'Moved',
            html: { isolated: false, content: '<b>Deal</b>' },
          },
          button(90, { placement: 'overlay_bottom' }),
        ],
      },
    });
    expect(moved.definition.ctas[0]).toMatchObject({
      id: ctas[0]!.id,
      start_s: 20,
      label: 'Moved',
    });
  });

  it('who lacks it can neither change, add nor take the code out of its box', () => {
    const video = withHtml();
    const [code, buy] = video.definition.ctas;
    const save = (ctas: VideoCtaInput[]) => () => update(video.id, { definition: { ctas } });
    expect(refused(save([{ ...code!, html: { content: '<b>Deal!</b>' } }, buy!]))).toEqual(
      forbidden('definition.ctas.0.html'),
    );
    expect(refused(save([code!, { ...buy!, html: { content: '<i>x</i>' } }]))).toEqual(
      forbidden('definition.ctas.1.html'),
    );
    expect(get(video.id)).toEqual(video);

    const boxed = update(
      video.id,
      {
        definition: {
          ctas: [{ ...code!, html: { content: '<b>Deal</b>', isolated: true } }, buy!],
        },
      },
      true,
    );
    expect(boxed.definition.ctas[0]?.html?.isolated).toBe(true);
    expect(
      refused(save([{ ...code!, html: { content: '<b>Deal</b>', isolated: false } }, buy!])),
    ).toEqual(forbidden('definition.ctas.0.html'));
    // Once removed it is new code again.
    expect(save([buy!])().definition.ctas).toHaveLength(1);
    expect(
      refused(save([{ ...code!, html: { content: '<b>Deal</b>', isolated: true } }, buy!])),
    ).toEqual(forbidden('definition.ctas.0.html'));
  });

  it('templates never carry it, and applying or restoring keeps the code of the video', () => {
    const video = withHtml();
    const template = t.op('videos.templates.create', { name: 'From video', video_id: video.id });
    expect(Object.keys(template.settings).sort()).toEqual([
      'appearance',
      'controls',
      'playback',
      'texts',
    ]);
    expect(JSON.stringify(template)).not.toContain('Deal');
    const applied = t.op('videos.applyTemplate', { id: video.id, template_id: template.id });
    expect(applied.definition.ctas).toEqual(video.definition.ctas);
    const other = t.op('videos.create', { name: 'O', template_id: template.id, allow_html: false });
    expect(other.definition.ctas).toEqual([]);
    t.op('videos.delete', { id: video.id });
    expect(t.op('videos.restore', { id: video.id }).definition.ctas).toEqual(video.definition.ctas);
    expect(
      refused(() =>
        update(video.id, {
          definition: { ctas: [html('<b>Other</b>', { id: applied.definition.ctas[0]!.id })] },
        }),
      ).code,
    ).toBe('forbidden');
  });
});

describe('folders', () => {
  it('count their videos and leave them when deleted, in the trash too', () => {
    const folder = t.op('videos.folders.create', { name: 'sales' });
    t.op('videos.folders.create', { name: 'Archive' });
    const live = newVideo(t, {}, 'Live');
    const trashed = newVideo(t, {}, 'Trashed');
    for (const video of [live, trashed]) update(video.id, { folder_id: folder.id });
    t.op('videos.delete', { id: trashed.id });
    expect(t.op('videos.folders.list', {}).data.map((f) => [f.name, f.video_count])).toEqual([
      ['Archive', 0],
      ['sales', 1],
    ]);
    expect(t.op('videos.folders.update', { id: folder.id, name: 'Sales 2027' })).toMatchObject({
      name: 'Sales 2027',
      video_count: 1,
    });
    expect(refused(() => update(live.id, { folder_id: 'missing' }))).toEqual({
      code: 'validation_failed',
      paths: ['folder_id'],
    });
    expect(
      refused(() => t.op('videos.create', { name: 'x', folder_id: 'missing', allow_html: false }))
        .paths,
    ).toEqual(['folder_id']);
    t.op('videos.folders.delete', { id: folder.id });
    expect(get(live.id).folder_id).toBeNull();
    expect(t.op('videos.restore', { id: trashed.id }).folder_id).toBeNull();
    expect(refused(() => t.op('videos.folders.update', { id: folder.id, name: 'x' })).code).toBe(
      'not_found',
    );
    expect(refused(() => t.op('videos.folders.delete', { id: folder.id })).code).toBe('not_found');
  });
});

describe('player templates', () => {
  it('overwrite the player of a video and nothing else', () => {
    const template = t.op('videos.templates.create', {
      name: 'Dark',
      settings: { appearance: { primary: '#000000' }, texts: { pause_title: 'Wait' } },
    });
    expect(template.settings.playback).toEqual(VIDEO_PLAYER_DEFAULTS.playback);
    const video = newVideo(t, {
      playback: { autoplay: 'off' },
      ctas: [button(3)],
      moments: [{ name: 'Price', at_s: 9 }],
      chapters: { items: [{ title: 'Intro', start_s: 0 }] },
      expiry: { text: 'Over' },
      allowed_domains: ['example.com'],
      poster_url: 'https://cdn.example/a.jpg',
    });
    const applied = t.op('videos.applyTemplate', { id: video.id, template_id: template.id });
    expect(applied.template_id).toBe(template.id);
    expect(applied.definition).toEqual({ ...video.definition, ...template.settings });
    expect(applied.updated_at).not.toBe(video.updated_at);

    // A template changed later reaches its videos only when applied again.
    t.op('videos.templates.update', {
      id: template.id,
      data: { settings: { appearance: { primary: '#ffffff' } } },
    });
    expect(get(video.id).definition.appearance.primary).toBe('#000000');
    expect(
      t.op('videos.applyTemplate', { id: video.id, template_id: template.id }).definition
        .appearance,
    ).toMatchObject({ primary: '#ffffff' });
    expect(
      refused(() => t.op('videos.applyTemplate', { id: video.id, template_id: 'no' })).code,
    ).toBe('not_found');
  });

  it('copy the player of a video, with the changes asked', () => {
    const video = newVideo(t, { playback: { autoplay: 'off', loop: true }, ctas: [button(1)] });
    const copy = t.op('videos.templates.create', {
      name: 'Copy',
      video_id: video.id,
      settings: { playback: { loop: false } },
    });
    expect(copy.settings.playback).toMatchObject({ autoplay: 'off', loop: false });
    expect(get(video.id).definition.playback.loop).toBe(true);
  });

  it('the default one is used by new videos until it is deleted', () => {
    const template = t.op('videos.templates.create', {
      name: 'House',
      settings: { playback: { autoplay: 'off' } },
    });
    expect(refused(() => t.op('videos.settings.update', { default_template_id: 'no' })).code).toBe(
      'not_found',
    );
    expect(t.op('videos.settings.update', { default_template_id: template.id })).toEqual({
      default_template_id: template.id,
      trust_email_param: false,
    });
    const create = (input: object) =>
      t.op('videos.create', { name: 'x', allow_html: false, ...input });
    expect(create({})).toMatchObject({
      template_id: template.id,
      definition: { playback: { autoplay: 'off' } },
    });
    expect(
      create({ definition: { playback: { autoplay: 'sound' } } }).definition.playback.autoplay,
    ).toBe('sound');
    expect(create({ template_id: null })).toMatchObject({
      template_id: null,
      definition: { playback: { autoplay: 'muted' } },
    });
    // Changing one setting leaves the other.
    expect(t.op('videos.settings.update', { trust_email_param: true }).default_template_id).toBe(
      template.id,
    );
    t.op('videos.templates.delete', { id: template.id });
    expect(t.op('videos.settings.get', {})).toEqual({
      default_template_id: null,
      trust_email_param: true,
    });
    expect(create({}).template_id).toBeNull();
    expect(t.op('videos.templates.list', {}).data).toEqual([]);
    expect(refused(() => t.op('videos.templates.get', { id: template.id })).code).toBe('not_found');
  });
});

describe('galleries', () => {
  it('keep the order of their videos, each one once', () => {
    const [a, b, c] = ['A', 'B', 'C'].map((name) => newVideo(t, {}, name).id) as [
      string,
      string,
      string,
    ];
    const gallery = t.op('videos.galleries.create', {
      name: 'Course',
      layout: 'playlist',
      items: [
        { video_id: c, title: 'First' },
        { video_id: a, title: '' },
      ],
    });
    expect(gallery.embed_id).toMatch(/^[A-Za-z0-9]{21}$/);
    expect(gallery.items.map((item) => item.video_id)).toEqual([c, a]);
    const reordered = t.op('videos.galleries.update', {
      id: gallery.id,
      data: { items: [a, b, c].map((video_id) => ({ video_id, title: '' })) },
    });
    expect(reordered).toMatchObject({
      name: 'Course',
      layout: 'playlist',
      embed_id: gallery.embed_id,
    });
    expect(reordered.items.map((item) => item.video_id)).toEqual([a, b, c]);
    const save = (ids: string[]) => () =>
      t.op('videos.galleries.update', {
        id: gallery.id,
        data: { items: ids.map((video_id) => ({ video_id, title: '' })) },
      });
    expect(refused(save([a, b, a]))).toEqual({
      code: 'validation_failed',
      paths: ['items.2.video_id'],
    });
    expect(refused(save([a, 'missing']))).toEqual({
      code: 'validation_failed',
      paths: ['items.1.video_id'],
    });
    // A video in the trash may come back: it keeps its place.
    t.op('videos.delete', { id: b });
    expect(save([b, a])().items.map((item) => item.video_id)).toEqual([b, a]);
    t.op('videos.galleries.delete', { id: gallery.id });
    expect(refused(() => t.op('videos.galleries.get', { id: gallery.id })).code).toBe('not_found');
    expect(t.op('videos.galleries.list', {}).data).toEqual([]);
  });
});

const SRT =
  '\uFEFF1\r\n00:00:01,000 --> 00:00:02,500\r\nIt costs 1,500\r\n\r\n2\r\n01:00:03,000 --> 01:00:04,000\r\nBye\r\n';

describe('captions', () => {
  const put = (id: string, locale: string, content: string, label = 'Italiano') =>
    t.op('videos.captions.put', { id, locale, data: { label, content } });
  const text = (id: string, locale: string) => t.op('videos.captions.get', { id, locale }).vtt;

  it('SRT becomes WebVTT, WebVTT stays as it is', () => {
    const video = newVideo(t);
    put(video.id, 'it', SRT);
    expect(text(video.id, 'it')).toBe(
      'WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nIt costs 1,500\n\n2\n01:00:03.000 --> 01:00:04.000\nBye\n',
    );
    const vtt =
      'WEBVTT - Launch\n\nNOTE a comment\n\nintro\n00:01.000 --> 00:02.000 line:0 align:start\n<v Ada>Hi\n';
    put(video.id, 'en', vtt, 'English');
    expect(text(video.id, 'en')).toBe(vtt);
    expect(get(video.id).captions.map(({ locale, label }) => [locale, label])).toEqual([
      ['en', 'English'],
      ['it', 'Italiano'],
    ]);
    expect(t.op('videos.caption', { embed_id: video.embed_id, locale: 'en' }).vtt).toBe(vtt);
  });

  it.each([
    '',
    'Just a text',
    'WEBVTT\n\nno times here',
    '<html>00:01 --> 00:02</html>',
    '1\n1 --> 2\nx',
  ])('refuses a file without captions: %j', (content) => {
    const video = newVideo(t);
    expect(refused(() => put(video.id, 'it', content))).toEqual({
      code: 'validation_failed',
      paths: ['content'],
    });
    expect(get(video.id).captions).toEqual([]);
  });

  it('one file per language, replaced or removed, and the pages are told', () => {
    const video = newVideo(t);
    const version = () => t.op('videos.delivery', { embed_id: video.embed_id }).version;
    const seen = [version()];
    put(video.id, 'it', SRT);
    seen.push(version());
    put(video.id, 'it', SRT.replace('Bye', 'Ciao'), 'IT');
    seen.push(version());
    expect(text(video.id, 'it')).toContain('Ciao');
    expect(get(video.id).captions).toMatchObject([{ locale: 'it', label: 'IT' }]);
    expect(t.op('videos.captions.delete', { id: video.id, locale: 'it' }).captions).toEqual([]);
    seen.push(version());
    expect(new Set(seen).size).toBe(4);
    expect(refused(() => t.op('videos.captions.delete', { id: video.id, locale: 'it' })).code).toBe(
      'not_found',
    );
    expect(refused(() => text(video.id, 'it')).code).toBe('not_found');
  });

  it(`at most ${String(VIDEO_MAX_CAPTIONS)} languages, the ones there can still be replaced`, () => {
    const video = newVideo(t);
    const locale = (i: number) =>
      `a${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`;
    for (let i = 0; i < VIDEO_MAX_CAPTIONS; i += 1) put(video.id, locale(i), SRT);
    expect(refused(() => put(video.id, 'it', SRT))).toEqual({
      code: 'validation_failed',
      paths: ['locale'],
    });
    expect(put(video.id, locale(3), SRT, 'New label').captions).toHaveLength(VIDEO_MAX_CAPTIONS);
  });
});
