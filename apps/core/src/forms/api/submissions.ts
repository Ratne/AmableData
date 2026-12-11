import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context, MiddlewareHandler } from 'hono';
import { decodeTime } from 'ulid';
import {
  archivedMonthsSchema,
  archivedSubmissionsParamSchema,
  archivedSubmissionsQuerySchema,
  archivedSubmissionsSchema,
  contactSubmissionDetailSchema,
  contactSubmissionParamSchema,
  contactSubmissionSchema,
  deletedResponseSchema,
  formIdParamSchema,
  formSubmissionSchema,
  idParamSchema,
  listContactSubmissionsQuerySchema,
  listSubmissionsQuerySchema,
  pageOf,
  submissionFileParamSchema,
  reprocessSubmissionSchema,
  submissionParamSchema,
} from '@amable/api-types';
import { isFileList } from '@amable/forms';
import { monthKey } from '../../archive/model';
import { archiveCatalog, archiveMonths, readArchiveObject } from '../../archive/read';
import { callCrm, CrmHttpError, crmRoute, json, jsonBody } from '../../crm/api/core';
import { audit, getTenant, type AppEnv } from '../../middleware';
import { fileHeaders } from '../../pages/media';
import { deleteSubmissionFiles, formFileKey } from '../files';
import { processSubmission } from '../process';
import type { DeliveryRow, SubmissionRow } from '../submissions';
import {
  submissionsTag,
  serializeSubmission,
  readSubmissionPolicy,
  restrictReprocessedSubmission,
  restrictSubmissionValues,
  requireContactsRead,
  serializeContactSubmission,
  serializeContactSubmissionDetail,
} from './shared';

/** Keeps replay bodies encrypted at rest and applies the MCP policy to both fresh and cached DTOs. */
export const protectSubmissionReprocess: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== 'POST') return next();
  const restricted = restrictSubmissionValues(c);
  c.set('idempotentResponseEncryption', restricted ? 'read_write' : 'read');
  if (!restricted) return next();
  await next();
  if (!c.res.ok) return;
  const submission = formSubmissionSchema.parse(await c.res.json());
  const body = await restrictReprocessedSubmission(c, submission);
  const headers = new Headers(c.res.headers);
  headers.delete('content-length');
  c.res = Response.json(body, { status: c.res.status, headers });
};

/** A live submission, or one moved to the archive (under the month of its id) past the retention window. */
async function findSubmission(c: Context<AppEnv>, formId: string, submissionId: string): Promise<SubmissionRow | null> {
  try {
    return (await callCrm(c, 'forms.getSubmission', { formId, id: submissionId })).submission;
  } catch (error) {
    if (!(error instanceof CrmHttpError && error.shape.status === 404)) throw error;
  }
  let time: number;
  try {
    time = decodeTime(submissionId);
  } catch {
    return null;
  }
  // The row's created_at follows its id by moments: a submission at the turn of a month may sit in the next one.
  const months = [...new Set([time, time + 60_000].map(monthKey))];
  for (const month of months) {
    for (const entry of await archiveCatalog(c, 'form_submissions', formId, { month })) {
      for await (const row of readArchiveObject(c, entry)) {
        if (row['id'] === submissionId) return row as unknown as SubmissionRow;
      }
    }
  }
  return null;
}

export function registerSubmissionsRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('forms:submissions_read', {
      method: 'get',
      path: '/forms/{formId}/submissions',
      tags: submissionsTag,
      summary: 'List submissions with their decrypted values (newest first)',
      request: { params: formIdParamSchema, query: listSubmissionsQuerySchema },
      responses: { 200: json(pageOf(formSubmissionSchema), 'Submissions') },
    }),
    async (c) => {
      const { formId } = c.req.valid('param');
      const page = await callCrm(c, 'forms.listSubmissions', {
        formId,
        ...c.req.valid('query'),
      });
      const policy = await readSubmissionPolicy(c, formId);
      const data = await Promise.all(
        page.rows.map((r) => serializeSubmission(c, r.submission, r.deliveries, policy)),
      );
      return c.json({ data, next_cursor: page.next_cursor }, 200);
    },
  );
  router.openapi(
    crmRoute('forms:submissions_read', {
      method: 'get',
      path: '/forms/{formId}/submissions/{submissionId}',
      tags: submissionsTag,
      summary: 'Get a decrypted submission with its delivery log',
      request: { params: submissionParamSchema },
      responses: { 200: json(formSubmissionSchema, 'The submission') },
    }),
    async (c) => {
      const { formId, submissionId } = c.req.valid('param');
      const found = await callCrm(c, 'forms.getSubmission', { formId, id: submissionId });
      const policy = await readSubmissionPolicy(c, formId);
      return c.json(await serializeSubmission(c, found.submission, found.deliveries, policy), 200);
    },
  );
  router.openapi(
    crmRoute('forms:submissions_read', {
      method: 'get',
      path: '/forms/{formId}/archivedSubmissions',
      tags: submissionsTag,
      summary:
        'Months of submissions moved to the archive (past the retention window), newest first',
      request: { params: formIdParamSchema },
      responses: {
        200: json(archivedMonthsSchema, 'Archived months with their submission counts'),
      },
    }),
    async (c) =>
      c.json(
        { data: await archiveMonths(c, 'form_submissions', c.req.valid('param').formId) },
        200,
      ),
  );
  router.openapi(
    crmRoute('forms:submissions_read', {
      method: 'get',
      path: '/forms/{formId}/archivedSubmissions/{month}',
      tags: submissionsTag,
      summary: 'Decrypted submissions of one archived month, oldest first (offset-paginated)',
      request: { params: archivedSubmissionsParamSchema, query: archivedSubmissionsQuerySchema },
      responses: { 200: json(archivedSubmissionsSchema, 'A page of archived submissions') },
    }),
    async (c) => {
      const { formId, month } = c.req.valid('param');
      const { offset, limit } = c.req.valid('query');
      const entries = await archiveCatalog(c, 'form_submissions', formId, { month });
      const rows: Record<string, unknown>[] = [];
      let seen = 0;
      let more = false;
      scan: for (const entry of entries.sort((a, b) => a.part - b.part)) {
        if (seen + entry.rows <= offset) {
          seen += entry.rows;
          continue;
        }
        for await (const row of readArchiveObject(c, entry)) {
          seen += 1;
          if (seen <= offset) continue;
          if (rows.length === limit) {
            more = true;
            break scan;
          }
          rows.push(row);
        }
      }
      const policy = rows.length > 0 ? await readSubmissionPolicy(c, formId) : undefined;
      const data = await Promise.all(
        rows.map((row) =>
          serializeSubmission(
            c,
            row as unknown as SubmissionRow,
            Array.isArray(row['deliveries']) ? (row['deliveries'] as DeliveryRow[]) : [],
            policy,
          ),
        ),
      );
      return c.json({ data, next_offset: more ? offset + rows.length : null }, 200);
    },
  );
  router.openapi(
    crmRoute('forms:submissions_read', {
      method: 'get',
      path: '/forms/{formId}/submissions/{submissionId}/files/{fileId}',
      tags: submissionsTag,
      summary: 'A file uploaded with a submission (private: only through this authenticated route)',
      request: { params: submissionFileParamSchema },
      responses: { 200: { description: 'File bytes' } },
    }),
    async (c) => {
      const { formId, submissionId, fileId } = c.req.valid('param');
      const submission = await findSubmission(c, formId, submissionId);
      if (submission === null) return c.json({ error: 'not_found', message: 'file not found' }, 404) as never;
      // The same values the caller can read in the submission.
      const policy = await readSubmissionPolicy(c, formId);
      const { values } = await serializeSubmission(c, submission, [], policy);
      const file = Object.values(values)
        .flatMap((value) => (isFileList(value) ? value : []))
        .find((candidate) => candidate.id === fileId);
      const object =
        file === undefined
          ? null
          : await c.env.FILES.get(formFileKey(getTenant(c).tenant.id, submissionId, file));
      if (file === undefined || object === null) {
        return c.json({ error: 'not_found', message: 'file not found' }, 404) as never;
      }
      await audit(c, 'forms.submission_file_downloaded', {
        target: submissionId,
        details: { form_id: formId, file_id: file.id },
      });
      return new Response(object.body, {
        headers: {
          ...fileHeaders(file.type, file.name),
          'content-length': String(object.size),
          'cache-control': 'private, no-store',
        },
      }) as never;
    },
  );
  router.openapi(
    crmRoute('forms:read', {
      method: 'get',
      path: '/contacts/{id}/submissions',
      tags: submissionsTag,
      summary: "A contact's form submissions across every form (metadata only, newest first)",
      description:
        'Form name, page, status and dates; values stay encrypted (read one with `GET /contacts/{id}/submissions/{submissionId}`). Cursor-paginated. Also requires `contacts:read`.',
      request: { params: idParamSchema, query: listContactSubmissionsQuerySchema },
      responses: {
        200: json(pageOf(contactSubmissionSchema), 'A page of submissions, newest first'),
      },
    }),
    async (c) => {
      requireContactsRead(c);
      const page = await callCrm(c, 'forms.contactSubmissions', {
        id: c.req.valid('param').id,
        ...c.req.valid('query'),
      });
      return c.json(
        { data: page.rows.map(serializeContactSubmission), next_cursor: page.next_cursor },
        200,
      );
    },
  );
  router.openapi(
    crmRoute('forms:submissions_read', {
      method: 'get',
      path: '/contacts/{id}/submissions/{submissionId}',
      tags: submissionsTag,
      summary: 'One decrypted submission of a contact',
      description:
        'Values in form field order, rendered as text. Sensitive values (fields flagged sensitive, or mapped to a sensitive custom field) are masked unless the caller has `contacts:read_sensitive`. Also requires `contacts:read`.',
      request: { params: contactSubmissionParamSchema },
      responses: { 200: json(contactSubmissionDetailSchema, 'The submission') },
    }),
    async (c) => {
      requireContactsRead(c);
      const found = await callCrm(c, 'forms.contactSubmission', c.req.valid('param'));
      return c.json(await serializeContactSubmissionDetail(c, found), 200);
    },
  );
  router.openapi(
    crmRoute('forms:write', {
      method: 'delete',
      path: '/forms/{formId}/submissions/{submissionId}',
      tags: submissionsTag,
      summary: 'Erase a submission (encrypted values are wiped; the CRM contact is kept)',
      request: { params: submissionParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const { formId, submissionId } = c.req.valid('param');
      const result = await callCrm(c, 'forms.deleteSubmission', { formId, id: submissionId });
      await deleteSubmissionFiles(c.env.FILES, getTenant(c).tenant.id, submissionId);
      await audit(c, 'forms.submission_deleted', {
        target: submissionId,
        details: { form_id: formId },
      });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('forms:write', {
      method: 'post',
      path: '/forms/{formId}/submissions/{submissionId}/reprocess',
      tags: submissionsTag,
      summary:
        'Process again: apply to the CRM if it failed, retry deliveries that did not succeed',
      description:
        'Successful deliveries are never repeated. Skipped ones run again: with conditions "respect" (default) only if the connection conditions now hold, with "ignore" always.',
      request: {
        params: submissionParamSchema,
        body: { ...jsonBody(reprocessSubmissionSchema), required: false },
      },
      responses: { 200: json(formSubmissionSchema, 'The submission') },
    }),
    async (c) => {
      const { formId, submissionId } = c.req.valid('param');
      const conditions = c.req.valid('json')?.conditions ?? 'respect';
      await callCrm(c, 'forms.getSubmission', { formId, id: submissionId });
      await processSubmission(c.env, getTenant(c).tenant.id, submissionId, {
        attempt: 1,
        final: true,
        manual: { conditions },
      });
      await audit(c, 'forms.submission_reprocessed', {
        target: submissionId,
        details: { form_id: formId, conditions },
      });
      const found = await callCrm(c, 'forms.getSubmission', { formId, id: submissionId });
      return c.json(
        await serializeSubmission(c, found.submission, found.deliveries, undefined),
        200,
      );
    },
  );
}
