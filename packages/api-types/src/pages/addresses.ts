import { z } from 'zod';
import { idSchema } from '../crm/common';
import { FOLDER_SLUG_MAX, folderSchema } from '../folders/index';
import { pageHostSchema } from './index';

/**
 * Addresses of the landing pages in folders with a domain: the domain and the
 * path segments of the folders change the address of every page inside.
 */

/** Pages and conflicts listed in an answer; `total` counts them all. */
export const ADDRESS_CHANGES_LISTED = 50;

export const pageAddressSchema = z.object({
  /** null: the `/p/<slug>` address of the workspace. */
  host: z.string().nullable(),
  path: z.string(),
});
export type PageAddress = z.infer<typeof pageAddressSchema>;

export const addressWarningSchema = z.object({
  /**
   * `form_domains` / `checkout_domains`: its allowed domains leave the new domain out;
   * `form_turnstile`: the new domain must be added to the Turnstile widget;
   * `canonical`: the page still names its old address as canonical;
   * `analytics_domains`: the analytics site does not accept the new domain;
   * `conversion_rule`: the rule counts visits to the old path.
   */
  kind: z.enum([
    'form_domains',
    'checkout_domains',
    'form_turnstile',
    'canonical',
    'analytics_domains',
    'conversion_rule',
  ]),
  id: z.string(),
  name: z.string(),
  host: z.string(),
});
export type AddressWarning = z.infer<typeof addressWarningSchema>;

export const addressChangesSchema = z.object({
  /** Pages whose address changes. */
  total: z.number().int(),
  /** Of those, the published ones. */
  live: z.number().int(),
  changes: z.array(
    z.object({
      page_id: idSchema,
      title: z.string(),
      from: pageAddressSchema,
      to: pageAddressSchema,
      live: z.boolean(),
    }),
  ),
  /** Addresses a page cannot take; nothing is saved while there are any. */
  conflicts: z.array(
    z.object({
      page_id: idSchema,
      title: z.string(),
      address: pageAddressSchema,
      reason: z.enum(['taken', 'reserved', 'too_long', 'outside_paths']),
      /** `taken`: title of the page that has it. */
      taken_by: z.string().nullable(),
    }),
  ),
  warnings: z.array(addressWarningSchema),
  /** Send it back to accept these changes; it no longer matches when the pages change meanwhile. */
  confirm: z.string(),
});
export type AddressChanges = z.infer<typeof addressChangesSchema>;

export const folderAddressInputSchema = z.strictObject({
  host: pageHostSchema
    .nullable()
    .optional()
    .describe(
      'Connected app domain of the folder, or null to remove it (its pages keep their address).',
    ),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .max(FOLDER_SLUG_MAX)
    .regex(/^([a-z0-9]+(-[a-z0-9]+)*)?$/, 'letters, digits and - only')
    .optional()
    .describe(
      'Path segment a subfolder of a folder with a domain adds to its pages; empty for none.',
    ),
  dry_run: z.boolean().optional().describe('Only answer what would change.'),
  confirm_address_change: z
    .string()
    .max(64)
    .optional()
    .describe('The `confirm` value of the preview; required when published pages change address.'),
});
export type FolderAddressInput = z.infer<typeof folderAddressInputSchema>;

export const folderAddressResultSchema = z.object({
  folder: folderSchema,
  applied: z.boolean(),
  addresses: addressChangesSchema,
});
export type FolderAddressResult = z.infer<typeof folderAddressResultSchema>;
