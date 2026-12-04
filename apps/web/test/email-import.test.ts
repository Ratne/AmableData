// @vitest-environment jsdom
import { AmableEditor } from '@amable/editor';
import {
  compileEmail,
  lintEmailDocument,
  renderEmail,
  type TiptapDocument,
  type TiptapNode,
} from '@amable/email-render';
import { LOCALES } from '@amable/i18n/locale';
import { readFileSync } from 'node:fs';
import { createElement, type ComponentProps } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  inlineStyles,
  removeServiceLinks,
  removeUnsupported,
  takePreheader,
} from '../src/features/email/import-clean';
import {
  IMPORT_MAX_CHARS,
  importEmailHtml,
  imageUrls,
  replaceImages,
} from '../src/features/email/import-html';
import { copyImages } from '../src/features/email/import-images';
import { STARTER_IDS, starterDocument } from '../src/features/email/starters';
import type { MediaFile } from '../src/features/landing/api/types';
import { collectTokens, stripFields } from '../src/features/email/import-values';

type Editor = Parameters<NonNullable<ComponentProps<typeof AmableEditor>['onReady']>>[0];

const sample = (name: string) =>
  readFileSync(`${import.meta.dirname}/email-import/${name}.html`, 'utf8');
const convert = (html: string) => importEmailHtml(html, { unsubscribeLabel: 'Disiscriviti' });

let root: Root;
let editor: Editor;
beforeAll(() => {
  root = createRoot(document.createElement('div'));
  flushSync(() =>
    root.render(
      createElement(AmableEditor, {
        mode: 'email',
        toolbar: 'none',
        onReady: (ready) => (editor = ready),
      }),
    ),
  );
});
afterAll(() => root.unmount());

/** Blocks with their text, one per line. */
function outline(node: TiptapNode, depth = 0): string {
  const label = (child: TiptapNode): string => {
    if (child.type === 'liquidVariable') return `{${String(child.attrs?.['path'])}}`;
    return child.type === 'hardBreak'
      ? ' / '
      : (child.text ?? (child.content ?? []).map(label).join(''));
  };
  const own =
    node.attrs?.['label'] ?? node.attrs?.['src'] ?? (node.type === 'liquidRaw' ? 'HTML' : '');
  const inline = /^(paragraph|heading)$/.test(node.type);
  const line = `${'  '.repeat(depth)}${node.type} ${inline ? label(node) : String(own)}`.trimEnd();
  return [
    line,
    ...(inline ? [] : (node.content ?? []).map((child) => outline(child, depth + 1))),
  ].join('\n');
}
const find = (node: TiptapNode, type: string): TiptapNode[] => [
  ...(node.type === type ? [node] : []),
  ...(node.content ?? []).flatMap((child) => find(child, type)),
];

/** The editor opens it, the Liquid of both versions runs, and only known gaps of the source are reported. */
async function usable(doc: TiptapNode) {
  expect(() => editor.schema.nodeFromJSON(doc).check()).not.toThrow();
  await expect(
    renderEmail(doc as TiptapDocument, { unsubscribe_url: 'https://x.example/u', contact: {} }),
  ).resolves.toBeDefined();
  expect(lintEmailDocument(doc).filter(({ severity }) => severity === 'error')).toEqual([]);
}

it.each(
  STARTER_IDS.flatMap((id) =>
    LOCALES.flatMap((locale) => [true, false].map((logo) => [id, locale, logo] as const)),
  ),
)(
  'has a %s starter in %s (logo: %s) that opens and renders without notices',
  async (id, locale, logo) => {
    const doc = starterDocument(id, {
      locale,
      logo,
      unsubscribeLabel: 'x',
      primaryColor: '#2563eb',
    });
    await usable(doc);
    expect(lintEmailDocument(doc, { isWorkspaceAsset: () => true, subject: 'x' })).toEqual([]);
    // Same blocks in the two languages, and nothing left untranslated.
    const other = starterDocument(id, {
      locale: locale === 'it' ? 'en' : 'it',
      logo,
      unsubscribeLabel: 'x',
      primaryColor: '#2563eb',
    });
    const shape = (node: TiptapNode): unknown => [node.type, (node.content ?? []).map(shape)];
    expect(shape(doc)).toEqual(shape(other));
    const texts = (node: TiptapNode) =>
      find(node, 'text')
        .map((part) => part.text!)
        .filter((part) => /[a-z]{4}/i.test(part));
    expect(texts(doc).filter((part) => texts(other).includes(part))).toEqual([]);
  },
);

it.each([
  ['#0f766e', '#ffffff'],
  ['#ffe066', '#111827'],
  ['#ffffff', '#111827'],
])('writes readable text on a brand of color %s', (primaryColor, expected) => {
  const doc = starterDocument('promotion', {
    locale: 'it',
    logo: false,
    unsubscribeLabel: 'x',
    primaryColor,
  });
  expect(find(doc, 'emailSection')[0]?.attrs?.['textColor']).toBe(expected);
  expect(find(doc, 'emailButton')[0]?.attrs).toMatchObject(
    expected === '#ffffff'
      ? { backgroundColor: '#ffffff', textColor: 'primary' }
      : { backgroundColor: '#111827', textColor: '#ffffff' },
  );
});

describe('copying the images of an import', () => {
  it('moves each image once, and keeps the old address of those that fail', async () => {
    const { doc } = convert(
      '<img src="https://a.example/1.png" width="400"><img src="https://a.example/1.png" width="400"><img src="https://a.example/gone.png" width="400"><img src="data:image/png;base64,iVBORw==" width="400">',
    );
    const asked: string[] = [];
    const media = (url: string) => ({ url }) as MediaFile;
    const progress: string[] = [];
    const out = await copyImages(
      doc,
      {
        import: async (url) => {
          asked.push(url);
          if (url.includes('gone')) throw new Error('404');
          return media('https://t.example/m/1.png');
        },
        upload: async (file) => media(`https://t.example/m/${file.name}?${String(file.size)}`),
      },
      (done, total) => progress.push(`${String(done)}/${String(total)}`),
    );
    expect(asked).toEqual(['https://a.example/1.png', 'https://a.example/gone.png']);
    expect(out.failed).toBe(1);
    expect(imageUrls(out.doc)).toEqual([
      'https://t.example/m/1.png',
      'https://a.example/gone.png',
      'https://t.example/m/image.png?4',
    ]);
    expect(progress).toEqual(['0/3', '1/3', '2/3', '3/3']);
  });
});

describe('HTML import', () => {
  it('reads a Mailchimp newsletter', async () => {
    const { doc, warnings } = convert(sample('mailchimp'));
    await usable(doc);
    expect(outline(doc)).toMatchInlineSnapshot(`
      "doc
        emailPreheader
        emailSection
          paragraph Notizie dal frantoio
        emailSection
          image https://mcusercontent.example/images/olive.jpg
        heading L'olio nuovo è qui
        paragraph Caro {contact.first_name}, la raccolta è finita. / Scrivici a info@frantoio.example.
        bulletList
          listItem
            paragraph Monocultivar
          listItem
            paragraph Biologico certificato
        emailColumns
          emailColumn
            image https://mcusercontent.example/images/uno.png
            paragraph Monocultivar
          emailColumn
            image https://mcusercontent.example/images/due.png
            paragraph Biologico
        horizontalRule
        emailButton Ordina ora
        emailSection
          liquidRaw HTML
          paragraph Copyright © *|CURRENT_YEAR|* Frantoio
          paragraph Want to change how you receive these emails?
        emailFooter
          paragraph"
    `);
    expect(doc.attrs?.['theme']).toEqual({
      page_color: '#fafafa',
      text_color: '#202020',
      font: 'arial',
    });
    // `align` on a cell does not center the text of the tables inside.
    expect(find(doc, 'paragraph')[0]?.attrs).toBeUndefined();
    expect(find(doc, 'emailPreheader')[0]?.attrs).toEqual({ text: "L'olio nuovo è arrivato" });
    expect(find(doc, 'emailButton')[0]?.attrs).toMatchObject({
      href: 'https://frantoio.example/ordina?e={{ contact.email }}&utm=a',
      backgroundColor: '#b4552d',
      textColor: '#ffffff',
      align: 'center',
    });
    expect(warnings).toEqual([
      { code: 'raw', count: 1 },
      { code: 'unknown_fields', names: ['*|CURRENT_YEAR|*'] },
      { code: 'phone_styles' },
      { code: 'service_links', count: 3 },
      { code: 'fields', names: ['*|FNAME|*', '*|EMAIL|*'] },
    ]);
    const { htmlTemplate } = compileEmail(doc);
    expect(htmlTemplate).not.toMatch(/list-manage|UNSUB|ARCHIVE|alert\(/);
  });

  it('reads a Brevo campaign, with the column widths written for wide screens', async () => {
    const { doc, title, warnings } = convert(sample('brevo'));
    await usable(doc);
    expect(title).toBe("Promo d'inverno");
    expect(outline(doc)).toMatchInlineSnapshot(`
      "doc
        emailSection
          heading Ciao {contact.first_name}, sconto del 20%
          emailButton Vai al negozio
        emailColumns
          emailColumn
            image https://img.example/tazza.png
            paragraph Tazza in gres
          emailColumn
            image https://img.example/piatto.png
            paragraph Piatto fondo
          emailColumn
            image https://img.example/vaso.png
            paragraph Vaso alto
        emailSection
          paragraph Via Roma 1, Torino
        emailFooter
          paragraph"
    `);
    expect(find(doc, 'emailSection')[0]?.attrs).toMatchObject({
      width: 'content',
      backgroundColor: '#12484f',
      textColor: '#ffffff',
    });
    expect(find(doc, 'liquidVariable')[0]?.attrs).toEqual({
      path: 'contact.first_name',
      fallback: 'amico',
    });
    expect(find(doc, 'image').map((image) => image.attrs?.['width'])).toEqual([150, 150, 150]);
    expect(warnings.map(({ code }) => code)).toEqual(['phone_styles', 'service_links', 'fields']);
  });

  it('reads a Stripo template and says what is missing in it', async () => {
    const { doc, warnings } = convert(sample('stripo'));
    await usable(doc);
    expect(outline(doc)).toMatchInlineSnapshot(`
      "doc
        emailSection
          emailColumns
            emailColumn
              image
            emailColumn
              paragraph 12 marzo, Bologna
        heading Una giornata di ceramica
        paragraph Ci vediamo a Bologna, {contact.first_name}.
        emailSpacer
        emailButton Iscriviti
        emailSection
          emailColumns
            emailColumn
              paragraph Mattina / Tornio
            emailColumn
              paragraph Pomeriggio / Smalti
        liquidRaw HTML
        emailFooter
          paragraph"
    `);
    expect(find(doc, 'emailButton')[0]?.attrs).toMatchObject({
      href: '',
      backgroundColor: '#7630f3',
      borderRadius: 30,
    });
    expect(warnings).toEqual([
      { code: 'raw', count: 1 },
      { code: 'missing_images', count: 1 },
      { code: 'empty_links', count: 1 },
      { code: 'phone_styles' },
      { code: 'fields', names: ['%FIRSTNAME%'] },
    ]);
  });

  it('reads hand-written HTML, and keeps what has no block as HTML', async () => {
    const { doc, warnings } = convert(sample('hand'));
    await usable(doc);
    expect(outline(doc)).toMatchInlineSnapshot(`
      "doc
        heading Ricevuta
        paragraph Ciao {contact.first_name}, / grazie per l'acquisto. Il tuo codice è {{ ordine.codice }} e la parentesi {% raw %}.
        emailColumns
          emailColumn
            paragraph Prodotto
          emailColumn
            paragraph Prezzo
        emailColumns
          emailColumn
            paragraph Tazza
          emailColumn
            paragraph 18 €
        emailColumns
          emailColumn
            paragraph Vaso
          emailColumn
            paragraph
        liquidRaw HTML
        paragraph Testo grassetto, arancio e un link.
        liquidRaw HTML
        horizontalRule
        blockquote
          paragraph Una citazione
        orderedList
          listItem
            paragraph Tre
            bulletList
              listItem
                paragraph Dentro
          listItem
            paragraph Quattro
        paragraph Cerca
        emailFooter
          paragraph"
    `);
    // Rows of a price list stay rows on phones.
    expect(find(doc, 'emailColumns').map((node) => node.attrs?.['stack'])).toEqual([
      false,
      false,
      false,
    ]);
    expect(warnings).toEqual([
      { code: 'raw', count: 2 },
      { code: 'unknown_fields', names: ['{{ ordine.codice }}', '{% raw %}'] },
      { code: 'unsupported', names: ['form', 'input'] },
      { code: 'service_links', count: 1 },
      { code: 'fields', names: ['~Contact.FirstName~'] },
    ]);
  });

  it('never runs the Liquid of the source, in text or in HTML blocks', () => {
    const { doc } = convert(
      '<table><tr><td>{{ a }}</td><td>{% if b %}</td><td>*|FNAME|*</td><td><a href="https://x.example/{{ c }}">d</a></td></tr></table><p>{{ e }}</p>',
    );
    const code = String(find(doc, 'liquidRaw')[0]?.attrs?.['code']);
    expect(code.match(/\{\{[^}]*\}\}|\{%/g)).toEqual(['{{ contact.first_name }}']);
    expect(compileEmail(doc).htmlTemplate).not.toMatch(/\{\{ (a|c|e) \}\}|\{% if b/);
  });

  it('never runs the Liquid of the source in a link, and keeps the fallback of a field as written', async () => {
    const { doc } = convert(
      `<p><a href="https://x.example/?a={{ 7 | plus: 1 }}&amp;b={% assign q = 5 %}{{ q }}">uno</a> {{ contact.first_name | default: 'a\\' }}</p>`,
    );
    const { html } = await renderEmail(doc as TiptapDocument, {
      unsubscribe_url: 'https://x.example/u',
      contact: {},
    });
    expect(html).toContain('7 | plus: 1');
    expect(html).not.toMatch(/a=8|b=5/);
    expect(html).toContain('a\\');
  });

  it('keeps both addresses of a link inside another one', () => {
    const { doc } = convert(
      '<a href="https://l.example/outer"><table><tr><td><a href="https://l.example/inner">uno</a></td></tr></table></a>',
    );
    const html = compileEmail(doc).htmlTemplate;
    expect(html).toContain('https://l.example/outer');
    expect(html).toContain('https://l.example/inner');
  });

  it.each([
    [
      'Offerta: 50% su tutto! <a href="https://x.example/unsubscribe">Disiscriviti</a>',
      'Offerta: 50% su tutto!',
    ],
    [
      '© Acme Srl, Via Roma 1 | <a href="https://x.example/unsub">Unsubscribe</a>',
      '© Acme Srl, Via Roma 1',
    ],
    [
      '© Acme. Non vuoi più ricevere queste email? <a href="https://x.example/unsub">Clicca qui</a>.',
      '© Acme. Non vuoi più ricevere queste email? .',
    ],
    ['Non vuoi più ricevere queste email? <a href="https://x.example/unsub">Clicca qui</a>.', ''],
    [
      'If you no longer want to receive these emails, <a href="https://x.example/unsub">unsubscribe here</a>.',
      '',
    ],
    [
      '<a href="https://x.example/unsub">Unsubscribe</a> | <a href="https://x.example/view-in-browser">View in browser</a>',
      '',
    ],
  ])('takes away an old service link and nothing else of its line: %s', (line, left) => {
    const { doc, warnings } = convert(`<p>Testo</p><table><tr><td>${line}</td></tr></table>`);
    expect(outline(doc).split('\n').slice(2, -2).join('').trim()).toBe(
      left === '' ? '' : `paragraph ${left}`,
    );
    expect(warnings.map(({ code }) => code)).toEqual(['service_links']);
  });

  it('drops pixels and spacers but not thin dividers, and says when hidden content goes', () => {
    const { doc, warnings } = convert(
      '<div style="display:none">Anteprima</div><p>Testo</p><img src="https://a.example/p.gif" width="1" height="1"><img src="https://a.example/s.gif" width="1" height="20"><img src="https://a.example/line.png" width="600" height="1"><div style="display:none">Solo su telefono</div>',
    );
    expect(imageUrls(doc)).toEqual(['https://a.example/line.png']);
    expect(find(doc, 'emailPreheader')).toHaveLength(1);
    expect(warnings).toEqual([{ code: 'hidden', count: 1 }]);
  });

  it('lists the images and moves them to their new address, HTML blocks included', async () => {
    const { doc } = convert(
      '<p><img src="https://a.example/i.png?x=1&amp;y=2" width="20"> testo</p><img src="//b.example/j.png" width="400">',
    );
    expect(imageUrls(doc)).toEqual(['https://a.example/i.png?x=1&y=2', 'https://b.example/j.png']);
    const moved = replaceImages(
      doc,
      new Map([['https://a.example/i.png?x=1&y=2', 'https://t.example/m/1.png']]),
    );
    expect(imageUrls(moved)).toEqual(['https://t.example/m/1.png', 'https://b.example/j.png']);
    await usable(moved);
    const quoted = convert(`<pre>a <img src="https://a.example/i.png?q='z'&amp;r=1"></pre>`).doc;
    expect(find(quoted, 'liquidRaw')).toHaveLength(1);
    const [from = ''] = imageUrls(quoted);
    expect(
      imageUrls(replaceImages(quoted, new Map([[from, 'https://t.example/m/2.png']]))),
    ).toEqual(['https://t.example/m/2.png']);
  });

  it('refuses a file over the limit and reads one near it in reasonable time', () => {
    expect(() => convert('x'.repeat(IMPORT_MAX_CHARS + 1))).toThrow(RangeError);
    const row =
      '<table width="100%"><tr><td bgcolor="#eeeeee" style="padding:8px"><p>Riga <b>uno</b></p></td><td><a href="https://x.example">due</a></td></tr></table>';
    const { doc } = convert(row.repeat(Math.floor(IMPORT_MAX_CHARS / row.length / 4)));
    expect(find(doc, 'emailColumns').length).toBeGreaterThan(1000);
  }, 30_000);

  it('loses no text, link or image however the HTML is mixed up', async () => {
    let seed = 7;
    const random = (max: number) => {
      seed = (seed * 16_807) % 2_147_483_647;
      return seed % max;
    };
    const sources = ['mailchimp', 'brevo', 'stripo', 'hand'].map(sample);
    for (let round = 0; round < 150; round += 1) {
      const source = new DOMParser().parseFromString(sources[round % sources.length]!, 'text/html');
      for (let change = 0; change < 6; change += 1) {
        const all = Array.from(source.body.querySelectorAll<HTMLElement>('*'));
        const el = all[random(all.length)]!;
        const other = all[random(all.length)]!;
        const kind = random(6);
        if (kind === 0) el.replaceWith(...Array.from(el.childNodes));
        else if (kind === 1 && !other.contains(el)) el.after(other.cloneNode(true));
        else if (kind === 2)
          el.style.backgroundColor = ['#102030', '#ffffff', '#ffee00'][random(3)]!;
        else if (kind === 3) el.style.display = ['inline-block', 'block', 'table-cell'][random(3)]!;
        else if (kind === 4) el.append(` parola${String(random(99))} `);
        else {
          const wrap = source.createElement(
            ['div', 'a', 'center', 'span', 'blockquote'][random(5)]!,
          );
          if (wrap.localName === 'a')
            wrap.setAttribute('href', `https://w.example/${String(random(99))}`);
          el.replaceWith(wrap);
          wrap.append(el);
        }
      }
      const html = source.documentElement.outerHTML;
      const { doc } = convert(html);
      await usable(doc);
      // What is left after cleaning must be in the email that would be sent, in the same order.
      const clean = new DOMParser().parseFromString(html, 'text/html');
      inlineStyles(clean);
      removeUnsupported(clean.body);
      removeServiceLinks(clean.body);
      takePreheader(clean.body);
      collectTokens(clean.body);
      const sent = new DOMParser().parseFromString(compileEmail(doc).htmlTemplate, 'text/html');
      const text = (from: Document) =>
        stripFields(from.body.textContent ?? '').replace(/\{\{[^}]*\}\}|[\s\u00a0]+/g, '');
      const targets = (from: Document) =>
        Array.from(from.querySelectorAll('a[href^=http],img[src^=http]'))
          .filter(
            (node) =>
              node.localName === 'img' ||
              (node.textContent ?? '').trim() !== '' ||
              node.querySelector('img[src^=http],img[src^="//"]') !== null,
          )
          .map((node) =>
            stripFields(node.getAttribute('href') ?? node.getAttribute('src')!).replace(
              /\{\{[^}]*\}\}/g,
              '',
            ),
          );
      expect(text(sent), `round ${String(round)}`).toContain(text(clean));
      expect(targets(sent), `round ${String(round)}`).toEqual(
        expect.arrayContaining(targets(clean)),
      );
    }
  }, 60_000);
});
