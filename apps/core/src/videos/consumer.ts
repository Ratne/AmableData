import type { CrmActor } from '../crm/context';
import { CrmError } from '../crm/errors';
import type { CrmOpOutput, CrmResult } from '../crm/ops';
import type { Env } from '../env';
import type { VideoEventsMessage } from './ingest';

/** Queue of the viewing events of the public players. */
export const EVENTS_ROLLUP_QUEUE = 'events-rollup';
/** Deliveries of a message: the default of the queue (one try and three more), which has no dead letters. */
const LAST_ATTEMPT = 4;

const SYSTEM: CrmActor = { type: 'system', id: null, canReadSensitive: false };

const isVideoEvents = (body: unknown): body is VideoEventsMessage =>
  typeof body === 'object' &&
  body !== null &&
  (body as { type?: unknown }).type === 'video-events' &&
  typeof (body as { tenantId?: unknown }).tenantId === 'string';

/**
 * Counts the events of a batch, one write per workspace. A message delivered
 * twice counts once (`video_batches`). When a workspace cannot be reached its
 * messages are tried again; past the last attempt they are lost and reported.
 */
export async function consumeVideoEvents(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  const tenants = new Map<string, Array<Message<VideoEventsMessage>>>();
  for (const message of batch.messages) {
    if (!isVideoEvents(message.body)) {
      message.ack();
      continue;
    }
    const list = tenants.get(message.body.tenantId) ?? [];
    list.push(message as Message<VideoEventsMessage>);
    tenants.set(message.body.tenantId, list);
  }
  let lost: unknown = null;
  for (const [tenantId, messages] of tenants) {
    try {
      const result = (await env.TENANT_DB.get(env.TENANT_DB.idFromName(tenantId)).crm(
        'videos.ingest',
        SYSTEM,
        { items: messages.map((message) => message.body) },
      )) as CrmResult<CrmOpOutput<'videos.ingest'>>;
      if (!result.ok) throw new CrmError(result.error.code, result.error.message);
      for (const message of messages) message.ack();
      if (result.value.emitted > 0) {
        await env.ENGINE.get(env.ENGINE.idFromName(tenantId))
          .kick(tenantId)
          // The committed events remain available to the periodic poll of the engine.
          .catch((error: unknown) => console.warn('[videos] automation wake failed', error));
      }
    } catch (error) {
      console.error('[videos] events not counted', error);
      for (const message of messages) {
        message.retry({ delaySeconds: 30 * message.attempts });
        if (message.attempts >= LAST_ATTEMPT) lost = error;
      }
    }
  }
  if (lost !== null) throw lost;
}
