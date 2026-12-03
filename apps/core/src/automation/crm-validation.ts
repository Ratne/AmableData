import type { FilterGroup, ValidationIssue } from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import { chunks, placeholders } from '../crm/db/sql';
import { CrmError } from '../crm/errors';
import { compileSearchQuery } from '../crm/search/query-builder';

const referenceSources = {
  tag: ['crm_tags', 'id', ''],
  form: ['form_forms', 'id', ''],
  product: ['crm_products', 'id', ''],
  checkout: ['crm_checkouts', 'id', ''],
  pipeline: ['crm_pipelines', 'id', ''],
  stage: ['crm_pipeline_stages', 'id', ''],
  event_type: ['booking_event_types', 'id', ''],
  custom_field: ['crm_custom_fields', 'key', "AND entity = 'contact'"],
  signature_template: ['esign_templates', 'id', ''],
} as const;

export type CrmReferenceKind = keyof typeof referenceSources;
export type CrmReferenceIds = Partial<Record<CrmReferenceKind, string[]>>;
export interface DecisionFilterCheck {
  node_id: string;
  path: string;
  filter: FilterGroup;
}

export function automationValidationData(
  ctx: CrmContext,
  input: {
    references: CrmReferenceIds;
    filters: DecisionFilterCheck[];
  },
): { found: CrmReferenceIds; filterIssues: ValidationIssue[] } {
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
  return { found, filterIssues };
}
