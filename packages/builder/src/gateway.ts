import type { PageImages } from './images';
import type { FolderCode, PageDocument } from "./document";

/** A published page as the core gateway hands it to the edge for SSR. */
export interface PublishedPage {
  page: { id: string; title: string; path: string; host: string | null };
  version: { id: string; version: number; published_at: number };
  document: PageDocument;
  seo: {
    title: string | null;
    description: string | null;
    og_image: string | null;
    canonical: string | null;
    noindex: boolean;
  };
  settings: {
    analytics_site_id: string | null;
    favicon: string | null;
    lang: string | null;
    optimize_images: boolean;
  };
  /** Current code of the page's folders, root first (not part of the published version). */
  folder_code: FolderCode[];
  /** Library images of the page that have lighter versions; absent when they are not to be used. */
  media?: PageImages;
  /** Synced templates the page shows (already inside `document`); absent from older cores. */
  templates?: string[];
  /**
   * Present when the page does not live at the address asked: one it had before, or
   * `/p/<slug>/…` for a page on a domain. `from` is the path asked, as pages store
   * it; `to` the URL to send visitors to, null when only this address works.
   */
  moved?: { from: string; to: string | null };
}

/**
 * Edge ↔ core gateway ops of the landing pages (see @amable/api-types
 * edge-gateway). `host` null addresses the `/p/<slug>/…` URLs.
 * Raw op `pages.media` ({ file }) streams a media file from R2.
 */
export interface PagesGatewayOps {
  "pages.resolve": { input: { host: string | null; path: string }; output: PublishedPage };
  "pages.sitemap": {
    input: { host: string | null };
    output: { data: Array<{ host: string | null; path: string; published_at: number }> };
  };
  [op: string]: { input: unknown; output: unknown };
}
