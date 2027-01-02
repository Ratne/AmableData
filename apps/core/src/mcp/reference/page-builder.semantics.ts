import type { ControlType, ElementNodeInput, PageDocument } from '@amable/builder';
import type { EmbedTarget } from './page-builder';

const image = { url: '/m/example/feature.png' };
const link = { url: '/contact' };

function entry(
  type: string,
  purpose: string,
  marker: string,
  settings: Record<string, unknown> = {},
  gotchas: string[] = [],
) {
  return {
    purpose,
    marker,
    example: { id: 'example-' + type, type, settings } as ElementNodeInput,
    gotchas,
  };
}

export const WIDGET_SEMANTICS = {
  container: {
    ...entry(
      'container',
      'Groups widgets into a flex or grid section.',
      'flex-direction:row',
      { _containerType: 'flex' },
      [
        'Use _direction in styles[].props.',
        'Set link, or action open_popup with popupId, to make the whole container clickable; add linkLabel for screen readers. Inner buttons and links keep working.',
        'Set _showAt ("14:40" or seconds) to keep it hidden until the visitor reaches that point of a video-embed of the page: the one in _showAtVideo (embedId), or the first. Keep the video outside the container.',
      ],
    ),
    example: {
      id: 'example-container',
      type: 'container',
      settings: { _containerType: 'flex' },
      styles: [{ props: { _direction: 'row' } }],
      children: [{ id: 'example-child', type: 'heading', settings: { title: 'One column' } }],
    },
  },
  popup: entry(
    'popup',
    'Displays an overlay triggered by the page or a widget.',
    'data-b-popup-id="example-popup"',
    { name: 'Contact details' },
    ['Use its node ID as popupId in the trigger widget.'],
  ),
  'nav-menu': entry(
    'nav-menu',
    'Shows a manually ordered navigation bar.',
    'b-nav__item',
    { items: [{ label: 'Contact', link }] },
    ['For # links, add a matching anchor or CSS ID.'],
  ),
  'page-menu': entry(
    'page-menu',
    'Builds navigation from sections marked for the page menu.',
    'href="/contact">Contact the team</a>',
    { ctaText: 'Contact the team', ctaLink: link },
    ['Set _menuShow and _menuLabel on the target containers.'],
  ),
  anchor: entry(
    'anchor',
    'Creates a target for an in-page link.',
    'id="features"',
    { anchorId: 'features' },
    ['Use the ID without # in anchorId.'],
  ),
  heading: entry(
    'heading',
    'Adds a heading with optional inline markup or a link.',
    '<h1 class="b-heading">Welcome</h1>',
    { title: 'Welcome', htmlTag: 'h1' },
    ['Keep heading levels in document order.'],
  ),
  text: entry(
    'text',
    'Adds a rich-text block.',
    '<p>A short description.</p>',
    { editor: '<p>A short description.</p>' },
    ['Rich text is sanitized when saved.'],
  ),
  button: entry(
    'button',
    'Links to a destination or opens a popup.',
    'b-btn__label">Contact</span>',
    { text: 'Contact', link },
    ['Set action to open_popup and supply popupId to open an overlay.'],
  ),
  image: entry(
    'image',
    'Shows a responsive image with alt text and an optional caption.',
    'alt="Product details"',
    { image, alt: 'Product details' },
    ['Use the URL returned by upload_media for a workspace image.'],
  ),
  icon: entry(
    'icon',
    'Shows one decorative icon or uploaded image.',
    '<span class="b-icon b-icon--',
    { icon: 'check' },
    ['See fonts_icons for glyph names.'],
  ),
  'icon-box': entry(
    'icon-box',
    'Pairs an icon with a heading and rich-text description.',
    'b-iconbox__title">Support',
    { icon: 'check', title: 'Support' },
  ),
  'image-box': entry(
    'image-box',
    'Pairs a picture with a heading and description.',
    'b-imagebox__title">Details',
    { image, title: 'Details' },
  ),
  video: entry(
    'video',
    'Plays workspace video or embeds a video provider.',
    '<video src=',
    { videoType: 'hosted', videoFile: { url: '/m/example/intro.mp4' } },
    [
      'Provider embeds can load external resources in the browser.',
      'For a video of the CRM (player, calls to action, statistics) use video-embed.',
    ],
  ),
  'video-embed': entry(
    'video-embed',
    'Plays a video of the Videos section with its player, calls to action and statistics.',
    'data-amable-video="video_fixture"',
    { embedId: 'video_fixture' },
    ['embedId is the embed_id of the video, not its id. Player settings live on the video.'],
  ),
  'video-gallery': entry(
    'video-gallery',
    'Shows a gallery of the Videos section.',
    'data-amable-video-gallery="gallery_fixture"',
    { embedId: 'gallery_fixture' },
    ['embedId is the embed_id of the gallery, not its id.'],
  ),
  divider: entry('divider', 'Adds a horizontal rule.', 'border-top-style:dashed', {
    dividerStyle: 'dashed',
  }),
  spacer: entry('spacer', 'Adds vertical spacing.', '<div class="b-spacer"></div>', {}, [
    'Set its height in styles.',
  ]),
  'icon-list': entry(
    'icon-list',
    'Lists short benefits with decorative icons.',
    'b-iconlist__text">Free setup',
    { items: [{ icon: 'check', text: 'Free setup' }] },
  ),
  counter: entry('counter', 'Animates a number to a target value.', 'data-to="120"', { end: 120 }),
  progress: entry('progress', 'Shows a percentage with a progress bar.', 'style="width:60%"', {
    percent: 60,
  }),
  'star-rating': entry('star-rating', 'Displays a rating as stars.', '<div class="b-rating">', {
    rating: 4,
  }),
  testimonial: entry(
    'testimonial',
    'Shows a quote with attribution.',
    'b-testimonial__name">Alex',
    { name: 'Alex', content: '<p>Easy to use.</p>' },
  ),
  tabs: entry('tabs', 'Organizes content into switchable panels.', 'data-panel="0"', {
    items: [{ title: 'Details', content: '<p>More details.</p>' }],
  }),
  accordion: entry(
    'accordion',
    'Displays collapsible sections.',
    '<details class="b-accordion__item"',
    { items: [{ title: 'Shipping', content: '<p>Details at checkout.</p>' }] },
  ),
  'social-icons': entry('social-icons', 'Links to social profiles.', 'b-social__link--linkedin', {
    items: [{ network: 'linkedin', link: { url: '/company' } }],
  }),
  alert: entry('alert', 'Highlights an informational or status message.', 'b-alert--success', {
    alertType: 'success',
    title: 'Registration complete',
  }),
  html: entry(
    'html',
    'Renders an author-written HTML block.',
    '<aside>Custom content</aside>',
    { html: '<aside>Custom content</aside>' },
    ['Raw HTML changes the page CSP. See the html topic.'],
  ),
  'image-gallery': entry(
    'image-gallery',
    'Displays images in a responsive grid.',
    'alt="Product angle"',
    { items: [{ image, alt: 'Product angle' }] },
  ),
  'image-carousel': entry(
    'image-carousel',
    'Makes an image list horizontally scrollable.',
    '<div class="b-carousel__slide">',
    { items: [{ image, alt: 'Product angle' }] },
  ),
  'google-maps': entry(
    'google-maps',
    'Embeds a map for an address.',
    '<iframe class="b-map"',
    { address: 'Rome, Italy' },
    ['The map loads from an external provider.'],
  ),
  templateRef: entry(
    'templateRef',
    'Shows a synced template: a block (header, footer, CTA) shared by many pages.',
    '<body>',
    { templateId: 'template_fixture' },
    [
      'templateId is the page ID of a template (POST /pageTemplates, then publish it). Pages show its published version; edit the template, never the block.',
      'A template cannot contain another template or popups.',
    ],
  ),
  form: entry(
    'form',
    'Embeds a workspace form.',
    'data-amable-form="form_fixture"',
    { formId: 'form_fixture' },
    ['Replace the fixture with an active form ID from list_forms.'],
  ),
  booking: entry(
    'booking',
    'Embeds a booking calendar for an event type.',
    'data-amable-booking="intro"',
    { eventSlug: 'intro' },
    ['Use the public slug of the event type.'],
  ),
  checkout: entry(
    'checkout',
    'Embeds a workspace checkout.',
    'data-amable-checkout="checkout_fixture"',
    { checkoutId: 'checkout_fixture' },
    ['Replace the fixture with an active checkout ID.'],
  ),
  'checkout-offer': entry(
    'checkout-offer',
    'Shows a post-purchase offer to eligible buyers.',
    'data-amable-offer',
    {},
    ['Place it on the offer page reached from the checkout.'],
  ),
  'checkout-seats': entry(
    'checkout-seats',
    'Shows the seats left of a checkout option, or that it is sold out.',
    'data-amable-seats="checkout_fixture"',
    { checkoutId: 'checkout_fixture', itemId: 'item_fixture' },
    [
      'itemId is definition.items[].id of the checkout; empty shows its first option. Seats come from the capacity of the product.',
    ],
  ),
  'checkout-summary': entry(
    'checkout-summary',
    'Shows what the buyer just purchased on the thank-you page.',
    'data-amable-purchase',
    {},
    [
      'Needs settings.thank_you_details on the checkout. Visitors who did not come from a purchase see nothing.',
    ],
  ),
} satisfies Readonly<Record<string, ReturnType<typeof entry>>>;

export function widgetSemantics(type: string) {
  return Object.hasOwn(WIDGET_SEMANTICS, type)
    ? WIDGET_SEMANTICS[type as keyof typeof WIDGET_SEMANTICS]
    : undefined;
}

/** JSON shape of the value each control type stores. */
export const VALUE_FORMATS: Readonly<Record<ControlType, string>> = {
  text: 'String. Headings and buttons allow inline span, strong, b, em, i, u, s, del, ins, small, mark, sub, sup, code, kbd, samp, var, q, cite, abbr, dfn, time, br and wbr tags, with class, style and title attributes.',
  textarea: 'string',
  richtext: 'HTML string (sanitized on save: no scripts)',
  number: 'number',
  select: 'one of options[].value',
  choose: 'one of options[].value',
  switcher: '"yes" | "" (off)',
  color: 'CSS color string, e.g. "#2563eb" or "var(--b-color-primary)"',
  slider: '{ size: number, unit: string } (unit from units, first = default)',
  dimensions: '{ top, right, bottom, left: number | "", unit: "px" | "%" | "em" | "rem" }',
  media: '{ url: string } (absolute https URL, or the url of a file from upload_media)',
  url: '{ url: string, target?: "_blank", nofollow?: "yes" }',
  icon: "icon name string (see icons), or any Phosphor glyph as 'ph:<name>' / 'ph-<thin|light|bold|fill|duotone>:<name>' (e.g. 'ph-bold:rocket-launch')",
  repeater: 'array of row objects, each with the keys of fields',
  code: 'string (raw, not sanitized)',
  typography:
    '{ fontFamily?: string, fontSize?: {size,unit}, fontWeight?: "400" | "500" | "600" | "700", lineHeight?: {size,unit}, letterSpacing?: {size,unit}, textTransform?, fontStyle?, textDecoration? }',
  boxShadow: '{ x, y, blur, spread: number (px), color: string, inset?: boolean }',
  gradient:
    '{ type: "linear" | "radial", from: color, to: color, fromStop?: 0-100, toStop?: 0-100, angle?: deg }',
  'popup-select': 'id of a root-level popup node',
  shape:
    'Settings use the seven keys formed by appending Type, Color, Height, Flip, Invert, Front and Svg to the control key.',
  hidden: 'internal, leave as is',
};

export const SHAPE_EXAMPLE = { _shapeTopType: 'triangle', _shapeTopHeight: 48 };
export const SCOPED_CSS_EXAMPLE = 'selector { outline: 1px solid #123456; }';

export const CONTROL_EXAMPLES: Readonly<Record<ControlType, unknown>> = {
  text: 'Title',
  textarea: 'One or more lines',
  richtext: '<p>Text</p>',
  number: 2,
  select: 'center',
  choose: 'center',
  switcher: 'yes',
  color: '#123456',
  slider: { size: 12, unit: 'px' },
  dimensions: { top: 1, right: 2, bottom: 3, left: 4, unit: 'px' },
  media: image,
  url: link,
  icon: 'check',
  repeater: [{ title: 'A row' }],
  code: '<aside>Text</aside>',
  typography: { fontFamily: 'Inter', fontWeight: '600' },
  boxShadow: { x: 1, y: 2, blur: 3, spread: 0, color: '#123456' },
  gradient: { type: 'linear', from: '#123456', to: '#ffffff' },
  'popup-select': 'example-popup',
  shape: SHAPE_EXAMPLE,
  hidden: 'Internal',
};

function canvas(...body: ElementNodeInput[]) {
  return { editorKind: 'canvas' as const, body };
}

export function pageRecipes(target: EmbedTarget) {
  const title = WIDGET_SEMANTICS.heading.example;
  const section = (
    id: string,
    children: ElementNodeInput[],
    htmlTag = 'section',
  ): ElementNodeInput => ({
    id,
    type: 'container',
    settings: { htmlTag },
    children,
  });
  const doc = (
    document: ReturnType<typeof canvas> | Extract<PageDocument, { editorKind: 'html' }>,
    marker: string,
  ) => ({
    document,
    marker,
  });
  return {
    hero: doc(
      canvas(section('hero', [title, WIDGET_SEMANTICS.button.example])),
      '<h1 class="b-heading">Welcome</h1>',
    ),
    three_columns: doc(
      canvas({
        ...WIDGET_SEMANTICS.container.example,
        children: [1, 2, 3].map((n) =>
          section(
            'column-' + n,
            [
              {
                ...title,
                id: 'title-' + n,
                settings: { title: 'Column ' + n },
              },
            ],
            'div',
          ),
        ),
      }),
      'flex-direction:row',
    ),
    form_section: doc(
      canvas(section('signup', [title, WIDGET_SEMANTICS.form.example])),
      'data-amable-form="form_fixture"',
    ),
    navigation: doc(
      canvas(
        section(
          'header',
          [
            {
              id: 'main-menu',
              type: 'nav-menu',
              settings: { items: [{ label: 'Features', link: { url: '#features' } }] },
            },
          ],
          'header',
        ),
        section('content', [WIDGET_SEMANTICS.anchor.example, title]),
      ),
      'href="#features"',
    ),
    popup_trigger: doc(
      canvas(
        {
          id: 'trigger',
          type: 'button',
          settings: { text: 'Details', action: 'open_popup', popupId: 'example-popup' },
        },
        { ...WIDGET_SEMANTICS.popup.example, children: [title] },
      ),
      'data-b-open-popup="example-popup"',
    ),
    footer: doc(canvas(section('footer', [WIDGET_SEMANTICS.text.example], 'footer')), '<footer '),
    html_embed: doc(
      {
        editorKind: 'html',
        html:
          '<!doctype html><html lang="en"><head><title>Join us</title></head><body><main><h1>Join us</h1><div data-amable-form="form_fixture" data-amable-tenant="' +
          target.slug +
          '"></div></main><script async src="' +
          target.edgeOrigin +
          '/forms.js"></script></body></html>',
      },
      'data-amable-form="form_fixture"',
    ),
  };
}
