import type { MediaPart, MediaUpload, TemplateSync, VideoGallery, VideoList } from '@amable/api-types';
import { elementNodeSchema, type ElementNode, type PageDocument, type TemplateContent } from '@amable/builder';
import { stepUpFetch } from '../../../lib/step-up';
import { parseClipEntries, parseClipEntry, type ClipEntry } from '../hooks/use-block-clipboard';
import { TenantApiError, tenantRest } from '../../../lib/tenant-api';

export { TenantApiError as LandingApiError } from '../../../lib/tenant-api';
import type {
  AnalyticsSiteOption,
  CreatePageInput,
  CursorPage,
  EventTypeOption,
  FormOption,
  ImportPageResponse,
  LandingPage,
  LandingPageWithDraft,
  MediaFile,
  PageHosts,
  PageStatus,
  PageVersion,
  SavedSection,
  UpdatePageInput,
} from './types';
import { downloadResponse } from '../../../lib/download';

/**
 * Typed client of the pages REST v2 surface (`/api/v2/t/{slug}`) plus the
 * lookups the editor needs (forms, booking event types, analytics sites).
 */

export interface ListPagesParams {
  readonly q?: string;
  readonly status?: PageStatus;
  readonly kind?: 'page' | 'template' | 'all';
  readonly folder_id?: string;
  readonly include_subfolders?: 'true';
  readonly cursor?: string;
  readonly limit?: number;
}

export interface ListMediaParams {
  readonly q?: string;
  readonly type?: 'image' | 'video' | 'audio' | 'document';
  readonly status?: 'active' | 'deleted';
  /** A folder of the Files section, or `none` for unfiled files. */
  readonly folder_id?: string;
  readonly include_subfolders?: 'true';
  readonly cursor?: string | undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

/** Accepts `{data: [...]}` or a bare array (the booking API is still being built). */
function listOf(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  const data = asRecord(payload)?.['data'];
  return Array.isArray(data) ? data : [];
}

function eventTypeOptions(payload: unknown): EventTypeOption[] {
  const out: EventTypeOption[] = [];
  for (const item of listOf(payload)) {
    const row = asRecord(item);
    const slug = row?.['slug'];
    if (typeof slug !== 'string' || slug === '') continue;
    const name = row?.['name'] ?? row?.['title'];
    out.push({ slug, name: typeof name === 'string' && name !== '' ? name : slug });
  }
  return out;
}

export function landingClient(slug: string) {
  const { base, call, get, post, patch, del, me } = tenantRest(slug, { idempotent: false });
  const id = encodeURIComponent;
  const page = (pageId: string) => `/pages/${id(pageId)}`;

  return {
    base,
    me,
    pages: {
      list: (params: ListPagesParams = {}) =>
        get<CursorPage<LandingPage>>('/pages', { limit: 100, ...params }),
      get: (pageId: string) => get<LandingPageWithDraft>(page(pageId)),
      /** Metadata only (no draft): cheap to poll. */
      meta: (pageId: string) => get<LandingPage>(page(pageId), { draft: 'none' }),
      hosts: () => get<PageHosts>('/pageHosts'),
      create: (input: CreatePageInput) => post<LandingPage>('/pages', input),
      update: (pageId: string, input: UpdatePageInput) => patch<LandingPageWithDraft>(page(pageId), input),
      remove: (pageId: string) => del<unknown>(page(pageId)),
      restore: (pageId: string) => post<LandingPage>(`${page(pageId)}/restore`),
      duplicate: (pageId: string) => post<LandingPage>(`${page(pageId)}/duplicate`),
      /** Saves the `.zip` export (draft, SEO, settings and library images) to the user's disk. */
      exportZip: async (pageId: string): Promise<void> => {
        const response = await stepUpFetch(`${base}${page(pageId)}/export`, { credentials: 'same-origin' });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { error?: string; message?: string } | null;
          throw new TenantApiError(response.status, body?.error ?? 'http_error', body?.message ?? null, []);
        }
        await downloadResponse(response, 'page.zip');
      },
      importZip: (file: File) =>
        call<ImportPageResponse>('/pages/import', { method: 'POST', raw: file, contentType: 'application/zip' }),
      saveDraft: (
        pageId: string,
        document: PageDocument,
        baseRevision: number,
        keepalive = false,
      ) =>
        call<{ draft_revision: number }>(`${page(pageId)}/draft`, {
          method: 'PUT',
          json: { document, base_revision: baseRevision },
          keepalive,
        }),
      publish: (pageId: string, baseRevision: number, note?: string) =>
        post<{ page: LandingPage; version: PageVersion }>(
          `${page(pageId)}/publish`,
          { base_revision: baseRevision, ...(note ? { note } : {}) },
        ),
      unpublish: (pageId: string) => post<LandingPage>(`${page(pageId)}/unpublish`),
      versions: (pageId: string) => get<{ data: PageVersion[] }>(`${page(pageId)}/versions`),
      restoreVersion: (pageId: string, versionId: string) =>
        post<unknown>(`${page(pageId)}/versions/${id(versionId)}/restore`),
      preview: (pageId: string) => get<{ html: string }>(`${page(pageId)}/preview`),
    },
    templates: {
      create: (input: { title: string; document?: PageDocument; folder_id?: string | null }) =>
        post<LandingPage>('/pageTemplates', input),
      /** Published body of each template (missing, archived or unpublished ones are absent). */
      contents: async (ids: readonly string[]): Promise<Record<string, TemplateContent>> => {
        const { data } = await get<{ data: Record<string, { name: string; body: unknown[] }> }>(
          '/pageTemplates/contents',
          { ids: ids.join(',') },
        );
        const out: Record<string, TemplateContent> = {};
        for (const [key, value] of Object.entries(data)) {
          const body = value.body.map((n) => elementNodeSchema.safeParse(n));
          if (body.every((n) => n.success)) out[key] = { name: value.name, body: body.map((n) => n.data!) };
        }
        return out;
      },
      usage: (templateId: string) =>
        get<{ data: Array<{ id: string; title: string; path: string; host: string | null; status: PageStatus; live: boolean }> }>(
          `${page(templateId)}/usage`,
        ),
      updatePages: (templateId: string) => post<TemplateSync>(`${page(templateId)}/updatePages`),
    },
    savedSections: {
      list: async (): Promise<SavedSection[]> => {
        const out: SavedSection[] = [];
        for (const item of listOf(await get<unknown>('/savedSections'))) {
          const row = item as Omit<SavedSection, 'node'> & { node: unknown };
          const node = elementNodeSchema.safeParse(row.node);
          if (node.success) out.push({ ...row, node: node.data });
        }
        return out;
      },
      create: (input: { name: string; category: string | null; node: ElementNode }) =>
        post<SavedSection>('/savedSections', input),
      update: (sectionId: string, input: { name?: string; category?: string | null }) =>
        patch<SavedSection>(`/savedSections/${id(sectionId)}`, input),
      remove: (sectionId: string) => del<unknown>(`/savedSections/${id(sectionId)}`),
    },
    /** Personal builder clipboard (per user, last 24 hours, newest first). */
    clipboard: {
      list: async (): Promise<ClipEntry[]> => parseClipEntries(listOf(await get<unknown>('/builderClipboard'))),
      create: async (input: {
        label: string;
        nodes: readonly ElementNode[];
        whole_page: boolean;
        source_page_name: string;
      }): Promise<ClipEntry> => {
        const entry = parseClipEntry(await post<unknown>('/builderClipboard', input));
        if (!entry) throw new TenantApiError(500, 'invalid_response', null, []);
        return entry;
      },
      remove: (entryId: string) => del<unknown>(`/builderClipboard/${id(entryId)}`),
      clear: () => del<unknown>('/builderClipboard'),
    },
    media: {
      list: (params: ListMediaParams = {}) =>
        get<CursorPage<MediaFile>>('/media', { limit: 60, ...params }),
      /** `folderId`: folder of the Files section (omitted: unfiled). */
      upload: (file: File, folderId?: string | null) =>
        call<MediaFile>('/media', {
          method: 'PUT',
          query: { filename: file.name, ...(folderId == null ? {} : { folder_id: folderId }) },
          raw: file,
          contentType: file.type || 'application/octet-stream',
        }),
      /** Copies a public image into the library. */
      import: (url: string) => post<MediaFile>('/media/import', { url }),
      /** To the trash, restorable for 30 days. */
      remove: (mediaId: string) => del<unknown>(`/media/${id(mediaId)}`),
      restore: (mediaId: string) => post<MediaFile>(`/media/${id(mediaId)}/restore`),
      rename: (mediaId: string, filename: string) =>
        patch<MediaFile>(`/media/${id(mediaId)}`, { filename }),
      // Files of any type, in parts (see lib/upload-file.ts).
      startUpload: (input: { filename: string; size: number }) =>
        post<MediaUpload>('/media/uploads', input),
      sendPart: (upload: MediaUpload, part: number, chunk: Blob, signal: AbortSignal) =>
        call<MediaPart>(`/media/uploads/${upload.file}/parts/${String(part)}`, {
          method: 'PUT',
          query: { upload_id: upload.upload_id },
          raw: chunk,
          contentType: 'application/octet-stream',
          signal,
        }),
      completeUpload: (upload: MediaUpload, filename: string, parts: readonly MediaPart[], folderId?: string | null) =>
        post<MediaFile>(`/media/uploads/${upload.file}/complete`, {
          upload_id: upload.upload_id,
          filename,
          parts,
          ...(folderId == null ? {} : { folder_id: folderId }),
        }),
      cancelUpload: (upload: MediaUpload) =>
        call<unknown>(`/media/uploads/${upload.file}`, {
          method: 'DELETE',
          query: { upload_id: upload.upload_id },
        }),
    },
    lookups: {
      forms: async (): Promise<FormOption[]> => {
        const payload = await get<unknown>('/forms', { limit: 200 });
        const out: FormOption[] = [];
        for (const item of listOf(payload)) {
          const row = asRecord(item);
          const formId = row?.['id'];
          const name = row?.['name'];
          if (typeof formId === 'string')
            out.push({ id: formId, name: typeof name === 'string' ? name : formId });
        }
        return out;
      },
      checkouts: async (): Promise<FormOption[]> => {
        const payload = await get<unknown>('/checkouts', { limit: 100 });
        const out: FormOption[] = [];
        for (const item of listOf(payload)) {
          const row = asRecord(item);
          const checkoutId = row?.['id'];
          const name = row?.['name'];
          if (typeof checkoutId === 'string' && row?.['status'] !== 'archived')
            out.push({ id: checkoutId, name: typeof name === 'string' ? name : checkoutId });
        }
        return out;
      },
      /** Videos or galleries, by the public id their embed code carries. */
      videos: async (path: '/videos' | '/videoGalleries'): Promise<FormOption[]> => {
        const payload = await get<VideoList | { data: VideoGallery[] }>(path, path === '/videos' ? { per_page: 200 } : {});
        return payload.data.map(({ embed_id, name }) => ({ id: embed_id, name }));
      },
      /** One-time products sold by a checkout: the options that can have seats. */
      checkoutItems: async (checkoutId: string): Promise<FormOption[]> => {
        const checkout = asRecord(await get<unknown>(`/checkouts/${encodeURIComponent(checkoutId)}`));
        const items = asRecord(checkout?.['definition'])?.['items'];
        const rows = (Array.isArray(items) ? items : [])
          .map(asRecord)
          .filter((row) => row?.['kind'] === 'product' && typeof row['id'] === 'string');
        return Promise.all(
          rows.map(async (row) => {
            const itemId = String(row?.['id']);
            if (typeof row?.['label'] === 'string' && row['label'] !== '') return { id: itemId, name: row['label'] };
            const product = asRecord(
              await get<unknown>(`/products/${encodeURIComponent(String(row?.['ref_id']))}`).catch(() => null),
            );
            return { id: itemId, name: typeof product?.['name'] === 'string' ? product['name'] : itemId };
          }),
        );
      },
      /** `null` when the booking module is not deployed (404). */
      eventTypes: async (): Promise<EventTypeOption[] | null> => {
        try {
          return eventTypeOptions(await get<unknown>('/bookingEventTypes'));
        } catch (error) {
          if (error instanceof TenantApiError && (error.status === 404 || error.status === 501))
            return null;
          throw error;
        }
      },
      analyticsSites: async (): Promise<AnalyticsSiteOption[]> => {
        const payload = await get<{ data: AnalyticsSiteOption[] }>('/analytics/sites');
        return payload.data;
      },
    },
  };
}

export type LandingClient = ReturnType<typeof landingClient>;
