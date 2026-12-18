const pageValidationSpec = {
  name: 'validate_page',
  operation: 'POST /pages/validate',
  title: 'Validate a page document or saved draft',
  hint: 'Supply document or page_id. Returns valid, errors, warnings and stats (nodes, depth, bytes, fonts, embeds, has_raw_html). Warnings include the control path and repair hint. Does not save or preview the page.',
} as const;

/** Keep the write receipt readable when the masked JSON exceeds the MCP output budget. */
export function compactPageWriteResult(maskedJson: string, maxChars: number): string | undefined {
  const result: unknown = JSON.parse(maskedJson);
  if (result === null || typeof result !== 'object' || !('draft_revision' in result)) return;
  const { draft, ...metadata } = result as Record<string, unknown>;
  const warnings = Array.isArray(metadata['warnings']) ? metadata['warnings'] : undefined;
  const omitted = { draft: draft !== undefined, warnings: 0 };
  const receipt = {
    ...metadata,
    truncated: true,
    omitted,
    note: 'Use get_page with the page ID or open the page editor for the full draft. Use validate_page with page_id for current authoring warnings.',
  };
  let serialized = JSON.stringify(receipt);
  while (serialized.length > maxChars) {
    if (!warnings?.length) return;
    warnings.pop();
    omitted.warnings++;
    serialized = JSON.stringify(receipt);
  }
  return serialized;
}

export const pageResultTruncationNote =
  'Read the draft with draft: "outline", pass outline_page.next_cursor as outline_cursor, then use an exact node_id to read a canvas subtree. Use draft: "none" for metadata.';

const pageDraftOpsSpec = {
  name: 'update_page_draft',
  operation: 'POST /pages/{id}/draft/ops',
  title: 'Edit nodes in a canvas page draft',
  hint: 'Use get_page with draft: "outline", follow any outline_cursor and copy exact node IDs and draft_revision. Send 1–50 ordered edits with base_revision. Returns draft_revision and warnings. On 409, re-read the draft, reapply your changes and save. On 423, stop and tell the user who holds the lock.',
} as const;

const stale =
  'On 409 stale_draft, re-read the draft, re-apply your changes, then save at the new draft_revision.';
const locked = 'On 423 locked, stop and tell the user who holds the edit lock.';

export const pageTools = [
  { name: 'list_pages', operation: 'GET /pages', title: 'List landing pages' },
  pageValidationSpec,
  {
    name: 'create_page',
    operation: 'POST /pages',
    title: 'Create a landing page (draft)',
    hint: 'Use describe_page_builder and validate_page before saving a canvas or HTML document. Without a document the page starts with one empty container. In a folder with a domain, the domain and the folder path are added to path. Returns the page ID and draft_revision.',
  },
  {
    name: 'get_page',
    operation: 'GET /pages/{id}',
    title: 'Get a landing page with its draft',
    hint: 'Use draft_revision for the next save. For large drafts, request draft: "outline". Follow outline_page.next_cursor as outline_cursor to read the remaining nodes. Use node_id with an exact ID for a subtree, or draft: "none" for metadata. If the outline cursor is stale, restart without it.',
  },
  {
    name: 'update_page',
    operation: 'PATCH /pages/{id}',
    title: 'Update title, path, domain, SEO or settings of a page',
    hint:
      'Changes to path and host affect a published page immediately and require publish; its old address redirects to the new one. In a folder with a domain, host comes from the folder. Title, SEO and settings take effect on the next publish. Use the returned draft_revision for the next save or publish. ' +
      locked,
  },
  {
    name: 'save_page_draft',
    operation: 'PUT /pages/{id}/draft',
    title: 'Replace the draft document of a page',
    hint:
      'Send the whole canvas or HTML document. Use update_page_draft to change only selected canvas nodes. ' +
      stale +
      ' ' +
      locked,
  },
  {
    name: 'preview_page',
    operation: 'GET /pages/{id}/preview',
    title: 'Rendered HTML of the draft',
    hint: 'Returns draft HTML for a sandboxed iframe. Drafts touched by a key without outbound preview only workspace assets.',
  },
  pageDraftOpsSpec,
  {
    name: 'publish_page',
    operation: 'POST /pages/{id}/publish',
    title: 'Publish the draft of a page',
    hint:
      'Ask the user for approval. External browser resources and native Form, Booking, and Checkout widgets require outbound in addition to publish. The default fonts load Google Fonts. Set tokens.fontHeading and tokens.fontBody to empty strings to use system fonts. Supply the reviewed draft_revision as base_revision. Returns page.public_url and the new version. ' +
      stale +
      ' ' +
      locked,
  },
  {
    name: 'unpublish_page',
    operation: 'POST /pages/{id}/unpublish',
    title: 'Take a landing page offline',
    hint:
      'Ask the user for approval. Returns the page with draft status. The draft and published versions remain available. ' +
      locked,
  },
  {
    name: 'list_page_versions',
    operation: 'GET /pages/{id}/versions',
    title: 'List the published versions of a page',
    hint: 'Returns version IDs and publication metadata, newest first.',
  },
  {
    name: 'restore_page_version',
    operation: 'POST /pages/{id}/versions/{versionId}/restore',
    title: 'Restore a page draft from a published version',
    hint:
      'Overwrites the draft. Pass its current draft_revision as base_revision. Ask for approval and publish_page separately to make the restored document live. ' +
      stale +
      ' ' +
      locked,
  },
  {
    name: 'duplicate_page',
    operation: 'POST /pages/{id}/duplicate',
    title: 'Copy a page into a new draft',
    hint: 'Copies the draft, SEO, settings, host and folder. Optionally supply a title or a new path. Returns the new page ID and draft_revision.',
  },
  { name: 'list_media', operation: 'GET /media', title: 'List library files' },
  {
    name: 'upload_media',
    operation: 'PUT /media',
    title: 'Upload an image for the pages',
    hint: 'Returns url for a media control ({ url }) or an HTML <img src>. Use small files: MCP has a 4 MiB request cap including base64 and JSON overhead.',
  },
] as const;
