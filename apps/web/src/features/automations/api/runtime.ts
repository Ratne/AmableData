import type {
  AutomationJson,
  AutomationRuntimeCatalog,
  AutomationDestinationWrite,
  AutomationHttpFixture,
  StepOf,
} from '@amable/api-types';
import type {
  runtimeHoldsPageSchema,
  runtimeInventoryPageSchema,
  runtimeReconcileSchema,
  runtimeSettingsPatchSchema,
  runtimeAdoptSchema,
} from '@amable/api-types';
import { useQuery } from '@tanstack/react-query';
import { request } from '../../../lib/tenant-api';

export type RuntimePreview = {
  step: StepOf<'javascript'>;
  inputData: Record<string, AutomationJson>;
  fixtures?: AutomationHttpFixture[];
  now?: string;
  contact_id?: string;
};
export type PreviewResult = {
  output: AutomationJson;
  logs: string[];
  requests: number;
  elapsed_ms: number;
};
export const runtimeKey = (slug: string) => ['automationRuntime', slug] as const;
export function runtimeClient(slug: string) {
  const base = `/api/v2/t/${encodeURIComponent(slug)}/automationRuntime`;
  return {
    catalog: () => request<AutomationRuntimeCatalog>(base + '/catalog'),
    preview: (json: RuntimePreview) =>
      request<PreviewResult>(base + '/preview', { method: 'POST', json }),
    settings: (json: (typeof runtimeSettingsPatchSchema)['_output']) =>
      request(base + '/settings', { method: 'PATCH', json }),
    destination: (id: string, json: AutomationDestinationWrite) =>
      request(base + '/destinations/' + encodeURIComponent(id), { method: 'PUT', json }),
    library: (json: { name: string; version: string; enabled?: boolean }) =>
      request(base + '/libraries', { method: json.enabled === undefined ? 'POST' : 'PATCH', json }),
    inventory: (page: number) =>
      request<(typeof runtimeInventoryPageSchema)['_output']>(base + '/inventory', {
        query: { page, limit: 25 },
      }),
    holds: (page: number) =>
      request<(typeof runtimeHoldsPageSchema)['_output']>(base + '/holds', {
        query: { page, limit: 25 },
      }),
    reconcile: (json: (typeof runtimeReconcileSchema)['_output']) =>
      request(base + '/reconcile', { method: 'POST', json }),
    restore: (tag: string) => request(base + '/restore-review', { method: 'POST', json: { tag } }),
    adopt: (json: (typeof runtimeAdoptSchema)['_output']) =>
      request(base + '/adopt', { method: 'POST', json }),
  };
}

export function useRuntimeCatalog(slug: string, enabled = true) {
  return useQuery({
    queryKey: [...runtimeKey(slug), 'catalog'],
    queryFn: () => runtimeClient(slug).catalog(),
    enabled,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.libraries.some((item) => item.state === 'building') ? 5000 : false,
  });
}
