import type {
  DomainKind,
  TenantDomain,
  WebhookDelivery,
  WebhookDeliveryDetail,
  WebhookDeliveryStatus as DeliveryStatus,
  WebhookEndpoint,
} from '@amable/api-types';
import type { Permission } from '@amable/core';
import type { MessageKey } from '@amable/i18n';
import { toast } from '@amable/ui';
import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { ApiError } from '../../lib/api';
import { apiErrorMessage, useTenantMeQuery } from '../../lib/feature-hooks';
import { request } from '../../lib/tenant-api';
import type { AgentPolicy, AgentRisk, ExpiryDays } from './agent-keys';

type ApiKeyStatus = 'active' | 'expired' | 'revoked' | 'creator_inactive';

export interface ApiKey {
  readonly id: string;
  readonly name: string;
  readonly prefix: string;
  readonly scopes: Permission[];
  readonly createdBy: string | null;
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
  readonly revokedAt: number | null;
  readonly revokedBy: string | null;
  readonly kind: 'api' | 'agent';
  readonly description: string | null;
  readonly expiresAt: number | null;
  readonly policy: AgentPolicy | null;
  readonly status: ApiKeyStatus;
}

export interface AgentKeyFields {
  name: string;
  description: string | null;
  scopes: Permission[];
  expires_in_days: ExpiryDays | null;
  policy: AgentPolicy;
}

export interface McpCall {
  readonly id: string;
  readonly tool: string;
  readonly operation: string | null;
  readonly risk_class: AgentRisk;
  readonly outcome: 'ok' | 'error' | 'denied' | 'declined';
  readonly duration_ms: number;
  readonly ip: string | null;
  readonly created_at: number;
}

export interface CallFilters {
  cursor?: string;
  outcome?: McpCall['outcome'];
  risk_class?: AgentRisk;
}

export type { DeliveryStatus, DomainKind, TenantDomain, WebhookDelivery, WebhookEndpoint };

interface DomainList {
  readonly automation: 'cloudflare' | 'fake' | 'manual';
  readonly edge_hostname: string;
  readonly data: TenantDomain[];
}

interface SendingStatus {
  readonly state: 'verified' | 'unverified' | 'dev_override';
  readonly can_send: boolean;
  readonly verified_domains: string[];
  /** Absent on servers older than the field. */
  readonly dns_update_needed?: string[];
}

interface OutboundHold {
  readonly generation: number;
  readonly held: boolean;
  /** Present while a workspace restore is unfinished: the pause cannot be lifted yet. */
  readonly restoring?: number;
}

function developersApi(slug: string) {
  const admin = `/api/t/${encodeURIComponent(slug)}`;
  const v2 = `/api/v2/t/${encodeURIComponent(slug)}`;
  const post = <T>(path: string, body: unknown = {}) =>
    request<T>(path, { method: 'POST', json: body, idempotent: false });
  return {
    mcpAccess: {
      get: () => request<{ enabled: boolean }>(`${admin}/mcp-access`),
      set: (enabled: boolean) =>
        request<{ enabled: boolean }>(`${admin}/mcp-access`, { method: 'PUT', json: { enabled } }),
    },
    outboundHold: {
      get: () => request<OutboundHold>(`${admin}/mcp-outbound-hold`),
      resume: (generation: number) => post<OutboundHold>(`${admin}/mcp-outbound-hold`, { generation }),
    },
    apiKeys: {
      list: () => request<{ apiKeys: ApiKey[] }>(`${admin}/api-keys`),
      create: (input: { name: string; scopes: Permission[] } | (AgentKeyFields & { kind: 'agent' })) =>
        post<{ id: string; key: string; prefix: string; scopes: Permission[] }>(`${admin}/api-keys`, input),
      update: (id: string, input: Partial<AgentKeyFields>) =>
        request<{ apiKey: Omit<ApiKey, 'status'> }>(`${admin}/api-keys/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          json: input,
        }),
      revoke: (id: string) => request<{ ok: true }>(`${admin}/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      calls: (id: string, query: CallFilters) =>
        request<{ calls: McpCall[]; next_cursor: string | null }>(
          `${admin}/api-keys/${encodeURIComponent(id)}/calls`,
          { query },
        ),
    },
    webhooks: {
      eventTypes: () => request<{ data: string[] }>(`${v2}/webhooks/event-types`),
      list: () => request<{ data: WebhookEndpoint[] }>(`${v2}/webhooks`),
      create: (input: { url: string; description?: string; event_types: string[] }) =>
        post<{ endpoint: WebhookEndpoint; secret: string }>(`${v2}/webhooks`, input),
      update: (id: string, input: Partial<Pick<WebhookEndpoint, 'url' | 'description' | 'event_types' | 'status'>>) =>
        request<WebhookEndpoint>(`${v2}/webhooks/${id}`, { method: 'PATCH', json: input }),
      remove: (id: string) => request<{ ok: true }>(`${v2}/webhooks/${id}`, { method: 'DELETE' }),
      rotate: (id: string) => post<{ secret: string }>(`${v2}/webhooks/${id}/rotate-secret`),
      test: (id: string) => post<WebhookDelivery>(`${v2}/webhooks/${id}/test`),
      deliveries: (id: string, status?: DeliveryStatus) =>
        request<{ data: WebhookDelivery[] }>(`${v2}/webhooks/${id}/deliveries?limit=100${status ? `&status=${status}` : ''}`),
      delivery: (id: string) => request<WebhookDeliveryDetail>(`${v2}/webhooks/deliveries/${id}`),
      replay: (id: string) => post<WebhookDelivery>(`${v2}/webhooks/deliveries/${id}/replay`),
    },
    domains: {
      list: () => request<DomainList>(`${v2}/domains`),
      add: (input: { kind: DomainKind; hostname: string; paths?: string[] }) =>
        post<TenantDomain>(`${v2}/domains`, input),
      applyDns: (id: string) => post<TenantDomain>(`${v2}/domains/${id}/apply-dns`),
      verify: (id: string) => post<TenantDomain>(`${v2}/domains/${id}/verify`),
      remove: (id: string) => request<{ ok: true }>(`${v2}/domains/${id}`, { method: 'DELETE' }),
      sendingStatus: () => request<SendingStatus>(`${v2}/domains/sending-status`),
    },
  };
}

export type DevelopersApi = ReturnType<typeof developersApi>;

export const devKeys = {
  root: (slug: string) => ['developers', slug] as const,
  apiKeys: (slug: string) => ['developers', slug, 'api-keys'] as const,
  mcpAccess: (slug: string) => ['developers', slug, 'mcp-access'] as const,
  outboundHold: (slug: string) => ['developers', slug, 'outbound-hold'] as const,
  apiKeyCalls: (slug: string, id: string, filters: Omit<CallFilters, 'cursor'>) =>
    ['developers', slug, 'api-key-calls', id, filters] as const,
  webhooks: (slug: string) => ['developers', slug, 'webhooks'] as const,
  eventTypes: (slug: string) => ['developers', slug, 'event-types'] as const,
  deliveries: (slug: string, id: string, status: string) => ['developers', slug, 'deliveries', id, status] as const,
  domains: (slug: string) => ['developers', slug, 'domains'] as const,
  sending: (slug: string) => ['developers', slug, 'sending-status'] as const,
};

export function useDevelopersApi(): { slug: string; api: DevelopersApi } {
  const { tenant } = useParams({ strict: false });
  const slug = tenant ?? 'demo';
  return { slug, api: developersApi(slug) };
}

export function useTenantAccess() {
  const { slug } = useDevelopersApi();
  const me = useTenantMeQuery(slug);
  const set = new Set(me.data?.permissions ?? []);
  return {
    role: me.data?.role ?? null,
    permissions: me.data?.permissions ?? [],
    can: (p: Permission) => set.has(p),
    ready: me.isSuccess,
  };
}

/** Sending status for banners in the email surfaces (marketing email blocked until a domain is verified). */
export function useSendingStatus(slug: string) {
  return useQuery({
    queryKey: devKeys.sending(slug),
    queryFn: () => developersApi(slug).domains.sendingStatus(),
    staleTime: 60_000,
    retry: false,
  });
}

export function apiErrorCode(error: unknown): string {
  if (error instanceof ApiError)
    return error.code === 'http_error' ? `HTTP ${String(error.status)}` : error.code;
  return error instanceof Error ? error.message : String(error);
}

const ERROR_KEYS: Readonly<Record<string, MessageKey>> = {
  step_up_required: 'dev.agents.error.step_up_required',
  hostname_taken: 'dev.domains.hostnameTaken',
  portal_exists: 'dev.domains.portalExists',
  invalid_hostname: 'analytics.domains.error.invalid',
  automation_unavailable: 'dev.domains.automation.manual',
  zone_not_found: 'dev.error.zone_not_found',
  limit_reached: 'dev.error.limit_reached',
  endpoint_disabled: 'dev.error.endpoint_disabled',
  // Apps whose state changed since the page was loaded.
  not_active: 'crm.error.conflict',
  not_paused: 'crm.error.conflict',
  not_installed: 'crm.error.conflict',
  nothing_pending: 'crm.error.conflict',
  already_uninstalled: 'crm.error.conflict',
};

/** Text of a failed call for the user; `apiErrorCode` is for logic and technical details. */
export function errorMessage(t: ReturnType<typeof useI18n>['t'], error: unknown): string {
  return apiErrorMessage(
    t,
    error,
    {
      forbidden: 'crm.error.forbidden',
      notFound: 'crm.error.notFound',
      conflict: 'crm.error.conflict',
      validation: 'crm.error.validation',
    },
    (e) => {
      const key = ERROR_KEYS[e.code];
      if (key !== undefined) return t(key);
      if (e.code === 'dns_record_exists')
        return t('dev.error.dns_record_exists', {
          host: e.details[0]?.message ?? '',
          button: t('dev.domains.apply'),
        });
      // What the DNS or email provider answered.
      if ((e.status === 502 || e.status === 503) && e.detail !== null)
        return t('email.common.error', { message: e.detail });
      return null;
    },
  );
}

export function useDevMutation<TInput, TOutput>(options: {
  mutationFn: (input: TInput) => Promise<TOutput>;
  invalidate?: readonly QueryKey[];
  success?: string;
  onSuccess?: (output: TOutput) => void;
  /** Return true when the error was handled (e.g. a step-up was started). */
  onError?: (error: unknown, input: TInput) => boolean;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  return useMutation({
    mutationFn: options.mutationFn,
    onSuccess: async (output) => {
      for (const key of options.invalidate ?? []) await client.invalidateQueries({ queryKey: key });
      if (options.success !== undefined) toast.success(options.success);
      options.onSuccess?.(output);
    },
    onError: (error, input) => {
      if (options.onError?.(error, input) === true) return;
      toast.error(errorMessage(t, error));
    },
  });
}
