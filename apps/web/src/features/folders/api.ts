import type {
  AddressChanges,
  CreateFolderInput,
  DeleteFolderResult,
  Folder,
  FolderAddressInput,
  FolderAddressResult,
  FolderKind,
  FolderCodeInput,
  FolderTree,
  MoveFolderItemsResult,
  PageFolderCode,
  UpdateFolderInput,
} from '@amable/api-types';
import type { FolderCode } from '@amable/builder';
import { toast } from '@amable/ui';
import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useI18n } from '../../i18n';
import { request, TenantApiError } from '../../lib/tenant-api';
import { errorMessage, useTenantSlug } from '../crm/api/hooks';
import { ancestorsOf, indexFolders } from './lib/tree';

const PATHS: Record<FolderKind, string> = {
  automation: 'automationFolders',
  page: 'pageFolders',
  email_template: 'emailTemplateFolders',
  media: 'mediaFolders',
};

export const folderKeys = {
  tree: (slug: string, kind: FolderKind) => ['folders', slug, kind] as const,
  /** Under the tree key: every folder change refreshes it. */
  code: (slug: string, id: string) => ['folders', slug, 'page', 'code', id] as const,
};

/** REST v2 client of one folder tree (`/automationFolders`, `/pageFolders` or `/emailTemplateFolders`). */
function folderClient(slug: string, kind: FolderKind) {
  const base = `/api/v2/t/${encodeURIComponent(slug)}/${PATHS[kind]}`;
  const one = (id: string) => `${base}/${encodeURIComponent(id)}`;
  return {
    tree: () => request<FolderTree>(base),
    create: (input: CreateFolderInput) => request<Folder>(base, { method: 'POST', json: input }),
    update: (id: string, input: UpdateFolderInput) =>
      request<Folder>(one(id), { method: 'PATCH', json: input }),
    /** Landing page folders only. */
    getCode: (id: string) => request<PageFolderCode>(`${one(id)}/code`),
    setCode: (id: string, input: FolderCodeInput) =>
      request<PageFolderCode>(`${one(id)}/code`, { method: 'PATCH', json: input }),
    setAddress: (id: string, input: FolderAddressInput) =>
      request<FolderAddressResult>(`${one(id)}/address`, { method: 'PATCH', json: input }),
    /** `confirm`: accepts the new addresses of the pages (see `addressChangesOf`). */
    remove: (id: string, mode: 'empty' | 'move_to_parent', confirm?: string) =>
      request<DeleteFolderResult>(one(id), {
        method: 'DELETE',
        query: { mode, confirm_address_change: confirm },
      }),
    moveItems: (ids: readonly string[], folderId: string | null, confirm?: string) =>
      request<MoveFolderItemsResult>(`${base}/moveItems`, {
        method: 'POST',
        json: { ids, folder_id: folderId, confirm_address_change: confirm },
      }),
  };
}

export type FolderClient = ReturnType<typeof folderClient>;

/** New addresses of the pages in a 409: to accept (`address_change`) or that cannot be given (`conflict`). */
export function addressChangesOf(error: unknown): AddressChanges | null {
  if (!(error instanceof TenantApiError) || error.status !== 409) return null;
  return (error.body as { addresses?: AddressChanges } | null)?.addresses ?? null;
}

/** Why a domain or a path was refused, without the field name: it is shown next to the field. */
export function addressError(t: ReturnType<typeof useI18n>['t'], error: unknown): string {
  const detail = error instanceof TenantApiError ? error.details[0] : undefined;
  if (detail?.path === 'host')
    return (error as TenantApiError).status === 409
      ? t('folders.address.hostTaken')
      : detail.message;
  if (detail?.path === 'slug')
    return detail.message.endsWith('is reserved')
      ? t('folders.address.pathReserved')
      : detail.message;
  return errorMessage(t, error);
}

export function useFolderTree(kind: FolderKind) {
  const slug = useTenantSlug();
  const api = useMemo(() => folderClient(slug, kind), [slug, kind]);
  const tree = useQuery({ queryKey: folderKeys.tree(slug, kind), queryFn: () => api.tree() });
  return { slug, api, tree };
}

/** "Parent › Child" of an item's folder (empty when unfiled). */
export function useFolderPath(kind: FolderKind): (folderId: string | null | undefined) => string {
  const { tree } = useFolderTree(kind);
  const index = useMemo(() => indexFolders(tree.data?.data ?? []), [tree.data]);
  return (folderId) =>
    folderId == null
      ? ''
      : ancestorsOf(index, folderId)
          .map((folder) => folder.name)
          .join(' › ');
}

const NO_CODE: readonly FolderCode[] = [];

/** CSS and scripts applied to a landing page by its folders, root first. */
export function useFolderCode(folderId: string | null): readonly FolderCode[] {
  const slug = useTenantSlug();
  const code = useQuery({
    queryKey: folderKeys.code(slug, folderId ?? ''),
    queryFn: () => folderClient(slug, 'page').getCode(folderId ?? ''),
    enabled: folderId !== null,
    // A page can point at a folder deleted meanwhile: it has no code then.
    retry: false,
  });
  const data = code.data;
  return useMemo(() => (data === undefined ? NO_CODE : [...data.inherited, data]), [data]);
}

/**
 * Folder mutations: every success refreshes the tree (counts) and the
 * `itemsKey` list of the page, then toasts.
 */
export function useFolderMutation<TInput, TResult>(
  kind: FolderKind,
  itemsKey: QueryKey,
  mutationFn: (api: FolderClient, input: TInput) => Promise<TResult>,
  success?: (result: TResult, input: TInput) => string | null,
) {
  const slug = useTenantSlug();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const api = useMemo(() => folderClient(slug, kind), [slug, kind]);
  return useMutation({
    mutationFn: (input: TInput) => mutationFn(api, input),
    // Landing page folders one at a time: each answer lists the addresses the previous one left.
    scope: kind === 'page' ? { id: `pageFolders:${slug}` } : undefined,
    onSuccess: async (result, input) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: folderKeys.tree(slug, kind) }),
        queryClient.invalidateQueries({ queryKey: itemsKey }),
      ]);
      const message = success?.(result, input) ?? null;
      if (message !== null) toast.success(message);
    },
    onError: (error) => {
      // The addresses of a refused change are shown in a dialog.
      if (addressChangesOf(error) === null) toast.error(errorMessage(t, error));
    },
  });
}
