import {
  filterGroupSchema,
  SEARCH_ENTITIES,
  searchQuerySchema,
  type CustomFieldOption,
  type CustomFieldType,
  type SavedSearch,
  type SearchEntity,
  type SearchField,
} from '@amable/api-types';
import { OPERATORS_BY_KIND } from '../../crm/search/query-builder';
import { operationId } from '../catalog';

const DETAIL_BYTES = 12_000;
const OPTIONS_PER_FIELD = 30;
const encoder = new TextEncoder();
const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;

export function searchOverview() {
  const filter = (value: unknown) => filterGroupSchema.parse(value);
  return {
    tools: {
      search_contacts: 'Simple contact lookup by text or exact email.',
      call_operation: `Advanced filters, columns, sort and pagination: use id ${operationId('crm', 'POST', '/search')} and pass the query as body (POST /search).`,
      global_search: 'One text search across record types.',
    },
    entities: SEARCH_ENTITIES,
    query: {
      required: ['entity'],
      optional: Object.keys(searchQuerySchema.shape).filter((key) => key !== 'entity'),
      columns: 'Select up to 50 fields. id is always included.',
      pagination: 'Pass next_cursor as cursor. Use include_total to count all matches.',
    },
    filter: {
      group:
        '{type:"group",op:"and"|"or",conditions:[...]} (up to 3 levels and 50 conditions per group)',
      field: '{type:"field",field:"name"|"custom.<key>",operator,value?}',
      tags: '{type:"tags",match:"any"|"all"|"none",tag_ids:[...]} (contacts only, up to 100 tags)',
      value:
        'Omit for is_empty/is_not_empty. Use [from,to] for between and non-empty arrays for in/not_in.',
      dates:
        'Use YYYY-MM-DD or an ISO 8601 timestamp. A date on a timestamp field uses UTC day bounds.',
    },
    operators: OPERATORS_BY_KIND,
    examples: [
      searchQuerySchema.parse({
        entity: 'contact',
        filter: filter({
          type: 'group',
          op: 'and',
          conditions: [
            { type: 'tags', match: 'all', tag_ids: ['tag_id'] },
            {
              type: 'group',
              op: 'or',
              conditions: [
                { type: 'field', field: 'score_value', operator: 'gte', value: 50 },
                { type: 'field', field: 'email', operator: 'is_not_empty' },
              ],
            },
          ],
        }),
        columns: ['given_name', 'family_name', 'email'],
      }),
      searchQuerySchema.parse({
        entity: 'company',
        filter: filter({
          type: 'group',
          op: 'and',
          conditions: [{ type: 'field', field: 'name', operator: 'starts_with', value: 'Acme' }],
        }),
        sort: { field: 'contact_count', direction: 'desc' },
      }),
      searchQuerySchema.parse({
        entity: 'order',
        filter: filter({
          type: 'group',
          op: 'and',
          conditions: [
            { type: 'field', field: 'total_minor', operator: 'between', value: [1000, 5000] },
          ],
        }),
        include_total: true,
      }),
    ],
    details:
      'Pass entity for fields, topic: segments for saved audiences, or topic: values for writing values.',
  };
}

function boundedRows<T>(
  envelope: object,
  rows: Iterable<T>,
  total: number,
  compact?: (row: T) => T,
) {
  const data: T[] = [];
  const result = { ...envelope, data, omitted: total };
  // Reserving the full omission count also covers every shorter count as rows are appended.
  let size = jsonBytes(result);
  for (const row of rows) {
    const separator = data.length === 0 ? 0 : 1;
    const available = DETAIL_BYTES - size - separator;
    let item = row;
    let itemBytes = jsonBytes(item);
    if (itemBytes > available) {
      if (compact === undefined) break;
      item = compact(item);
      itemBytes = jsonBytes(item);
      if (itemBytes > available) continue;
    }
    data.push(item);
    size += separator + itemBytes;
  }
  result.omitted -= data.length;
  return result;
}

function capOptions(options: readonly CustomFieldOption[]) {
  let remaining = OPTIONS_PER_FIELD;
  let omitted = 0;
  function collect(items: readonly CustomFieldOption[]): CustomFieldOption[] {
    const kept: CustomFieldOption[] = [];
    for (const { value, label, children } of items) {
      if (remaining === 0) {
        omitted += 1;
        if (children !== undefined) collect(children);
        continue;
      }
      remaining -= 1;
      kept.push({
        value,
        label,
        ...(children === undefined ? {} : { children: collect(children) }),
      });
    }
    return kept;
  }
  return { options: collect(options), options_omitted: omitted };
}

function countOptions(options: readonly CustomFieldOption[]): number {
  return options.reduce((total, { children }) => total + 1 + countOptions(children ?? []), 0);
}

type ReferenceField = SearchField & { options_omitted?: number };

export function searchEntityReference(entity: SearchEntity, fields: SearchField[]) {
  function* rows(): Iterable<ReferenceField> {
    for (const field of fields) {
      if (field.options === undefined) {
        yield field;
        continue;
      }
      const { options, values: _values, ...definition } = field;
      yield { ...definition, ...capOptions(options) };
    }
  }
  return boundedRows(
    {
      entity,
      omitted_note:
        'omitted counts fields cut by the byte budget; options_omitted counts choices cut in each shown field. GET /search/fields returns the full list.',
    },
    rows(),
    fields.length,
    (field) =>
      field.options === undefined
        ? field
        : {
            ...field,
            options: [],
            options_omitted: (field.options_omitted ?? 0) + countOptions(field.options),
          },
  );
}

type SavedSegment = Pick<SavedSearch, 'id' | 'name' | 'entity' | 'shared'>;

export function searchSegmentsReference(searches: SavedSegment[]) {
  const segments = searches
    .filter(({ entity, shared }) => entity === 'contact' && shared)
    .map(({ id, name, entity }) => ({ id, name, entity }));
  return boundedRows(
    {
      topic: 'segments',
      rule: 'A send segment is a shared saved search on contacts. Maximum audience: 100,000 contacts.',
      create: `Use call_operation with id ${operationId('crm', 'POST', '/savedSearches')} (POST /savedSearches) and a body with shared: true and a contact query.`,
      omitted_note:
        'omitted counts eligible segments cut by the byte budget. GET /savedSearches returns the full list.',
    },
    segments,
    segments.length,
  );
}

export function searchValuesReference() {
  const formats: Record<CustomFieldType, string> = {
    TEXT: 'String.',
    TEXT_AREA: 'Multiline string.',
    NAME: 'String.',
    EMAIL: 'Email address.',
    PHONE_NUMBER: 'Phone string with 5–20 digits.',
    WEBSITE: 'HTTP(S) URL.',
    SOCIAL_SECURITY_NUMBER: 'Identifier string in the configured format.',
    STATE: 'ISO 3166-2 code, e.g. IT-MI.',
    USER: 'Workspace member ID.',
    DROPDOWN: 'One configured option value.',
    RADIO: 'One configured option value.',
    LIST_BOX: 'Array of configured option values.',
    USER_LIST_BOX: 'Array of workspace member IDs.',
    DRILLDOWN: 'Array of 1–3 option values, from parent to child.',
    CURRENCY: 'Number in the configured currency.',
    DECIMAL_NUMBER: 'Number at the configured precision.',
    PERCENT: 'Number from 0 to 100 by default.',
    WHOLE_NUMBER: 'Safe integer.',
    YEAR: 'Four-digit year.',
    DAY_OF_WEEK: '1 (Monday) through 7 (Sunday).',
    MONTH: '1 through 12.',
    YES_NO: 'Boolean.',
    DATE: 'YYYY-MM-DD.',
    DATE_TIME: 'ISO 8601 timestamp with timezone.',
  };
  return {
    topic: 'values',
    custom_fields: formats,
    clear: 'Set a field to null to clear it.',
    masked: 'Omit masked values from updates. Writing a masked value returns 422 masked_value.',
    rich_text:
      'REST notes and task descriptions use rich-text documents. Wrap plain text in a doc containing paragraph nodes, each with a text node.',
  };
}
