import type { FolderCodeInput, PageFolderCode } from '@amable/api-types';
import type { FolderCode } from '@amable/builder';
import type { CrmContext } from '../crm/context';
import { notFound } from '../crm/errors';
import { toIso } from '../crm/util';

/**
 * CSS and head/footer HTML shared by the pages of a folder. It is read when the
 * page is served, not stored in the published version: a change (or a page moved
 * to another folder) reaches live pages without publishing them again.
 */

interface CodeRow {
  id: string;
  parent_id: string | null;
  name: string;
  css: string;
  head_html: string;
  footer_html: string;
  updated_at: number;
}

/** The folder and its ancestors, root first; stops on missing or cyclic parents. */
function chain(ctx: CrmContext, folderId: string | null): CodeRow[] {
  const out: CodeRow[] = [];
  const seen = new Set<string>();
  for (let id = folderId; id !== null && !seen.has(id);) {
    seen.add(id);
    const row = ctx.db.all<CodeRow>(
      `SELECT id, parent_id, name, css, head_html, footer_html, updated_at FROM folders WHERE id = ? AND kind = 'page'`,
      id,
    )[0];
    if (row === undefined) break;
    out.unshift(row);
    id = row.parent_id;
  }
  return out;
}

const code = (row: CodeRow): FolderCode => ({
  css: row.css,
  head: row.head_html,
  footer: row.footer_html,
});

const hasCode = (c: FolderCode): boolean => c.css + c.head + c.footer !== '';

/** Whitespace only counts as empty, so `has_code` can be a plain SQL comparison. */
const clean = (value: string): string => (value.trim() === '' ? '' : value);

/** Code applied to the pages of a folder, root first. */
export function effectiveFolderCode(ctx: CrmContext, folderId: string | null): FolderCode[] {
  return chain(ctx, folderId).map(code).filter(hasCode);
}

export function getFolderCode(ctx: CrmContext, input: { id: string }): PageFolderCode {
  const rows = chain(ctx, input.id);
  const row = rows.pop();
  if (row === undefined) throw notFound('folder', input.id);
  return {
    folder_id: row.id,
    ...code(row),
    updated_at: toIso(row.updated_at),
    inherited: rows
      .map((parent) => ({ folder_id: parent.id, name: parent.name, ...code(parent) }))
      .filter(hasCode),
  };
}

export function setFolderCode(
  ctx: CrmContext,
  input: { id: string; data: FolderCodeInput },
): PageFolderCode {
  const current = getFolderCode(ctx, input);
  const next = { ...current, ...input.data };
  ctx.db.run(
    `UPDATE folders SET css = ?, head_html = ?, footer_html = ?, updated_at = ? WHERE id = ? AND kind = 'page'`,
    clean(next.css),
    clean(next.head),
    clean(next.footer),
    ctx.now(),
    input.id,
  );
  return getFolderCode(ctx, input);
}
