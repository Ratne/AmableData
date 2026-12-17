import { beforeEach, describe, expect, it } from 'vitest';
import { contentHtml } from '../../src/courses/portal/render';
import { createTestTenant, type TestTenant } from '../crm/helpers';
import { enablePortal, failure, login, seedContact, seedCourse, sha } from './portal-helpers';

/**
 * Student contents in the TenantDb (spec §5.2-5.3): lesson HTML through the
 * sanitizer, language choice, video slot fallback, session and access checks
 * of the content ops, portal domain removal.
 */

let t: TestTenant;
let course: ReturnType<typeof seedCourse>;

beforeEach(() => {
  t = createTestTenant();
  course = seedCourse(t);
  enablePortal(t);
});

const text = (value: string, marks?: unknown[]) => ({
  type: 'text',
  text: value,
  ...(marks === undefined ? {} : { marks }),
});

describe('lesson content HTML', () => {
  it('renders the editor nodes and marks, then keeps only the sanitizer whitelist', () => {
    const html = contentHtml({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 6 }, content: [text('Deep')] },
        {
          type: 'paragraph',
          attrs: { textAlign: 'center' },
          content: [
            text('a', [{ type: 'italic' }, { type: 'underline' }]),
            { type: 'hardBreak' },
            text('b', [{ type: 'unknownMark' }]),
          ],
        },
        {
          type: 'orderedList',
          attrs: { start: 3 },
          content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [text('x')] }] }],
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: true },
              content: [{ type: 'paragraph', content: [text('done')] }],
            },
          ],
        },
        { type: 'codeBlock', content: [text('<script>alert(1)</script>')] },
        { type: 'horizontalRule' },
        { type: 'image', attrs: { src: 'javascript:alert(1)', alt: 'x" onerror="y' } },
        { type: 'image', attrs: { src: 'https://cdn.example/p.png', alt: 'P' } },
        {
          type: 'paragraph',
          content: [text('go', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])],
        },
        { type: 'mystery', content: [{ type: 'paragraph', content: [text('kept text')] }] },
      ],
    });
    expect(html).toBe(
      '<h4>Deep</h4><p align="center"><u><em>a</em></u><br>b</p><ol start="3"><li><p>x</p></li></ol>' +
        '<ul data-type="taskList"><li data-type="taskItem" class="task-item task-done"><p>done</p></li></ul>' +
        '<pre><code>&lt;script&gt;alert(1)&lt;/script&gt;</code></pre><hr>x" onerror="y' +
        'P<p><a>go</a></p><p>kept text</p>',
    );
    // Images of the portal host (media) and inline data show; another site's would be blocked by the CSP.
    const images = contentHtml({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'image', attrs: { src: '/m/acme/p.png', alt: 'Own' } },
            { type: 'image', attrs: { src: '//cdn.example/p.png', alt: 'Far' } },
            { type: 'image', attrs: { src: '/\\cdn.example/p.png', alt: 'Odd' } },
          ],
        },
      ],
    });
    expect(images).toBe('<p><img src="/m/acme/p.png" alt="Own">FarOdd</p>');
    expect(contentHtml(null)).toBeNull();
    expect(contentHtml({ type: 'doc', content: [{ type: 'paragraph' }] })).toBeNull();
  });
});

describe('content ops', () => {
  function signedIn(locale?: string) {
    seedContact(t, {
      email: 'ada@example.test',
      tagId: course.tagId,
      ...(locale === undefined ? {} : { locale }),
    });
    return sha(login(t, 'ada@example.test').session);
  }

  it('picks the language: account, contact, browser, portal default, workspace', () => {
    const hash = signedIn();
    const me = (accept: string[]) =>
      t.op('portal.me', { token_hash: hash, accept_language: accept }).locale;
    expect(me(['es-ES', 'it'])).toBe('es');
    expect(me(['de', 'fr'])).toBe('en');
    enablePortal(t, { default_locale: 'it' });
    expect(me(['de'])).toBe('it');
    t.db.run(`UPDATE crm_contacts SET preferred_locale = 'es-MX'`);
    expect(me(['it'])).toBe('es');
    t.op('portal.me.locale', { token_hash: hash, locale: 'it' });
    expect(me(['es'])).toBe('it');
    expect(t.op('portal.config', { accept_language: ['es'] }).locale).toBe('es');
  });

  it('video of the lesson: the student language, then the base slot, then the course language; failures are hidden', () => {
    const hash = signedIn('es');
    const now = t.clock.now;
    const add = (id: string, locale: string | null, status: string) =>
      t.db.run(
        `INSERT INTO course_videos (id, lesson_id, locale, status, source_key, source_filename, source_size, hls_prefix, poster_file, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'k', 'f.mp4', 1, ?, 'poster.jpg', ?, ?)`,
        id,
        course.lesson.id,
        locale,
        status,
        status === 'ready' ? `hls/${id}` : null,
        now,
        now,
      );
    const video = () =>
      t.op('portal.lesson', {
        token_hash: hash,
        accept_language: [],
        url_base: '',
        lesson_id: course.lesson.id,
      }).video;
    const outline = () =>
      t.op('portal.course', {
        token_hash: hash,
        accept_language: [],
        tenant_slug: 'acme',
        url_base: '',
        course_id: course.course.id,
      }).modules[0]?.lessons[0];
    expect(video()).toBeNull();
    expect(outline()).toMatchObject({ video: false, video_processing: false });
    add('01JZ0000000000000000000FA1', null, 'failed');
    expect(video()).toBeNull();
    expect(outline()).toMatchObject({ video: false, video_processing: false });
    add('01JZ0000000000000000000EN1', 'en', 'ready');
    expect(video()).toMatchObject({
      status: 'ready',
      id: '01JZ0000000000000000000EN1',
      job_id: '01JZ0000000000000000000EN1',
    });
    t.db.run(`DELETE FROM course_videos WHERE status = 'failed'`);
    add('01JZ0000000000000000000BA1', null, 'ready');
    expect(video()).toMatchObject({ id: '01JZ0000000000000000000BA1' });
    add('01JZ0000000000000000000ES1', 'es', 'processing');
    // A ready video in another slot wins over one still processing in the student language.
    expect(video()).toMatchObject({ id: '01JZ0000000000000000000BA1' });
    t.db.run(
      `UPDATE course_videos SET status = 'ready', hls_prefix = 'hls/01JZ0000000000000000000ES1' WHERE id = '01JZ0000000000000000000ES1'`,
    );
    expect(video()).toMatchObject({ id: '01JZ0000000000000000000ES1', poster: 'poster.jpg' });
    t.db.run(`UPDATE course_videos SET deleted_at = 1 WHERE status = 'ready'`);
    add('01JZ0000000000000000000PR1', null, 'queued');
    expect(video()).toEqual({ status: 'processing' });
    // The course outline says so too, instead of calling it a text lesson.
    expect(outline()).toMatchObject({ video: false, video_processing: true, duration_s: null });
  });

  it('every content op checks the session and the portal switch', () => {
    const hash = signedIn();
    const ops = [
      () =>
        t.op('portal.catalog', {
          token_hash: hash,
          accept_language: [],
          tenant_slug: 'acme',
          url_base: '',
        }),
      () =>
        t.op('portal.course', {
          token_hash: hash,
          accept_language: [],
          tenant_slug: 'acme',
          url_base: '',
          course_id: course.course.id,
        }),
      () =>
        t.op('portal.lesson', {
          token_hash: hash,
          accept_language: [],
          url_base: '',
          lesson_id: course.lesson.id,
        }),
      () => t.op('portal.me', { token_hash: hash, accept_language: [] }),
    ];
    for (const op of ops) expect(op()).toBeTruthy();
    t.op('portal.session.logout', { token_hash: hash });
    for (const op of ops) expect(failure(op)).toMatchObject({ status: 401 });
    const again = sha(login(t, 'ada@example.test').session);
    enablePortal(t, { enabled: false });
    expect(
      failure(() =>
        t.op('portal.catalog', {
          token_hash: again,
          accept_language: [],
          tenant_slug: 'acme',
          url_base: '',
        }),
      ),
    ).toMatchObject({ status: 403 });
    expect(
      failure(() =>
        t.op('portal.file', { token_hash: again, file_id: '01JZ0000000000000000000XXX' }),
      ),
    ).toMatchObject({ status: 403 });
  });

  it('removing the portal domain ends sessions and drops pending links, keeping accounts', () => {
    const hash = signedIn();
    t.op('portal.link.issue', { email: 'ada@example.test', token_hash: sha('pending-link') });
    expect(t.op('portal.domainRemoved', {})).toEqual({ revoked_sessions: 1, dropped_links: 1 });
    expect(
      failure(() => t.op('portal.me', { token_hash: hash, accept_language: [] })),
    ).toMatchObject({ status: 401 });
    expect(t.db.all(`SELECT 1 FROM portal_accounts`)).toHaveLength(1);
    expect(t.op('portal.domainRemoved', {})).toEqual({ revoked_sessions: 0, dropped_links: 0 });
  });
});
