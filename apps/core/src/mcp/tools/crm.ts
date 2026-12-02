import {
  savedSearchSchema,
  searchEntitySchema,
  searchFieldsResponseSchema,
} from '@amable/api-types';
import { z } from 'zod';
import type { JsonObject } from '../catalog';
import { dispatch } from '../dispatch';
import {
  searchEntityReference,
  searchOverview,
  searchSegmentsReference,
  searchValuesReference,
} from '../reference/search';
import { text, UnauthorizedError, type McpTool } from '../tools';

export const listMembersSpec = {
  name: 'list_members',
  operation: 'GET /members',
  title: 'List workspace members',
  hint: 'Use the ID for owner_id, assigned_to, or USER custom fields. Follow next_cursor for more members.',
};

const title = 'CRM search reference';
const argsSchema = z.strictObject({
  entity: searchEntitySchema
    .optional()
    .describe('Field names, types, operators and custom choices.'),
  topic: z
    .enum(['segments', 'values'])
    .optional()
    .describe('Saved audiences or writing custom values.'),
});

const segmentsSchema = z.object({
  data: z.array(savedSearchSchema.pick({ id: true, name: true, entity: true, shared: true })),
});

export const searchReferenceTool: McpTool = {
  definition: {
    name: 'describe_search',
    title,
    description:
      'Explain CRM query syntax and examples, show native and workspace custom fields for one entity, or explain segments and custom-field values. Requires: contacts:read.',
    inputSchema: z.toJSONSchema(argsSchema) as JsonObject,
    annotations: {
      title,
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  needsCaller: true,
  operation: null,
  visibleTo: (granted) => granted.has('contacts:read'),
  async run(args, ctx) {
    const parsed = argsSchema.safeParse(args);
    if (!parsed.success || (parsed.data.entity !== undefined && parsed.data.topic !== undefined)) {
      return text(
        { error: 'invalid_arguments', message: 'Pass one entity or one topic, or omit both.' },
        true,
      );
    }
    const { entity, topic } = parsed.data;
    if (topic === 'values') return text(searchValuesReference());
    if (entity === undefined && topic === undefined) return text(searchOverview());

    const path = entity === undefined ? '/savedSearches' : '/search/fields';
    const operation = ctx.catalog.operations.find((op) => op.method === 'GET' && op.path === path);
    if (operation === undefined) throw new Error(`mcp: missing GET ${path}`);
    const result = await dispatch(ctx.target, operation, { query: { entity } });
    if (result.status === 401) throw new UnauthorizedError('unauthenticated');
    if (!result.ok) {
      return text({ status: result.status, ...(result.data as object) }, true);
    }
    if (entity === undefined)
      return text(searchSegmentsReference(segmentsSchema.parse(result.data).data));
    return text(searchEntityReference(entity, searchFieldsResponseSchema.parse(result.data).data));
  },
};
