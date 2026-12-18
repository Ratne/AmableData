import {
  FOLDER_SLUG_MAX,
  folderSite,
  folderSlug,
  type Folder,
  type FolderAddressInput,
} from '@amable/api-types';
import { cn, toast } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { Spinner } from '@amable/ui/ui/spinner';
import { keepPreviousData, useQuery, type QueryKey } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { Choice, FormField, useDebounced } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { errorMessage, usePageHosts } from '../../landing/api/hooks';
import { hostChoices } from '../../landing/lib/address';
import {
  addressChangesOf,
  addressError,
  folderKeys,
  useFolderMutation,
  useFolderTree,
} from '../api';
import { subtreeIds, type FolderIndex } from '../lib/tree';
import { AddressChangesList } from './address-changes';

/** Path segment of a subfolder, after the address of the folder it is in. */
export function FolderPathField({
  base,
  value,
  onChange,
  error,
}: {
  base: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
}) {
  const { t } = useI18n();
  return (
    <FormField label={t('folders.address.path')} error={error}>
      {(id) => (
        <div className="flex min-w-0 items-center rounded-md border border-input shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30">
          <span className="flex max-w-1/2 shrink-0 pl-3 font-mono text-xs text-muted-foreground">
            <span className="truncate" title={base}>
              {base}
            </span>
            /
          </span>
          <Input
            id={id}
            className="min-w-0 flex-1 border-0 bg-transparent px-0.5 font-mono shadow-none focus-visible:ring-0 md:text-xs dark:bg-transparent"
            value={value}
            maxLength={FOLDER_SLUG_MAX}
            autoCapitalize="off"
            spellCheck={false}
            aria-invalid={error != null}
            onChange={(e) => onChange(e.target.value)}
            // Passing through the field is not a change.
            onBlur={() => (folderSlug(value) === value ? undefined : onChange(folderSlug(value)))}
            data-testid="folder-path"
          />
        </div>
      )}
    </FormField>
  );
}

/** Domain of a landing page folder, or the path a subfolder adds to it, with the addresses that change. */
export function FolderAddressDialog({
  folder,
  index,
  itemsKey,
  onClose,
}: {
  folder: Folder;
  index: FolderIndex;
  itemsKey: QueryKey;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { slug, api } = useFolderTree('page');
  const hosts = usePageHosts();
  const above = folderSite(index.byId, folder.parent_id);
  const initial = above === null ? (folder.host ?? '') : folder.slug;
  const [value, setValue] = useState(initial);
  const wanted = above === null ? value : folderSlug(value);
  const asked = useDebounced(wanted, 300);
  const changed = wanted !== initial;
  const input: FolderAddressInput =
    above === null ? { host: asked === '' ? null : asked } : { slug: asked };
  const save = useFolderMutation(
    'page',
    itemsKey,
    (client, data: FolderAddressInput) => client.setAddress(folder.id, data),
    () => t('folders.address.saved'),
  );
  const preview = useQuery({
    // Under the tree key: it is asked again when the folders change.
    queryKey: [...folderKeys.tree(slug, 'page'), 'address', folder.id, asked],
    queryFn: () => api.setAddress(folder.id, { ...input, dry_run: true }),
    // Off while saving: a refused save turns it on again, which asks for the new list.
    enabled: asked !== initial && !save.isPending,
    placeholderData: keepPreviousData,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const current = changed && asked === wanted;
  const addresses = changed ? preview.data?.addresses : undefined;
  const ready = current && preview.isSuccess && !preview.isPlaceholderData && !preview.isFetching;
  const canSave = ready && addresses?.conflicts.length === 0 && !save.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSave || addresses === undefined) return;
    save.mutate(
      { ...input, confirm_address_change: addresses.confirm },
      {
        onSuccess: onClose,
        onError: (error) => {
          if (addressChangesOf(error) !== null) toast.error(t('folders.address.recheck'));
        },
      },
    );
  };
  const error = current && preview.error !== null ? addressError(t, preview.error) : null;
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">
              {t('folders.address.title', { name: folder.name })}
            </DialogTitle>
          </DialogHeader>
          {above === null ? (
            <DomainField
              folder={folder}
              index={index}
              tenant={slug}
              hosts={hosts}
              value={value}
              onChange={setValue}
              error={error}
            />
          ) : (
            <>
              <FormField label={t('folders.address.domain')}>
                {(id) => (
                  <Input id={id} readOnly value={above.host} className="text-muted-foreground" />
                )}
              </FormField>
              <FolderPathField
                base={above.host + above.prefix}
                value={value}
                onChange={setValue}
                error={error}
              />
            </>
          )}
          <div aria-live="polite" aria-busy={changed && !ready && error === null}>
            {addresses !== undefined ? (
              <div className={cn('transition-opacity', !ready && 'opacity-50')}>
                <AddressChangesList addresses={addresses} />
              </div>
            ) : changed && error === null ? (
              <Spinner />
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('folders.cancel')}
            </Button>
            <Button type="submit" disabled={!canSave} data-testid="folder-address-save">
              {t('folders.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DomainField({
  folder,
  index,
  tenant,
  hosts,
  value,
  onChange,
  error,
}: {
  folder: Folder;
  index: FolderIndex;
  tenant: string;
  hosts: ReturnType<typeof usePageHosts>;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
}) {
  const { t } = useI18n();
  const below =
    folder.host === null
      ? [...subtreeIds(index, folder.id)]
          .map((id) => index.byId.get(id))
          .find((child) => child !== undefined && child.host !== null)
      : undefined;
  if (below !== undefined) {
    return (
      <p className="text-sm text-muted-foreground">
        {t('folders.address.below', { name: below.name, host: below.host ?? '' })}
      </p>
    );
  }
  if (hosts.error) {
    return <p className="text-sm text-destructive">{errorMessage(t, hosts.error)}</p>;
  }
  if (hosts.data === undefined) return <Spinner />;
  const options = hostChoices(
    hosts.data.data,
    [...index.byId.values()].filter(({ id }) => id !== folder.id),
    folder.host,
  );
  if (options.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t('folders.address.noDomains')}{' '}
        <Link
          to="/t/$tenant/settings/domains"
          params={{ tenant }}
          className="font-medium text-foreground underline underline-offset-2"
        >
          {t('folders.address.connect')}
        </Link>
      </p>
    );
  }
  const connected =
    value === '' ||
    hosts.data.data.some(({ hostname, status }) => hostname === value && status === 'verified');
  return (
    <FormField
      label={t('folders.address.domain')}
      hint={connected ? undefined : t('folders.address.notConnected')}
      error={error}
    >
      {(id) => (
        <Choice
          id={id}
          value={value === '' ? null : value}
          options={options.map((host) => ({ value: host, label: host }))}
          noneLabel={t('folders.address.none')}
          onChange={(next) => onChange(next ?? '')}
        />
      )}
    </FormField>
  );
}
