import type { CourseAccess } from '@amable/api-types';
import { loadCatalog } from '@amable/i18n/client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { AccessBadges } from '../../src/features/courses/components/common';
import { I18nProvider } from '../../src/i18n';

const tag = (id: string, deleted = false) => ({ id, name: `Tag ${id}`, deleted });

function render(access: CourseAccess, compact?: boolean): string {
  return renderToStaticMarkup(
    createElement(I18nProvider, null, createElement(AccessBadges, { access, compact })),
  );
}

describe('access badges of a row', () => {
  // The provider renders once the catalog is loaded; static rendering needs it ready.
  beforeAll(async () => {
    await loadCatalog('en');
  });

  it('shows nothing for open content', () => {
    expect(render({ match: 'any', include: [], exclude: [] })).toBe('');
    expect(render({ match: 'any', include: [], exclude: [] }, true)).toBe('');
  });

  it('names the tag access, the exclusions and the rule on a deleted tag', () => {
    const html = render({ match: 'any', include: [tag('a', true)], exclude: [tag('x')] });
    expect(html).toContain('Tag access');
    expect(html).toContain('Exclusions');
    expect(html).toContain('Rule on a deleted tag');
    expect(html).not.toContain('role="img"');
  });

  it('keeps the deleted-tag warning on narrow screens when compact', () => {
    const html = render({ match: 'any', include: [tag('a', true)], exclude: [] }, true);
    // Below `sm` the pills are hidden and only a labelled warning icon is left.
    expect(html).toMatch(
      /<span role="img" aria-label="Rule on a deleted tag"[^>]*class="[^"]*sm:hidden/,
    );
    expect(html).toMatch(/class="hidden [^"]*sm:flex[^"]*">.*Tag access.*Rule on a deleted tag/);
  });

  it('adds no warning icon when no rule names a deleted tag', () => {
    const html = render({ match: 'any', include: [tag('a')], exclude: [] }, true);
    expect(html).toContain('Tag access');
    expect(html).not.toContain('role="img"');
  });
});
