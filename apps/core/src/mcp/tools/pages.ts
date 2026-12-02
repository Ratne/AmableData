export const pageValidationSpec = {
  name: 'validate_page',
  operation: 'POST /pages/validate',
  title: 'Validate a page document or saved draft',
  hint: 'Supply document or page_id. Returns valid, errors, warnings and stats (nodes, depth, bytes, fonts, embeds, has_raw_html). Warnings include the control path and repair hint. Does not save or preview the page.',
} as const;
