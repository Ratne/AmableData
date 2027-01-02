import {
  completeVideoCta,
  defaultVideoDefinition,
  mergeVideoDefinition,
  publicVideoDefinition,
  readVideoDefinition,
  readVideoPlayerSettings,
  videoBucketCount,
  videoBucketSeconds,
  videoDefinitionPatchSchema,
  videoDefinitionSchema,
  VIDEO_PLAYER_DEFAULTS,
  VIDEO_PRESETS,
  type VideoCtaInput,
  type VideoDefinition,
  type VideoDefinitionPatch,
} from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import { button } from './helpers';

/** Ids as the server makes them: one after the other. */
function ids() {
  let n = 0;
  return () => `new${String((n += 1))}`;
}

const merge = (patch: VideoDefinitionPatch, base = defaultVideoDefinition(), newId = ids()) =>
  mergeVideoDefinition(base, videoDefinitionPatchSchema.parse(patch), newId);

/** `path: message` of what is wrong with the settings once the changes are applied. */
function problems(patch: VideoDefinitionPatch): string[] {
  const result = videoDefinitionSchema.safeParse(merge(patch));
  return result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}

const accepts = (patch: unknown): boolean => videoDefinitionPatchSchema.safeParse(patch).success;
const withLink = (url: string) => ({ ctas: [button(1, { button: { text: 'Go', url } })] });

describe('settings of a video: defaults and changes', () => {
  it('starts from valid settings, ready-made ones included', () => {
    const def = defaultVideoDefinition();
    expect(videoDefinitionSchema.parse(def)).toEqual(def);
    expect(def).toMatchObject({
      schema_version: 1,
      playback: { autoplay: 'muted', resume: 'ask', completion_percent: 95 },
      controls: { seeking: 'never', bar_curve: 'medium' },
      ctas: [],
      moments: [],
      allowed_domains: [],
      expiry: { at: null },
    });
    for (const preset of Object.values(VIDEO_PRESETS)) expect(problems(preset)).toEqual([]);
  });

  it('merges each section and replaces the lists whole', () => {
    const first = merge({
      playback: { autoplay: 'off' },
      appearance: { primary: '#112233' },
      chapters: { items: [{ title: 'Intro', start_s: 0 }], seek: true },
      ctas: [button(1, { end_s: 2 }), button(3)],
      moments: [{ name: 'Price', at_s: 60 }],
      allowed_domains: ['example.com'],
      exit: { enabled: true, title: 'Wait' },
    });
    const second = merge(
      {
        playback: { loop: true },
        chapters: { show: 'below' },
        ctas: [button(9)],
        allowed_domains: [],
      },
      first,
    );
    expect(second.playback).toEqual({
      ...VIDEO_PLAYER_DEFAULTS.playback,
      autoplay: 'off',
      loop: true,
    });
    expect(second.appearance).toEqual({ ...VIDEO_PLAYER_DEFAULTS.appearance, primary: '#112233' });
    expect(second.chapters).toEqual({
      items: [{ title: 'Intro', start_s: 0 }],
      show: 'below',
      seek: true,
    });
    expect(second.ctas.map((cta) => cta.start_s)).toEqual([9]);
    expect(second.moments).toEqual(first.moments);
    expect(second.allowed_domains).toEqual([]);
    expect(second.exit).toEqual(first.exit);
    // The defaults are shared by every video: a change never reaches them.
    expect(VIDEO_PLAYER_DEFAULTS.playback.loop).toBe(false);
    expect(defaultVideoDefinition().ctas).toEqual([]);
  });

  it('a field left undefined never erases the stored one', () => {
    const base = merge({ playback: { autoplay: 'sound' }, expiry: { text: 'Over' } });
    const next = mergeVideoDefinition(
      base,
      {
        playback: { autoplay: undefined, loop: true },
        expiry: { text: undefined, mode: 'message' },
      },
      ids(),
    );
    expect(next.playback.autoplay).toBe('sound');
    expect(next.expiry.text).toBe('Over');
  });

  it('makes the missing ids of calls to action and moments and keeps the others', () => {
    const first = merge({
      ctas: [button(1, { end_s: 2 }), button(3, { id: 'mine' })],
      moments: [
        { name: 'Price', at_s: 60 },
        { id: 'kept', name: 'End', at_s: 90 },
      ],
    });
    expect(first.ctas.map((cta) => cta.id)).toEqual(['new1', 'mine']);
    expect(first.moments.map((m) => m.id)).toEqual(['new2', 'kept']);
    // Renamed, moved and reordered: the ids (and their statistics) stay.
    const renamed = merge(
      {
        ctas: [
          button(50, { id: 'mine', label: 'Renamed' }),
          button(1, { id: 'new1', end_s: 2 }),
          button(10, { end_s: 11 }),
        ],
        moments: [{ id: 'new2', name: 'New price', at_s: 61, once: false }],
      },
      first,
      () => 'fresh',
    );
    expect(renamed.ctas.map((cta) => [cta.id, cta.label])).toEqual([
      ['mine', 'Renamed'],
      ['new1', 'Internal name'],
      ['fresh', 'Internal name'],
    ]);
    expect(renamed.moments).toEqual([{ id: 'new2', name: 'New price', at_s: 61, once: false }]);
  });

  it('completes a call to action with its defaults', () => {
    const cta = completeVideoCta(button(12), () => 'id');
    expect(cta).toEqual({
      id: 'id',
      label: 'Internal name',
      type: 'button',
      start_s: 12,
      end_s: null,
      placement: 'below',
      pause_on_show: false,
      sticky: true,
      after_end: true,
      once: false,
      button: {
        text: 'Buy now',
        subtext: '',
        url: 'https://shop.example/buy',
        new_tab: false,
        color: '#d44f11',
        text_color: '#ffffff',
        size: 'large',
      },
      html: null,
      form: null,
      product: null,
      countdown: null,
    });
    expect(
      completeVideoCta(button(1, { countdown: { minutes: 5 } }), () => 'id').countdown,
    ).toMatchObject({ kind: 'relative', minutes: 5, on_expire: 'hide' });
  });
});

describe('settings of a video: rules', () => {
  it('refuses two calls to action on screen together in the same place', () => {
    const overlap = 'overlaps another call to action in the same place';
    expect(problems({ ctas: [button(0, { end_s: 20 }), button(10)] })).toEqual([
      `ctas.1.start_s: ${overlap}`,
    ]);
    // Without an end it stays until the end of the video.
    expect(problems({ ctas: [button(5), button(500)] })).toEqual([`ctas.1.start_s: ${overlap}`]);
    expect(problems({ ctas: [button(50), button(10, { end_s: 51 })] })).toEqual([
      `ctas.1.start_s: ${overlap}`,
    ]);
    // One after the other, or in another place.
    expect(problems({ ctas: [button(0, { end_s: 10 }), button(10)] })).toEqual([]);
    expect(
      problems({
        ctas: [
          button(0),
          button(0, { placement: 'overlay_bottom' }),
          button(0, { placement: 'overlay_center' }),
        ],
      }),
    ).toEqual([]);
  });

  it.each(['button', 'html', 'form', 'product'] as const)(
    'a call to action of type %s needs its own part',
    (type) => {
      const parts: Record<typeof type, Partial<VideoCtaInput>> = {
        button: { button: { text: 'Go', url: '/buy' } },
        html: { html: { content: '<b>Hi</b>' } },
        form: { form: { form_id: 'form_1' } },
        product: { product: { checkout_id: 'chk_1', text: 'Buy' } },
      };
      const cta = (part: Partial<VideoCtaInput>): VideoCtaInput => ({
        label: 'A',
        type,
        start_s: 1,
        ...part,
      });
      const other = type === 'button' ? parts.html : parts.button;
      const missing = [`ctas.0.${type}: required when type is ${type}`];
      expect(problems({ ctas: [cta({})] })).toEqual(missing);
      expect(problems({ ctas: [cta(other)] })).toEqual(missing);
      expect(problems({ ctas: [cta(parts[type])] })).toEqual([]);
    },
  );

  it('checks times, deadlines, addresses to go to and repeated ids', () => {
    expect(problems({ ctas: [button(10, { end_s: 10 })] })).toEqual([
      'ctas.0.end_s: must be after start_s',
    ]);
    expect(problems({ ctas: [button(1, { countdown: { kind: 'absolute' } })] })).toEqual([
      'ctas.0.countdown.deadline: required when kind is absolute',
    ]);
    expect(problems({ ctas: [button(1, { countdown: { on_expire: 'redirect' } })] })).toEqual([
      'ctas.0.countdown.url: required when on_expire is redirect',
    ]);
    const at = '2027-03-01T10:00:00+01:00';
    expect(problems({ expiry: { at, mode: 'redirect' } })).toEqual([
      'expiry.url: required when mode is redirect',
    ]);
    expect(problems({ expiry: { at, mode: 'redirect', url: '/later' } })).toEqual([]);
    expect(
      problems({
        ctas: [button(1, { id: 'a', end_s: 2 }), button(3, { id: 'a' })],
        moments: [
          { id: 'm', name: 'One', at_s: 1 },
          { id: 'm', name: 'Two', at_s: 2 },
        ],
      }),
    ).toEqual(['ctas.1.id: duplicate id', 'moments.1.id: duplicate id']);
  });

  it.each([
    'javascript:alert(1)',
    ' JavaScript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>1</script>',
    'vbscript:x',
    'file:///etc/passwd',
    '//evil.example/x',
    'shop.example',
    'https://shop.example/a b',
    '',
  ])('refuses the link %j of a button', (url) => {
    expect(accepts(withLink(url))).toBe(false);
  });

  it.each([
    'https://shop.example/?a=1#b',
    'http://x.test',
    '/buy',
    '#order',
    'mailto:a@b.it',
    'tel:+39',
  ])('accepts the link %j of a button', (url) => {
    expect(accepts(withLink(url))).toBe(true);
  });

  it('refuses scripts in every other address too', () => {
    const bad = 'javascript:alert(1)';
    expect(accepts({ exit: { button_url: bad } })).toBe(false);
    expect(accepts({ exit: { image_url: bad } })).toBe(false);
    expect(accepts({ expiry: { url: bad } })).toBe(false);
    expect(accepts({ poster_url: bad })).toBe(false);
    expect(accepts({ poster_url: 'https://cdn.example/a.jpg" onerror="x' })).toBe(false);
    expect(accepts({ ctas: [button(1, { countdown: { url: bad } })] })).toBe(false);
    // Empty means none.
    expect(
      accepts({ exit: { button_url: '', image_url: '' }, expiry: { url: '' }, poster_url: '' }),
    ).toBe(true);
  });

  it('reads allowed domains as host names only', () => {
    const domains = (list: string[]) =>
      videoDefinitionPatchSchema.safeParse({ allowed_domains: list });
    expect(
      domains([' Example.COM ', 'go.example.co.uk', 'localhost']).data?.allowed_domains,
    ).toEqual(['example.com', 'go.example.co.uk', 'localhost']);
    for (const bad of [
      'https://example.com',
      'example.com/path',
      '*.example.com',
      'example',
      'exa mple.com',
      '-a.com',
      '',
    ]) {
      expect(domains([bad]).success, bad).toBe(false);
    }
    expect(domains(Array.from({ length: 51 }, (_, i) => `d${String(i)}.com`)).success).toBe(false);
  });

  it('refuses unknown fields and sections at every level', () => {
    expect(accepts({ colour: 'red' })).toBe(false);
    expect(accepts({ playback: { speed: 2 } })).toBe(false);
    expect(accepts({ ctas: [{ ...button(1), onclick: 'x' }] })).toBe(false);
    expect(accepts({ schema_version: 2 })).toBe(false);
  });
});

describe('settings of a video: stored documents', () => {
  it('fields added by later releases get their default', () => {
    const {
      texts: _texts,
      exit: _exit,
      ...older
    } = merge({
      playback: { autoplay: 'off' },
      ctas: [button(3, { id: 'a' })],
    });
    const { loop: _loop, ...playback } = older.playback;
    const read = readVideoDefinition({ ...older, playback });
    expect(read.texts).toEqual(VIDEO_PLAYER_DEFAULTS.texts);
    expect(read.exit.enabled).toBe(false);
    expect(read.playback).toMatchObject({ autoplay: 'off', loop: false });
    expect(read.ctas.map((cta) => cta.id)).toEqual(['a']);
  });

  it('reads back exactly what was saved', () => {
    const def = videoDefinitionSchema.parse(
      merge({
        ctas: [
          button(1, { end_s: 2, countdown: { text: 'Hurry' } }),
          { label: 'F', type: 'form', start_s: 5, form: { form_id: 'f1' } },
        ],
        moments: [{ name: 'Price', at_s: 60, once: false }],
        chapters: { items: [{ title: 'Intro', start_s: 0 }] },
        allowed_domains: ['example.com'],
        expiry: { at: '2027-03-01T10:00:00+01:00', text: 'Over' },
      }),
    );
    expect(readVideoDefinition(JSON.parse(JSON.stringify(def)))).toEqual(def);
  });

  it.each<[string, unknown]>([
    ['nothing', null],
    ['a text', 'x'],
    ['an unknown value', { ...defaultVideoDefinition(), playback: { autoplay: 'loud' } }],
    [
      'two calls to action that overlap',
      { ctas: [button(1, { id: 'a' }), button(2, { id: 'b' })] },
    ],
    ['a list that is not one', { ctas: 'none' }],
    ['an empty item in a list', { moments: [null] }],
  ])('falls back to the defaults when the document holds %s', (_name, raw) => {
    expect(readVideoDefinition(raw)).toEqual(defaultVideoDefinition());
  });

  it('a template that is no longer valid falls back too', () => {
    expect(readVideoPlayerSettings({ playback: { autoplay: 'loud' } })).toEqual(
      VIDEO_PLAYER_DEFAULTS,
    );
    expect(readVideoPlayerSettings(null)).toEqual(VIDEO_PLAYER_DEFAULTS);
    expect(readVideoPlayerSettings({ playback: { loop: true } }).playback.loop).toBe(true);
  });
});

describe('what the public page gets', () => {
  it('has neither internal names nor allowed domains', () => {
    const def: VideoDefinition = merge({
      ctas: [button(3, { id: 'a', label: 'SECRET offer B' })],
      moments: [{ id: 'm', name: 'Price', at_s: 9 }],
      allowed_domains: ['secret-domain.example'],
      expiry: { at: '2027-03-01T10:00:00Z', mode: 'redirect', url: 'https://secret-url.example' },
    });
    const out = publicVideoDefinition(def);
    expect(JSON.stringify(out)).not.toMatch(/secret/i);
    expect(Object.keys(out).sort()).toEqual(
      [
        'playback',
        'controls',
        'appearance',
        'texts',
        'poster_url',
        'chapters',
        'ctas',
        'moments',
        'exit',
        'expires_at',
      ].sort(),
    );
    expect(out.ctas[0]).toMatchObject({ id: 'a', start_s: 3, button: { text: 'Buy now' } });
    expect(out.ctas[0]).not.toHaveProperty('label');
    expect(out.expires_at).toBe('2027-03-01T10:00:00Z');
  });
});

describe('steps of the statistics', () => {
  it('at most 100 steps of at least 2 seconds', () => {
    expect(
      [1, 2, 3, 10, 199, 200, 201, 1000, 86_400].map((s) => [
        videoBucketSeconds(s),
        videoBucketCount(s),
      ]),
    ).toEqual([
      [2, 1],
      [2, 1],
      [2, 2],
      [2, 5],
      [2, 100],
      [2, 100],
      [2.01, 100],
      [10, 100],
      [864, 100],
    ]);
  });
});
