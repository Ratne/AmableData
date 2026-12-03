import { describe, expect, it } from 'vitest';
import {
  brandTheme,
  compileEmail,
  lintEmailDocument,
  renderEmail,
  type TiptapDocument,
  type TiptapNode,
} from '../src';
import { newsletter, regularContext, vipContext } from './fixtures';

const p = (text: string, marks?: TiptapNode['marks']): TiptapNode => ({
  type: 'paragraph',
  content: [{ type: 'text', text, ...(marks ? { marks } : {}) }],
});
const doc = (...content: TiptapNode[]): TiptapDocument => ({ type: 'doc', content });
const section = (attrs: TiptapNode['attrs'], ...content: TiptapNode[]): TiptapNode => ({
  type: 'emailSection',
  attrs,
  content,
});
const columns = (attrs: TiptapNode['attrs'], ...cells: TiptapNode[]): TiptapNode => ({
  type: 'emailColumns',
  attrs,
  content: cells,
});
const cell = (text: string, attrs?: TiptapNode['attrs']): TiptapNode => ({
  type: 'emailColumn',
  ...(attrs ? { attrs } : {}),
  content: [p(text)],
});
const html = async (document: TiptapDocument, options = {}, context = vipContext) =>
  (await renderEmail(document, context, options)).html;
/** Opening tag of the innermost element around `text` whose tag is `tag`. */
const tagBefore = (source: string, text: string, tag: string) => {
  const before = source.slice(0, source.indexOf(text));
  return before.slice(before.lastIndexOf(`<${tag}`)).split('>')[0] ?? '';
};
/** Every tag that is opened is closed, in order, after Liquid and the sanitizer. */
const balanced = (source: string) => {
  const open: string[] = [];
  for (const [, close, tag] of source.matchAll(/<(\/?)(table|tbody|tr|td)\b[^>]*>/g)) {
    if (close === '') open.push(tag!);
    else if (open.pop() !== tag) return false;
  }
  return open.length === 0;
};

describe('sections', () => {
  it('span the window or only the content width', async () => {
    const out = await html(
      doc(
        section({ width: 'full', backgroundColor: '#12484f', paddingTop: 40 }, p('Full band')),
        section({ backgroundColor: '#e3f1ee', borderRadius: 12 }, p('Boxed band')),
      ),
    );
    expect(balanced(out)).toBe(true);
    const full = tagBefore(out, 'Full band', 'td');
    expect(full).toContain('padding: 40px 32px 32px');
    expect(full).not.toContain('background-color');
    expect(out).toContain('width: 100%; background-color: #12484f');
    const boxed = tagBefore(out, 'Boxed band', 'td');
    expect(boxed).toContain('background-color: #e3f1ee');
    expect(boxed).toContain('border-radius: 12px');
  });

  it('use their text color for text, links and small print', async () => {
    const out = await html(
      doc(
        section(
          { backgroundColor: '#12484f', textColor: '#ffffff' },
          p('Plain'),
          p('Linked', [{ type: 'link', attrs: { href: 'https://example.com' } }]),
        ),
        p('Outside'),
      ),
    );
    expect(tagBefore(out, 'Plain', 'p')).toContain('color: #ffffff');
    expect(tagBefore(out, 'Linked', 'a')).toContain('color: #ffffff');
    expect(tagBefore(out, 'Outside', 'p')).toContain('color: #161616');
  });

  it('inside a condition follow the recipient and keep the tables balanced', async () => {
    const conditional = doc(
      p('Intro'),
      {
        type: 'liquidCondition',
        attrs: { kind: 'tag', tag: 'VIP' },
        content: [
          {
            type: 'liquidBranch',
            attrs: { branch: 'then' },
            content: [section({ width: 'full' }, p('VIP band'))],
          },
          { type: 'liquidBranch', attrs: { branch: 'else' }, content: [p('Regular text')] },
        ],
      },
      section({}, p('Closing')),
    );
    const vip = await html(conditional);
    expect(vip).toContain('VIP band');
    expect(vip).not.toContain('Regular text');
    expect(balanced(vip)).toBe(true);
    const regular = await html(conditional, {}, regularContext);
    expect(regular).toContain('Regular text');
    expect(regular).not.toContain('VIP band');
    expect(balanced(regular)).toBe(true);
    expect(lintEmailDocument(conditional).filter(({ severity }) => severity === 'error')).toEqual(
      [],
    );
  });

  it('keep the mandatory unsubscribe link and leave out empty paragraphs between them', async () => {
    const out = await html(
      doc(section({}, p('One')), { type: 'paragraph' }, section({}, p('Two'))),
    );
    expect(out).toContain(vipContext.unsubscribe_url);
    expect(out).not.toContain('background-color: #ffffff');
  });

  it('are refused by the linter in places where they cannot span the body', () => {
    const nested = doc(
      columns({}, cell('a'), { type: 'emailColumn', content: [section({}, p('b'))] }),
    );
    expect(lintEmailDocument(nested).map(({ code }) => code)).toContain('nested_section');
  });

  it('keep their text in the plain-text version', () => {
    const { textTemplate } = compileEmail(doc(section({}, p('Band text'))));
    expect(textTemplate).toContain('Band text');
  });
});

describe('columns', () => {
  it('stack on phones only when asked, with a style block no author text can reach', async () => {
    const stacked = await html(doc(columns({ stack: true }, cell('Left'), cell('Right'))));
    expect(stacked.match(/<style>/g)).toHaveLength(1);
    expect(tagBefore(stacked, 'Left', 'td')).toContain('class="amb-col"');
    expect(await html(doc(columns({}, cell('Left'), cell('Right'))))).not.toContain('<style');
    const injected = await html(
      doc(columns({ stack: true }, cell('Left'), cell('Right')), {
        type: 'liquidRaw',
        attrs: { code: '<style>body{display:none}</style></head><p>Raw</p>' },
      }),
    );
    expect(injected).not.toContain('display:none}');
    expect(injected.match(/<style>/g)).toHaveLength(1);
    expect(injected.match(/<\/head>/g)).toHaveLength(1);
  });

  it('follow the given proportions and size images to their column', async () => {
    const image = { type: 'image', attrs: { src: 'https://example.com/a.png', width: 900 } };
    const out = await html(
      doc(
        columns(
          { widths: [1, 2], gap: 20 },
          { type: 'emailColumn', attrs: { padding: 10 }, content: [p('Narrow'), image] },
          cell('Wide'),
        ),
      ),
    );
    // 536 wide, 20 of gap: 172 and 344.
    expect(tagBefore(out, 'Narrow', 'td')).toContain('width="172"');
    expect(tagBefore(out, 'Wide', 'td')).toContain('width="344"');
    expect(out).toMatch(/<img[^>]*width="152"/);
  });

  it('fall back to equal columns on unusable widths', async () => {
    for (const widths of [[1], [0, 1], ['a', 'b'], 'x', [Number.NaN, 1]]) {
      const out = await html(doc(columns({ widths, stack: true }, cell('Left'), cell('Right'))));
      expect(tagBefore(out, 'Left', 'td')).toContain('width="260"');
    }
  });

  it('color each column', async () => {
    const out = await html(
      doc(columns({}, cell('Card', { backgroundColor: '#ffffff', padding: 16 }), cell('Plain'))),
    );
    expect(tagBefore(out, 'Card', 'td')).toMatch(/padding: 16px; background-color: #ffffff/);
  });
});

describe('brand', () => {
  const brand = brandTheme({
    primary_color: '#12484f',
    button_color: '#ff7a59',
    button_text_color: '#2a0f07',
    button_radius: 20,
    font: 'georgia',
    logo_url: 'https://cdn.example.com/logo.png',
  });
  const button = (attrs = {}): TiptapNode => ({
    type: 'emailButton',
    attrs: { label: 'Go', href: 'https://example.com', ...attrs },
  });

  it('styles buttons that never chose a color, including the blue the old editor stored', async () => {
    for (const attrs of [{}, { backgroundColor: '#2563eb', textColor: '#ffffff' }]) {
      const tag = tagBefore(await html(doc(button(attrs)), { theme: brand }), 'Go', 'a');
      expect(tag).toContain('background-color: #ff7a59');
      expect(tag).toContain('color: #2a0f07');
      expect(tag).toContain('border-radius: 20px');
    }
    const chosen = await html(doc(button({ backgroundColor: '#16a34a' })), { theme: brand });
    expect(tagBefore(chosen, 'Go', 'a')).toContain('background-color: #16a34a');
  });

  it('is followed by colors used by name, and overridden by the style of the document', async () => {
    const band = doc(section({ width: 'full', backgroundColor: 'primary' }, p('Band')));
    expect(await html(band, { theme: brand })).toContain('background-color: #12484f');
    const own = { ...band, attrs: { theme: { primary_color: '#7c3aed' } } };
    const out = await html(own, { theme: brand });
    expect(out).toContain('background-color: #7c3aed');
    expect(out).not.toContain('#12484f');
    expect(out).toContain('Georgia');
  });

  it('gives the logo to images that ask for it', async () => {
    const logo = { type: 'image', attrs: { logo: true, alt: 'Shop' } };
    const out = await html(doc(logo), { theme: brand });
    expect(out).toMatch(/<img[^>]*src="https:\/\/cdn\.example\.com\/logo\.png"/);
    expect(await html(doc(logo))).not.toContain('<img');
    expect(lintEmailDocument(doc(logo, p('x'))).map(({ code }) => code)).not.toContain(
      'invalid_image',
    );
  });

  it('ignores stored values that are not a style', async () => {
    const hostile = {
      primary_color: 'red;background:url(https://evil.example)',
      font: 'constructor',
      logo_url: 'javascript:alert(1)',
      button_radius: '9px',
    };
    expect(brandTheme(hostile)).toEqual({});
    for (const value of [null, undefined, 'x', 3, []]) expect(brandTheme(value)).toEqual({});
    const out = await html({ ...doc(p('Hello')), attrs: { theme: hostile } });
    expect(out).toBe(await html(doc(p('Hello'))));
  });
});

it('renders text size and color, and drops impossible ones', async () => {
  const out = await html(
    doc(
      p('Big', [{ type: 'textStyle', attrs: { color: '#12484f', fontSize: '28px' } }]),
      p('Huge', [{ type: 'textStyle', attrs: { fontSize: '900px' } }]),
      p('Bad', [{ type: 'textStyle', attrs: { fontSize: 'x' } }]),
    ),
  );
  expect(tagBefore(out, 'Big', 'span')).toMatch(/color: #12484f; font-size: 28px/);
  expect(tagBefore(out, 'Huge', 'span')).toContain('font-size: 72px');
  expect(tagBefore(out, 'Bad', 'p')).not.toContain('<span');
});

it('drops the style sheet of a raw block from the plain text', () => {
  const { textTemplate } = compileEmail(
    doc({ type: 'liquidRaw', attrs: { code: '<style>p{color:red}</style><p>Words</p>' } }),
  );
  expect(textTemplate).toContain('Words');
  expect(textTemplate).not.toContain('color:red');
});

it('renders documents written before these attributes exactly as saved by the new editor', async () => {
  const defaults: Record<string, object> = {
    image: { align: 'center', borderRadius: 0, logo: false },
    emailColumns: { widths: null, gap: 16, stack: false },
    emailColumn: { backgroundColor: null, padding: 0, borderRadius: 0 },
    emailButton: { borderRadius: null, size: 'medium', fullWidth: false },
  };
  const resave = (node: TiptapNode): TiptapNode => ({
    ...node,
    ...(defaults[node.type] ? { attrs: { ...node.attrs, ...defaults[node.type] } } : {}),
    ...(node.content ? { content: node.content.map(resave) } : {}),
  });
  const resaved = { ...resave(newsletter), type: 'doc' as const, attrs: { theme: null } };
  expect(compileEmail(resaved).htmlTemplate).toBe(compileEmail(newsletter).htmlTemplate);
});

it('writes titles in capitals in the text version without touching fields and links', async () => {
  const name = { type: 'liquidVariable', attrs: { path: 'contact.first_name', fallback: 'amico' } };
  const link = { type: 'link', attrs: { href: 'https://x.test/aB' } };
  const title = {
    type: 'heading',
    attrs: { level: 1 },
    content: [
      { type: 'text', text: 'Ciao ' },
      name,
      { type: 'text', text: ' guarda', marks: [link] },
    ],
  };
  const { text } = await renderEmail(
    { type: 'doc', content: [title] },
    { contact: { first_name: 'Ada' }, unsubscribe_url: 'https://x.test/u' },
  );
  expect(text).toContain('CIAO Ada GUARDA (https://x.test/aB)');
});
