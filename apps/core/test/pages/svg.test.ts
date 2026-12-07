import { describe, expect, it } from 'vitest';
import { looksLikeSvg, sanitizeSvg, SvgError } from '../../src/pages/svg';

const clean = (svg: string) => new TextDecoder().decode(sanitizeSvg(new TextEncoder().encode(svg)));
const NS = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';

describe('uploaded SVG', () => {
  it('keeps the drawing: shapes, gradients, classes, text and fragment references', () => {
    const logo =
      '\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n<!-- Generator: Illustrator -->\n' +
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10" xml:space="preserve">' +
      '<defs><style>.cls-1{fill:url(#g)}.a > .b{fill:#000}</style><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient></defs>' +
      '<path class="cls-1" d="M0 0h10v10z" fill="url(#g)" style="opacity:.5"/><use xlink:href="#g"/><text x="1">A &amp; B</text></svg>';
    expect(clean(logo)).toBe(
      `<svg ${NS} viewBox="0 0 10 10" xml:space="preserve">` +
        '<defs><style>.cls-1{fill:url(#g)}.a &gt; .b{fill:#000}</style><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient></defs>' +
        '<path class="cls-1" d="M0 0h10v10z" fill="url(#g)" style="opacity:.5"/><use xlink:href="#g"/><text x="1">A &amp; B</text></svg>',
    );
  });

  it('drops scripts, handlers, links, embedded documents, animations and outside addresses', () => {
    const attacks = [
      '<svg onload="alert(1)"><script>alert(1)</script><SCRIPT>alert(1)</SCRIPT></svg>',
      '<svg><script><![CDATA[alert(1)]]></script><g onclick="alert(1)" onmouseover = \'x\'/></svg>',
      '<svg><a href="javascript:alert(1)"><circle r="1"/></a><a xlink:href="&#106;avascript:alert(1)"><rect/></a></svg>',
      '<svg><use href="https://evil.test/x.svg#a"/><use xlink:href="data:image/svg+xml;base64,PHN2Zz4="/></svg>',
      '<svg><image href="https://evil.test/p.png"/><image href="data:text/html;base64,PHNjcmlwdD4="/></svg>',
      '<svg><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><iframe src="javascript:alert(1)"/></body></foreignObject></svg>',
      '<svg><set attributeName="href" to="javascript:alert(1)"/><animate attributeName="href" values="javascript:alert(1)"/></svg>',
      '<svg><style>@import url(https://evil.test/a.css);</style><style>.a{background:url(https://evil.test/t)}</style></svg>',
      '<svg><rect style="background:url(https://evil.test/t)" fill="url(https://evil.test/t)"/><rect style="x:expression(alert(1))"/></svg>',
      '<!DOCTYPE svg [<!ENTITY x "<script>alert(1)</script>">]><svg><text>&x;</text></svg>',
      '<svg><svg:script xmlns:svg="http://www.w3.org/2000/svg">alert(1)</svg:script><iframe src="x"/><embed src="x"/></svg>',
      '<svg><g><script>alert(1)</g></script><circle onload=alert(1) r="1"/></svg>',
    ];
    for (const attack of attacks) {
      const out = clean(attack);
      expect(out, attack).not.toMatch(/script|javascript|on[a-z]+=|evil\.test|foreignObject|iframe|embed|<set|<animate|@import|expression|data:text|data:image\/svg|<!|<\?/i);
      // Idempotent: what was kept is already clean.
      expect(clean(out)).toBe(out);
    }
  });

  it('keeps inline raster images, closes what was left open and ignores what follows the root', () => {
    expect(clean('<svg><image href="data:image/png;base64,iVBORw0K"/><g><rect></svg><script>alert(1)</script>')).toBe(
      `<svg ${NS}><image href="data:image/png;base64,iVBORw0K"/><g><rect></rect></g></svg>`,
    );
  });

  it('refuses files that are not SVG', () => {
    for (const notSvg of ['<html><svg/></html>', 'hello', '<svg x=1>', '']) {
      expect(() => clean(notSvg), notSvg).toThrow(SvgError);
    }
    expect(() => sanitizeSvg(new Uint8Array([0xff, 0xfe, 0x3c]))).toThrow(SvgError);
    expect(looksLikeSvg(new TextEncoder().encode('\uFEFF  <?xml version="1.0"?><svg viewBox="0 0 1 1"/>'))).toBe(true);
    expect(looksLikeSvg(new TextEncoder().encode('<html><body>'))).toBe(false);
  });
});

describe('uploaded SVG, hostile sizes and encodings', () => {
  it('reads CSS as the browser does: escaped addresses and imports are dropped', () => {
    for (const css of [
      '<svg><style>a{background:u\\72l(http://evil.test/)}</style></svg>',
      '<svg><style>@\\69mport "http://evil.test/x.css";</style></svg>',
      '<svg><style>@font-face{src:u\\72l(http://evil.test/f.woff)}</style></svg>',
      '<svg><style>a{background:image-set("http://evil.test/x" 1x)}</style></svg>',
      '<svg><rect fill="u\\72l(http://evil.test/x)" style="background:\\75\\72\\6c(http://evil.test)"/></svg>',
      '<svg><style>a{background:url(/* */http://evil.test/)}</style></svg>',
    ]) {
      expect(clean(css), css).not.toMatch(/evil\.test/);
    }
  });

  it('cleans in linear time and refuses what grows past 10 MB', () => {
    const started = Date.now();
    clean(`<svg><style>${'url('.repeat(250_000)}</style><rect style="${'/* '.repeat(250_000)}"/></svg>`);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(() => clean(`<svg><text>${'&'.repeat(2_100_000)}</text></svg>`)).toThrow(SvgError);
  });

  it('drops characters that XML does not allow', () => {
    expect(clean('<svg><text a="x\u0001&#1;">a\u0008b&#xFFFE;c</text></svg>')).toBe(`<svg ${NS}><text a="x">abc</text></svg>`);
  });
});
