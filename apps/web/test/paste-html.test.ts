// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizePastedHtml } from '../src/features/landing/editor/paste-html';

describe('pasted HTML in the rich-text field', () => {
  it('drops the CSS, classes and wrappers of the source site and keeps the text', () => {
    const copied =
      '<meta charset="utf-8"><style>.x{color:red}</style>' +
      '<div class="article" style="font-family:Georgia;font-size:22px;color:#333">' +
      '<section><p style="margin:40px;line-height:2"><span class="hl" style="background:yellow">Ciao</span> ' +
      '<strong style="font-weight:900">mondo</strong></p></section>' +
      '<table><tr><td>cella</td></tr></table></div>';
    expect(sanitizePastedHtml(copied)).toBe(
      '<div><p><span>Ciao</span> <strong>mondo</strong></p>cella</div>',
    );
  });

  it('removes contenteditable, scripts and event handlers', () => {
    const out = sanitizePastedHtml(
      '<p contenteditable="false" onclick="x()">a<script>alert(1)</script><img src=x onerror="y()"></p>',
    );
    expect(out).toBe('<p>a</p>');
  });

  it('keeps lists and safe links only', () => {
    expect(
      sanitizePastedHtml(
        '<ol class="l"><li>uno</li></ol><a href="https://a.it" target="_blank" class="btn">link</a>',
      ),
    ).toBe('<ol><li>uno</li></ol><a href="https://a.it">link</a>');
    expect(sanitizePastedHtml('<a href="javascript:alert(1)">x</a><a href=" /pagina ">y</a>')).toBe(
      '<a>x</a><a href="/pagina">y</a>',
    );
  });

  it('does not turn Google Docs text bold and drops Word markup', () => {
    expect(
      sanitizePastedHtml(
        '<b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:400">Testo</span></p></b><b>vero</b>',
      ),
    ).toBe('<p><span>Testo</span></p><b>vero</b>');
    expect(
      sanitizePastedHtml(
        '<!--[if gte mso 9]><xml>x</xml><![endif]--><p class="MsoNormal" style="mso-a:1">Ciao<o:p></o:p></p>',
      ),
    ).toBe('<p>Ciao</p>');
  });
});
