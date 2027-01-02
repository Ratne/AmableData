import { pageSeoSchema, pageSettingsSchema } from '@amable/api-types';
import { RESERVED_PREFIXES } from '../../pages/addresses';
import {
  CONTROL_EXAMPLES,
  SCOPED_CSS_EXAMPLE,
  VALUE_FORMATS,
  widgetSemantics,
  pageRecipes,
} from './page-builder.semantics';
import {
  ADVANCED_SECTIONS,
  builderPageCsp,
  GOOGLE_FONTS,
  WEB_SAFE_FONTS,
  PHOSPHOR_WEIGHTS,
  SHAPE_DIVIDERS,
  loadPhosphorCatalog,
  BREAKPOINT_MAXWIDTH,
  BREAKPOINTS,
  BUILDER_LIMITS,
  ELEMENT_STATES,
  HTML_DOCUMENT_MAX_BYTES,
  ICON_NAMES,
  WIDGETS,
  builderTokensSchema,
  type ControlDef,
  type ControlSection,
  type WidgetDef,
} from '@amable/builder';

/** Where the reference points the embeds: the workspace slug and the edge origin serving the scripts. */
export interface EmbedTarget {
  readonly slug: string;
  readonly edgeOrigin: string;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function compact(entries: Record<string, Json | undefined>): { [key: string]: Json } {
  const out: { [key: string]: Json } = {};
  for (const [key, value] of Object.entries(entries)) if (value !== undefined) out[key] = value;
  return out;
}

function asJson(value: unknown): Json | undefined {
  return value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as Json);
}

function describeControl(control: ControlDef): { [key: string]: Json } {
  return compact({
    key: control.key,
    type: control.type,
    label: control.label,
    stored_in: control.group === 'content' ? 'settings' : 'styles[].props',
    value:
      control.type === 'slider' && control.group === 'content'
        ? 'Number for a content slider, e.g. 60 for progress percent.'
        : VALUE_FORMATS[control.type],
    default: asJson(control.default),
    options: control.options?.map((o) => o.value),
    units: control.units,
    min: control.min,
    max: control.max,
    step: control.step,
    responsive: control.responsive === true ? true : undefined,
    states: control.states,
    only_when: asJson(control.condition),
    description: control.description,
    fields: control.fields?.map(describeControl),
    default_rows: asJson(control.defaultRows),
  });
}

function describeSection(section: ControlSection): { [key: string]: Json } {
  return compact({
    section: section.label,
    tab: section.tab,
    only_when: asJson(section.condition),
    controls: section.controls.filter((c) => c.type !== 'hidden').map(describeControl),
  });
}

function embedSnippets(target: EmbedTarget): { [key: string]: Json } {
  const edge = target.edgeOrigin;
  const tenant = target.slug;
  return {
    why: 'Use the CRM embeds instead of hand-written <form> tags: a form submission creates or updates the contact, applies the form tags and fires the automations and integrations tied to the form (same for bookings and checkouts). data-amable-page attributes the submission to this landing page in analytics and reports.',
    form: {
      find_ids: 'list_forms (id of the form).',
      snippet: `<div data-amable-form="<formId>" data-amable-tenant="${tenant}" data-amable-page="<pageId>"></div>\n<script async src="${edge}/forms.js"></script>`,
    },
    booking: {
      find_ids: 'search_operations "booking event types" → slug of the event type.',
      snippet: `<div data-amable-booking="<eventTypeSlug>" data-amable-tenant="${tenant}" data-amable-page="<pageId>"></div>\n<script async src="${edge}/booking.js"></script>`,
    },
    checkout: {
      find_ids: 'search_operations "checkouts" → id of the checkout.',
      snippet: `<div data-amable-checkout="<checkoutId>" data-amable-tenant="${tenant}" data-amable-page="<pageId>"></div>\n<script async src="${edge}/checkout.js"></script>`,
    },
    checkout_seats: {
      find_ids: 'definition.items[].id of the checkout is the option; empty = the first one.',
      snippet: `<span hidden data-amable-seats="<checkoutId>" data-amable-item="<itemId>" data-amable-tenant="${tenant}"></span>\n<script async src="${edge}/checkout-live.js"></script>`,
    },
    checkout_summary: {
      where: 'Thank-you page of a checkout with settings.thank_you_details on.',
      snippet: `<div hidden data-amable-purchase data-amable-tenant="${tenant}"></div>\n<script async src="${edge}/checkout-live.js"></script>`,
    },
    video: {
      find_ids: 'search_operations "videos" → embed_id of the video (never its id).',
      snippet: `<div data-amable-video="<embedId>" data-amable-tenant="${tenant}"></div>\n<script async src="${edge}/video.js"></script>`,
    },
    video_gallery: {
      find_ids: 'search_operations "video galleries" → embed_id of the gallery.',
      snippet: `<div data-amable-video-gallery="<embedId>" data-amable-tenant="${tenant}"></div>\n<script async src="${edge}/video.js"></script>`,
    },
    show_at: {
      where: 'Any element of a page that also has the video: it appears at that second, and at once on the next visits.',
      snippet: '<div data-amable-show-at="<embedId>:<seconds>" hidden>…</div>',
    },
    notes: [
      '<pageId> is the id returned by create_page. Load each script once per page, even with several embeds of the same kind.',
      'The embeds render inside the div and inherit the page fonts; style the surrounding layout freely.',
      'In canvas documents use the form, booking, checkout and video-embed widgets instead (settings formId, eventSlug, checkoutId, embedId): they emit the same markup.',
    ],
  };
}

const CATEGORIES: readonly WidgetDef['category'][] = [
  'layout',
  'basic',
  'media',
  'content',
  'form',
];
const PHOSPHOR_GROUPS = {
  icons_a_f: /^[a-f]/,
  icons_g_m: /^[g-m]/,
  icons_n_s: /^[n-s]/,
  icons_t_z: /^[t-z]/,
} as const;

export const PAGE_BUILDER_TOPICS = [
  'advanced',
  'layout',
  'page',
  'html',
  'embeds',
  'popups_menus',
  'fonts_icons',
  'shapes',
  'examples',
  ...Object.keys(PHOSPHOR_GROUPS),
];

export function builderOverview(): { [key: string]: Json } {
  const widgets = Object.values(WIDGETS);
  return {
    document_kinds: {
      canvas: {
        shape: '{ editorKind: "canvas", tokens: {…}, body: ElementNode[], customCss?: string, headHtml?: string, footerHtml?: string }',
        purpose: 'Compose a page in the visual editor. Use the html widget for a raw HTML block.',
      },
      html: {
        shape: '{ editorKind: "html", html: "<!doctype html><html>…</html>" }',
        purpose: 'Write a complete HTML page. See the html and embeds topics.',
      },
    },
    canvas: {
      element_node:
        '{ id: string (unique, at most 64 chars), type: widget type, settings: { content control key: value }, styles: StyleVariant[], children: ElementNode[], locked?: false }',
      style_variant:
        '{ breakpoint: "desktop" (default), state: "normal" | "hover", props: { style control key: value } }. Set layout direction in styles[].props._direction.',
      breakpoints: BREAKPOINTS.map((id) => ({
        id,
        max_width: id === 'desktop' ? null : BREAKPOINT_MAXWIDTH[id],
      })),
      breakpoint_inheritance:
        'Styles cascade from desktop down. Responsive content controls use settings["<key>__<breakpoint>"].',
      states: [...ELEMENT_STATES],
      tokens: {
        defaults: asJson(builderTokensSchema.parse({})) ?? null,
        css_variables:
          '--b-color-<name>, --b-font-heading, --b-font-body, --b-radius, --b-radius-lg, --b-container. Example: var(--b-color-primary).',
      },
      limits: {
        max_nodes: BUILDER_LIMITS.maxNodes,
        max_depth: BUILDER_LIMITS.maxDepth,
        custom_css_chars: 100_000,
        raw_html_bytes: HTML_DOCUMENT_MAX_BYTES,
      },
      widgets: Object.fromEntries(
        CATEGORIES.map((category) => [
          category,
          widgets
            .filter((w) => w.category === category)
            .map((w) =>
              compact({
                type: w.type,
                title: w.title,
                purpose: widgetSemantics(w.type)?.purpose,
                container: w.isContainer === true ? true : undefined,
              }),
            ),
        ]),
      ),
      defaults:
        'Widget defaults describe insertion in the editor. REST applies the document schema defaults for omitted fields and the renderer supplies its own fallback values.',
    },
    topics: PAGE_BUILDER_TOPICS,
    workflow: [
      'Call describe_page_builder with widget or topic to find controls and recipes.',
      'Call validate_page with the document, then create_page or save_page_draft and check warnings.',
      'On 409 stale_draft, re-read the draft, re-apply your changes, then save at the new draft_revision. On 423, stop and tell the user who is editing.',
      'Use preview_page to check the saved draft, then ask for approval and publish_page at the checked base_revision.',
    ],
  };
}

/** A widget's own sections. Shared controls are available in the advanced topic. */
export function widgetReference(type: string): { [key: string]: Json } | null {
  if (!Object.hasOwn(WIDGETS, type)) return null;
  const def = WIDGETS[type]!;
  const semantics = widgetSemantics(type);
  return compact({
    type: def.type,
    title: def.title,
    category: def.category,
    container: def.isContainer === true,
    purpose: semantics?.purpose,
    example: asJson(semantics?.example),
    gotchas: semantics?.gotchas,
    defaults: asJson(def.defaults),
    defaults_note:
      'These are editor insertion defaults. The REST API applies only schema defaults to an omitted setting.',
    sections: def.sections.map(describeSection),
  });
}

export function widgetTypes(): string[] {
  return Object.keys(WIDGETS);
}

function htmlCsp(hasRawHtml: boolean): string {
  return builderPageCsp(
    {
      html: '',
      inlineScripts: [],
      embeds: [],
      hasRawHtml,
      hasPageCode: false,
      hasTracker: false,
    },
    ['<hash of a renderer script>'],
  );
}

export async function builderTopic(
  topic: string,
  target: EmbedTarget,
): Promise<{ [key: string]: Json } | null> {
  switch (topic) {
    case 'advanced':
      return {
        sections: ADVANCED_SECTIONS.map(describeSection),
        control_examples: asJson(CONTROL_EXAMPLES) ?? null,
        scoped_css_example: SCOPED_CSS_EXAMPLE,
      };
    case 'layout':
      return {
        settings: 'A container holds children. Set _containerType to flex or grid in settings.',
        flex: 'Use styles[].props._direction, _justify, _align, _wrap and _gap. Nest child containers to make columns.',
        grid: 'Set styles[].props._gridColumns to a slider value such as { "size": 3, "unit": "" } and use _gap for spacing.',
        responsive:
          'Styles use breakpoint and state in the variant. Row containers stack by default on mobile unless overridden. Responsive content uses settings["<key>__<breakpoint>"].',
        visibility:
          'Set settings._hideDesktop, _hideTablet or _hideMobile to "yes" for the applicable viewport.',
      };
    case 'page':
      return {
        seo: Object.keys(pageSeoSchema.shape),
        settings: Object.keys(pageSettingsSchema.shape),
        host: 'Use a verified app domain from GET /pageHosts. Use null for the default workspace URL. In a folder with a domain the folder gives it: omit host.',
        path: 'Slash-prefixed and normalized to lowercase. Cannot claim an edge route. In a subfolder with a path, that path is put in front unless you already wrote it.',
        folders:
          'A folder can own a domain (host in GET /pageFolders) and its subfolders a path segment (slug). Change them with PATCH /pageFolders/{id}/address: dry_run first, then send its confirm value as confirm_address_change. Moving published pages between such folders answers 409 address_change with the same preview. Show the new addresses to the user before confirming. Old links redirect.',
        system_fonts: 'For a canvas with system fonts, use empty strings for both document.tokens.fontHeading and document.tokens.fontBody.',
        reserved_prefixes: RESERVED_PREFIXES,
        timing:
          'Changing path or host changes a published page URL immediately. Draft content, title, SEO and settings take effect on the next publish.',
      };
    case 'html':
      return {
        format:
          'Supply a complete doctype, html, head and body. Write your own title, SEO metadata, favicon and html lang. Those fields are not injected.',
        max_utf8_bytes: HTML_DOCUMENT_MAX_BYTES,
        raw_html_csp: htmlCsp(true),
        canvas_only_csp: htmlCsp(false),
        rules:
          'A raw HTML document or html widget enables the raw HTML policy. External stylesheets are limited to the font stylesheet host. Embedded widgets may add their required script and frame sources.',
      };
    case 'embeds':
      return {
        ...embedSnippets(target),
        canvas: {
          form: 'formId',
          booking: 'eventSlug',
          checkout: 'checkoutId',
          'checkout-offer': 'Place on the post-payment offer page.',
          'checkout-seats': 'checkoutId and itemId (option of the checkout).',
          'checkout-summary': 'Place on the thank-you page.',
          'video-embed': 'embedId',
          'video-gallery': 'embedId',
          show_at: 'settings._showAt on a container ("14:40" or seconds); _showAtVideo when the page has several videos.',
        },
      };
    case 'popups_menus':
      return {
        popup:
          'Use a popup root node; see that widget for triggers and frequency. A button, image or container with action "open_popup" uses popupId to target it.',
        nav_menu: 'Set items[].label and items[].link. Use #anchor for a same-page section.',
        page_menu:
          'Builds navigation from containers with a section menu label. Give the section a stable _cssId if its label may change.',
        anchors: 'Use an anchor node with settings.anchorId or any node with settings._cssId.',
      };
    case 'fonts_icons':
      return {
        google_fonts: GOOGLE_FONTS,
        web_safe_fonts: WEB_SAFE_FONTS,
        loaded_weights: [400, 500, 600, 700],
        icon_names: ICON_NAMES,
        phosphor: {
          format: 'ph:<glyph> (regular) or ph-<weight>:<glyph>.',
          weights: [...PHOSPHOR_WEIGHTS],
          topics: Object.keys(PHOSPHOR_GROUPS),
        },
      };
    case 'shapes':
      return {
        ids: SHAPE_DIVIDERS.map(({ id }) => id),
        keys: ['Type', 'Color', 'Height', 'Flip', 'Invert', 'Front', 'Svg'],
        rule: 'Prepend _shapeTop or _shapeBottom to each key. Store in settings. Type names a built-in divider or "custom", and Svg supplies custom drawing markup.',
      };
    case 'examples':
      return {
        note: 'Validate the document, replace workspace fixture IDs and use your own media library URLs.',
        recipes: Object.fromEntries(
          Object.entries(pageRecipes(target)).map(([name, { document }]) => [
            name,
            asJson(document) ?? null,
          ]),
        ),
      };
    default: {
      if (!Object.hasOwn(PHOSPHOR_GROUPS, topic)) return null;
      const group = PHOSPHOR_GROUPS[topic as keyof typeof PHOSPHOR_GROUPS];
      const catalog = await loadPhosphorCatalog();
      return { glyphs: catalog.map(([name]) => name).filter((name) => group.test(name)) };
    }
  }
}
