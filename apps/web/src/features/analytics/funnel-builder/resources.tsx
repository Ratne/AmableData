import type { FunnelPage, LandingPage, TrafficSource } from '@amable/api-types';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { pageAddress } from '../../landing/lib/address';

/** An AmableCRM page the palette and the page group panel can pick. */
export interface PageResource {
  readonly id: string;
  readonly name: string;
  /** Without the scheme, as in the pages list. */
  readonly address: string;
  readonly url: string;
}

export function pageResources(pages: readonly LandingPage[]): PageResource[] {
  const live = pages.filter((p) => p.deleted_at === null);
  const titles = new Map<string, number>();
  for (const { title } of live) titles.set(title, (titles.get(title) ?? 0) + 1);
  return live.map((p) => {
    const address = pageAddress(p);
    const name =
      p.title === '' || titles.get(p.title) === 1 ? p.title || address : `${p.title} (${address})`;
    // It becomes the label of the step, at most 100 characters.
    return { id: p.id, name: name.slice(0, 100), address, url: p.public_url };
  });
}

export function resourcePage(resource: PageResource, id: string): FunnelPage {
  return { id, name: resource.name, amable_page_id: resource.id, weight: 100, paused: false };
}

/** What the side panels pick from: AmableCRM pages, the site's traffic sources, the API scope. */
export interface BuilderResources {
  readonly tenant: string;
  readonly siteId: string;
  readonly pages: readonly PageResource[];
  readonly sources: readonly TrafficSource[];
}

const ResourcesContext = createContext<BuilderResources>({
  tenant: '',
  siteId: '',
  pages: [],
  sources: [],
});

export function BuilderResourcesProvider({
  tenant,
  siteId,
  pages,
  sources,
  children,
}: BuilderResources & { children: ReactNode }) {
  const value = useMemo(
    () => ({ tenant, siteId, pages, sources }),
    [tenant, siteId, pages, sources],
  );
  return <ResourcesContext.Provider value={value}>{children}</ResourcesContext.Provider>;
}

export function useBuilderResources(): BuilderResources {
  return useContext(ResourcesContext);
}

export function usePageResources(): readonly PageResource[] {
  return useContext(ResourcesContext).pages;
}
