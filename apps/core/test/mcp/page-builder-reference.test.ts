import {
  ADVANCED_SECTIONS,
  WIDGETS,
  buildNodeCss,
  builderPageCsp,
  lintBuilderDocument,
  renderBuilderPage,
  validatePageDocument,
  type ControlDef,
  type ControlType,
  type ElementNode,
} from '@amable/builder';
import '@amable/builder/phosphor-all';
import { describe, expect, it } from 'vitest';
import { builderTopic, widgetReference } from '../../src/mcp/reference/page-builder';
import {
  CONTROL_EXAMPLES,
  SCOPED_CSS_EXAMPLE,
  SHAPE_EXAMPLE,
  VALUE_FORMATS,
  WIDGET_SEMANTICS,
  pageRecipes,
} from '../../src/mcp/reference/page-builder.semantics';

const target = { slug: 'example', edgeOrigin: 'https://edge.example.test' };
const mediaBaseUrl = target.edgeOrigin + '/m/' + target.slug + '/';
const renderOptions = { mediaBaseUrl, tenantSlug: target.slug, scriptOrigin: target.edgeOrigin };

function assertExample(input: unknown, marker: string) {
  const parsed = validatePageDocument(input);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  expect(lintBuilderDocument(parsed.document, mediaBaseUrl).warnings).toEqual([]);
  expect(renderBuilderPage(parsed.document, renderOptions).html).toContain(marker);
}

describe('page builder reference', () => {
  it('covers exactly the current widget catalog', () => {
    expect(Object.keys(WIDGET_SEMANTICS).sort()).toEqual(Object.keys(WIDGETS).sort());
  });

  it.each(Object.entries(WIDGET_SEMANTICS))(
    'renders the valid %s example with no lint warnings',
    (type, entry) => {
      const example = widgetReference(type)?.example;
      expect(example).toEqual(entry.example);
      expect(widgetReference(type)?.purpose).toBe(entry.purpose);
      assertExample({ editorKind: 'canvas', body: [example] }, entry.marker);
    },
  );

  it.each(Object.entries(pageRecipes(target)))(
    'renders the %s recipe with no lint warnings',
    async (name, entry) => {
      const result = await builderTopic('examples', target);
      const recipes = result?.recipes as Record<string, unknown> | undefined;
      const example = recipes?.[name];
      expect(example).toEqual(entry.document);
      assertExample(example, entry.marker);
    },
  );

  it('provides formats and examples for all catalog controls, including repeater fields', () => {
    const inspect = (control: ControlDef) => {
      expect(VALUE_FORMATS[control.type]).toBeTruthy();
      expect(CONTROL_EXAMPLES[control.type]).toBeDefined();
      control.fields?.forEach(inspect);
    };
    const sections = [
      ...Object.values(WIDGETS).flatMap(({ sections }) => sections),
      ...ADVANCED_SECTIONS,
    ];
    sections.flatMap(({ controls }) => controls).forEach(inspect);
    expect(Object.keys(CONTROL_EXAMPLES).sort()).toEqual(Object.keys(VALUE_FORMATS).sort());
  });

  it('uses the documented style value formats to generate real CSS', () => {
    const cases = {
      choose: ['align', 'text-align: center'],
      select: ['_flexAlignSelf', 'align-self: center'],
      color: ['color', 'color: #123456'],
      dimensions: ['_padding', 'padding: 1px 2px 3px 4px'],
      slider: ['_width', 'width: 12px'],
      typography: ['typography', 'font-family:Inter'],
      boxShadow: ['textShadow', 'text-shadow:1px 2px 3px #123456'],
      gradient: ['_bgGradient', 'linear-gradient(180deg,#123456 0%,#ffffff 100%)'],
      media: ['_bgImage', 'background-image:url("/m/example/feature.png")'],
    } as const;
    const intrinsic = new Set<ControlType>([
      'dimensions',
      'slider',
      'typography',
      'boxShadow',
      'gradient',
      'media',
    ]);
    const emitted = new Set(
      [...Object.values(WIDGETS).flatMap(({ sections }) => sections), ...ADVANCED_SECTIONS]
        .flatMap(({ controls }) => controls)
        .filter(
          (control) =>
            control.group === 'style' && (control.cssTemplate || intrinsic.has(control.type)),
        )
        .map(({ type }) => type),
    );
    expect([...emitted].sort()).toEqual(Object.keys(cases).sort());
    const contentOrInternal = [
      'text',
      'textarea',
      'richtext',
      'number',
      'url',
      'icon',
      'repeater',
      'popup-select',
      'hidden',
    ];
    // The visibility switch is content-backed but emits scoped CSS outside the style variants.
    expect([...emitted, 'switcher', 'shape', 'code', ...contentOrInternal].sort()).toEqual(
      Object.keys(CONTROL_EXAMPLES).sort(),
    );
    const heading: ElementNode = {
      id: 'example',
      type: 'heading',
      settings: { title: 'Example', _hideMobile: CONTROL_EXAMPLES.switcher },
      styles: [
        {
          breakpoint: 'desktop',
          state: 'normal',
          props: Object.fromEntries(
            Object.entries(cases).map(([type, [key]]) => [
              key,
              CONTROL_EXAMPLES[type as keyof typeof cases],
            ]),
          ),
        },
      ],
      children: [],
      locked: false,
    };
    const css = buildNodeCss(heading);
    for (const [type, [, declaration]] of Object.entries(cases))
      expect(css, type).toContain(declaration);
    expect(css).toContain('font-weight:600');
    expect(css).toContain('display:none');
  });

  it('renders the documented shape dimensions and scopes the custom CSS example', () => {
    const example = {
      id: 'shape-example',
      type: 'container',
      settings: { ...SHAPE_EXAMPLE, _customCss: SCOPED_CSS_EXAMPLE },
    };
    const parsed = validatePageDocument({ body: [example] });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    const { html } = renderBuilderPage(parsed.document, renderOptions);
    expect(html).toMatch(/class="b-shape b-shape--top" style="[^"]*height:48px/);
    expect(html).toContain('.b-shape-example { outline: 1px solid #123456; }');
  });

  it('quotes the CSP generated for both document kinds', async () => {
    const topic = await builderTopic('html', target);
    for (const [html, field] of [
      [true, 'raw_html_csp'],
      [false, 'canvas_only_csp'],
    ] as const) {
      const { document } = pageRecipes(target)[html ? 'html_embed' : 'hero'];
      const parsed = validatePageDocument(document);
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
      const output = renderBuilderPage(parsed.document, renderOptions);
      expect(output.hasRawHtml).toBe(html);
      expect(topic?.[field]).toBe(builderPageCsp(output, ['<hash of a renderer script>']));
    }
  });
});
