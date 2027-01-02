import { z } from 'zod';
import { idSchema, timestampSchema } from '../crm/common';
import { folderFilterQuery } from '../folders/index';

/**
 * Landing pages REST v2 schemas: pages (draft document + published versions),
 * saved sections and the media library (the edit lock lives in `edit-lock`). The builder document
 * itself is validated server-side by `builderDocumentSchema` of @amable/builder.
 */

const listQuery = {
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(512).optional(),
};

// ------------------------------------------------------------------ pages

export const PAGE_STATUSES = ['draft', 'published'] as const;
export const pageStatusSchema = z.enum(PAGE_STATUSES);
export type PageStatus = z.infer<typeof pageStatusSchema>;

/** Page document JSON: canvas ({ editorKind, tokens, body, customCss?, headHtml?, footerHtml? }) or raw HTML ({ editorKind: "html", html }) — see @amable/builder. */
export const builderDocumentJsonSchema = z
  .record(z.string(), z.unknown())
  .describe(
    'Page document, one of: canvas { editorKind: "canvas", tokens, body, customCss?, headHtml?, footerHtml? } (builder widgets, editable in the visual editor; headHtml/footerHtml are author scripts that only run on the live page) or raw HTML { editorKind: "html", html: "<!doctype html>…" } (served as-is). Over MCP, call describe_page_builder for the widget reference and the snippets that embed forms, bookings and checkouts.',
  );

/** Path of a page: always starts with `/`, lowercase segments, no trailing slash (except `/`). */
export const pagePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^\/?[a-zA-Z0-9\-._~/]*$/, 'letters, digits, - . _ ~ and / only')
  .describe('Page route, for example /spring. The server normalizes it to lowercase.');

/** Host the page is published on (connected customer hostname); null = only the `/p/<slug>/…` URL. */
export const pageHostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, 'expected a hostname')
  .describe('Connected app hostname without a scheme, or null for the default workspace URL.');

export const pageSeoSchema = z.strictObject({
  title: z
    .string()
    .trim()
    .max(200)
    .nullable()
    .optional()
    .describe('Search and social title. Null uses the page title.'),
  description: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .describe('Search snippet and social description. Null removes it.'),
  og_image: z.string().trim().max(2000).nullable().optional().describe('Social sharing image URL.'),
  canonical: z
    .string()
    .trim()
    .max(2000)
    .nullable()
    .optional()
    .describe('Absolute preferred URL for search indexing.'),
  noindex: z.boolean().optional().describe('Ask search engines to exclude the published page.'),
});
export type PageSeo = z.infer<typeof pageSeoSchema>;

export const pageSettingsSchema = z.strictObject({
  /** Analytics site the tracker reports to; null = auto (site matching the host, else first site). */
  analytics_site_id: z
    .string()
    .trim()
    .max(64)
    .nullable()
    .optional()
    .describe('Analytics site ID. Null selects the site automatically.'),
  favicon: z.string().trim().max(2000).nullable().optional().describe('Favicon URL.'),
  /** html lang of the page (BCP 47), default "en". */
  lang: z
    .string()
    .trim()
    .max(35)
    .nullable()
    .optional()
    .describe('Document language tag, e.g. en or it-IT.'),
  /** HTML pages only: canvas pages always serve lighter images. */
  optimize_images: z
    .boolean()
    .optional()
    .describe('HTML pages: serve the library images in AVIF or WebP when the browser supports it. Default true.'),
});
export type PageSettings = z.infer<typeof pageSettingsSchema>;

/** Outcome of the last "Update pages" of a synced template. */
export const templateSyncSchema = z.object({
  state: z.enum(['running', 'done', 'failed']),
  at: timestampSchema,
  /** Published pages that use the template. */
  pages: z.number().int().nonnegative(),
  error: z.string().optional(),
});
export type TemplateSync = z.infer<typeof templateSyncSchema>;

export const landingPageSchema = z.object({
  id: idSchema,
  /** `template`: a synced block (header, footer, CTA) pages show by reference; it has no address of its own. */
  kind: z.enum(['page', 'template']),
  template_sync: templateSyncSchema.optional().describe('Templates: outcome of the last update of the pages that use it.'),
  title: z.string(),
  path: z.string(),
  host: z.string().nullable(),
  status: pageStatusSchema,
  /** Kind of the draft document: `canvas` (builder widgets) or `html` (raw HTML page). */
  editor_kind: z.enum(['canvas', 'html']),
  /** Folder of the page (null = unfiled). */
  folder_id: idSchema.nullable(),
  published_version_id: idSchema.nullable(),
  published_at: timestampSchema.nullable(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
  deleted_at: timestampSchema.nullable(),
  seo: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    og_image: z.string().nullable(),
    canonical: z.string().nullable(),
    noindex: z.boolean(),
  }),
  settings: z.object({
    analytics_site_id: z.string().nullable(),
    favicon: z.string().nullable(),
    lang: z.string().nullable(),
    optimize_images: z.boolean(),
  }),
  /** Public URL of the page: `https://<host><path>` while its host is a connected domain, else `<EDGE_ORIGIN>/p/<slug><path>`. */
  public_url: z.string(),
});
export type LandingPage = z.infer<typeof landingPageSchema>;

export const landingPageDetailSchema = landingPageSchema.extend({
  draft: builderDocumentJsonSchema,
  draft_revision: z.number().int(),
  draft_invalid: z.literal(true).optional().describe('The stored draft failed current validation.'),
  restrict_preview_assets: z.literal(true).optional(),
  preview_media_base: z.string().optional(),
});
export type LandingPageDetail = z.infer<typeof landingPageDetailSchema>;

export const getPageQuerySchema = z.object({
  draft: z.enum(['full', 'outline', 'none']).default('full')
    .describe('Read the full draft, its outline, or just page metadata.'),
  node_id: z.string().min(1).max(64).optional()
    .describe('Read this exact canvas node ID and its children. Takes precedence over draft. MCP masks IDs that match its credential patterns.'),
  outline_cursor: z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/).optional()
    .describe('Continuation from outline_page.next_cursor. Use only with draft=outline and no node_id.'),
});
export type GetPageQuery = z.infer<typeof getPageQuerySchema>;

export const getPageResponseSchema = landingPageDetailSchema.extend({
  draft: builderDocumentJsonSchema.describe('Full document, a compact outline, or one node. Omitted for draft=none.').optional(),
  outline_page: z.object({
    offset: z.number().int().nonnegative(),
    returned: z.number().int().positive(),
    total: z.number().int().positive(),
    next_cursor: z.string().nullable(),
  }).optional().describe('Present for a paginated canvas outline. Its body is in document order with parent_id on each node.'),
});

export const validatePageSchema = z
  .strictObject({
    document: builderDocumentJsonSchema.optional(),
    page_id: idSchema
      .describe('Validate this page’s saved draft. Supply either page_id or document.')
      .optional(),
  })
  .refine((value) => (value.document === undefined) !== (value.page_id === undefined), {
    message: 'Supply either document or page_id.',
  });
export type ValidatePageInput = z.infer<typeof validatePageSchema>;

const pageIssueSchema = z.object({ path: z.string(), message: z.string() });
export const pageWarningSchema = pageIssueSchema.extend({ hint: z.string() });
const saveDiagnosticsShape = {
  warnings: z.array(pageWarningSchema).optional().describe('Authoring warnings when the document needs attention.'),
  sanitized: z.number().int().positive().optional().describe('Number of rich-text values rewritten by sanitization.'),
};
export const createPageResponseSchema = landingPageDetailSchema.extend(saveDiagnosticsShape);
export const validatePageResponseSchema = z.object({
  valid: z.boolean(),
  errors: z.array(pageIssueSchema),
  warnings: z.array(pageWarningSchema),
  stats: z.object({
    nodes: z.number().int(),
    depth: z.number().int(),
    bytes: z.number().int().describe('UTF-8 bytes of the normalized document, or zero when invalid.'),
    fonts: z.array(z.string()),
    embeds: z.array(z.string()),
    has_raw_html: z.boolean(),
  }),
});

export const listPagesQuerySchema = z.object({
  ...listQuery,
  q: z.string().trim().max(200).optional().describe('Search page titles and routes.'),
  /** `deleted` lists soft-deleted pages (restorable). */
  status: z
    .enum(['draft', 'published', 'deleted'])
    .optional()
    .describe('Filter by lifecycle status. Use deleted to list the trash.'),
  kind: z
    .enum(['page', 'template', 'all'])
    .optional()
    .describe('Pages (default), synced templates, or both.'),
  ...folderFilterQuery,
  folder_id: folderFilterQuery.folder_id.describe('Folder ID, or none for unfiled pages.'),
});
export type ListPagesQuery = z.infer<typeof listPagesQuerySchema>;

export const createPageSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  path: pagePathSchema,
  host: pageHostSchema.nullable().optional(),
  /** Omitted: an empty document with one container. */
  document: builderDocumentJsonSchema
    .optional()
    .describe('Canvas widget document or raw HTML with editorKind "html".'),
  seo: pageSeoSchema.optional(),
  settings: pageSettingsSchema.optional(),
  folder_id: idSchema
    .nullable()
    .optional()
    .describe('Destination folder ID. Omit or send null for an unfiled page.'),
});
export type CreatePageInput = z.infer<typeof createPageSchema>;

export const createTemplateSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  /** Omitted: an empty document with one container. */
  document: builderDocumentJsonSchema
    .optional()
    .describe('Canvas widget document of the block. It cannot contain popups or other templates.'),
  folder_id: idSchema.nullable().optional().describe('Destination folder ID. Omit or send null for unfiled.'),
});
export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;

export const templateUsageSchema = z.object({
  data: z.array(
    z.object({
      id: idSchema,
      title: z.string(),
      path: z.string(),
      host: z.string().nullable(),
      status: pageStatusSchema,
      live: z.boolean().describe('The published version shows the template: "Update pages" reaches it.'),
    }),
  ),
});

export const templateContentsQuerySchema = z.object({
  ids: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .describe('Comma-separated template IDs (at most 50).'),
});
export const templateContentsSchema = z.object({
  data: z.record(
    z.string(),
    z.object({ name: z.string(), body: z.array(z.unknown()) }),
  ).describe('Published body of each template by ID; missing, archived or unpublished ones are absent.'),
});

export const pageHostsSchema = z.object({
  default_base_url: z.string(),
  data: z.array(
    z.object({
      hostname: z.string(),
      status: z.enum(['pending', 'verified', 'failed']),
      paths: z.array(z.string()),
    }),
  ),
});

export const updatePageSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  path: pagePathSchema.optional(),
  host: pageHostSchema.nullable().optional(),
  seo: pageSeoSchema.optional(),
  settings: pageSettingsSchema.optional(),
});
export type UpdatePageInput = z.infer<typeof updatePageSchema>;

export const duplicatePageSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  path: pagePathSchema.optional(),
});
export type DuplicatePageInput = z.infer<typeof duplicatePageSchema>;

export const savePageDraftSchema = z.strictObject({
  document: builderDocumentJsonSchema.describe(
    'Complete canvas widget document or raw HTML with editorKind "html".',
  ),
  /** `draft_revision` the client edited; mismatch → 409 `stale_draft`. */
  base_revision: z
    .number()
    .int()
    .nonnegative()
    .describe('Current draft_revision from get_page. A mismatch returns 409 stale_draft.'),
});
export type SavePageDraftInput = z.infer<typeof savePageDraftSchema>;

export const savePageDraftResponseSchema = z.object({
  draft_revision: z.number().int(),
  ...saveDiagnosticsShape,
});

const draftNodeId = z.string().min(1).max(64);
const draftNode = z
  .record(z.string(), z.unknown())
  .describe('Canvas node with an id, type, optional settings, styles and children.');
const draftDestination = {
  parent_id: draftNodeId
    .nullable()
    .describe('Container or popup node ID, or null for the document root.'),
  index: z
    .number()
    .int()
    .nonnegative()
    .describe('Zero-based position in the destination after any move.'),
};
const draftOpSchema = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('update_node'),
      node_id: draftNodeId,
      settings: z.record(z.string(), z.unknown()).optional(),
      styles: z
        .array(z.record(z.string(), z.unknown()))
        .max(10)
        .optional()
        .describe('Style variants { breakpoint, state, props } to replace.'),
    })
    .refine(
      (value) => value.settings !== undefined || value.styles !== undefined,
      'Supply settings or styles.',
    ),
  z.strictObject({ kind: z.literal('insert_node'), node: draftNode, ...draftDestination }),
  z.strictObject({ kind: z.literal('move_node'), node_id: draftNodeId, ...draftDestination }),
  z.strictObject({ kind: z.literal('remove_node'), node_id: draftNodeId }),
  z.strictObject({ kind: z.literal('replace_node'), node_id: draftNodeId, node: draftNode }),
  z.strictObject({ kind: z.literal('patch_tokens'), patch: z.record(z.string(), z.string()) }),
]);
export const updatePageDraftSchema = z.strictObject({
  base_revision: savePageDraftSchema.shape.base_revision,
  ops: z
    .array(draftOpSchema)
    .min(1)
    .max(50)
    .describe('Edits applied in order and saved atomically.'),
});
export type UpdatePageDraftInput = z.infer<typeof updatePageDraftSchema>;
export const updatePageDraftResponseSchema = savePageDraftResponseSchema.extend({
  warnings: z.array(pageWarningSchema),
});

export const pageVersionSchema = z.object({
  id: idSchema,
  version: z.number().int(),
  note: z.string().nullable(),
  published_at: timestampSchema,
  published_by: z.string().nullable(),
});
export type PageVersion = z.infer<typeof pageVersionSchema>;

export const restorePageVersionSchema = z.strictObject({
  base_revision: savePageDraftSchema.shape.base_revision.optional(),
});

export const publishPageSchema = restorePageVersionSchema.extend({
  note: z
    .string()
    .trim()
    .max(500)
    .optional()
    .describe('Note stored in the published version history.'),
});
export type PublishPageInput = z.infer<typeof publishPageSchema>;

export const publishPageResponseSchema = z.object({
  page: landingPageSchema,
  version: pageVersionSchema,
  warnings: z.array(pageWarningSchema),
});

export const pagePreviewSchema = z.object({ html: z.string() });

/** What the importer could not carry over: shown to the user after `POST /pages/import`. */
export const pageImportWarningsSchema = z.object({
  /** Embeds still pointing at the source installation's forms, event types, checkouts and videos. */
  relink: z.object({
    forms: z.number().int(),
    bookings: z.number().int(),
    checkouts: z.number().int(),
    videos: z.number().int(),
  }),
  /** Images listed in the export but missing or invalid in the archive (file names). */
  media_missing: z.array(z.string()),
  /** Images the export left out (over the size cap or missing at the source). */
  media_skipped: z.array(z.string()),
  /** New path when the original one was taken, else null. */
  path_renamed: z.string().nullable(),
  /** The source page reported to a specific analytics site: reset to auto. */
  analytics_disconnected: z.boolean(),
});
export type PageImportWarnings = z.infer<typeof pageImportWarningsSchema>;

export const importPageResponseSchema = z.object({
  page: landingPageDetailSchema,
  /** Images added to the library (the rest were already there, matched by content). */
  media_imported: z.number().int(),
  media_reused: z.number().int(),
  warnings: pageImportWarningsSchema,
});
export type ImportPageResponse = z.infer<typeof importPageResponseSchema>;

// --------------------------------------------------------- saved sections

export const savedSectionSchema = z.object({
  id: idSchema,
  name: z.string(),
  category: z.string().nullable(),
  /** One builder `ElementNode` (usually a container). */
  node: z.record(z.string(), z.unknown()),
  created_at: timestampSchema,
  updated_at: timestampSchema,
});
export type SavedSection = z.infer<typeof savedSectionSchema>;

export const createSavedSectionSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  category: z.string().trim().max(100).nullable().optional(),
  node: z.record(z.string(), z.unknown()),
});
export type CreateSavedSectionInput = z.infer<typeof createSavedSectionSchema>;

export const updateSavedSectionSchema = z.strictObject({
  name: z.string().trim().min(1).max(200).optional(),
  category: z.string().trim().max(100).nullable().optional(),
  node: z.record(z.string(), z.unknown()).optional(),
});
export type UpdateSavedSectionInput = z.infer<typeof updateSavedSectionSchema>;

// ------------------------------------------------------ canvas clipboard

/** Max entries kept per user; entries also expire after 24 hours. */
export const CLIPBOARD_MAX_ITEMS = 20;
export const CLIPBOARD_TTL_MS = 24 * 60 * 60 * 1000;

export const clipboardItemSchema = z.object({
  id: idSchema,
  label: z.string(),
  /** True when every root block of a page was copied. */
  whole_page: z.boolean(),
  source_page_name: z.string(),
  /** Builder `ElementNode`s as copied (ids are regenerated on paste). */
  nodes: z.array(z.record(z.string(), z.unknown())),
  created_at: timestampSchema,
});
export type ClipboardItem = z.infer<typeof clipboardItemSchema>;

export const createClipboardItemSchema = z.strictObject({
  label: z.string().trim().min(1).max(200),
  whole_page: z.boolean().optional(),
  source_page_name: z.string().max(300).optional(),
  nodes: z.array(z.record(z.string(), z.unknown())).min(1).max(500),
});
export type CreateClipboardItemInput = z.infer<typeof createClipboardItemSchema>;

// ------------------------------------------------------------------ media

export const MEDIA_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml'] as const;
export const MEDIA_MAX_BYTES = 10 * 1024 * 1024;
/** Videos (container backgrounds, Video widget): streamed to R2, never buffered. */
export const MEDIA_VIDEO_TYPES = ['video/mp4', 'video/webm'] as const;
export const MEDIA_VIDEO_MAX_BYTES = 50 * 1024 * 1024;

/** Any other file of the library, sent in parts (R2 needs equal parts of at least 5 MB, except the last). */
export const MEDIA_FILE_MAX_BYTES = 500 * 1024 * 1024;
export const MEDIA_PART_BYTES = 10 * 1024 * 1024;
/** Deleted files can be restored for this long, then they leave the storage. */
export const MEDIA_TRASH_DAYS = 30;

export const mediaFileSchema = z.object({
  id: idSchema,
  filename: z.string(),
  content_type: z.string(),
  size: z.number().int(),
  /** Public URL on the edge: `<EDGE_ORIGIN>/m/<slug>/<file>` (store this in image controls). */
  url: z.string(),
  /** Authenticated URL for the SPA: `/api/v2/t/<slug>/media/<id>/content`. */
  preview_url: z.string(),
  created_at: timestampSchema,
  /** Set in the trash: the file is no longer served and is removed for good after 30 days. */
  deleted_at: timestampSchema.nullable(),
  /** Folder in the Files section (null = unfiled). Moving a file never changes its URL. */
  folder_id: idSchema.nullable(),
});
export type MediaFile = z.infer<typeof mediaFileSchema>;

export const listMediaQuerySchema = z.object({
  ...listQuery,
  q: z.string().trim().max(200).optional().describe('Part of the file name.'),
  type: z.enum(['image', 'video', 'audio', 'document']).optional().describe('`document`: everything else.'),
  status: z.enum(['active', 'deleted']).optional(),
  ...folderFilterQuery,
  folder_id: folderFilterQuery.folder_id.describe('Folder ID, or none for unfiled files.'),
});
export type ListMediaQuery = z.infer<typeof listMediaQuerySchema>;

const mediaFolderIdSchema = idSchema.optional().describe('Folder of the Files section to put the file in. Omit for unfiled.');

export const importMediaSchema = z.object({
  url: z.url().max(2048).describe('Public address of the image to copy.'),
  folder_id: mediaFolderIdSchema,
});
export type ImportMediaInput = z.infer<typeof importMediaSchema>;

const mediaFilenameSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .describe('File name to display in the workspace media library.');

export const uploadMediaQuerySchema = z.object({ filename: mediaFilenameSchema, folder_id: mediaFolderIdSchema });

export const updateMediaSchema = z.strictObject({ filename: mediaFilenameSchema });
export type UpdateMediaInput = z.infer<typeof updateMediaSchema>;

const uploadFileSchema = z
  .string()
  .regex(/^[0-9A-HJKMNP-TV-Z]{26}\.[a-z0-9]{2,5}$/)
  .describe('`file` from the start of the upload.');
const uploadIdSchema = z.string().min(1).max(1024);
const partNumberSchema = z.number().int().min(1).max(Math.ceil(MEDIA_FILE_MAX_BYTES / MEDIA_PART_BYTES));

export const createMediaUploadSchema = z.strictObject({
  filename: mediaFilenameSchema,
  size: z.number().int().min(1).max(MEDIA_FILE_MAX_BYTES),
});
export const mediaUploadSchema = z.object({
  file: uploadFileSchema,
  upload_id: uploadIdSchema,
  part_size: z.number().int(),
});
export type MediaUpload = z.infer<typeof mediaUploadSchema>;

export const mediaUploadParamSchema = z.object({ file: uploadFileSchema });
export const mediaPartParamSchema = z.object({
  file: uploadFileSchema,
  part: z.coerce.number().pipe(partNumberSchema),
});
export const mediaUploadQuerySchema = z.object({ upload_id: uploadIdSchema });

export const mediaPartSchema = z.object({ part: partNumberSchema, etag: z.string().min(1).max(200) });
export type MediaPart = z.infer<typeof mediaPartSchema>;

export const completeMediaUploadSchema = z.strictObject({
  upload_id: uploadIdSchema,
  filename: mediaFilenameSchema,
  parts: z.array(mediaPartSchema).min(1).max(Math.ceil(MEDIA_FILE_MAX_BYTES / MEDIA_PART_BYTES)),
  folder_id: idSchema
    .optional()
    .describe('Folder of the Files section to put the file in. Omit for unfiled; a folder deleted during the upload leaves the file unfiled.'),
});
