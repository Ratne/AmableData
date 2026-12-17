import type { CourseAccessDecision } from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import {
  evaluateAccess,
  isGranted,
  lessonVisibility,
  structureVisibility,
  type AccessLevel,
  type ChainLevel,
  type CourseStructure,
  type LessonChain,
} from '../../src/courses/access';

/** A level: `+A` include, `-A` exclude, `~` suffix = the tag is deleted (`+A~`). */
function lvl(match: 'any' | 'all', ...rules: string[]): AccessLevel {
  return {
    match,
    rules: rules.map((rule) => ({
      mode: rule.startsWith('+') ? ('include' as const) : ('exclude' as const),
      tagId: rule.slice(1).replace('~', ''),
      tagDeleted: rule.endsWith('~'),
    })),
  };
}
const open = lvl('any');
const LEVELS = ['event', 'course', 'module', 'lesson'] as const;

/** Chain of 4 levels, all open except `at` which gets `level`. */
function chainWith(at: number, level: AccessLevel): AccessLevel[] {
  return LEVELS.map((_, i) => (i === at ? level : open));
}

type Case = [name: string, tags: string[], chain: AccessLevel[], expected: CourseAccessDecision];

const cases: Case[] = [
  ['no rules anywhere', [], [open, open, open, open], 'open'],
  ['no rules, contact with tags', ['A'], [open, open, open, open], 'open'],
  // include / exclude at each level
  ...LEVELS.flatMap((name, i): Case[] => [
    [`include any at ${name}, contact has it`, ['A'], chainWith(i, lvl('any', '+A')), 'granted'],
    [
      `include any at ${name}, contact lacks it`,
      ['B'],
      chainWith(i, lvl('any', '+A')),
      'not_granted',
    ],
    [
      `include all at ${name}, contact has every tag`,
      ['A', 'B'],
      chainWith(i, lvl('all', '+A', '+B')),
      'granted',
    ],
    [
      `include all at ${name}, contact has one`,
      ['A'],
      chainWith(i, lvl('all', '+A', '+B')),
      'not_granted',
    ],
    [`exclude at ${name}, contact has it`, ['X'], chainWith(i, lvl('any', '-X')), 'excluded'],
    [`exclude at ${name}, contact lacks it`, ['A'], chainWith(i, lvl('any', '-X')), 'open'],
    [
      `exclude on a deleted tag at ${name} is ignored`,
      ['X'],
      chainWith(i, lvl('any', '-X~')),
      'open',
    ],
    [
      `include any on a deleted tag only at ${name}: closed`,
      ['A'],
      chainWith(i, lvl('any', '+A~')),
      'not_granted',
    ],
    [
      `include all with a deleted tag at ${name}: unsatisfiable`,
      ['A', 'B'],
      chainWith(i, lvl('all', '+A~', '+B')),
      'not_granted',
    ],
  ]),
  // any / all
  ['any: one of two tags is enough', ['B'], [open, lvl('any', '+A', '+B'), open, open], 'granted'],
  [
    'all: every include tag needed',
    ['A', 'B', 'C'],
    [open, lvl('all', '+A', '+B'), open, open],
    'granted',
  ],
  [
    'any: a live tag still grants next to a deleted one',
    ['B'],
    [open, lvl('any', '+A~', '+B'), open, open],
    'granted',
  ],
  [
    'any: only the deleted tag held',
    ['A'],
    [open, lvl('any', '+A~', '+B'), open, open],
    'not_granted',
  ],
  [
    'all: deleted tag blocks even holding every tag',
    ['A', 'B'],
    [lvl('all', '+A~', '+B'), open, open, open],
    'not_granted',
  ],
  // exclusion wins and is inherited downwards
  [
    'exclude on event beats include on lesson',
    ['A', 'X'],
    [lvl('any', '-X'), open, open, lvl('any', '+A')],
    'excluded',
  ],
  [
    'exclude on module beats include on course',
    ['A', 'X'],
    [open, lvl('any', '+A'), lvl('any', '-X'), open],
    'excluded',
  ],
  [
    'exclude on lesson beats an open chain',
    ['X'],
    [open, open, open, lvl('any', '-X')],
    'excluded',
  ],
  [
    'include and exclude on the same level, contact has the excluded one',
    ['A', 'X'],
    [open, lvl('any', '+A', '-X'), open, open],
    'excluded',
  ],
  [
    'include and exclude on the same level, contact has the included one',
    ['A'],
    [open, lvl('any', '+A', '-X'), open, open],
    'granted',
  ],
  [
    'live exclude next to a deleted one still excludes',
    ['X', 'Y'],
    [open, lvl('any', '-X~', '-Y'), open, open],
    'excluded',
  ],
  // grant at any level
  [
    'preview lesson granted below a restricted course',
    ['P'],
    [open, lvl('any', '+A'), open, lvl('any', '+P')],
    'granted',
  ],
  [
    'restricted course and lesson, contact has neither',
    [],
    [open, lvl('any', '+A'), open, lvl('any', '+P')],
    'not_granted',
  ],
  [
    'course tag opens a lesson restricted to another tag',
    ['A'],
    [open, lvl('any', '+A'), open, lvl('any', '+P')],
    'granted',
  ],
  [
    'event tag opens everything below restricted levels',
    ['E'],
    [lvl('any', '+E'), lvl('all', '+A', '+B'), lvl('any', '+M'), lvl('any', '+L')],
    'granted',
  ],
  [
    'all restricted levels unmet',
    ['Z'],
    [lvl('any', '+E'), lvl('all', '+A', '+B'), lvl('any', '+M'), lvl('any', '+L')],
    'not_granted',
  ],
  [
    'a closed level (deleted tag) does not close the others',
    ['A'],
    [open, lvl('any', '+A'), open, lvl('any', '+P~')],
    'granted',
  ],
  ['chain without event (3 levels)', ['A'], [lvl('any', '+A'), open, open], 'granted'],
];

describe('course access rules (evaluateAccess)', () => {
  it.each(cases)('%s', (_name, tags, chain, expected) => {
    expect(evaluateAccess(new Set(tags), chain)).toBe(expected);
  });

  it('only open and granted let the contact in', () => {
    expect(
      ['open', 'granted', 'excluded', 'not_granted'].map((d) =>
        isGranted(d as CourseAccessDecision),
      ),
    ).toEqual([true, true, false, false]);
  });
});

const level = (over: Partial<ChainLevel> = {}): ChainLevel => ({
  match: 'any',
  rules: [],
  deleted: false,
  ...over,
});

function chain(
  over: Partial<{ [K in keyof LessonChain]: Partial<LessonChain[K]> | null }> = {},
): LessonChain {
  return {
    event: over.event === null ? null : level(over.event ?? {}),
    course: { ...level(over.course ?? {}), status: over.course?.status ?? 'published' },
    module: level(over.module ?? {}),
    lesson: { ...level(over.lesson ?? {}), status: over.lesson?.status ?? 'published' },
  };
}

describe('lesson visibility (one chain)', () => {
  it('is visible when access is open and course and lesson are published', () => {
    expect(lessonVisibility(new Set(), chain())).toEqual({ access: 'open', visible: true });
    expect(lessonVisibility(new Set(), chain({ event: null }))).toEqual({
      access: 'open',
      visible: true,
    });
  });

  it.each([
    ['course in draft', chain({ course: { status: 'draft' } })],
    ['lesson in draft', chain({ lesson: { status: 'draft' } })],
    ['event in the trash', chain({ event: { deleted: true } })],
    ['course in the trash', chain({ course: { deleted: true } })],
    ['module in the trash', chain({ module: { deleted: true } })],
    ['lesson in the trash', chain({ lesson: { deleted: true } })],
  ])('is hidden with access granted but %s', (_name, c) => {
    const result = lessonVisibility(new Set(), c);
    expect(result).toEqual({ access: 'open', visible: false });
  });

  it('is hidden without access even when published', () => {
    const restricted = chain({ course: lvl('any', '+A') as Partial<LessonChain['course']> });
    expect(lessonVisibility(new Set(), restricted)).toEqual({
      access: 'not_granted',
      visible: false,
    });
    expect(lessonVisibility(new Set(['A']), restricted)).toEqual({
      access: 'granted',
      visible: true,
    });
    const excluded = chain({ module: lvl('any', '-X') as Partial<ChainLevel> });
    expect(lessonVisibility(new Set(['X']), excluded)).toEqual({
      access: 'excluded',
      visible: false,
    });
  });
});

describe('catalog visibility (whole structure)', () => {
  const published = { status: 'published' as const };
  const structure: CourseStructure = {
    events: new Map([
      ['ev_open', level()],
      ['ev_draft_only', level()],
      ['ev_vip', level(lvl('any', '+VIP'))],
    ]),
    courses: new Map([
      ['c_main', { ...level(), eventId: 'ev_open', ...published }],
      ['c_draft', { ...level(), eventId: 'ev_draft_only', status: 'draft' as const }],
      ['c_vip', { ...level(), eventId: 'ev_vip', ...published }],
      ['c_alone', { ...level(lvl('any', '+A')), eventId: null, ...published }],
      ['c_lost_event', { ...level(), eventId: 'ev_missing', ...published }],
    ]),
    modules: new Map([
      ['m_main', { ...level(), courseId: 'c_main' }],
      ['m_empty', { ...level(), courseId: 'c_main' }],
      ['m_draft_lessons', { ...level(), courseId: 'c_main' }],
      ['m_draft_course', { ...level(), courseId: 'c_draft' }],
      ['m_vip', { ...level(), courseId: 'c_vip' }],
      ['m_alone', { ...level(), courseId: 'c_alone' }],
      ['m_lost', { ...level(), courseId: 'c_lost_event' }],
    ]),
    lessons: new Map([
      ['l_main', { ...level(), moduleId: 'm_main', ...published }],
      ['l_draft', { ...level(), moduleId: 'm_draft_lessons', status: 'draft' as const }],
      ['l_in_draft_course', { ...level(), moduleId: 'm_draft_course', ...published }],
      ['l_vip', { ...level(), moduleId: 'm_vip', ...published }],
      ['l_alone', { ...level(), moduleId: 'm_alone', ...published }],
      ['l_preview', { ...level(lvl('any', '+P')), moduleId: 'm_alone', ...published }],
      ['l_lost', { ...level(), moduleId: 'm_lost', ...published }],
      ['l_orphan', { ...level(), moduleId: 'm_missing', ...published }],
    ]),
  };

  it('derives modules, courses and events from the visible lessons', () => {
    const seen = structureVisibility(new Set(), structure);
    expect([...seen.modules].sort()).toEqual(['m_main']);
    expect([...seen.courses].sort()).toEqual(['c_main']);
    expect([...seen.events].sort()).toEqual(['ev_open']);
    expect(seen.lessons.get('l_draft')).toEqual({ access: 'open', visible: false });
    expect(seen.lessons.get('l_in_draft_course')).toEqual({ access: 'open', visible: false });
    expect(seen.lessons.get('l_vip')).toEqual({ access: 'not_granted', visible: false });
    expect(seen.lessons.get('l_lost')?.visible).toBe(false);
    expect(seen.lessons.get('l_orphan')?.visible).toBe(false);
  });

  it('shows a course outside any event on its own and a preview lesson alone', () => {
    const withPreview = structureVisibility(new Set(['P']), structure);
    expect(withPreview.courses.has('c_alone')).toBe(true);
    expect(withPreview.lessons.get('l_preview')).toEqual({ access: 'granted', visible: true });
    expect(withPreview.lessons.get('l_alone')).toEqual({ access: 'not_granted', visible: false });
    expect(withPreview.events.has('ev_open')).toBe(true);

    const full = structureVisibility(new Set(['A', 'VIP']), structure);
    expect([...full.courses].sort()).toEqual(['c_alone', 'c_main', 'c_vip']);
    expect([...full.events].sort()).toEqual(['ev_open', 'ev_vip']);
  });
});
