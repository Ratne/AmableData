import type { FilterGroup, ValidationIssue } from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import { loadFieldDefs } from '../crm/custom-fields/repo';
import { chunks, placeholders } from '../crm/db/sql';
import { CrmError } from '../crm/errors';
import { compileSearchQuery } from '../crm/search/query-builder';

const referenceSources = {
  tag: ['crm_tags', 'id', ''],
  form: ['form_forms', 'id', ''],
  product: ['crm_products', 'id', ''],
  checkout: ['crm_checkouts', 'id', ''],
  pipeline: ['crm_pipelines', 'id', ''],
  sales_group: ['crm_sales_groups', 'id', 'AND enabled = 1'],
  stage: ['crm_pipeline_stages', 'id', ''],
  event_type: ['booking_event_types', 'id', ''],
  custom_field: ['crm_custom_fields', 'key', "AND entity = 'contact'"],
  signature_template: ['esign_templates', 'id', ''],
  course: ['courses', 'id', ''],
  course_lesson: ['course_lessons', 'id', ''],
  video: ['videos', 'id', ''],
  // Kept in the settings of each video, not in a table.
  video_moment: [
    `videos, json_each(videos.definition, '$.moments') AS item`,
    `json_extract(item.value, '$.id')`,
    '',
  ],
  video_cta: [
    `videos, json_each(videos.definition, '$.ctas') AS item`,
    `json_extract(item.value, '$.id')`,
    '',
  ],
} as const;

export type CrmReferenceKind = keyof typeof referenceSources;
export type CrmReferenceIds = Partial<Record<CrmReferenceKind, string[]>>;
export interface DecisionFilterCheck {
  node_id: string;
  path: string;
  filter: FilterGroup;
}
type FilterMatch = boolean | 'not_evaluated';

export function automationValidationData(
  ctx: CrmContext,
  input: {
    references: CrmReferenceIds;
    filters: DecisionFilterCheck[];
    mappedCustomFields?: Array<{ key: string; path: string; node_id: string }>;
    match?: { filter: FilterGroup; contact_id: string; score?: number };
    protectedDates?: true;
  },
): {
  found: CrmReferenceIds;
  filterIssues: ValidationIssue[];
  match?: FilterMatch;
  protectedDates?: string[];
} {
  const found: CrmReferenceIds = {};
  for (const kind of Object.keys(referenceSources) as CrmReferenceKind[]) {
    const ids = input.references[kind];
    if (ids === undefined) continue;
    const [table, column, predicate] = referenceSources[kind];
    found[kind] = chunks(ids).flatMap((chunk) =>
      ctx.db
        .all<{ id: string }>(
          `SELECT ${column} AS id FROM ${table} WHERE deleted_at IS NULL ${predicate} AND ${column} IN (${placeholders(chunk.length)})`,
          ...chunk,
        )
        .map(({ id }) => id),
    );
  }
  const filterIssues: ValidationIssue[] = [];
  if (input.mappedCustomFields?.length) {
    const allowed = new Set(
      loadFieldDefs(ctx, 'contact')
        .filter((def) => !def.sensitive)
        .map((def) => def.key),
    );
    for (const { key, path, node_id } of input.mappedCustomFields) {
      if (!allowed.has(key))
        filterIssues.push({
          severity: 'error',
          code: 'unavailable_input',
          node_id,
          path,
          message: 'Unknown or unavailable automation contact field.',
        });
    }
  }
  for (const { filter, node_id, path } of input.filters) {
    try {
      const { params } = compileSearchQuery(
        ctx,
        { entity: 'contact', columns: ['id'], filter, limit: 1 },
        {
          extra: [{ type: 'field', field: 'id', operator: 'equals', value: 'validation-fixture' }],
        },
      );
      if (params.length > 100)
        throw new CrmError(
          'validation_failed',
          'The branch filter exceeds the query parameter limit.',
        );
    } catch (error) {
      if (!(error instanceof CrmError) || !['validation_failed', 'forbidden'].includes(error.code))
        throw error;
      const detail = error.details?.[0];
      const hidden =
        !ctx.actor.canReadSensitive &&
        (error.code === 'forbidden' || detail?.message.includes('"custom.'));
      filterIssues.push({
        severity: 'error',
        code: 'invalid_filter',
        node_id,
        message: hidden ? 'Unknown or unavailable contact filter field.' : error.message,
        path:
          !hidden && detail?.path.startsWith('filter.')
            ? `${path}${detail.path.slice('filter'.length)}`
            : path,
      });
    }
  }
  if (input.match === undefined) {
    const protectedDates =
      input.protectedDates === true && !ctx.actor.canReadSensitive
        ? loadFieldDefs(ctx, 'contact')
            .filter(({ sensitive }) => sensitive)
            .map(({ key }) => 'custom.' + key)
        : undefined;
    return { found, filterIssues, ...(protectedDates === undefined ? {} : { protectedDates }) };
  }
  const { contact_id, filter, score } = input.match;
  let match: FilterMatch;
  try {
    const { sql, params } = compileSearchQuery(
      ctx,
      { entity: 'contact', columns: ['id'], filter, limit: 1 },
      {
        extra: [{ type: 'field', field: 'id', operator: 'equals', value: contact_id }],
        ...(score === undefined ? {} : { contactScore: score }),
      },
    );
    match = params.length > 100 ? 'not_evaluated' : ctx.db.all(sql, ...params).length > 0;
  } catch (error) {
    if (!(error instanceof CrmError) || !['validation_failed', 'forbidden'].includes(error.code))
      throw error;
    match = 'not_evaluated';
  }
  return { found, filterIssues, match };
}
