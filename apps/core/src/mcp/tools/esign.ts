import { esignTemplateSchema, pageOf } from '@amable/api-types';
import { z } from 'zod';
import type { CuratedSpec } from '../tools';

const readinessIssue = z.discriminatedUnion('type', [
  z.object({ type: z.literal('document') }),
  z.object({ type: z.literal('page_image'), page: z.number().int() }),
  z.object({ type: z.literal('party_field'), party_id: z.string() }),
  z.object({ type: z.literal('parties') }),
  z.object({ type: z.literal('activation') }),
]);

const templateList = pageOf(esignTemplateSchema);
const summaries = pageOf(
  esignTemplateSchema
    .pick({ id: true, name: true, status: true, parties: true, signing_order: true, ready: true })
    .extend({
      missing: z
        .array(readinessIssue)
        .describe('Items the template needs before it can be used to send a request.'),
    }),
);

export const listEsignTemplatesSpec: CuratedSpec = {
  name: 'list_esign_templates',
  operation: 'GET /esignTemplates',
  title: 'List signature templates and readiness',
  hint: 'Use active templates with an empty missing list. Party IDs identify the signers when you send a request. Missing items are resolved in the web editor.',
  mapOutput(data) {
    const page = templateList.parse(data);
    return summaries.parse({
      ...page,
      data: page.data.map((template) => {
        const { pages, parties, fields } = template;
        const missing: z.infer<typeof readinessIssue>[] = [];
        if (pages.length === 0) missing.push({ type: 'document' });
        for (const page of pages)
          if (!page.has_image) missing.push({ type: 'page_image', page: page.index });
        if (parties.length === 0) missing.push({ type: 'parties' });
        const placed = new Set(
          fields.filter((field) => field.page < pages.length).map((field) => field.party_id),
        );
        for (const party of parties)
          if (!placed.has(party.id)) missing.push({ type: 'party_field', party_id: party.id });
        if (template.status !== 'active') missing.push({ type: 'activation' });
        return { ...template, missing };
      }),
    });
  },
};

export const sendEsignRequestSpec: CuratedSpec = {
  name: 'send_esign_request',
  operation: 'POST /esignRequests',
  title: 'Send a document for e-signature',
  hint: 'Queues signature invitations and may create CRM contacts. Use an active, ready template from list_esign_templates. Assign one signer per party by party_id with a contact_id (its primary email is used) or email. The tool generates a key for this call if omitted. Pass and reuse an explicit idempotency_key for client retries. The response omits signing links.',
  prepare(input) {
    return { ...input, idempotencyKey: input.idempotencyKey ?? crypto.randomUUID() };
  },
};
