import { z, type OpenAPIHono } from '@hono/zod-openapi';
import { ROLE_PERMISSIONS, type Role } from '@amable/core';
import { restrictEmailActivitySubjects } from '../../email/subject-visibility';
import {
  activitySchema,
  appointmentSchema,
  calendarQuerySchema,
  calendarResponseSchema,
  contactSchema,
  createAppointmentSchema,
  createOpportunitySchema,
  createPipelineSchema,
  createStageSchema,
  createTaskSchema,
  createSalesIntakeSchema,
  createSalesCallIntentSchema,
  claimSalesPoolResultSchema,
  claimSalesPoolSchema,
  deletedResponseSchema,
  idParamSchema,
  listAppointmentsQuerySchema,
  listContactsQuerySchema,
  listOpportunitiesQuerySchema,
  listTasksQuerySchema,
  opportunitySchema,
  noteSchema,
  pageOf,
  pageQuerySchema,
  pipelineSchema,
  createSalesGroupSchema,
  salesGroupSchema,
  salesIntakeResultSchema,
  salesOpportunityStageUpdateSchema,
  salesPoolPageSchema,
  salesPoolQuerySchema,
  salesSettingsSchema,
  salesCallIntentSchema,
  salesCallRecordResultSchema,
  salesCallsPageSchema,
  salesFollowUpRulesPageSchema,
  updateSalesFollowUpRulesSchema,
  salesFollowUpSuggestionQuerySchema,
  salesFollowUpSuggestionSchema,
  transferSalesContactSchema,
  transferSalesContactResultSchema,
  transferSalesBatchSchema,
  transferSalesBatchResultSchema,
  salesAnalyticsQuerySchema,
  salesAnalyticsSchema,
  salesCallReportQuerySchema,
  salesCallReportPageSchema,
  salesEmailReplyPageSchema,
  salesHostBookingsPageSchema,
  recordSalesBookingOutcomeSchema,
  salesBookingOutcomeResultSchema,
  salesEmailDraftSchema,
  salesRecordingSchema,
  beginSalesRecordingSchema,
  createSalesNoteSchema,
  salesTimelinePageSchema,
  saveSalesEmailDraftSchema,
  recordSalesCallSchema,
  updateSalesGroupSchema,
  updateSalesSettingsSchema,
  stageIdParamSchema,
  taskSchema,
  updateAppointmentSchema,
  updateOpportunitySchema,
  updatePipelineSchema,
  updateStageSchema,
  updateTaskSchema,
} from '@amable/api-types';
import { finishChange } from '../../booking/api';
import { getAuth, getTenant, type AppEnv } from '../../middleware';
import { audit } from '../../middleware/audit';
import { csvStream } from '../../reports/csv';
import { CrmError } from '../errors';
import { SalesRecordingUploadError, uploadSalesRecording } from '../sales-recording-files';
import type { SalesGroup } from '@amable/api-types';
import { actorOf, callCrm, CrmHttpError, crmRoute, json, jsonBody } from './core';

async function assertSalesCallExportAccess(c: Parameters<typeof getTenant>[0]): Promise<void> {
  const tenant = getTenant(c).tenant;
  const auth = getAuth(c);
  const membership = await c.env.DB.prepare(
    `SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`,
  )
    .bind(tenant.id, auth.user.id)
    .first<{ role: string }>();
  if (membership === null || !Object.hasOwn(ROLE_PERMISSIONS, membership.role)) {
    throw new CrmHttpError({
      code: 'not_found',
      status: 404,
      message: 'sales report access revoked',
    });
  }
  const role = membership.role as Role;
  const salesEnabled =
    role !== 'sales' || (await callCrm(c, 'sales.settings.get', undefined)).enabled;
  if (!salesEnabled || !ROLE_PERMISSIONS[role].includes('sales:report')) {
    throw new CrmHttpError({
      code: 'forbidden',
      status: 403,
      message: 'sales report access revoked',
    });
  }
}

async function addMemberNames(c: Parameters<typeof getTenant>[0], groups: SalesGroup[]) {
  const memberIds = [
    ...new Set(groups.flatMap((group) => group.members.map((member) => member.user_id))),
  ];
  const names = new Map<string, string | null>();
  for (let offset = 0; offset < memberIds.length; offset += 90) {
    const chunk = memberIds.slice(offset, offset + 90);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await c.env.DB.prepare(
      `SELECT id, name FROM users WHERE id IN (${placeholders})`,
    )
      .bind(...chunk)
      .all<{ id: string; name: string | null }>();
    for (const member of results) names.set(member.id, member.name);
  }
  return groups.map((group) => ({
    ...group,
    members: group.members.map((member) => ({
      ...member,
      name: names.get(member.user_id) ?? null,
    })),
  }));
}

async function validateSalesGroupMembers(
  c: Parameters<typeof getTenant>[0],
  members: ReadonlyArray<{ user_id: string }>,
): Promise<void> {
  if (members.length === 0) return;
  const ids = members.map(({ user_id }) => user_id);
  if (new Set(ids).size !== ids.length) {
    throw new CrmError('validation_failed', 'a user can only appear once in a sales group');
  }
  const active = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 90) {
    const chunk = ids.slice(offset, offset + 90);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await c.env.DB.prepare(
      `SELECT user_id FROM memberships WHERE tenant_id = ? AND role = 'sales'
         AND user_id IN (${placeholders})`,
    )
      .bind(getTenant(c).tenant.id, ...chunk)
      .all<{ user_id: string }>();
    for (const { user_id } of results) active.add(user_id);
  }
  if (active.size !== ids.length) {
    throw new CrmError('validation_failed', 'each group member must be an active salesperson', [
      { path: 'members', message: 'each group member must be an active salesperson' },
    ]);
  }
}

export function registerSalesRoutes(app: OpenAPIHono<AppEnv>): void {
  const sellerContacts = ['Sales workspace'];
  app.openapi(
    crmRoute(
      'sales:report',
      {
        method: 'get',
        path: '/sales/analytics',
        tags: sellerContacts,
        summary: 'Read seller activity and first-payment conversion metrics',
        request: { query: salesAnalyticsQuerySchema },
        responses: { 200: json(salesAnalyticsSchema, 'Sales activity and conversion summary') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.analytics', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute(
      'sales:report',
      {
        method: 'get',
        path: '/sales/analytics/calls',
        tags: sellerContacts,
        summary: 'Read paged call detail within the current contact scope',
        request: { query: salesCallReportQuerySchema },
        responses: { 200: json(salesCallReportPageSchema, 'Filtered sales call detail') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.analytics.calls', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute(
      'sales:report',
      {
        method: 'get',
        path: '/sales/analytics/calls.csv',
        tags: sellerContacts,
        summary: 'Stream the filtered sales call detail as CSV',
        request: { query: salesCallReportQuerySchema },
        responses: {
          200: {
            description: 'UTF-8 CSV with formula-safe fields',
            content: { 'text/csv': { schema: z.string() } },
          },
        },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const input = c.req.valid('query');
      const first = await callCrm(c, 'sales.analytics.calls', {
        ...input,
        page: 1,
        per_page: 200,
      });
      const settings = await callCrm(c, 'sales.settings.get', undefined);
      const formatDate = (value: string) =>
        new Intl.DateTimeFormat('it-IT', {
          timeZone: settings.time_zone,
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(new Date(value));
      async function* rows() {
        let current = first;
        let page = 1;
        for (;;) {
          await assertSalesCallExportAccess(c);
          yield current.data.map((row) => [
            row.id,
            row.contact_id,
            row.contact_name,
            row.seller_id,
            row.group_id,
            formatDate(row.started_at),
            row.outcome,
            row.duration_seconds,
          ]);
          if (page * current.per_page >= current.total) return;
          page += 1;
          current = await callCrm(c, 'sales.analytics.calls', {
            ...input,
            page,
            per_page: 200,
          });
        }
      }
      const body = csvStream(
        [
          'call_id',
          'contact_id',
          'contact_name',
          'seller_id',
          'group_id',
          'started_at',
          'outcome',
          'duration_seconds_declared',
        ],
        rows(),
      );
      return new Response(body, {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="sales-calls.csv"',
          'cache-control': 'private, no-store',
        },
      });
    },
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'post',
        path: '/sales/transfers/batch',
        tags: sellerContacts,
        summary: 'Transfer up to 100 selected contacts with per-row outcomes',
        request: { body: jsonBody(transferSalesBatchSchema) },
        responses: { 200: json(transferSalesBatchResultSchema, 'Batch transfer outcomes') },
      },
      { sessionOnly: true, domainIdempotent: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.contacts.transferBatch', c.req.valid('json')), 200),
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'post',
        path: '/sales/contacts/{id}/transfer',
        tags: sellerContacts,
        summary: 'Transfer a contact and all open sales work to another seller',
        request: {
          params: idParamSchema,
          body: jsonBody(transferSalesContactSchema.omit({ contact_id: true })),
        },
        responses: { 200: json(transferSalesContactResultSchema, 'Ownership transfer result') },
      },
      { sessionOnly: true, domainIdempotent: true },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'sales.contacts.transfer', {
          contact_id: c.req.valid('param').id,
          ...c.req.valid('json'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/follow-up-rules',
        tags: sellerContacts,
        summary: 'List configurable pipeline follow-up rules',
        responses: { 200: json(salesFollowUpRulesPageSchema, 'Pipeline follow-up rules') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.followUp.list', undefined), 200),
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'put',
        path: '/sales/follow-up-rules',
        tags: sellerContacts,
        summary: 'Replace pipeline follow-up rules and work schedule',
        request: { body: jsonBody(updateSalesFollowUpRulesSchema) },
        responses: { 200: json(salesFollowUpRulesPageSchema, 'Updated follow-up rules') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.followUp.update', c.req.valid('json')), 200),
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/follow-up-suggestion',
        tags: sellerContacts,
        summary: 'Read the configured follow-up suggestion for an owned opportunity',
        request: { query: salesFollowUpSuggestionQuerySchema },
        responses: { 200: json(salesFollowUpSuggestionSchema, 'Suggested follow-up task') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.followUp.suggest', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'post',
        path: '/sales/calls/intents',
        tags: sellerContacts,
        summary: 'Record a call intention before opening the phone app',
        request: { body: jsonBody(createSalesCallIntentSchema) },
        responses: { 201: json(salesCallIntentSchema, 'Call intention') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.calls.intent.create', c.req.valid('json')), 201),
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'post',
        path: '/sales/calls/intents/{id}/cancel',
        tags: sellerContacts,
        summary: 'Discard a call intention without recording a call',
        request: { params: idParamSchema, body: jsonBody(claimSalesPoolSchema) },
        responses: { 200: json(salesCallIntentSchema, 'Cancelled call intention') },
      },
      { sessionOnly: true },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'sales.calls.intent.cancel', {
          id: c.req.valid('param').id,
          ...c.req.valid('json'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/contacts/{id}/timeline',
        tags: sellerContacts,
        summary: 'List a contact’s scoped notes and activity in a stable order',
        request: { params: idParamSchema, query: pageQuerySchema },
        responses: { 200: json(salesTimelinePageSchema, 'Scoped sales timeline') },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const timeline = await callCrm(c, 'sales.contacts.timeline', {
        contact_id: c.req.valid('param').id,
        ...c.req.valid('query'),
      });
      const actorIds = [
        ...new Set(
          timeline.data.flatMap((item) =>
            item.actor_user_id === null ? [] : [item.actor_user_id],
          ),
        ),
      ];
      const names = new Map<string, string>();
      for (let offset = 0; offset < actorIds.length; offset += 90) {
        const ids = actorIds.slice(offset, offset + 90);
        const placeholders = ids.map(() => '?').join(', ');
        const { results } = await c.env.DB.prepare(
          `SELECT u.id, u.name FROM users u JOIN memberships m ON m.user_id = u.id
            WHERE m.tenant_id = ? AND u.id IN (${placeholders})`,
        )
          .bind(getTenant(c).tenant.id, ...ids)
          .all<{ id: string; name: string | null }>();
        for (const person of results) if (person.name !== null) names.set(person.id, person.name);
      }
      return c.json(
        {
          ...timeline,
          data: timeline.data.map((item) => ({
            ...item,
            actor_name:
              item.actor_user_id === null ? null : (names.get(item.actor_user_id) ?? null),
          })),
        },
        200,
      );
    },
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'post',
        path: '/sales/contacts/{id}/notes',
        tags: sellerContacts,
        summary: 'Add a scoped private note to a sales contact',
        request: { params: idParamSchema, body: jsonBody(createSalesNoteSchema) },
        responses: { 201: json(noteSchema, 'Created note') },
      },
      { sessionOnly: true },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'sales.contacts.note.create', {
          contact_id: c.req.valid('param').id,
          ...c.req.valid('json'),
        }),
        201,
      ),
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'put',
        path: '/sales/calls/{id}/recording',
        tags: sellerContacts,
        summary: 'Attach one authenticated, private audio recording to a saved call',
        description:
          'Streams a validated MP3, audio M4A or WAV file up to 25 MiB. R2 keys are never returned.',
        request: { params: idParamSchema },
        responses: { 200: json(salesRecordingSchema, 'Saved recording metadata') },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const size = Number(c.req.header('content-length'));
      const contentType = c.req.header('content-type')?.split(';', 1)[0]?.trim();
      const parsed = beginSalesRecordingSchema.safeParse({
        size_bytes: size,
        content_type: contentType,
      });
      if (!parsed.success)
        throw new CrmError(
          'validation_failed',
          'a supported audio type and exact content length are required',
        );
      const input = parsed.data;
      const attemptKey = crypto.randomUUID();
      const started = await callCrm(c, 'sales.recordings.begin', {
        call_id: c.req.valid('param').id,
        attempt_key: attemptKey,
        ...input,
      });
      if (started.recording !== null) return c.json(started.recording, 200);
      if (started.object_key === null || started.recording_id === null) {
        throw new CrmError('conflict', 'recording upload is unavailable');
      }
      try {
        const digest = await uploadSalesRecording(
          c.env.FILES,
          started.object_key,
          c.req.raw.body,
          input.size_bytes,
          input.content_type,
        );
        const recording = await callCrm(c, 'sales.recordings.complete', {
          id: started.recording_id,
          attempt_key: attemptKey,
          sha256: digest,
        });
        await audit(c, 'sales.recording_uploaded', {
          target: recording.id,
          details: { call_id: recording.call_id, size_bytes: recording.size_bytes },
        });
        return c.json(recording, 200);
      } catch (error) {
        const failed = await callCrm(c, 'sales.recordings.fail', {
          id: started.recording_id,
          attempt_key: attemptKey,
        }).catch(() => null);
        if (failed?.cleanup && failed.object_key !== null) {
          await c.env.FILES.delete(failed.object_key).catch(() => undefined);
        }
        if (error instanceof SalesRecordingUploadError) {
          throw new CrmError('validation_failed', error.message);
        }
        throw error;
      }
    },
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/recordings/{id}/content',
        tags: sellerContacts,
        summary: 'Stream a private recording after checking current contact ownership',
        request: { params: idParamSchema },
        responses: {
          200: { description: 'Private audio bytes' },
          206: { description: 'Private audio byte range' },
        },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const stored = await callCrm(c, 'sales.recordings.get', c.req.valid('param'));
      const total = stored.recording.size_bytes;
      const baseHeaders = {
        'accept-ranges': 'bytes',
        'cache-control': 'private, no-store',
        'content-type': stored.recording.content_type,
        'x-content-type-options': 'nosniff',
      };
      const range = c.req.header('range')?.trim();
      const match = range === undefined ? null : /^bytes=(\d*)-(\d*)$/.exec(range);
      if (range !== undefined && (match === null || (!match[1] && !match[2]))) {
        return new Response(null, {
          status: 416,
          headers: { ...baseHeaders, 'content-range': `bytes */${String(total)}` },
        });
      }
      let start = 0;
      let end = total - 1;
      if (match !== null) {
        start = match[1] ? Number(match[1]) : Math.max(0, total - Number(match[2]));
        end = match[1] && match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start >= total ||
          start > end
        ) {
          return new Response(null, {
            status: 416,
            headers: { ...baseHeaders, 'content-range': `bytes */${String(total)}` },
          });
        }
      }
      const length = end - start + 1;
      const object =
        match === null
          ? await c.env.FILES.get(stored.object_key)
          : await c.env.FILES.get(stored.object_key, { range: { offset: start, length } });
      if (object === null) throw new CrmError('not_found', 'sales recording not found');
      await audit(c, 'sales.recording_listened', {
        target: stored.recording.id,
        details: { call_id: stored.recording.call_id, ranged: match !== null },
      });
      return new Response(object.body, {
        status: match === null ? 200 : 206,
        headers: {
          ...baseHeaders,
          'content-length': String(length),
          ...(match === null
            ? {}
            : { 'content-range': `bytes ${String(start)}-${String(end)}/${String(total)}` }),
        },
      });
    },
  );
  app.openapi(
    crmRoute(
      'sales:recordings:download',
      {
        method: 'get',
        path: '/sales/recordings/{id}/download',
        tags: sellerContacts,
        summary: 'Download an authorized sales recording with the separate download permission',
        request: { params: idParamSchema },
        responses: { 200: { description: 'Private audio attachment' } },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const stored = await callCrm(c, 'sales.recordings.get', c.req.valid('param'));
      const object = await c.env.FILES.get(stored.object_key);
      if (object === null) throw new CrmError('not_found', 'sales recording not found');
      const extension =
        stored.recording.content_type === 'audio/mpeg'
          ? 'mp3'
          : stored.recording.content_type === 'audio/mp4'
            ? 'm4a'
            : 'wav';
      await audit(c, 'sales.recording_downloaded', {
        target: stored.recording.id,
        details: { call_id: stored.recording.call_id, size_bytes: stored.recording.size_bytes },
      });
      return new Response(object.body, {
        headers: {
          'accept-ranges': 'bytes',
          'cache-control': 'private, no-store',
          'content-disposition': `attachment; filename="call-recording.${extension}"`,
          'content-length': String(stored.recording.size_bytes),
          'content-type': stored.recording.content_type,
          'x-content-type-options': 'nosniff',
        },
      });
    },
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'delete',
        path: '/sales/recordings/{id}',
        tags: sellerContacts,
        summary: 'Move a recording to the private 30-day trash',
        request: { params: idParamSchema },
        responses: { 200: json(salesRecordingSchema, 'Archived recording metadata') },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const recording = await callCrm(c, 'sales.recordings.archive', c.req.valid('param'));
      await audit(c, 'sales.recording_archived', {
        target: recording.id,
        details: { call_id: recording.call_id },
      });
      return c.json(recording, 200);
    },
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'post',
        path: '/sales/recordings/{id}/restore',
        tags: sellerContacts,
        summary: 'Restore a recording from the private trash',
        request: { params: idParamSchema },
        responses: { 200: json(salesRecordingSchema, 'Restored recording metadata') },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const recording = await callCrm(c, 'sales.recordings.restore', c.req.valid('param'));
      await audit(c, 'sales.recording_restored', {
        target: recording.id,
        details: { call_id: recording.call_id },
      });
      return c.json(recording, 200);
    },
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'post',
        path: '/sales/calls/intents/{id}/record',
        tags: sellerContacts,
        summary: 'Save a manual seller call outcome and its follow-up task',
        request: { params: idParamSchema, body: jsonBody(recordSalesCallSchema) },
        responses: { 200: json(salesCallRecordResultSchema, 'Recorded call outcome') },
      },
      { sessionOnly: true },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'sales.calls.record', {
          id: c.req.valid('param').id,
          ...c.req.valid('json'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/contacts/{id}/email-draft',
        tags: sellerContacts,
        summary: 'Read the current salesperson private email draft for a contact',
        request: { params: idParamSchema },
        responses: { 200: json(salesEmailDraftSchema, 'The salesperson draft') },
      },
      { sessionOnly: true },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'sales.email.draft.get', { contact_id: c.req.valid('param').id }),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'put',
        path: '/sales/contacts/{id}/email-draft',
        tags: sellerContacts,
        summary: 'Save the salesperson private email draft with optimistic versioning',
        request: { params: idParamSchema, body: jsonBody(saveSalesEmailDraftSchema) },
        responses: { 200: json(salesEmailDraftSchema, 'Saved draft') },
      },
      { sessionOnly: true },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'sales.email.draft.save', {
          contact_id: c.req.valid('param').id,
          ...c.req.valid('json'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/contacts/{id}/email-replies',
        tags: sellerContacts,
        summary: 'List replies to one-to-one sales emails for an owned contact',
        request: { params: idParamSchema, query: pageQuerySchema },
        responses: { 200: json(salesEmailReplyPageSchema, 'Email replies, newest first') },
      },
      { sessionOnly: true },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'sales.email.replies.list', {
          contact_id: c.req.valid('param').id,
          ...c.req.valid('query'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/contacts/{id}/opportunities',
        tags: sellerContacts,
        summary: 'List opportunities attached to a contact in the caller’s sales scope',
        request: { params: idParamSchema, query: pageQuerySchema },
        responses: { 200: json(pageOf(opportunitySchema), 'Contact opportunities') },
      },
      { sessionOnly: true },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'sales.opportunities.list', {
          contactId: c.req.valid('param').id,
          query: c.req.valid('query'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'patch',
        path: '/sales/opportunities/{id}/stage',
        tags: sellerContacts,
        summary: 'Move a visible contact opportunity to a different pipeline stage',
        request: { params: idParamSchema, body: jsonBody(salesOpportunityStageUpdateSchema) },
        responses: { 200: json(opportunitySchema, 'Updated opportunity') },
      },
      { sessionOnly: true },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'sales.opportunities.stage', {
          id: c.req.valid('param').id,
          ...c.req.valid('json'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/contacts/{id}/calls',
        tags: sellerContacts,
        summary: 'List authorized manual call outcomes for a contact',
        request: { params: idParamSchema, query: pageQuerySchema },
        responses: { 200: json(salesCallsPageSchema, 'Call history') },
      },
      { sessionOnly: true },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'sales.calls.list', {
          contact_id: c.req.valid('param').id,
          ...c.req.valid('query'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/bookings/hosted',
        tags: sellerContacts,
        summary: 'List the caller’s own bookings with only outcome-reporting details',
        request: { query: pageQuerySchema },
        responses: { 200: json(salesHostBookingsPageSchema, 'Bookings hosted by the caller') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.bookings.hosted.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'post',
        path: '/sales/bookings/{id}/outcome',
        tags: sellerContacts,
        summary: 'Report the result of an appointment hosted by the caller',
        request: { params: idParamSchema, body: jsonBody(recordSalesBookingOutcomeSchema) },
        responses: { 200: json(salesBookingOutcomeResultSchema, 'Saved appointment outcome') },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const result = await callCrm(c, 'sales.bookings.outcome.record', {
        booking_id: c.req.valid('param').id,
        ...c.req.valid('json'),
      });
      if (!result.replayed) {
        await audit(c, 'sales.booking_outcome_reported', {
          target: result.booking_id,
          details: {
            outcome: result.outcome,
            version: result.version,
            notified_owner: result.notified_owner,
          },
        });
      }
      return c.json(result, 200);
    },
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/pool',
        tags: sellerContacts,
        summary: 'List anonymous sales queue tickets in the caller’s groups',
        request: { query: salesPoolQuerySchema },
        responses: { 200: json(salesPoolPageSchema, 'Anonymous sales queue tickets') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.pool.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'post',
        path: '/sales/pool/{id}/claim',
        tags: sellerContacts,
        summary: 'Claim an anonymous sales queue ticket',
        request: { params: idParamSchema, body: jsonBody(claimSalesPoolSchema) },
        responses: { 200: json(claimSalesPoolResultSchema, 'Claimed sales lead') },
      },
      { sessionOnly: true },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'sales.pool.claim', {
          id: c.req.valid('param').id,
          ...c.req.valid('json'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/pipelines',
        tags: sellerContacts,
        summary: 'List pipelines available in the sales workspace',
        responses: { 200: json(z.object({ data: z.array(pipelineSchema) }), 'Sales pipelines') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json({ data: await callCrm(c, 'sales.pipelines.list', {}) }, 200),
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'post',
        path: '/sales/intakes',
        tags: sellerContacts,
        summary: 'Create or reuse a sales opportunity from an intake',
        request: { body: jsonBody(createSalesIntakeSchema) },
        responses: { 201: json(salesIntakeResultSchema, 'Sales intake result') },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const input = c.req.valid('json');
      if (getTenant(c).role !== 'sales') await validateSalesIntakeAssignee(c, input);
      return c.json(await callCrm(c, 'sales.intake.create', input), 201);
    },
  );
  app.openapi(
    crmRoute(
      'sales:report',
      {
        method: 'get',
        path: '/sales/members',
        tags: sellerContacts,
        summary: 'List active salesperson members for group setup',
        responses: {
          200: json(
            z.object({ data: z.array(z.object({ id: z.string(), name: z.string().nullable() })) }),
            'Active salesperson IDs and names',
          ),
        },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const { tenant, role } = getTenant(c);
      const actor = actorOf(c);
      let memberIds: string[] | null = null;
      if (role === 'sales') {
        const groups = await callCrm(c, 'sales.groups.list', undefined);
        const managed = groups.filter((group) =>
          group.members.some(
            (member) =>
              member.user_id === actor.id && member.member_role === 'manager' && member.active,
          ),
        );
        memberIds = [
          ...new Set(
            [
              actor.id,
              ...managed.flatMap((group) =>
                group.members
                  .filter((member) => member.member_role === 'seller' && member.active)
                  .map((member) => member.user_id),
              ),
            ].filter((id): id is string => id !== null),
          ),
        ];
      }
      const rows: Array<{ id: string; name: string | null }> = [];
      if (memberIds === null) {
        const { results } = await c.env.DB.prepare(
          `SELECT users.id, users.name FROM memberships
            JOIN users ON users.id = memberships.user_id
           WHERE memberships.tenant_id = ? AND memberships.role = 'sales'
           ORDER BY users.name COLLATE NOCASE, users.id`,
        )
          .bind(tenant.id)
          .all<{ id: string; name: string | null }>();
        rows.push(...results);
      } else {
        for (let offset = 0; offset < memberIds.length; offset += 90) {
          const ids = memberIds.slice(offset, offset + 90);
          const placeholders = ids.map(() => '?').join(', ');
          const { results } = await c.env.DB.prepare(
            `SELECT users.id, users.name FROM memberships
              JOIN users ON users.id = memberships.user_id
             WHERE memberships.tenant_id = ? AND memberships.role = 'sales'
               AND users.id IN (${placeholders})`,
          )
            .bind(tenant.id, ...ids)
            .all<{ id: string; name: string | null }>();
          rows.push(...results);
        }
      }
      rows.sort(
        (a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id) || a.id.localeCompare(b.id),
      );
      return c.json({ data: rows }, 200);
    },
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/tasks',
        tags: sellerContacts,
        summary: 'List the caller’s open sales tasks',
        request: { query: pageQuerySchema },
        responses: {
          200: json(
            z.object({
              data: z.array(taskSchema),
              next_cursor: z.string().nullable(),
              total: z.number(),
              time_zone: z.string(),
            }),
            'A page of open tasks assigned to the caller',
          ),
        },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.tasks.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute(
      'sales:write',
      {
        method: 'post',
        path: '/sales/tasks/{id}/complete',
        tags: sellerContacts,
        summary: 'Complete an open task assigned to the caller',
        request: { params: idParamSchema },
        responses: { 200: json(taskSchema, 'The completed task') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.tasks.complete', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/contacts',
        tags: sellerContacts,
        summary: 'List contacts available in the sales workspace',
        request: { query: listContactsQuerySchema },
        responses: {
          200: json(
            z.object({
              data: z.array(contactSchema),
              next_cursor: z.string().nullable(),
              total: z.number().int().nonnegative(),
            }),
            'A page of contacts within the caller scope',
          ),
        },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.contacts.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/contacts/{id}',
        tags: sellerContacts,
        summary: 'Read an assigned contact in the sales workspace',
        request: { params: idParamSchema },
        responses: { 200: json(contactSchema, 'The assigned contact') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.contacts.get', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/groups',
        tags: sellerContacts,
        summary: 'List sales groups visible to the caller',
        responses: { 200: json(z.object({ data: z.array(salesGroupSchema) }), 'Sales groups') },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const groups = await callCrm(c, 'sales.groups.list', undefined);
      return c.json({ data: await addMemberNames(c, groups) }, 200);
    },
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/groups/{id}',
        tags: sellerContacts,
        summary: 'Read one sales group in the caller scope',
        request: { params: idParamSchema },
        responses: { 200: json(salesGroupSchema, 'The sales group') },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const group = await callCrm(c, 'sales.groups.get', c.req.valid('param'));
      return c.json((await addMemberNames(c, [group]))[0], 200);
    },
  );
  app.openapi(
    crmRoute(
      'sales:manage',
      {
        method: 'post',
        path: '/sales/groups',
        tags: sellerContacts,
        summary: 'Create a sales group',
        request: { body: jsonBody(createSalesGroupSchema) },
        responses: { 201: json(salesGroupSchema, 'The created sales group') },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const input = c.req.valid('json');
      await validateSalesGroupMembers(c, input.members);
      const group = await callCrm(c, 'sales.groups.create', input);
      return c.json((await addMemberNames(c, [group]))[0], 201);
    },
  );
  app.openapi(
    crmRoute(
      'sales:manage',
      {
        method: 'patch',
        path: '/sales/groups/{id}',
        tags: sellerContacts,
        summary: 'Update a sales group the caller can manage',
        request: { params: idParamSchema, body: jsonBody(updateSalesGroupSchema) },
        responses: { 200: json(salesGroupSchema, 'The updated sales group') },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const input = c.req.valid('json');
      if (input.members !== undefined) await validateSalesGroupMembers(c, input.members);
      const group = await callCrm(c, 'sales.groups.update', {
        id: c.req.valid('param').id,
        ...input,
      });
      return c.json((await addMemberNames(c, [group]))[0], 200);
    },
  );
  app.openapi(
    crmRoute(
      'sales:read',
      {
        method: 'get',
        path: '/sales/settings',
        tags: sellerContacts,
        summary: 'Read sales workspace settings',
        responses: { 200: json(salesSettingsSchema, 'Sales workspace settings') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.settings.get', undefined), 200),
  );
  app.openapi(
    crmRoute(
      'sales:manage',
      {
        method: 'patch',
        path: '/sales/settings',
        tags: sellerContacts,
        summary: 'Update sales workspace settings',
        request: { body: jsonBody(updateSalesSettingsSchema) },
        responses: { 200: json(salesSettingsSchema, 'Updated sales workspace settings') },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.settings.update', c.req.valid('json')), 200),
  );
  app.openapi(
    crmRoute(
      'sales:manage',
      {
        method: 'get',
        path: '/sales/admin/ownership-audit',
        tags: sellerContacts,
        summary: 'Inspect sales ownership inconsistencies without changing records',
        responses: {
          200: json(
            z.object({ data: z.array(z.record(z.string(), z.unknown())) }),
            'Ownership issues',
          ),
        },
      },
      { sessionOnly: true },
    ),
    async (c) => {
      const { tenant } = getTenant(c);
      const { results } = await c.env.DB.prepare(
        'SELECT user_id FROM memberships WHERE tenant_id = ? ORDER BY user_id',
      )
        .bind(tenant.id)
        .all<{ user_id: string }>();
      return c.json(
        {
          data: await callCrm(c, 'sales.ownershipAudit', {
            activeMemberIds: results.map(({ user_id }) => user_id),
          }),
        },
        200,
      );
    },
  );

  // ----------------------------------------------------------------- tasks
  const tasks = ['Tasks'];
  app.openapi(
    crmRoute('tasks:read', {
      method: 'get',
      path: '/tasks',
      tags: tasks,
      summary: 'List tasks',
      request: { query: listTasksQuerySchema },
      responses: { 200: json(pageOf(taskSchema), 'A page of tasks, newest first') },
    }),
    async (c) => c.json(await callCrm(c, 'tasks.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute(
      'tasks:read',
      {
        method: 'get',
        path: '/tasks/mine',
        tags: tasks,
        summary: 'List the caller’s open tasks',
        request: { query: pageQuerySchema },
        responses: {
          200: json(
            z.object({
              data: z.array(taskSchema),
              next_cursor: z.string().nullable(),
              total: z.number(),
              time_zone: z.string(),
            }),
            'A page of open tasks assigned to the caller',
          ),
        },
      },
      { sessionOnly: true },
    ),
    async (c) => c.json(await callCrm(c, 'sales.tasks.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute('tasks:write', {
      method: 'post',
      path: '/tasks',
      tags: tasks,
      summary: 'Create a task',
      request: { body: jsonBody(createTaskSchema) },
      responses: { 201: json(taskSchema, 'The task') },
    }),
    async (c) => c.json(await callCrm(c, 'tasks.create', c.req.valid('json')), 201),
  );
  app.openapi(
    crmRoute('tasks:read', {
      method: 'get',
      path: '/tasks/{id}',
      tags: tasks,
      summary: 'Get a task',
      request: { params: idParamSchema },
      responses: { 200: json(taskSchema, 'The task') },
    }),
    async (c) => c.json(await callCrm(c, 'tasks.get', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('tasks:write', {
      method: 'patch',
      path: '/tasks/{id}',
      tags: tasks,
      summary: 'Update a task',
      request: { params: idParamSchema, body: jsonBody(updateTaskSchema) },
      responses: { 200: json(taskSchema, 'The task') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'tasks.update', {
          id: c.req.valid('param').id,
          data: c.req.valid('json'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute('tasks:write', {
      method: 'post',
      path: '/tasks/{id}/complete',
      tags: tasks,
      summary: 'Complete a task (emits task.completed)',
      request: { params: idParamSchema },
      responses: { 200: json(taskSchema, 'The task') },
    }),
    async (c) => c.json(await callCrm(c, 'tasks.complete', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('tasks:write', {
      method: 'post',
      path: '/tasks/{id}/reopen',
      tags: tasks,
      summary: 'Reopen a completed task',
      request: { params: idParamSchema },
      responses: { 200: json(taskSchema, 'The task') },
    }),
    async (c) => c.json(await callCrm(c, 'tasks.reopen', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('tasks:write', {
      method: 'delete',
      path: '/tasks/{id}',
      tags: tasks,
      summary: 'Delete a task',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => c.json(await callCrm(c, 'tasks.delete', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('tasks:write', {
      method: 'post',
      path: '/tasks/{id}/restore',
      tags: tasks,
      summary: 'Restore a deleted task',
      request: { params: idParamSchema },
      responses: { 200: json(taskSchema, 'The task') },
    }),
    async (c) => c.json(await callCrm(c, 'tasks.restore', c.req.valid('param')), 200),
  );

  // ---------------------------------------------------------- appointments
  const appts = ['Appointments'];
  app.openapi(
    crmRoute('tasks:read', {
      method: 'get',
      path: '/appointments',
      tags: appts,
      summary: 'List appointments',
      description: '`from`/`to` select appointments overlapping the range; ordered by start.',
      request: { query: listAppointmentsQuerySchema },
      responses: { 200: json(pageOf(appointmentSchema), 'A page of appointments') },
    }),
    async (c) => c.json(await callCrm(c, 'appointments.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute('tasks:write', {
      method: 'post',
      path: '/appointments',
      tags: appts,
      summary: 'Create an appointment',
      request: { body: jsonBody(createAppointmentSchema) },
      responses: { 201: json(appointmentSchema, 'The appointment') },
    }),
    async (c) => c.json(await callCrm(c, 'appointments.create', c.req.valid('json')), 201),
  );
  app.openapi(
    crmRoute('tasks:read', {
      method: 'get',
      path: '/appointments/{id}',
      tags: appts,
      summary: 'Get an appointment',
      request: { params: idParamSchema },
      responses: { 200: json(appointmentSchema, 'The appointment') },
    }),
    async (c) => c.json(await callCrm(c, 'appointments.get', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('tasks:write', {
      method: 'patch',
      path: '/appointments/{id}',
      tags: appts,
      summary:
        'Update an appointment (status=cancelled emits appointment.cancelled and cancels the linked booking, notifying the invitee)',
      request: { params: idParamSchema, body: jsonBody(updateAppointmentSchema) },
      responses: { 200: json(appointmentSchema, 'The appointment') },
    }),
    async (c) => {
      const result = await callCrm(c, 'booking.updateAppointment', {
        id: c.req.valid('param').id,
        data: c.req.valid('json'),
      });
      if (result.booking !== null) await finishChange(c, result.booking, null, true);
      return c.json(result.appointment, 200);
    },
  );
  app.openapi(
    crmRoute('tasks:write', {
      method: 'delete',
      path: '/appointments/{id}',
      tags: appts,
      summary: 'Delete an appointment (a linked booking is cancelled and the invitee notified)',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const result = await callCrm(c, 'booking.deleteAppointment', c.req.valid('param'));
      if (result.booking !== null) await finishChange(c, result.booking, null, true);
      return c.json(result.appointment, 200);
    },
  );
  app.openapi(
    crmRoute('tasks:read', {
      method: 'get',
      path: '/calendar',
      tags: appts,
      summary: 'Calendar: appointments and due tasks in a range (max 92 days)',
      request: { query: calendarQuerySchema },
      responses: { 200: json(calendarResponseSchema, 'Calendar entries') },
    }),
    async (c) => c.json(await callCrm(c, 'calendar', c.req.valid('query')), 200),
  );

  // ------------------------------------------------------------- pipelines
  const pipelines = ['Pipelines'];
  app.openapi(
    crmRoute('opportunities:read', {
      method: 'get',
      path: '/pipelines',
      tags: pipelines,
      summary: 'List pipelines with their stages',
      responses: { 200: json(z.object({ data: z.array(pipelineSchema) }), 'Pipelines') },
    }),
    async (c) => c.json({ data: await callCrm(c, 'pipelines.list', {}) }, 200),
  );
  app.openapi(
    crmRoute('settings:manage', {
      method: 'post',
      path: '/pipelines',
      tags: pipelines,
      summary: 'Create a pipeline',
      request: { body: jsonBody(createPipelineSchema) },
      responses: { 201: json(pipelineSchema, 'The pipeline') },
    }),
    async (c) => c.json(await callCrm(c, 'pipelines.create', c.req.valid('json')), 201),
  );
  app.openapi(
    crmRoute('opportunities:read', {
      method: 'get',
      path: '/pipelines/{id}',
      tags: pipelines,
      summary: 'Get a pipeline',
      request: { params: idParamSchema },
      responses: { 200: json(pipelineSchema, 'The pipeline') },
    }),
    async (c) => c.json(await callCrm(c, 'pipelines.get', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('settings:manage', {
      method: 'patch',
      path: '/pipelines/{id}',
      tags: pipelines,
      summary: 'Update a pipeline',
      request: { params: idParamSchema, body: jsonBody(updatePipelineSchema) },
      responses: { 200: json(pipelineSchema, 'The pipeline') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'pipelines.update', {
          id: c.req.valid('param').id,
          data: c.req.valid('json'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute('settings:manage', {
      method: 'delete',
      path: '/pipelines/{id}',
      tags: pipelines,
      summary: 'Delete an empty pipeline',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => c.json(await callCrm(c, 'pipelines.delete', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('settings:manage', {
      method: 'post',
      path: '/pipelines/{id}/stages',
      tags: pipelines,
      summary: 'Add a stage',
      request: { params: idParamSchema, body: jsonBody(createStageSchema) },
      responses: { 201: json(pipelineSchema, 'The pipeline') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'pipelines.createStage', {
          pipelineId: c.req.valid('param').id,
          data: c.req.valid('json'),
        }),
        201,
      ),
  );
  app.openapi(
    crmRoute('settings:manage', {
      method: 'patch',
      path: '/pipelines/{id}/stages/{stageId}',
      tags: pipelines,
      summary: 'Update a stage',
      request: { params: stageIdParamSchema, body: jsonBody(updateStageSchema) },
      responses: { 200: json(pipelineSchema, 'The pipeline') },
    }),
    async (c) => {
      const { id, stageId } = c.req.valid('param');
      return c.json(
        await callCrm(c, 'pipelines.updateStage', {
          pipelineId: id,
          stageId,
          data: c.req.valid('json'),
        }),
        200,
      );
    },
  );
  app.openapi(
    crmRoute('settings:manage', {
      method: 'delete',
      path: '/pipelines/{id}/stages/{stageId}',
      tags: pipelines,
      summary: 'Delete an unused stage',
      request: { params: stageIdParamSchema },
      responses: { 200: json(pipelineSchema, 'The pipeline') },
    }),
    async (c) => {
      const { id, stageId } = c.req.valid('param');
      return c.json(await callCrm(c, 'pipelines.deleteStage', { pipelineId: id, stageId }), 200);
    },
  );

  // --------------------------------------------------------- opportunities
  const opps = ['Opportunities'];
  app.openapi(
    crmRoute('opportunities:read', {
      method: 'get',
      path: '/opportunities',
      tags: opps,
      summary: 'List opportunities',
      request: { query: listOpportunitiesQuerySchema },
      responses: { 200: json(pageOf(opportunitySchema), 'A page of opportunities, newest first') },
    }),
    async (c) => c.json(await callCrm(c, 'opportunities.list', c.req.valid('query')), 200),
  );
  app.openapi(
    crmRoute('opportunities:write', {
      method: 'post',
      path: '/opportunities',
      tags: opps,
      summary: 'Create an opportunity',
      request: { body: jsonBody(createOpportunitySchema) },
      responses: { 201: json(opportunitySchema, 'The opportunity') },
    }),
    async (c) => c.json(await callCrm(c, 'opportunities.create', c.req.valid('json')), 201),
  );
  app.openapi(
    crmRoute('opportunities:read', {
      method: 'get',
      path: '/opportunities/{id}',
      tags: opps,
      summary: 'Get an opportunity',
      request: { params: idParamSchema },
      responses: { 200: json(opportunitySchema, 'The opportunity') },
    }),
    async (c) => c.json(await callCrm(c, 'opportunities.get', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('opportunities:write', {
      method: 'patch',
      path: '/opportunities/{id}',
      tags: opps,
      summary: 'Update an opportunity',
      description:
        'Changing `stage_id` records the move and emits `opportunity.stage_changed` (+ won/lost).',
      request: { params: idParamSchema, body: jsonBody(updateOpportunitySchema) },
      responses: { 200: json(opportunitySchema, 'The opportunity') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'opportunities.update', {
          id: c.req.valid('param').id,
          data: c.req.valid('json'),
        }),
        200,
      ),
  );
  app.openapi(
    crmRoute('opportunities:write', {
      method: 'delete',
      path: '/opportunities/{id}',
      tags: opps,
      summary: 'Delete an opportunity',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => c.json(await callCrm(c, 'opportunities.delete', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('opportunities:write', {
      method: 'post',
      path: '/opportunities/{id}/restore',
      tags: opps,
      summary: 'Restore a deleted opportunity',
      request: { params: idParamSchema },
      responses: { 200: json(opportunitySchema, 'The opportunity') },
    }),
    async (c) => c.json(await callCrm(c, 'opportunities.restore', c.req.valid('param')), 200),
  );
  app.openapi(
    crmRoute('opportunities:read', {
      method: 'get',
      path: '/opportunities/{id}/timeline',
      tags: opps,
      summary: 'Activity timeline of an opportunity',
      request: { params: idParamSchema, query: pageQuerySchema },
      responses: { 200: json(pageOf(activitySchema), 'Activities, newest first') },
    }),
    async (c) => {
      const timeline = await callCrm(c, 'timeline', {
        subject: 'opportunity',
        id: c.req.valid('param').id,
        ...c.req.valid('query'),
      });
      return c.json({ ...timeline, data: restrictEmailActivitySubjects(c, timeline.data) }, 200);
    },
  );
}

async function validateSalesIntakeAssignee(
  c: Parameters<typeof getTenant>[0],
  input: ReturnType<typeof createSalesIntakeSchema.parse>,
): Promise<void> {
  const { tenant } = getTenant(c);
  if (input.assignee_id != null) {
    const active = await c.env.DB.prepare(
      `SELECT 1 AS active FROM memberships
        WHERE tenant_id = ? AND user_id = ? AND role = 'sales'`,
    )
      .bind(tenant.id, input.assignee_id)
      .first<{ active: number }>();
    if (active === null) {
      throw new CrmError('validation_failed', 'assignee must be an active salesperson', [
        { path: 'assignee_id', message: 'assignee must be an active salesperson' },
      ]);
    }
  }
  if (input.group_id != null) {
    const group = await callCrm(c, 'sales.groups.get', { id: input.group_id });
    if (
      input.assignee_id != null &&
      !group.members.some((member) => member.user_id === input.assignee_id && member.active)
    ) {
      throw new CrmError('validation_failed', 'assignee must be active in the selected group', [
        { path: 'assignee_id', message: 'assignee must be active in the selected group' },
      ]);
    }
  }
}
