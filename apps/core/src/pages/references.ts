import {
  type BuilderWarning,
  isHtmlDocument,
  type ElementNode,
  type PageDocument,
} from '@amable/builder';
import type { CrmContext } from '../crm/context';

const REFS = {
  form: {
    setting: 'formId',
    sql: "SELECT id FROM form_forms WHERE deleted_at IS NULL AND archived_at IS NULL AND status = 'active' AND id",
  },
  booking: {
    setting: 'eventSlug',
    sql: 'SELECT slug AS id FROM booking_event_types WHERE deleted_at IS NULL AND active = 1 AND slug',
  },
  checkout: {
    setting: 'checkoutId',
    sql: "SELECT id FROM crm_checkouts WHERE deleted_at IS NULL AND status = 'active' AND id",
  },
  video: {
    setting: 'embedId',
    sql: 'SELECT embed_id AS id FROM videos WHERE deleted_at IS NULL AND embed_id',
  },
  'video-gallery': {
    setting: 'embedId',
    sql: 'SELECT embed_id AS id FROM video_galleries WHERE deleted_at IS NULL AND embed_id',
  },
} as const;
type Kind = keyof typeof REFS;

/** Blocks and markup attributes that point to a resource under another name. */
const SAME_AS: Readonly<Record<string, Kind>> = {
  'checkout-seats': 'checkout',
  seats: 'checkout',
  'video-embed': 'video',
};

/** Match the public eligibility rules for linked workspace resources. */
export function pageReferenceWarnings(ctx: CrmContext, document: PageDocument) {
  const refs: Record<Kind, Map<string, string>> = {
    form: new Map(),
    booking: new Map(),
    checkout: new Map(),
    video: new Map(),
    'video-gallery': new Map(),
  };
  const add = (kind: Kind, value: unknown, path: string) => {
    if (typeof value !== 'string' || value.trim() === '') return;
    const id = kind === 'booking' ? value.trim().toLowerCase() : value.trim();
    if (!refs[kind].has(id)) refs[kind].set(id, path);
  };
  const markup = (html: string, path: string) => {
    const re =
      /\bdata-amable-(form|booking|checkout|seats|video|video-gallery)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
    for (const match of html.matchAll(re)) {
      const name = match[1]!.toLowerCase();
      add(SAME_AS[name] ?? (name as Kind), match[2] ?? match[3] ?? match[4], path);
    }
  };
  const visit = (nodes: ElementNode[], path: string) => {
    nodes.forEach((node, i) => {
      const settings = path + '.' + i + '.settings.';
      const kind =
        SAME_AS[node.type] ?? (Object.hasOwn(REFS, node.type) ? (node.type as Kind) : null);
      if (kind !== null) {
        const { setting } = REFS[kind];
        add(kind, node.settings[setting], settings + setting);
      }
      if (node.type === 'html' && typeof node.settings.html === 'string') {
        markup(node.settings.html, settings + 'html');
      }
      visit(node.children, path + '.' + i + '.children');
    });
  };
  if (isHtmlDocument(document)) markup(document.html, 'document.html');
  else visit(document.body, 'document.body');

  const warnings: BuilderWarning[] = [];
  for (const kind of Object.keys(REFS) as Kind[]) {
    const ids = [...refs[kind].keys()];
    for (let offset = 0; offset < ids.length; offset += 90) {
      const batch = ids.slice(offset, offset + 90);
      const params = batch.map(() => '?').join(', ');
      const found = new Set(
        ctx.db
          .all<{ id: string }>(REFS[kind].sql + ' IN (' + params + ')', ...batch)
          .map(({ id }) => id),
      );
      for (const id of batch) {
        if (!found.has(id)) {
          if (warnings.length === 49) {
            warnings.push({
              path: 'document',
              message: 'Additional reference warnings were omitted.',
              hint: 'Fix the listed references and validate again.',
            });
            return warnings;
          }
          warnings.push({
            path: refs[kind].get(id)!,
            message: 'The linked ' + kind + ' is missing or inactive.',
            hint: 'Use an active ' + kind + ' from this workspace.',
          });
        }
      }
    }
  }
  return warnings;
}
