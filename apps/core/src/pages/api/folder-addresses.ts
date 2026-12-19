import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Permission } from '@amable/core';
import { siteStub, tenantSitesStub } from '@amable/app-edge/analytics';
import {
  ADDRESS_CHANGES_LISTED,
  folderAddressInputSchema,
  folderAddressResultSchema,
  folderIdParamSchema,
  hostMatches,
  type AddressChanges,
  type AddressWarning,
  type PageAddress,
} from '@amable/api-types';
import { namespace } from '../../analytics/service';
import { callCrm, CrmHttpError, crmRoute, json, jsonBody } from '../../crm/api/core';
import { invalid } from '../../crm/errors';
import { audit, getTenant, HttpError, type AppEnv } from '../../middleware';
import type { ConnectedDomains } from '../addresses';
import type { Refiled } from '../folder-addresses';
import { connectedDomains } from '../served-url';
import { mayPublish, type Ctx } from './shared';

const needsPublish = () => new HttpError(403, 'forbidden', { missing: ['pages:publish'] });

/** An operation refused for `mayPublish`: the answer names the permission. */
export function refused(error: unknown): never {
  throw error instanceof CrmHttpError && error.shape.code === 'forbidden' ? needsPublish() : error;
}

const shown = ({ host, path }: PageAddress) => `${host ?? ''}${path}`;
/** As many lines as an audit entry takes. */
const listed = (lines: readonly string[]) => lines.join('\n').slice(0, 4000);

/** Accepting new addresses changes live pages at once: like publishing, not like filing. */
function assertMayConfirm(c: Ctx, confirm: string | undefined): void {
  // An agent key can delete folders and still not be allowed to publish.
  if (confirm !== undefined && !mayPublish(c)) throw needsPublish();
}

/** Old and new address of the pages, in the audit log (the first ones; `pages` counts them all). */
export async function auditAddresses(
  c: Ctx,
  target: string | null,
  addresses:
    | (Pick<AddressChanges, 'total' | 'live'> & {
        changes: { from: PageAddress; to: PageAddress }[];
      })
    | undefined,
): Promise<void> {
  if (addresses === undefined || addresses.total === 0) return;
  await audit(c, 'pages.addresses_changed', {
    target,
    details: {
      pages: addresses.total,
      published: addresses.live,
      changes: listed(addresses.changes.map(({ from, to }) => `${shown(from)} > ${shown(to)}`)),
    },
  });
}

/**
 * What analytics stops counting: domains no site accepts events from, and
 * conversion rules on the exact path a page had.
 */
async function analyticsWarnings(c: Ctx, { changes }: AddressChanges): Promise<AddressWarning[]> {
  const live = changes.filter((change) => change.live);
  if (live.length === 0) return [];
  const { id: tenantId, slug } = getTenant(c).tenant;
  const visited = ({ host, path }: PageAddress) =>
    host !== null ? path : `/p/${slug}${path === '/' ? '' : path}`;
  const hosts = new Set(live.flatMap(({ from, to }) => (from.host === to.host ? [] : [to.host!])));
  const left = new Map(live.map(({ from, to }) => [visited(from), to]));
  try {
    const ns = namespace(c);
    const ids = await tenantSitesStub(ns, tenantId).indexList();
    const sites = await Promise.all(
      ids.map(async (id) => {
        const stub = siteStub(ns, id);
        const [record, rules] = await Promise.all([stub.getSite(), stub.listConversionRules()]);
        return record === null || record.deleted ? [] : [{ ...record.site, rules }];
      }),
    ).then((found) => found.flat());
    if (sites.length === 0) return [];
    const uncovered = [...hosts].filter(
      (host) =>
        !sites.some(({ hostnames }) => hostnames.some((h) => hostMatches(h.toLowerCase(), host))),
    );
    const lost = sites.flatMap(({ rules }) =>
      rules.flatMap((rule) => {
        const to =
          rule.enabled && rule.trigger === 'pageview' && rule.match === 'exact'
            ? left.get(rule.value)
            : undefined;
        return to === undefined || visited(to) === rule.value ? [] : [{ rule, host: to.host! }];
      }),
    );
    return [
      ...uncovered.map((host) => ({
        kind: 'analytics_domains' as const,
        id: sites[0]!.id,
        name: sites[0]!.name,
        host,
      })),
      ...lost.map(({ rule, host }) => ({
        kind: 'conversion_rule' as const,
        id: rule.id,
        name: rule.name,
        host,
      })),
    ];
  } catch (error) {
    // Advisory: the preview is worth showing without it.
    console.error('[pages] analytics sites not read', error);
    return [];
  }
}

/** What a caller must be allowed to read to be told its name. */
const NAMED_BY: Record<AddressWarning['kind'], Permission> = {
  form_domains: 'forms:read',
  form_turnstile: 'forms:read',
  checkout_domains: 'checkouts:read',
  canonical: 'pages:read',
  analytics_domains: 'analytics:read',
  conversion_rule: 'analytics:read',
};

const readable = (c: Ctx, addresses: AddressChanges): AddressChanges => ({
  ...addresses,
  warnings: addresses.warnings.filter(({ kind }) => getTenant(c).can(NAMED_BY[kind])),
});

const withAnalytics = async (c: Ctx, addresses: AddressChanges): Promise<AddressChanges> =>
  readable(c, {
    ...addresses,
    warnings: [...addresses.warnings, ...(await analyticsWarnings(c, addresses))].slice(
      0,
      ADDRESS_CHANGES_LISTED,
    ),
  });

/** Completes the preview of a refused operation (409 `address_change` or `conflict`). */
async function previewed<T>(c: Ctx, operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    if (!(error instanceof CrmHttpError) || error.shape.addresses === undefined) throw error;
    throw new CrmHttpError({
      ...error.shape,
      addresses: await withAnalytics(c, error.shape.addresses),
    });
  }
}

/**
 * A folder operation that may give pages other addresses, or the CSS and
 * scripts of other folders: what changed goes to the audit log.
 */
export async function movingPages<T extends object>(
  c: Ctx,
  folderId: string | null,
  confirm: string | undefined,
  operation: (given: { domains: ConnectedDomains; mayPublish: boolean }) => Promise<T & Refiled>,
): Promise<T> {
  assertMayConfirm(c, confirm);
  const domains = await connectedDomains(c.env, getTenant(c).tenant.id);
  const { addresses, recoded, ...rest } = await previewed(
    c,
    operation({ domains, mayPublish: mayPublish(c) }),
  ).catch(refused);
  await auditAddresses(c, folderId, addresses);
  if (recoded !== undefined) {
    await audit(c, 'pages.live_code_changed', {
      target: folderId,
      details: { published: recoded.length, pages: listed(recoded.map(shown)) },
    });
  }
  return rest as unknown as T;
}

export function registerFolderAddressRoutes(router: OpenAPIHono<AppEnv>): void {
  // pages:publish, not pages:write: it changes the address of live pages at once.
  router.openapi(
    crmRoute('pages:publish', {
      method: 'patch',
      path: '/pageFolders/{id}/address',
      tags: ['Landing page folders'],
      summary: 'Set the domain of a folder, or the path of a subfolder, for every page inside',
      description:
        'A folder with a domain gives it to its pages and to those of its subfolders: `https://<host>/<subfolder slug>/<page path>`. `dry_run` answers the new addresses, the ones already taken and what has to be adjusted, without saving: forms, checkouts and analytics are named only to callers with `forms:read`, `checkouts:read` and `analytics:read`. When published pages change address the request is refused with 409 `address_change` unless it carries the `confirm` value of that preview. The old links keep working.',
      request: { params: folderIdParamSchema, body: jsonBody(folderAddressInputSchema) },
      responses: { 200: json(folderAddressResultSchema, 'The folder and the address changes') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const data = c.req.valid('json');
      const domains = await connectedDomains(c.env, getTenant(c).tenant.id);
      const host = data.host ?? null;
      if (host !== null && domains[host] === undefined) {
        // A domain that stopped answering can stay where it is: only a new choice needs it connected.
        const current = await callCrm(c, 'pages.folders.get', { id });
        if (current.host !== host)
          throw invalid('host', `${host} is not a connected domain of this workspace`);
      }
      const result = await previewed(
        c,
        callCrm(c, 'pages.folders.setAddress', { id, data, domains }),
      );
      if (!result.applied)
        return c.json({ ...result, addresses: await withAnalytics(c, result.addresses) }, 200);
      await audit(c, 'pages.folder_address_updated', {
        target: id,
        details: { host: result.folder.host, slug: result.folder.slug },
      });
      await auditAddresses(c, id, result.addresses);
      return c.json({ ...result, addresses: readable(c, result.addresses) }, 200);
    },
  );
}
