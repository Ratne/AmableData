import type { Video, VideoListQuery } from '@amable/api-types';
import type { Permission } from '@amable/core';
import { toast } from '@amable/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useCallback, useMemo } from 'react';
import { useI18n } from '../../../i18n';
import { formatDate, formatDateTime } from '../../../lib/dates';
import {
  apiErrorMessage,
  REFERENCE_STALE_MS,
  useApiMutation,
  useGrantedPermissions,
  useTenantMeQuery,
  type ApiErrorMessages,
  type ApiMutationOptions,
} from '../../../lib/feature-hooks';
import { TenantApiError } from '../../../lib/tenant-api';
import { tenantRoute } from '../../../routes/tenant';
import { videoErrorMessage } from '../../courses/api/hooks';
import { startVideoUpload } from '../../courses/lib/video-uploads';
import { isPolledStatus, VIDEO_POLL_MS } from '../../courses/lib/videos';
import { videosClient, type VideosClient } from './client';

type ListFilter = Partial<VideoListQuery>;

/** Every query of the videos of a tenant lives under ['videos', slug, …]. */
export const videoKeys = {
  root: (slug: string) => ['videos', slug] as const,
  list: (slug: string, query: ListFilter) => ['videos', slug, 'list', query] as const,
  video: (slug: string, id: string) => ['videos', slug, 'video', id] as const,
  embed: (slug: string, id: string) => ['videos', slug, 'embed', id] as const,
  stats: (slug: string, id: string, days: number) => ['videos', slug, 'stats', id, days] as const,
  folders: (slug: string) => ['videos', slug, 'folders'] as const,
  templates: (slug: string) => ['videos', slug, 'templates'] as const,
  galleries: (slug: string) => ['videos', slug, 'galleries'] as const,
  gallery: (slug: string, id: string) => ['videos', slug, 'galleries', id] as const,
  settings: (slug: string) => ['videos', slug, 'settings'] as const,
};

export const VIDEOS_PAGE_SIZE = 25;

export function useVideos(): { slug: string; api: VideosClient } {
  const slug = useParams({ from: tenantRoute.id }).tenant;
  const api = useMemo(() => videosClient(slug), [slug]);
  return { slug, api };
}

export function useVideoPermissions(): {
  can: (permission: Permission) => boolean;
  writable: boolean;
} {
  const { slug } = useVideos();
  const { can } = useGrantedPermissions(useTenantMeQuery(slug).data);
  return { can, writable: can('videos:write') };
}

export function useVideoDates(): {
  date: (iso: string) => string;
  dateTime: (iso: string) => string;
} {
  const { formatLocale } = useI18n();
  return useMemo(
    () => ({
      date: (iso) => formatDate(formatLocale, iso),
      dateTime: (iso) => formatDateTime(formatLocale, iso),
    }),
    [formatLocale],
  );
}

export function useVideoList(query: ListFilter, enabled = true) {
  const { slug, api } = useVideos();
  return useQuery({
    queryKey: videoKeys.list(slug, query),
    queryFn: () => api.videos.list(query),
    placeholderData: keepPreviousData,
    enabled,
    refetchInterval: ({ state }) =>
      state.data?.data.some((video) => video.status === 'processing') === true
        ? VIDEO_POLL_MS * 2
        : false,
  });
}

/** A video, read again every few seconds while its new version moves on the server. */
export function useVideo(id: string) {
  const { slug, api } = useVideos();
  return useQuery({
    queryKey: videoKeys.video(slug, id),
    queryFn: () => api.videos.get(id),
    refetchInterval: ({ state }) =>
      state.data?.pending != null && isPolledStatus(state.data.pending.status)
        ? VIDEO_POLL_MS
        : false,
  });
}

export function useVideoEmbed(id: string) {
  const { slug, api } = useVideos();
  return useQuery({
    queryKey: videoKeys.embed(slug, id),
    queryFn: () => api.videos.embed(id),
    staleTime: REFERENCE_STALE_MS,
  });
}

export function useVideoStats(id: string, days: number) {
  const { slug, api } = useVideos();
  return useQuery({
    queryKey: videoKeys.stats(slug, id, days),
    queryFn: () => api.videos.stats(id, days),
    placeholderData: keepPreviousData,
  });
}

export function useVideoFolders() {
  const { slug, api } = useVideos();
  return useQuery({
    queryKey: videoKeys.folders(slug),
    queryFn: async () => (await api.folders.list()).data,
  });
}

export function useVideoTemplates() {
  const { slug, api } = useVideos();
  return useQuery({
    queryKey: videoKeys.templates(slug),
    queryFn: async () => (await api.templates.list()).data,
  });
}

export function useVideoGalleries() {
  const { slug, api } = useVideos();
  return useQuery({
    queryKey: videoKeys.galleries(slug),
    queryFn: async () => (await api.galleries.list()).data,
  });
}

export function useVideoSettings() {
  const { slug, api } = useVideos();
  return useQuery({
    queryKey: videoKeys.settings(slug),
    queryFn: () => api.settings.get(),
  });
}

type Translate = ReturnType<typeof useI18n>['t'];

const VIDEO_ERRORS: ApiErrorMessages = {
  forbidden: 'videos.error.forbidden',
  notFound: 'videos.error.notFound',
  validation: 'videos.error.validation',
};

export function errorMessage(t: Translate, error: unknown): string {
  return apiErrorMessage(t, error, VIDEO_ERRORS, (e) => {
    if (e.code === 'invalid_url') return t('videos.error.importUrl');
    if (e.code === 'imports_unavailable') return t('videos.error.importUnavailable');
    return e.status === 403 && e.details.some((detail) => detail.path.startsWith('definition.ctas'))
      ? t('videos.error.htmlForbidden')
      : null;
  });
}

/** Errors of the files (upload, retry): same answers as the lesson videos. */
export function fileErrorMessage(t: Translate, error: unknown): string {
  return error instanceof TenantApiError && ![409, 413, 415].includes(error.status)
    ? errorMessage(t, error)
    : videoErrorMessage(t, error);
}

/** `useMutation` with cache invalidation (the whole videos cache by default) and toasts. */
export function useVideosMutation<TInput, TResult>(
  options: ApiMutationOptions<TInput, TResult>,
  describeError: (t: Translate, error: unknown) => string = errorMessage,
) {
  const { slug } = useVideos();
  return useApiMutation(options, videoKeys.root(slug), describeError);
}

/** Shows the saved video at once, then refreshes the lists around it. */
export function useStoreVideo(): (video: Video) => Promise<void> {
  const { slug } = useVideos();
  const queryClient = useQueryClient();
  return useCallback(
    async (video) => {
      const queryKey = videoKeys.video(slug, video.id);
      // A read on its way would bring back what the video was before.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, video);
      void queryClient.invalidateQueries({ queryKey: ['videos', slug, 'list'] });
    },
    [queryClient, slug],
  );
}

/** Sends the file of a video (the first one or its replacement); progress in `useVideoTransfers`. */
export function useUploadVideoFile(): (videoId: string, file: File) => void {
  const { t } = useI18n();
  const { slug, api } = useVideos();
  const queryClient = useQueryClient();
  return useCallback(
    (videoId, file) => {
      const refresh = () => queryClient.invalidateQueries({ queryKey: videoKeys.root(slug) });
      startVideoUpload({
        lessonId: videoId,
        locale: null,
        file,
        uploader: api.videos.uploader(videoId),
        discard: () => api.videos.dropPending(videoId),
        onUploaded: () => {
          toast.success(t('courses.video.uploaded', { name: file.name }));
          return refresh();
        },
        onChanged: () => void refresh(),
      });
    },
    [api, queryClient, slug, t],
  );
}
