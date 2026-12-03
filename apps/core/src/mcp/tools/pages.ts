export const pageValidationSpec = {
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

export const pageDraftOpsSpec = {
  name: 'update_page_draft',
  operation: 'POST /pages/{id}/draft/ops',
  title: 'Edit nodes in a canvas page draft',
  hint: 'Use get_page with draft: "outline", follow any outline_cursor and copy exact node IDs and draft_revision. Send 1–50 ordered edits with base_revision. Returns draft_revision and warnings. On 409, re-read the draft, reapply your changes and save. On 423, stop and tell the user who holds the lock.',
} as const;
