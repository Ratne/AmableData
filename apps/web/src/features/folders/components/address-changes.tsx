import type { AddressChanges, FolderKind } from '@amable/api-types';
import { toast } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import type { MutateOptions, QueryKey } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import { usePageHosts, usePermissions } from '../../landing/api/hooks';
import { addressChangesOf, useFolderMutation, type FolderClient } from '../api';
import { addressText } from '../lib/address';

/** Pages listed before "+N more". */
const SHOWN = 5;

/** What a change does to the addresses of the pages: old and new ones, conflicts and what to adjust. */
export function AddressChangesList({ addresses }: { addresses: AddressChanges }) {
  const { t } = useI18n();
  const base = usePageHosts().data?.default_base_url ?? '';
  const { total, live, changes, conflicts, warnings } = addresses;
  return (
    <div className="grid min-w-0 gap-3 text-sm wrap-anywhere">
      {total > 0 ? (
        <div className="grid gap-2">
          <p className="font-medium">
            {total === 1
              ? t('folders.address.changesOne')
              : t('folders.address.changes', { n: total })}
          </p>
          <ul className="grid gap-2 font-mono text-xs" data-testid="address-changes">
            {changes.slice(0, SHOWN).map((change) => (
              <li key={change.page_id} className="grid" title={change.title}>
                <del className="text-muted-foreground">{addressText(change.from, base)}</del>
                <span>{addressText(change.to, base)}</span>
              </li>
            ))}
          </ul>
          {total > SHOWN ? (
            <p className="text-xs text-muted-foreground">
              {t('folders.address.more', { n: total - SHOWN })}
            </p>
          ) : null}
        </div>
      ) : null}
      {conflicts.length > 0 ? (
        <ul className="grid gap-1 text-destructive" data-testid="address-conflicts">
          {conflicts.map((conflict) => (
            <li key={conflict.page_id}>
              {t(`folders.address.conflict.${conflict.reason}`, {
                title: conflict.title,
                address: addressText(conflict.address, base),
                other: conflict.taken_by ?? '',
              })}
            </li>
          ))}
        </ul>
      ) : null}
      {warnings.length > 0 ? (
        <ul
          className="grid gap-1 text-amber-700 dark:text-amber-300"
          data-testid="address-warnings"
        >
          {warnings.map(({ kind, id, name, host }) => (
            <li key={`${kind}:${id}:${host}`}>
              {t(`folders.address.warning.${kind}`, { name, host })}
            </li>
          ))}
        </ul>
      ) : null}
      {live > 0 && conflicts.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('folders.address.oldLinks')}</p>
      ) : null}
    </div>
  );
}

function AddressChangesDialog({
  addresses,
  onAnswer,
}: {
  addresses: AddressChanges;
  onAnswer: (accepted: boolean) => void;
}) {
  const { t } = useI18n();
  const { can, ready } = usePermissions();
  const possible = addresses.conflicts.length === 0;
  const confirmable = possible && can('pages:publish');
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onAnswer(false))}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t(possible ? 'folders.address.changeTitle' : 'folders.address.conflictTitle')}
          </DialogTitle>
        </DialogHeader>
        <AddressChangesList addresses={addresses} />
        {possible && ready && !confirmable ? (
          <p role="status" className="text-sm text-destructive">
            {t('folders.address.noPermission')}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onAnswer(false)}>
            {t(confirmable ? 'folders.cancel' : 'folders.address.close')}
          </Button>
          {confirmable ? (
            <Button
              type="button"
              // The second click of a double click on the button that opened this dialog is not a yes.
              onClick={(event) => (event.detail > 1 ? undefined : onAnswer(true))}
              data-testid="address-confirm"
            >
              {t('folders.address.confirm')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A folder mutation that can give landing pages another address (move, delete): when published ones
 * change, the list is shown in `dialog` and the same request goes again only once accepted.
 */
export function useAddressMutation<TInput, TResult>(
  kind: FolderKind,
  itemsKey: QueryKey,
  mutationFn: (api: FolderClient, input: TInput, confirm?: string) => Promise<TResult>,
  success: (result: TResult, input: TInput) => string | null,
): {
  mutate: (input: TInput, options?: MutateOptions<TResult, Error, TInput>) => void;
  isPending: boolean;
  dialog: ReactNode;
} {
  const { t } = useI18n();
  const [asking, setAsking] = useState<AddressChanges | null>(null);
  const answer = useRef<((accepted: boolean) => void) | null>(null);
  const mounted = useRef(false);
  const sending = useRef(new Set<string>());
  const settle = (accepted: boolean) => {
    setAsking(null);
    answer.current?.(accepted);
    answer.current = null;
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Nobody is left to accept: the next operation must not wait for an answer.
      answer.current?.(false);
    };
  }, []);
  const ask = (addresses: AddressChanges) =>
    new Promise<boolean>((resolve) => {
      if (!mounted.current) {
        toast.error(t('folders.address.notApplied'));
        resolve(false);
        return;
      }
      answer.current = resolve;
      setAsking(addresses);
    });
  const send = async (api: FolderClient, input: TInput, confirm?: string): Promise<TResult> => {
    try {
      return await mutationFn(api, input, confirm);
    } catch (error) {
      const addresses = addressChangesOf(error);
      if (addresses === null || !(await ask(addresses))) throw error;
      return send(api, input, addresses.confirm);
    }
  };
  const mutation = useFolderMutation(
    kind,
    itemsKey,
    (api, input: TInput) =>
      send(api, input).finally(() => sending.current.delete(JSON.stringify(input))),
    success,
  );
  return {
    isPending: mutation.isPending,
    mutate: (input, options) => {
      const key = JSON.stringify(input);
      if (kind === 'page') {
        if (sending.current.has(key)) return;
        sending.current.add(key);
      }
      mutation.mutate(input, options);
    },
    dialog: asking === null ? null : <AddressChangesDialog addresses={asking} onAnswer={settle} />,
  };
}
