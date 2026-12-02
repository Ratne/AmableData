import { ANALYTICS_FILTER_DIMENSIONS } from '@amable/api-types';
import type { JsonObject } from '../catalog';

const dimensions = new Set<string>(ANALYTICS_FILTER_DIMENSIONS);
const filterValueProperty: JsonObject = {
  type: 'string',
  anyOf: [{ maxLength: 255 }, { pattern: '^[!~]', maxLength: 256 }],
};

export const analyticsFiltersProperty = {
  type: 'object',
  description: 'Filter by dimension. Prefix a value with ! for is not or ~ for contains.',
  properties: Object.fromEntries(
    ANALYTICS_FILTER_DIMENSIONS.map((dimension) => [dimension, filterValueProperty]),
  ),
  maxProperties: 20,
  additionalProperties: false,
};

export function analyticsFilterQuery(
  filters: unknown,
  breakdownDimension: unknown,
): { query: Record<string, string>; message?: never } | { message: string; query?: never } {
  const query: Record<string, string> = {};
  if (filters === undefined) return { query };
  if (filters === null || typeof filters !== 'object' || Array.isArray(filters)) {
    return { message: 'filters must be an object with dimension names as keys and string values.' };
  }

  for (const [dimension, value] of Object.entries(filters)) {
    if (!dimensions.has(dimension)) {
      return {
        message: `Unknown filter dimension "${dimension}". Choose one of ${ANALYTICS_FILTER_DIMENSIONS.join(', ')}.`,
      };
    }
    if (typeof value !== 'string') {
      return { message: `Filter "${dimension}" must be a string.` };
    }
    query[`filter_${dimension}`] = value;
  }
  const message = botBreakdownFilterError(breakdownDimension, query);
  return message === undefined ? { query } : { message };
}

export function botBreakdownFilterError(
  dimension: unknown,
  query: Record<string, unknown> | undefined,
): string | undefined {
  if (dimension !== 'bot' && dimension !== 'bot_category') return;
  const hasFilters = Object.entries(query ?? {}).some(
    ([name, value]) =>
      name.startsWith('filter_') &&
      value !== undefined &&
      value !== null &&
      (!Array.isArray(value) || value.length > 0),
  );
  if (hasFilters) return `The ${dimension} breakdown uses dates only. Omit session filters.`;
}
