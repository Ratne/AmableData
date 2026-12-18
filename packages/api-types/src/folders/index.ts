import { z } from 'zod';
import { idSchema, timestampSchema } from '../crm/common';

/**
 * Folders used to archive automations, landing pages, email templates and files (one tree per kind).
 * A folder lives in the Durable Object that owns its items; items carry a
 * nullable `folder_id` (null = unfiled).
 */

/** Root folders have depth 1; a subtree can never go deeper than this. */
export const FOLDER_MAX_DEPTH = 5;
/** Items per move request (the store writes them in chunks under the 100-parameter limit). */
export const FOLDER_MOVE_MAX_ITEMS = 500;
export const FOLDER_NAME_MAX = 120;
export const FOLDER_SLUG_MAX = 60;

export const FOLDER_KINDS = ['automation', 'page', 'email_template', 'media'] as const;
export const folderKindSchema = z.enum(FOLDER_KINDS);
export type FolderKind = z.infer<typeof folderKindSchema>;

export const folderSchema = z.object({
  id: idSchema,
  kind: folderKindSchema,
  parent_id: idSchema.nullable(),
  name: z.string(),
  position: z.number().int(),
  /** 1 for root folders. */
  depth: z.number().int(),
  /** Items directly in this folder. */
  item_count: z.number().int(),
  /** Items in this folder and every subfolder. */
  total_count: z.number().int(),
  /** Landing page folders: the folder has its own CSS or head/footer HTML. */
  has_code: z.boolean(),
  /** Landing page folders: domain of the pages in this folder and its subfolders. */
  host: z.string().nullable(),
  /** Landing page folders: path segment this subfolder adds to its pages ('' = none). */
  slug: z.string(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
});
export type Folder = z.infer<typeof folderSchema>;

export const folderTreeSchema = z.object({
  /** Every folder of the kind, parents before children, siblings by position then name. */
  data: z.array(folderSchema),
  /** Items without a folder. */
  unfiled_count: z.number().int(),
  /** Every item of the kind. */
  total_count: z.number().int(),
  max_depth: z.number().int(),
});
export type FolderTree = z.infer<typeof folderTreeSchema>;

/** Landing page folders: accepts the address changes of a 409 `address_change`. */
const confirmAddressChange = {
  confirm_address_change: z
    .string()
    .max(64)
    .optional()
    .describe(
      'Landing pages only: the `confirm` value of the 409 address_change answer, to change the address of published pages.',
    ),
};

const folderNameSchema = z.string().trim().min(1).max(FOLDER_NAME_MAX);

export const createFolderSchema = z.strictObject({
  name: folderNameSchema,
  /** Omitted or null: a root folder. */
  parent_id: idSchema.nullable().optional(),
});
export type CreateFolderInput = z.infer<typeof createFolderSchema>;

/** Rename and/or move (reparent, reorder) a folder. */
export const updateFolderSchema = z.strictObject({
  name: folderNameSchema.optional(),
  /** null moves the folder to the root. */
  parent_id: idSchema.nullable().optional(),
  /** Index among the new siblings (0 = first); omitted when moving = last. */
  position: z.number().int().min(0).max(100_000).optional(),
  ...confirmAddressChange,
});
export type UpdateFolderInput = z.infer<typeof updateFolderSchema>;

export const folderIdParamSchema = z.object({ id: idSchema });

export const deleteFolderQuerySchema = z.object({
  /**
   * `empty` (default) refuses a folder that still has subfolders or items;
   * `move_to_parent` moves them into the parent folder (or the root) first.
   */
  mode: z.enum(['empty', 'move_to_parent']).default('empty'),
  ...confirmAddressChange,
});
export type DeleteFolderQuery = z.infer<typeof deleteFolderQuerySchema>;

export const deleteFolderResultSchema = z.object({
  id: idSchema,
  deleted: z.literal(true),
  moved_folders: z.number().int(),
  moved_items: z.number().int(),
});
export type DeleteFolderResult = z.infer<typeof deleteFolderResultSchema>;

export const moveFolderItemsSchema = z.strictObject({
  ids: z.array(idSchema).min(1).max(FOLDER_MOVE_MAX_ITEMS),
  /** Target folder; null = unfiled. */
  folder_id: idSchema.nullable(),
  ...confirmAddressChange,
});
export type MoveFolderItemsInput = z.infer<typeof moveFolderItemsSchema>;

export const moveFolderItemsResultSchema = z.object({
  folder_id: idSchema.nullable(),
  moved: z.number().int(),
  /** Requested ids that do not exist (or are deleted): left untouched. */
  missing: z.array(idSchema),
});
export type MoveFolderItemsResult = z.infer<typeof moveFolderItemsResultSchema>;

/** Max length of each code field. */
export const FOLDER_CODE_MAX = 100_000;
const folderCodeFields = {
  css: z.string().max(FOLDER_CODE_MAX),
  /** HTML added before `</head>` (scripts, styles, meta). */
  head: z.string().max(FOLDER_CODE_MAX),
  /** HTML added before `</body>`. */
  footer: z.string().max(FOLDER_CODE_MAX),
};

/** CSS and head/footer HTML shared by the landing pages of a folder and its subfolders. */
export const pageFolderCodeSchema = z.object({
  folder_id: idSchema,
  ...folderCodeFields,
  updated_at: timestampSchema,
  /** Parent folders with code, root first: theirs is applied before this one. */
  inherited: z.array(z.object({ folder_id: idSchema, name: z.string(), ...folderCodeFields })),
});
export type PageFolderCode = z.infer<typeof pageFolderCodeSchema>;

/** Omitted fields are left unchanged; an empty string clears one. */
export const folderCodeInputSchema = z.strictObject(folderCodeFields).partial();
export type FolderCodeInput = z.infer<typeof folderCodeInputSchema>;

/** Where the pages of a folder live: the domain of the nearest folder that has one, itself included. */
export interface FolderSite {
  readonly folder: { readonly id: string; readonly name: string };
  readonly host: string;
  /** Path segments added by the subfolders in between, e.g. `/spring` ('' = none). */
  readonly prefix: string;
}

type SiteFolder = Pick<Folder, 'id' | 'name' | 'parent_id' | 'host' | 'slug'>;

export function folderSite(
  byId: ReadonlyMap<string, SiteFolder>,
  folderId: string | null,
): FolderSite | null {
  let prefix = '';
  const seen = new Set<string>();
  for (let id = folderId; id !== null && !seen.has(id);) {
    seen.add(id);
    const folder = byId.get(id);
    if (folder === undefined) return null;
    if (folder.host !== null) {
      return { folder: { id: folder.id, name: folder.name }, host: folder.host, prefix };
    }
    if (folder.slug !== '') prefix = `/${folder.slug}${prefix}`;
    id = folder.parent_id;
  }
  return null;
}

/** Path of a page in a folder; one already under the folder's path is kept as it is. */
export function pathInFolder(prefix: string, path: string): string {
  if (prefix === '' || path === prefix || path.startsWith(`${prefix}/`)) return path;
  return path === '/' ? prefix : prefix + path;
}

/** Segment for a folder name: `Corsi d'estate` → `corsi-d-estate`. */
export function folderSlug(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, FOLDER_SLUG_MAX)
    .replace(/^-+|-+$/g, '');
}

/** Query filter shared by the item lists (`/automations`, `/pages`). */
export const folderFilterQuery = {
  /** A folder id, or `none` for unfiled items. Omitted: every item. */
  folder_id: z.union([z.literal('none'), idSchema]).optional(),
  /** With a folder id: also items in its subfolders. */
  include_subfolders: z.enum(['true', 'false']).optional(),
};
