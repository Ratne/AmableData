import type { AutomationJson, StepOf } from '@amable/api-types';
import type { AppActionPort } from '../apps/actions';
import type { SecretBox } from '@amable/auth/security';
import type { EmailSendRequest, QuotaGuard } from '@amable/core';
import type { CrmActor } from '../crm/context';
import type { CrmErrorShape } from '../crm/errors';
import type { CrmOpInput, CrmOpName, CrmOpOutput, CrmResult } from '../crm/ops';

/**
 * Everything the automation engine needs from the outside world. The Engine DO
 * wires them to the TenantDb RPC, the email queue, `fetch` and the DO alarm;
 * tests wire them to an in-memory tenant and fakes.
 */

/** Calls a CRM operation in the tenant's TenantDb (untyped: commerce ops may not exist yet). */
export interface CrmPort {
  call(op: string, input: unknown): Promise<CrmResult<unknown>>;
}

interface EmailQueuePort {
  send(message: EmailSendRequest): Promise<void>;
}

/** Single DO alarm: `null` clears it. */
interface AlarmPort {
  set(at: number | null): Promise<void>;
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

interface WebhookPublisher {
  publish(
    events: ReadonlyArray<{
      id: string;
      type: string;
      occurredAt: string;
      payload: Readonly<Record<string, unknown>>;
    }>,
  ): Promise<void>;
}

export interface AutomationExecution {
  readonly source: 'http' | 'javascript';
  readonly effectKey?:string;
  readonly legacyCause?:boolean;
  readonly destinationId?: string;
  readonly timeoutMs?: number;
  readonly key: string;
  readonly tenantId: string;
  readonly automationId: string;
  readonly versionId: string;
  readonly stepId: string;
  readonly enrollmentId: string;
  readonly contactId: string;
  readonly now: number;
  assertOutbound(): Promise<void>;
}
export interface GatewayRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
}

export interface EnginePorts {
  readonly javascript?: {
    run(
      input: AutomationExecution & {
        step: StepOf<'javascript'>;
        inputData: Record<string, AutomationJson>;
      },
    ): Promise<{ output: AutomationJson }>;
  };
  readonly automationHttp?: (
    execution: AutomationExecution,
    request: GatewayRequest,
  ) => Promise<{ status: number; body: string; headers?: Record<string, string> }>;
  readonly tenantId: string;
  readonly crm: CrmPort;
  readonly email: EmailQueuePort;
  readonly quota: QuotaGuard;
  readonly fetch: FetchFn;
  readonly alarm: AlarmPort;
  /**
   * Encrypts the HTTP signing secrets at rest (`AUTH_ENCRYPTION_KEY`). Without
   * it (no key configured) secrets are stored as generated.
   */
  readonly secretBox?: () => Promise<SecretBox | null>;
  /** Outgoing webhooks: permitted events are offered for fan-out (at-least-once). */
  readonly webhooks?: WebhookPublisher;
  /** Actions of installed apps (`app_action` steps); without it those steps are skipped. */
  readonly apps?: AppActionPort;
  now(): number;
  newId(): string;
}

/** Actor of every CRM change made by an automation. */
export const ENGINE_ACTOR: CrmActor = { type: 'system', id: null, canReadSensitive: true };

/** A CRM call answered with a domain error (4xx). */
/** Authorization changed while preparing a scheduled effect. Keep its position pending. */
export class ScheduledOutboundHold extends Error {}

export class CrmCallError extends Error {
  constructor(readonly shape: CrmErrorShape) {
    super(`${shape.code}: ${shape.message}`);
    this.name = 'CrmCallError';
  }
}

/** Typed CRM call; domain errors become `CrmCallError`, transport errors propagate. */
export async function crmCall<K extends CrmOpName>(
  port: CrmPort,
  op: K,
  input: CrmOpInput<K>,
): Promise<CrmOpOutput<K>> {
  const result = await port.call(op, input);
  if (!result.ok) throw new CrmCallError(result.error);
  return result.value as CrmOpOutput<K>;
}
