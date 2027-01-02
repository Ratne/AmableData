import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { tenantRoute } from '../../routes/tenant';

/* Videos under /t/$tenant, in lazily loaded chunks: the library (with galleries, templates, settings and trash) and a video. */

const HOME_TABS = ['galleries', 'templates', 'settings', 'trash'] as const;
const VIDEO_TABS = ['look', 'ctas', 'chapters', 'pause', 'embed', 'stats'] as const;
/** The first tab has no `tab` in the address. */
export type VideosHomeTab = 'videos' | (typeof HOME_TABS)[number];
export type VideoTab = 'playback' | (typeof VIDEO_TABS)[number];

/** `{ tab }` when it is one of `tabs`, else the first tab. */
const tabSearch =
  <T extends string>(tabs: readonly T[]) =>
  (search: Record<string, unknown>): { tab?: T } => {
    const tab = tabs.find((value) => value === search['tab']);
    return tab === undefined ? {} : { tab };
  };
export const homeTabSearch = tabSearch(HOME_TABS);
export const videoTabSearch = tabSearch(VIDEO_TABS);

const videosRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'videos',
  validateSearch: homeTabSearch,
  component: lazyRouteComponent(() => import('./pages/videos-home'), 'VideosHomePage'),
});

const videoRoute = createRoute({
  getParentRoute: () => tenantRoute,
  path: 'videos/$videoId',
  validateSearch: videoTabSearch,
  component: lazyRouteComponent(() => import('./pages/video-detail'), 'VideoDetailPage'),
});

export const videosRoutes = [videosRoute, videoRoute] as const;
