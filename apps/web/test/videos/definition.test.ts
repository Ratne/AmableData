import {
  completeVideoCta,
  defaultVideoDefinition,
  type VideoCta,
  type VideoDefinition,
} from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import {
  afterEndNames,
  byTime,
  changedSections,
  definitionProblems,
  hostedPageUrl,
  hostnameOf,
  nameFromFile,
  newCta,
  newMoment,
  overlapsOf,
  tabOfProblems,
  unsavedAfter,
  withCtaType,
} from '../../src/features/videos/lib/definition';
import { previewConfig, shownDefinition } from '../../src/features/videos/lib/preview-config';
import { formatTime, parseTime } from '../../src/features/videos/lib/time';

let made = 0;
const button = (over: Partial<VideoCta> = {}): VideoCta => ({
  ...completeVideoCta(
    {
      label: 'Buy',
      type: 'button',
      start_s: 10,
      placement: 'below',
      button: { text: 'Buy', url: 'https://example.com' },
    },
    () => `cta${String((made += 1)).padStart(9, '0')}`,
  ),
  ...over,
});
const definition = (over: Partial<VideoDefinition> = {}): VideoDefinition => ({
  ...defaultVideoDefinition(),
  ...over,
});

describe('times of the editor', () => {
  it('reads what people type and writes it back', () => {
    expect(['90', '1:30', '1:02:05', '1:30,5', ' 0:07 '].map(parseTime)).toEqual([
      90, 90, 3725, 90.5, 7,
    ]);
    expect([7, 90, 90.5, 3725].map(formatTime)).toEqual(['0:07', '1:30', '1:30.5', '1:02:05']);
  });

  it('refuses what is not a time', () => {
    expect(['', 'abc', '1:75', '1:75:00', '-5', '99:00:00'].map(parseTime)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});

describe('saving the settings of a video', () => {
  it('sends only the changed sections, and the items with the id they had', () => {
    const cta = button();
    const moment = newMoment('Price', 50);
    const saved = definition({ ctas: [cta], moments: [moment] });
    expect(changedSections(saved, structuredClone(saved))).toEqual({});

    const draft = { ...saved, ctas: [{ ...cta, label: 'Buy now' }, button({ start_s: 99 })] };
    const patch = changedSections(saved, draft);
    expect(Object.keys(patch)).toEqual(['ctas']);
    expect(patch.ctas?.[0]).toMatchObject({ id: cta.id, label: 'Buy now' });
  });

  it('keeps what someone else saved meanwhile in the sections not touched here', () => {
    const opened = definition();
    const mine = { ...opened, poster_url: 'https://example.com/mine.jpg' };
    const changed = changedSections(opened, mine);
    // Another tab adds a call to action before "Salva".
    const theirs = { ...opened, ctas: [button({ label: 'Theirs' })] };
    const shown = { ...theirs, ...changed };
    expect(shown.ctas.map((cta) => cta.label)).toEqual(['Theirs']);
    expect(changedSections(theirs, shown)).toEqual({ poster_url: mine.poster_url });
  });

  it('keeps what changed while it was being saved', () => {
    const sent = { poster_url: 'https://example.com/1.jpg', allowed_domains: ['example.com'] };
    expect(unsavedAfter(sent, structuredClone(sent))).toEqual({});
    expect(unsavedAfter({ ...sent, poster_url: 'https://example.com/2.jpg' }, sent)).toEqual({
      poster_url: 'https://example.com/2.jpg',
    });
  });

  it('names the problem of each field and the tab where it is', () => {
    const wrong = definition({
      ctas: [
        button({ end_s: 5 }),
        button({ start_s: 200, button: { ...button().button!, text: '', url: 'not a link' } }),
      ],
      allowed_domains: ['https://example.com/page'],
    });
    const problems = definitionProblems(wrong);
    expect(problems.get('ctas.0.end_s')).toBe('endAfterStart');
    expect(problems.get('ctas.1.button.text')).toBe('required');
    expect(problems.get('ctas.1.button.url')).toBe('link');
    expect(problems.get('allowed_domains.0')).toBe('domain');
    expect(tabOfProblems(problems)).toBe('ctas');
    expect(tabOfProblems(definitionProblems(definition()))).toBeNull();
  });

  it('shows the overlaps the server would refuse', () => {
    const first = button({ label: 'First', end_s: 30 });
    const second = button({ label: 'Second', start_s: 20 });
    const elsewhere = button({ label: 'Third', start_s: 20, placement: 'overlay_center' });
    expect([...overlapsOf([first, second, elsewhere])]).toEqual([
      [first.id, ['Second']],
      [second.id, ['First']],
    ]);
    expect(definitionProblems(definition({ ctas: [first, second] })).get('ctas.1.start_s')).toBe(
      'overlap',
    );
  });
});

describe('items of the editor', () => {
  it('puts a new call to action where there is room', () => {
    expect(newCta([], 'button', 'CTA 1', 10).placement).toBe('below');
    expect(newCta([button()], 'button', 'CTA 2', 12).placement).not.toBe('below');
  });

  it('changes type keeping id, times and the text of the button', () => {
    const cta = button({ end_s: 40 });
    const product = withCtaType(cta, 'product');
    expect(product).toMatchObject({
      id: cta.id,
      start_s: 10,
      end_s: 40,
      type: 'product',
      button: null,
      product: { text: 'Buy', checkout_id: '' },
    });
    expect(withCtaType(cta, 'button')).toBe(cta);
  });

  it('lists by time without losing the stored position', () => {
    const items = [{ at: 30 }, { at: 10 }];
    expect(byTime(items, (item) => item.at).map(([index]) => index)).toEqual([1, 0]);
  });

  it('reads domains, file names, the hosted page and what starts too late', () => {
    expect(['https://www.Example.com/page', 'example.com', 'a b'].map(hostnameOf)).toEqual([
      'www.example.com',
      'example.com',
      'a b',
    ]);
    expect(nameFromFile('sales_video-v3.final.mp4')).toBe('sales video v3.final');
    expect(nameFromFile(`${'a'.repeat(250)}.mp4`)).toHaveLength(200);
    expect(hostedPageUrl('<iframe src="https://go.example.com/vd/acme/abc" title="x">')).toBe(
      'https://go.example.com/vd/acme/abc',
    );
    const late = definition({ ctas: [button()], moments: [newMoment('Price', 999)] });
    expect(afterEndNames(late, [{ path: 'moments.0.at_s' }, { path: 'ctas.7.start_s' }])).toEqual([
      'Price',
    ]);
  });
});

describe('preview of the unsaved settings', () => {
  const api = {
    versionFile: (id: string, file: string) => `/v/${id}/${file}`,
    captions: { fileUrl: (id: string, locale: string) => `/c/${id}/${locale}` },
  };
  const source = {
    id: 'src1',
    duration_s: 90,
    width: 720,
    height: 1280,
    poster_file: 'poster.jpg',
  } as NonNullable<Parameters<typeof previewConfig>[2]['source']>;
  const video = {
    id: 'vid1',
    embed_id: 'emb1',
    source,
    captions: [{ locale: 'it', label: 'Italiano', updated_at: '' }],
  } as Parameters<typeof previewConfig>[2];

  it('leaves out what is still to complete and keeps the last valid look', () => {
    const good = button();
    const draft = definition({
      ctas: [withCtaType(button({ placement: 'overlay_center' }), 'form'), good],
      moments: [newMoment('', 5), newMoment('Price', 50)],
      allowed_domains: ['not valid!'],
    });
    const shown = shownDefinition(draft, definitionProblems(draft));
    expect(shown?.ctas.map((cta) => cta.id)).toEqual([good.id]);
    expect(shown?.moments.map((moment) => moment.name)).toEqual(['Price']);

    const halfTyped = definition({
      appearance: { ...defaultVideoDefinition().appearance, bar: '#12' },
    });
    expect(shownDefinition(halfTyped, definitionProblems(halfTyped))).toBeNull();
  });

  it('points the player to the files of the admin API, never to internal names', () => {
    const config = previewConfig('acme', api, video, definition({ ctas: [button()] }));
    expect(config).toMatchObject({
      tenant: 'acme',
      playlist: '/v/src1/master.m3u8',
      poster: '/v/src1/poster.jpg',
      captions: [{ locale: 'it', label: 'Italiano', src: '/c/vid1/it' }],
    });
    expect(JSON.stringify(config)).not.toContain('"label":"Buy"');
    expect(previewConfig('acme', api, { ...video, source: null }, definition())).toBeNull();
  });
});
