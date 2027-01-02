import { type ControlDef, responsiveSettingKeys } from './controls';
import {
  isHtmlDocument,
  listAnchors,
  listPageVideos,
  listPopups,
  showAtSeconds,
  showAtVideo,
  utf8Bytes,
  type ElementNode,
  type PageDocument,
} from './document';
import { sectionsForType } from './factory';
import { mediaResolver, mediaUrl } from './css';
import { icon } from './icons';
import { shapeDividerById } from './shapes';
import { templateRefIds } from './templates';
import { tokenFontFamilies } from './tokens';

export interface BuilderWarning {
  path: string;
  message: string;
  hint: string;
}

const EMBEDS = new Set([
  'form',
  'booking',
  'checkout',
  'checkout-offer',
  'checkout-seats',
  'checkout-summary',
  'video-embed',
  'video-gallery',
]);
/** Attributes of hand-written embeds whose name is not the type of the widget. */
const EMBED_ATTRIBUTES: Readonly<Record<string, string>> = {
  offer: 'checkout-offer',
  seats: 'checkout-seats',
  purchase: 'checkout-summary',
  video: 'video-embed',
};
const DEVICES = [
  ['desktop', '_hideDesktop'],
  ['tablet', '_hideTablet'],
  ['mobile', '_hideMobile'],
] as const;
/** Every node of the tree a device shows, by its "Hide on" switch. */
const shownNodes = (nodes: readonly ElementNode[], hideKey: string): ElementNode[] =>
  nodes.flatMap((n) =>
    n.settings[hideKey] === 'yes' ? [] : [n, ...shownNodes(n.children, hideKey)],
  );
const SHAPE_FIELDS = ['Type', 'Color', 'Height', 'Flip', 'Invert', 'Front', 'Svg'];
const DIMENSIONS = ['top', 'right', 'bottom', 'left'];

// The builder compiles without DOM types and runs where the standard URL API is available.
declare const URL: new (
  input: string,
  base?: string,
) => { origin: string; pathname: string; protocol: string };

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function numericValue(value: unknown): boolean {
  return (
    (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
    Number.isFinite(Number(value))
  );
}

function controlKeys(controls: readonly ControlDef[], group: ControlDef['group']) {
  const keys = new Map<string, ControlDef>();
  for (const def of controls) {
    if (def.group !== group) continue;
    if (def.type === 'shape') {
      for (const field of SHAPE_FIELDS) keys.set(def.key + field, def);
    } else if (group === 'content' && def.responsive) {
      for (const { key } of responsiveSettingKeys(def.key)) keys.set(key, def);
    } else {
      keys.set(def.key, def);
    }
  }
  return keys;
}

/** Advisory authoring checks on a structurally valid document. */
export function lintBuilderDocument(doc: PageDocument, workspaceMediaBase?: string) {
  const warnings: BuilderWarning[] = [];
  const fonts = new Set<string>();
  const embeds = new Set<string>();
  const rawPage = isHtmlDocument(doc);
  const workspace = workspaceMediaBase === undefined ? undefined : new URL(workspaceMediaBase);
  const resolveMedia = mediaResolver(workspaceMediaBase);
  let hasRawHtml = rawPage;
  let nodes = 0;
  let depth = 0;
  const warn = (path: string, message: string, hint: string) => {
    if (warnings.length < 50) warnings.push({ path, message, hint });
  };
  const external = (raw: string) => {
    if (workspace === undefined) return /^(?:https?:)?\/\//i.test(raw.trim());
    try {
      const url = new URL(raw, workspace.origin);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
      return (
        url.origin !== workspace.origin ||
        (url.pathname.startsWith('/m/') && !url.pathname.startsWith(workspace.pathname))
      );
    } catch {
      return false;
    }
  };
  const warnExternal = (path: string) =>
    warn(
      path,
      'The browser can load an external resource when opening this draft.',
      'Use a workspace asset or ask the user to approve this resource.',
    );

  // Advisory only. Enforcing preview isolation belongs to the preview renderer.
  const lintMarkup = (markup: string, path: string) => {
    for (const match of markup.matchAll(
      /\bdata-amable-(?:(form|booking|checkout|seats|video|video-gallery)\s*=|(offer|purchase)(?=[\s=>]))/gi,
    )) {
      const name = (match[1] ?? match[2]!).toLowerCase();
      embeds.add(EMBED_ATTRIBUTES[name] ?? name);
    }
    const resources =
      /(?:\b(src|poster|srcset|imagesrcset)|<link\b[^<>]*?\bhref)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))|\burl\(\s*["']?([^\s'")]+)|@import\s+["']([^"']+)/gi;
    for (const match of markup.matchAll(resources)) {
      const value = match[2] ?? match[3] ?? match[4] ?? match[5] ?? match[6] ?? '';
      const urls = match[1]?.toLowerCase().endsWith('srcset')
        ? value.split(',').map((part) => part.trim().split(/\s+/, 1)[0] ?? '')
        : [value];
      if (urls.some(external)) {
        warnExternal(path);
        break;
      }
    }
  };
  if (rawPage) {
    lintMarkup(doc.html, 'html');
  } else {
    const anchors = new Set(listAnchors(doc.body).map(({ id }) => id));
    const popups = new Set(listPopups(doc.body).map(({ id }) => id));
    const videos = listPageVideos(doc.body);
    // The video can be in a template, whose content is not here.
    const hasTemplates = templateRefIds(doc.body).length > 0;
    for (const family of tokenFontFamilies(doc.tokens)) fonts.add(family);
    for (const key of ['customCss', 'headHtml', 'footerHtml'] as const) {
      if (doc[key] !== undefined) lintMarkup(doc[key], key);
    }
    if (doc.headHtml?.trim() || doc.footerHtml?.trim()) hasRawHtml = true;

    const lintControl = (def: ControlDef, key: string, value: unknown, path: string) => {
      if (value === undefined || value === null || value === '') return;
      if (def.options !== undefined && !def.options.some((option) => option.value === value)) {
        warn(
          path,
          'Value is outside the available options.',
          'Choose an option from describe_page_builder.',
        );
      }
      const fields = object(value);
      switch (def.type) {
        case 'slider':
          // The progress bar's content slider is stored as a scalar by the renderer.
          if (def.group === 'content' && numericValue(value)) break;
          if (
            !fields ||
            (fields.size !== '' && !numericValue(fields.size)) ||
            (fields.unit !== undefined && typeof fields.unit !== 'string')
          ) {
            warn(
              path,
              'Malformed slider.',
              'Use { size, unit }, for example { "size": 20, "unit": "px" }.',
            );
          }
          break;
        case 'dimensions':
          if (
            !fields ||
            !DIMENSIONS.some((side) => Object.hasOwn(fields, side)) ||
            DIMENSIONS.some(
              (side) => fields[side] != null && fields[side] !== '' && !numericValue(fields[side]),
            ) ||
            (fields.unit !== undefined && typeof fields.unit !== 'string')
          ) {
            warn(path, 'Malformed dimensions.', 'Use { top, right, bottom, left, unit }.');
          }
          break;
        case 'gradient':
          if (
            !fields ||
            typeof fields.from !== 'string' ||
            fields.from === '' ||
            typeof fields.to !== 'string' ||
            fields.to === '' ||
            (fields.type !== undefined && fields.type !== 'linear' && fields.type !== 'radial') ||
            ['fromStop', 'toStop', 'angle'].some(
              (field) => fields[field] !== undefined && !Number.isFinite(fields[field]),
            )
          ) {
            warn(
              path,
              'Malformed gradient.',
              'Provide from and to colors and use linear or radial for type.',
            );
          }
          break;
        case 'typography': {
          if (
            typeof fields?.fontFamily === 'string' &&
            fields.fontFamily &&
            !fields.fontFamily.startsWith('var(')
          )
            fonts.add(fields.fontFamily);
          const weight = fields?.fontWeight;
          if (
            weight !== undefined &&
            weight !== '' &&
            ((typeof weight !== 'string' && typeof weight !== 'number') ||
              !['normal', 'bold', '400', '500', '600', '700'].includes(String(weight)))
          ) {
            warn(
              path + '.fontWeight',
              'Font weight is outside the loaded font weights.',
              'Use 400, 500, 600, or 700.',
            );
          }
          break;
        }
        case 'icon':
          if (value !== 'none' && icon(value) === '')
            warn(path, 'Unknown icon.', 'Use a glyph from the fonts_icons topic.');
          break;
        case 'shape':
          if (
            key === def.key + 'Type' &&
            value !== 'custom' &&
            (typeof value !== 'string' || shapeDividerById(value.trim()) === undefined)
          ) {
            warn(path, 'Unknown divider.', 'Use an ID from the shapes topic.');
          }
          break;
        case 'popup-select':
          if (typeof value !== 'string' || !popups.has(value)) {
            warn(
              path,
              'Popup does not exist in this document.',
              'Use the ID of an existing popup node.',
            );
          }
          break;
        case 'url': {
          const url = mediaUrl(value);
          if (url.startsWith('#') && url.length > 1 && !anchors.has(url.slice(1))) {
            warn(
              path,
              'Anchor does not exist in this document.',
              'Use an existing anchor or add an anchor widget.',
            );
          }
          break;
        }
        case 'media':
          if (external(resolveMedia(value))) warnExternal(path);
          break;
        case 'richtext':
        case 'code':
          if (typeof value === 'string') lintMarkup(value, path);
          break;
        case 'repeater':
          if (Array.isArray(value) && def.fields !== undefined) {
            const fieldsByKey = controlKeys(def.fields, 'content');
            value.forEach((row: unknown, i) => {
              const entry = object(row);
              if (!entry) return;
              for (const [field, item] of Object.entries(entry)) {
                const definition = fieldsByKey.get(field);
                const at = path + '.' + i + '.' + field;
                if (definition) lintControl(definition, field, item, at);
                else warn(at, 'Unknown repeater field.', 'Check the widget control names.');
              }
            });
          }
          break;
      }
    };

    const check = (
      entries: Record<string, unknown>,
      expected: Map<string, ControlDef>,
      misplaced: Map<string, ControlDef>,
      destination: string,
      path: string,
    ) => {
      for (const [key, value] of Object.entries(entries)) {
        const def = expected.get(key);
        const at = path + '.' + key;
        if (def) lintControl(def, key, value, at);
        else if (misplaced.has(key))
          warn(at, 'Control is in the wrong field.', 'Move "' + key + '" to ' + destination + '.');
        else
          warn(
            at,
            'Unknown control for this widget.',
            'Check the widget control names in describe_page_builder.',
          );
      }
    };
    const widgetKeys = new Map<
      string,
      { content: Map<string, ControlDef>; style: Map<string, ControlDef> }
    >();
    const visit = (list: typeof doc.body, path: string, level: number) => {
      list.forEach((node, i) => {
        nodes++;
        depth = Math.max(depth, level);
        const at = path + '.' + i;
        if (EMBEDS.has(node.type)) embeds.add(node.type);
        if (node.type === 'html') hasRawHtml = true;
        if (
          node.type === 'video' &&
          node.settings.url &&
          (node.settings.videoType === 'youtube' || node.settings.videoType === 'vimeo')
        ) {
          warnExternal(at + '.settings.url');
        }
        if (node.type === 'container' && (node.settings._showAt ?? '') !== '') {
          if (showAtSeconds(node) === null) {
            warn(
              at + '.settings._showAt',
              'Unreadable time: the container is always visible.',
              'Use minutes and seconds, for example "14:40", or seconds, for example "880".',
            );
          } else if (!hasTemplates) {
            const embedId = showAtVideo(node, videos);
            const without = DEVICES.filter(([, hideKey]) => {
              const shown = shownNodes(doc.body, hideKey);
              const plays = (n: ElementNode) =>
                n.type === 'video-embed' && String(n.settings.embedId).trim() === embedId;
              return shown.includes(node) && !shown.some(plays);
            }).map(([device]) => device);
            if (embedId === undefined) {
              warn(
                at + '.settings._showAtVideo',
                'The video this container waits for is not on the page, or only inside the container: the container is always visible.',
                'Add a video-embed widget outside the container, or put the embedId of one of the page in _showAtVideo.',
              );
            } else if (without.length > 0) {
              warn(
                at + '.settings._showAtVideo',
                `The video this container waits for is hidden on ${without.join(', ')}: there the container never appears.`,
                'Use the same video on every device, or hide the container where its video is hidden.',
              );
            }
          }
        }
        let keys = widgetKeys.get(node.type);
        if (!keys) {
          const controls = sectionsForType(node.type).flatMap(({ controls }) => controls);
          keys = {
            content: controlKeys(controls, 'content'),
            style: controlKeys(controls, 'style'),
          };
          widgetKeys.set(node.type, keys);
        }
        check(node.settings, keys.content, keys.style, 'styles[].props', at + '.settings');
        node.styles.forEach(({ props }, j) =>
          check(props, keys.style, keys.content, 'settings', at + '.styles.' + j + '.props'),
        );
        visit(node.children, at + '.children', level + 1);
      });
    };
    visit(doc.body, 'body', 1);
  }
  return {
    warnings,
    stats: {
      nodes,
      depth,
      bytes: utf8Bytes(JSON.stringify(doc)),
      fonts: [...fonts],
      embeds: [...embeds],
      has_raw_html: hasRawHtml,
    },
  };
}
