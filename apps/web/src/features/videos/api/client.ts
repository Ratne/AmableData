import type {
  CreateVideoGalleryInput,
  CreateVideoInput,
  CreateVideoTemplateInput,
  ImportVideoInput,
  PutVideoCaptionInput,
  UpdateVideoGalleryInput,
  UpdateVideoInput,
  UpdateVideoSettingsInput,
  UpdateVideoTemplateInput,
  Video,
  VideoEmbed,
  VideoFolder,
  VideoGallery,
  VideoList,
  VideoListQuery,
  VideoSettings,
  VideoStats,
  VideoTemplate,
  VideoUpload,
} from '@amable/api-types';
import { tenantRest } from '../../../lib/tenant-api';
import type { PartUploader } from '../../landing/lib/upload-file';

type ListVideos = Partial<VideoListQuery>;

/** Typed client of the Videos REST v2 surface (`/api/v2/t/{slug}/videos` and its siblings). */
export function videosClient(slug: string) {
  const { base, call, get, post, patch, put, del } = tenantRest(slug, { idempotent: false });
  const id = encodeURIComponent;
  const path = (videoId: string) => `/videos/${id(videoId)}`;
  const caption = (videoId: string, locale: string) => `${path(videoId)}/captions/${id(locale)}`;
  /** Drops the version not online yet; the one online is never touched. */
  const dropPending = (videoId: string, uploadId?: string) =>
    call<Video>(`${path(videoId)}/uploads`, {
      method: 'DELETE',
      query: uploadId === undefined ? {} : { upload_id: uploadId },
    });

  return {
    videos: {
      list: (query: ListVideos) => get<VideoList>('/videos', query),
      get: (videoId: string) => get<Video>(path(videoId)),
      create: (input: CreateVideoInput) => post<Video>('/videos', input),
      update: (videoId: string, input: UpdateVideoInput) => patch<Video>(path(videoId), input),
      remove: (videoId: string) => del(path(videoId)),
      restore: (videoId: string) => post<Video>(`${path(videoId)}/restore`),
      retry: (videoId: string) => post<Video>(`${path(videoId)}/retry`),
      import: (videoId: string, input: ImportVideoInput) =>
        post<Video>(`${path(videoId)}/import`, input),
      dropPending: (videoId: string) => dropPending(videoId),
      embed: (videoId: string) => get<VideoEmbed>(`${path(videoId)}/embed`),
      stats: (videoId: string, days: number) => get<VideoStats>(`${path(videoId)}/stats`, { days }),
      /** The multipart protocol of a video file (the first one or its replacement) for `uploadFile`. */
      uploader: (videoId: string): PartUploader<VideoUpload, Video> => ({
        startUpload: (input) => post<VideoUpload>(`${path(videoId)}/uploads`, input),
        sendPart: (upload, part, chunk, signal) =>
          call<{ part: number; etag: string }>(`${path(videoId)}/uploads/parts/${String(part)}`, {
            method: 'PUT',
            query: { upload_id: upload.upload_id },
            raw: chunk,
            contentType: 'application/octet-stream',
            signal,
          }),
        completeUpload: (upload, _filename, parts) =>
          post<Video>(`${path(videoId)}/uploads/complete`, {
            upload_id: upload.upload_id,
            parts: [...parts],
          }),
        cancelUpload: async (upload) => {
          // Someone else may have started another version meanwhile: that one stays.
          const current = await get<Video>(path(videoId));
          if (current.pending?.id === upload.source_id)
            await dropPending(videoId, upload.upload_id);
        },
      }),
    },
    captions: {
      /** Same-origin address of the WebVTT text, for the preview. */
      fileUrl: (videoId: string, locale: string) => `${base}${caption(videoId, locale)}?format=vtt`,
      put: (videoId: string, locale: string, input: PutVideoCaptionInput) =>
        put<Video>(caption(videoId, locale), input),
      remove: (videoId: string, locale: string) =>
        call<Video>(caption(videoId, locale), { method: 'DELETE' }),
    },
    folders: {
      list: () => get<{ data: VideoFolder[] }>('/videoFolders'),
      create: (name: string) => post<VideoFolder>('/videoFolders', { name }),
      update: (folderId: string, name: string) =>
        patch<VideoFolder>(`/videoFolders/${id(folderId)}`, { name }),
      remove: (folderId: string) => del(`/videoFolders/${id(folderId)}`),
    },
    templates: {
      list: () => get<{ data: VideoTemplate[] }>('/videoTemplates'),
      create: (input: CreateVideoTemplateInput) => post<VideoTemplate>('/videoTemplates', input),
      update: (templateId: string, input: UpdateVideoTemplateInput) =>
        patch<VideoTemplate>(`/videoTemplates/${id(templateId)}`, input),
      remove: (templateId: string) => del(`/videoTemplates/${id(templateId)}`),
    },
    galleries: {
      list: () => get<{ data: VideoGallery[] }>('/videoGalleries'),
      get: (galleryId: string) =>
        get<VideoGallery & { html: string }>(`/videoGalleries/${id(galleryId)}`),
      create: (input: CreateVideoGalleryInput) => post<VideoGallery>('/videoGalleries', input),
      update: (galleryId: string, input: UpdateVideoGalleryInput) =>
        patch<VideoGallery>(`/videoGalleries/${id(galleryId)}`, input),
      remove: (galleryId: string) => del(`/videoGalleries/${id(galleryId)}`),
    },
    settings: {
      get: () => get<VideoSettings>('/videoSettings'),
      update: (input: UpdateVideoSettingsInput) => patch<VideoSettings>('/videoSettings', input),
    },
    /** Same-origin files of a version (the session cookie authenticates them). */
    versionFile: (sourceId: string, file: string) =>
      `${base}/videoVersions/${id(sourceId)}/hls/${file}`,
    originalUrl: (sourceId: string) => `${base}/videoVersions/${id(sourceId)}/source`,
  };
}

export type VideosClient = ReturnType<typeof videosClient>;
