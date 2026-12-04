import type {
  BroadcastSchedule,
  CreateFolderInput,
  MoveFolderItemsInput,
  TestSendInput,
  UpdateFolderInput,
} from '@amable/api-types';
import type { EmailSendRequest } from '@amable/core';
import * as broadcasts from '../broadcast/service';
import { getBroadcastRow } from '../broadcast/store';
import { chunks, placeholders } from '../crm/db/sql';
import { CrmError, type CrmErrorShape } from '../crm/errors';
import { MailError, type MailDeps, type MailErrorShape } from './context';
import * as library from './library';
import { ackEmailEvents, pendingEmailEvents } from './outbox';
import { processSends } from './pipeline';
import * as settings from './settings';
import { mailReportOps } from './report-queries';
import { queueSingleEmail } from './single';
import * as suppressions from './suppressions';
import * as tracking from './tracking';
import { snippetWithUsage, templateWithUsage } from './usage';
import { handleProviderWebhook } from './webhooks';

interface TestSendOperation {
  id: string;
  data: TestSendInput;
  callerId: string;
  renderPolicy?: broadcasts.TestSendRenderPolicy;
}

/**
 * Every operation of the email domain, reachable through the single MailDb RPC
 * entry point `mail(op, input)`. Inputs come from the verified REST layer (or
 * the queue consumer / public endpoints, which verify tokens and signatures).
 */
const mailOps = {
  // templates & snippets
  'templates.list': library.listTemplates,
  'templates.get': library.getTemplate,
  'templates.getWithUsage': templateWithUsage,
  'templates.existing': (deps: MailDeps, { ids }: { ids: string[] }): string[] =>
    chunks(ids).flatMap((chunk) => deps.db.all<{ id: string }>(
      `SELECT id FROM mail_templates WHERE deleted_at IS NULL AND id IN (${placeholders(chunk.length)})`,
      ...chunk,
    ).map(({ id }) => id)),
  'templates.create': library.createTemplate,
  'templates.update': library.updateTemplate,
  'templates.delete': library.deleteTemplate,
  'templates.testSend': async (deps: MailDeps, input: TestSendOperation) => {
    return broadcasts.testSend(deps, {
      content: () => library.loadTemplateContent(deps, input.id, null),
      userIds: input.data.user_ids ?? [input.callerId],
      contactId: input.data.contact_id ?? null,
      renderPolicy: input.renderPolicy,
    });
  },
  // template folders
  'templates.folders.list': (deps: MailDeps, _input: Record<string, never>) =>
    library.templateFolders(deps).tree(),
  'templates.folders.get': (deps: MailDeps, input: { id: string }) =>
    library.templateFolders(deps).get(input),
  'templates.folders.create': (deps: MailDeps, input: CreateFolderInput) =>
    library.templateFolders(deps).create(input),
  'templates.folders.update': (deps: MailDeps, input: { id: string; data: UpdateFolderInput }) =>
    library.templateFolders(deps).update(input),
  'templates.folders.delete': (
    deps: MailDeps,
    input: { id: string; mode: 'empty' | 'move_to_parent' },
  ) => library.templateFolders(deps).delete(input),
  'templates.folders.moveItems': (deps: MailDeps, input: MoveFolderItemsInput) =>
    library.templateFolders(deps).moveItems(input),
  'snippets.list': (deps: MailDeps, _input: Record<string, never>) => library.listSnippets(deps),
  'snippets.get': library.getSnippet,
  'snippets.getWithUsage': snippetWithUsage,
  'snippets.create': library.createSnippet,
  'snippets.update': library.updateSnippet,
  'snippets.delete': library.deleteSnippet,
  // suppressions & messages
  'suppressions.list': suppressions.listSuppressions,
  'suppressions.add': suppressions.addSuppression,
  'suppressions.remove': suppressions.removeSuppression,
  'messages.byContact': suppressions.listContactMessages,
  'messages.countByContact': suppressions.countContactMessages,
  'messages.get': suppressions.getMessage,
  'messages.sendSingle': queueSingleEmail,
  // settings
  'settings.get': (deps: MailDeps, _input: Record<string, never>) => settings.readSettings(deps),
  'settings.timezone': (deps: MailDeps, _input: Record<string, never>) => ({
    timezone: settings.tenantTimeZone(deps),
    footerAddress: settings.getSetting(deps, 'physical_address'),
    brand: settings.emailBrand(deps),
  }),
  'settings.update': settings.updateSettings,
  'settings.resume': async (deps: MailDeps, _input: Record<string, never>) => {
    settings.resumeSending(deps);
    const { providerTenantId } = await deps.sending();
    if (providerTenantId !== null) await deps.provider.resumeTenant(providerTenantId);
    return settings.readSettings(deps);
  },
  // broadcasts
  'broadcasts.list': broadcasts.listBroadcasts,
  'broadcasts.get': broadcasts.getBroadcast,
  'broadcasts.create': broadcasts.createBroadcast,
  'broadcasts.update': broadcasts.updateBroadcast,
  'broadcasts.delete': broadcasts.deleteBroadcast,
  'broadcasts.estimate': broadcasts.estimateBroadcast,
  'broadcasts.schedule': (deps: MailDeps, input: { id: string; schedule: BroadcastSchedule }) =>
    broadcasts.scheduleBroadcast(deps, input),
  'broadcasts.pause': broadcasts.pauseBroadcast,
  'broadcasts.resume': broadcasts.resumeBroadcast,
  'broadcasts.cancel': broadcasts.cancelBroadcast,
  'broadcasts.stats': broadcasts.broadcastStats,
  'broadcasts.testSend': async (deps: MailDeps, input: TestSendOperation) => {
    return broadcasts.testSend(deps, {
      content: () => broadcasts.broadcastContent(deps, getBroadcastRow(deps, input.id)),
      userIds: input.data.user_ids ?? [input.callerId],
      contactId: input.data.contact_id ?? null,
      renderPolicy: input.renderPolicy,
    });
  },
  'broadcasts.tick': (deps: MailDeps, _input: Record<string, never>) => broadcasts.broadcastTick(deps),
  // pipeline, tracking, webhooks, outbox
  'send.process': (deps: MailDeps, input: { batch: { request: EmailSendRequest; queueAttempts: number }[] }) =>
    processSends(deps, input.batch),
  'track.click': tracking.recordClick,
  'track.open': tracking.recordOpen,
  'unsubscribe.info': tracking.unsubscribeInfo,
  'unsubscribe.confirm': tracking.unsubscribe,
  'tracking.set': tracking.setOpenTracking,
  'webhooks.provider': handleProviderWebhook,
  'events.pending': pendingEmailEvents,
  'events.ack': ackEmailEvents,
  // report engine (read-only aggregates)
  ...mailReportOps,
} satisfies Record<string, (deps: MailDeps, input: never) => unknown>;

type MailOps = typeof mailOps;
export type MailOpName = keyof MailOps;
export type MailOpInput<K extends MailOpName> = Parameters<MailOps[K]>[1];
export type MailOpOutput<K extends MailOpName> = Awaited<ReturnType<MailOps[K]>>;

export type MailResult<T> =
  | { ok: true; value: T }
  // The shared folder store raises CRM errors (their details are a list).
  | { ok: false; error: MailErrorShape | CrmErrorShape };

function isMailOp(op: string): op is MailOpName {
  return Object.hasOwn(mailOps, op);
}

/** Runs one op; domain errors become `{ ok: false }` (classes don't survive RPC). */
export async function runMailOp(deps: MailDeps, op: string, input: unknown): Promise<MailResult<unknown>> {
  if (!isMailOp(op)) {
    return { ok: false, error: { code: 'unknown_op', status: 400, message: `unknown mail op ${op}` } };
  }
  const fn = mailOps[op] as (deps: MailDeps, input: unknown) => unknown;
  try {
    return { ok: true, value: await fn(deps, input) };
  } catch (error) {
    if (error instanceof MailError || error instanceof CrmError)
      return { ok: false, error: error.toShape() };
    throw error;
  }
}
