import { liquidVariablePaths } from '@amable/email-render';
import { MailError, parseJson, type MailDeps } from './context';
import { getSnippet, getTemplate } from './library';
import { compileDocument, snippetKeysOf } from './render';

const LIVE_BROADCAST = "b.status IN ('scheduled', 'sending', 'paused') AND b.deleted_at IS NULL";

export function templateWithUsage(deps: MailDeps, input: { id: string }) {
  const template = getTemplate(deps, input);
  const broadcasts = deps.db.all<{ broadcast_id: string; name: string }>(
    `SELECT b.id AS broadcast_id, b.name FROM mail_broadcasts b
      WHERE ${LIVE_BROADCAST} AND b.body IS NULL AND b.template_id = ? ORDER BY b.id`,
    input.id,
  );
  return { ...template, used_by: { broadcasts } };
}

interface Source {
  id: string;
  name: string;
  body: string;
  subject: string;
}

const SOURCE_BATCH_SIZE = 16;

function* sourceRows(deps: MailDeps, query: string, ...filters: string[]): Generator<Source> {
  let after = '';
  for (;;) {
    const rows = deps.db.all<Source>(query, after, ...filters, SOURCE_BATCH_SIZE);
    yield* rows;
    if (rows.length < SOURCE_BATCH_SIZE) return;
    after = rows[rows.length - 1]!.id;
  }
}

/** A broadcast may replace a template subject while still using the same body. */
export function snippetMatcher(source: Pick<Source, 'body' | 'subject'>, key: string): ((subject: string) => boolean) | null {
  try {
    const compiled = compileDocument({
      body: parseJson<Record<string, unknown>>(source.body, {}),
      subject: source.subject,
      footerAddress: null,
      brand: null,
    });
    const path = `snippets.${key}`;
    const bodyHasKey = snippetKeysOf({ ...compiled, subjectTemplate: '' }).includes(key);
    const bodyUsesKey = [compiled.htmlTemplate, compiled.textTemplate].some((text) =>
      liquidVariablePaths(text).includes(path),
    );
    return (subject) => {
      const subjectTemplate = subject.replace(/[\r\n]+/g, ' ').trim();
      const subjectOnly = { ...compiled, htmlTemplate: '', textTemplate: '', subjectTemplate };
      if (!bodyHasKey && !snippetKeysOf(subjectOnly).includes(key)) return false;
      try {
        return bodyUsesKey || liquidVariablePaths(subjectTemplate).includes(path);
      } catch {
        return false;
      }
    };
  } catch (error) {
    if (error instanceof MailError && error.code !== 'invalid_content') throw error;
    // Only report references in source that can be compiled and parsed.
    return null;
  }
}

export function snippetWithUsage(deps: MailDeps, input: { id: string }) {
  const snippet = getSnippet(deps, input);
  const path = `snippets.${snippet.key}`;
  type BroadcastUse = { broadcast_id: string; name: string };
  type LinkedBroadcast = BroadcastUse & { template_id: string; subject: string };
  const linked = new Map<string, LinkedBroadcast[]>();
  const overridden = new Set<string>();
  for (const row of deps.db.all<LinkedBroadcast>(
    `SELECT b.id AS broadcast_id, b.name, b.template_id, b.subject FROM mail_broadcasts b
      WHERE ${LIVE_BROADCAST} AND b.body IS NULL AND b.template_id IS NOT NULL`,
  )) {
    const siblings = linked.get(row.template_id);
    if (siblings === undefined) linked.set(row.template_id, [row]);
    else siblings.push(row);
    if (row.subject.includes(path)) overridden.add(row.template_id);
  }

  const templates: { template_id: string; name: string }[] = [];
  const broadcasts: BroadcastUse[] = [];
  for (const source of sourceRows(
    deps,
    `SELECT id, name, body, subject FROM mail_templates WHERE id > ? AND deleted_at IS NULL
      AND (instr(body, ?) > 0 OR instr(subject, ?) > 0 OR id IN (SELECT value FROM json_each(?)))
      ORDER BY id LIMIT ?`,
    path,
    path,
    JSON.stringify([...overridden]),
  )) {
    const matches = snippetMatcher(source, snippet.key);
    if (matches === null) continue;
    const bodyCandidate = source.body.includes(path);
    const defaultMatch =
      (bodyCandidate || source.subject.includes(path)) && matches(source.subject);
    if (defaultMatch) templates.push({ template_id: source.id, name: source.name });

    const subjectMatches = new Map([[source.subject, defaultMatch]]);
    for (const { broadcast_id, name, subject } of linked.get(source.id) ?? []) {
      const effectiveSubject = subject === '' ? source.subject : subject;
      let used = subjectMatches.get(effectiveSubject);
      if (used === undefined) {
        used = (bodyCandidate || effectiveSubject.includes(path)) && matches(effectiveSubject);
        subjectMatches.set(effectiveSubject, used);
      }
      if (used) broadcasts.push({ broadcast_id, name });
    }
  }

  for (const source of sourceRows(
    deps,
    `SELECT b.id, b.name, b.body, b.subject FROM mail_broadcasts b
      WHERE b.id > ? AND ${LIVE_BROADCAST} AND b.body IS NOT NULL
        AND (instr(b.body, ?) > 0 OR instr(b.subject, ?) > 0)
      ORDER BY b.id LIMIT ?`,
    path,
    path,
  )) {
    if (snippetMatcher(source, snippet.key)?.(source.subject)) {
      broadcasts.push({ broadcast_id: source.id, name: source.name });
    }
  }
  broadcasts.sort(({ broadcast_id: a }, { broadcast_id: b }) => (a < b ? -1 : a > b ? 1 : 0));
  return { ...snippet, used_by: { broadcasts, templates } };
}
