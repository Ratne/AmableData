import type {
  AutomationDestinationInfo,
  runtimeHoldSchema,
  runtimeInventoryItemSchema,
} from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import { toast } from '@amable/ui';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { Textarea } from '@amable/ui/ui/textarea';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useI18n } from '../../../i18n';
import { errorMessage } from '../../crm/api/hooks';
import { ChoiceSelect } from '../../crm/components/inputs';
import { runtimeClient, runtimeKey } from '../api/runtime';
import { useAutomationMutation } from '../api/hooks';
import { Field } from './form-bits';

type Inventory = typeof runtimeInventoryItemSchema._output;
type Hold = typeof runtimeHoldSchema._output;
const pageSize = 25;
function Pages({
  page,
  total,
  setPage,
}: {
  page: number;
  total: number;
  setPage: (page: number) => void;
}) {
  const { t } = useI18n();
  const last = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
        {t('auto.js.prev')}
      </Button>
      <span className="text-sm">
        {page} / {last} ({total})
      </span>
      <Button variant="outline" size="sm" disabled={page >= last} onClick={() => setPage(page + 1)}>
        {t('auto.js.next')}
      </Button>
    </div>
  );
}
export function RuntimeReview({
  slug,
  destinations,
  tab,
}: {
  slug: string;
  destinations: AutomationDestinationInfo[];
  tab: 'inventory' | 'holds';
}) {
  const { t } = useI18n();
  const api = runtimeClient(slug),
    key = runtimeKey(slug);
  const [page, setPage] = useState(1);
  const inventory = useQuery({
    queryKey: [...key, 'inventory', page],
    queryFn: () => api.inventory(page),
    enabled: tab === 'inventory',
    retry: false,
  });
  const holds = useQuery({
    queryKey: [...key, 'holds', page],
    queryFn: () => api.holds(page),
    enabled: tab === 'holds',
    refetchInterval: (query) =>
      query.state.data?.items.some(
        (r) => r.state === 'sending' && Date.now() < r.started_at + 30_000,
      )
        ? 5000
        : false,
    retry: false,
  });
  const [adopting, setAdopting] = useState<Inventory | null>(null);
  const [hold, setHold] = useState<Hold | null>(null);
  const [restore, setRestore] = useState<string | null>(null);
  const query = tab === 'inventory' ? inventory : holds;
  const approve = useAutomationMutation({
    mutationFn: api.restore,
    invalidate: [key],
    success: t('auto.settings.saved'),
    onSuccess: () => setRestore(null),
  });
  return (
    <div className="grid gap-3">
      {query.isPending ? (
        <p role="status">{t('auto.loading')}</p>
      ) : query.error ? (
        <p role="alert" className="text-destructive">
          {errorMessage(t, query.error)}
        </p>
      ) : null}
      {tab === 'inventory' &&
        inventory.data?.items.map((row) => (
          <article
            key={JSON.stringify([row.automation_id, row.version_id, row.step_id])}
            className="grid min-w-0 gap-1 rounded-lg border p-3"
          >
            <h3 className="text-sm font-medium">
              {row.automation_name} · {row.step_id}
            </h3>
            <code className="break-all text-xs">
              {row.method} {row.endpoint}
            </code>
            <p className="break-all text-xs text-muted-foreground">
              {row.version_id ?? t('auto.status.draft')} ·{' '}
              {row.approved ? t('auto.js.approved') : t('auto.js.unapproved')}
              {row.legacy ? ' · ' + t('auto.js.legacy') : ''}
            </p>
            {row.query_keys.length > 0 && (
              <p className="text-xs">
                {t('auto.js.query')} · {row.query_keys.join(', ')}
              </p>
            )}
            {row.header_names.length > 0 && (
              <p className="text-xs">
                {t('auto.step.headers')} · {row.header_names.join(', ')}
              </p>
            )}
            {row.version_id &&
              row.header_names.length > 0 &&
              destinations.some((d) => d.url === row.endpoint) && (
                <Button
                  size="sm"
                  variant="outline"
                  className="justify-self-start"
                  onClick={() => setAdopting(row)}
                >
                  {t('auto.js.adopt')}
                </Button>
              )}
          </article>
        ))}
      {tab === 'holds' && holds.data?.restore_review && (
        <Button
          variant="outline"
          className="justify-self-start"
          onClick={() => setRestore(holds.data?.restore_review ?? null)}
        >
          {t('auto.js.restore')}
        </Button>
      )}
      {tab === 'holds' &&
        holds.data?.items.map((row) => (
          <article
            className="grid gap-1 rounded-lg border p-3"
            key={row.execution_key + ':' + row.ordinal}
          >
            <h3 className="text-sm font-medium">
              {row.automation_id} · {row.step_id}
            </h3>
            <p className="break-all text-xs text-muted-foreground">
              {row.destination_id ?? row.execution_key} · {row.state} ·{' '}
              {new Date(row.started_at).toLocaleString()}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="justify-self-start"
              onClick={() => setHold(row)}
              disabled={row.state === 'sending' && Date.now() < row.started_at + 30_000}
            >
              {t('auto.js.reconcile')}
            </Button>
          </article>
        ))}
      {query.data?.total === 0 && (
        <p className="text-sm text-muted-foreground">{t('auto.js.empty')}</p>
      )}
      {query.data && <Pages page={page} total={query.data.total} setPage={setPage} />}
      {adopting && (
        <AdoptDialog
          slug={slug}
          row={adopting}
          targets={destinations.filter((d) => d.url === adopting.endpoint)}
          close={() => setAdopting(null)}
        />
      )}
      {hold && <ReconcileDialog slug={slug} row={hold} close={() => setHold(null)} />}
      {restore !== null && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) setRestore(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('auto.js.restore')}</DialogTitle>
            </DialogHeader>
            <p className="text-sm">{t('auto.js.restoreHint')}</p>
            <code className="text-xs">{restore}</code>
            <DialogFooter>
              <Button variant="outline" onClick={() => setRestore(null)}>
                {t('auto.cancel')}
              </Button>
              <Button disabled={approve.isPending} onClick={() => approve.mutate(restore)}>
                {t('auto.js.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
function AdoptDialog({
  slug,
  row,
  targets,
  close,
}: {
  slug: string;
  row: Inventory;
  targets: AutomationDestinationInfo[];
  close: () => void;
}) {
  const { t } = useI18n();
  const [id, setId] = useState(targets[0]?.id ?? '');
  const [header, setHeader] = useState(row.header_names[0] ?? '');
  const dest = targets.find((d) => d.id === id);
  const save = useAutomationMutation({
    mutationFn: runtimeClient(slug).adopt,
    invalidate: [runtimeKey(slug)],
    success: t('auto.settings.saved'),
    onSuccess: close,
  });
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('auto.js.adopt')}</DialogTitle>
        </DialogHeader>
        <Field label={t('auto.js.destination')}>
          <ChoiceSelect
            allowEmpty={false}
            ariaLabel={t('auto.js.destination')}
            value={id}
            choices={targets.map((d) => ({ value: d.id, label: d.label }))}
            onChange={setId}
          />
        </Field>
        <Field label={t('auto.step.headerName')}>
          <ChoiceSelect
            ariaLabel={t('auto.step.headerName')}
            value={header}
            allowEmpty={false}
            choices={row.header_names.map((h) => ({ value: h, label: h }))}
            onChange={setHeader}
          />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {t('auto.cancel')}
          </Button>
          <Button
            disabled={!dest || !header || save.isPending}
            onClick={() => {
              if (dest && row.version_id)
                save.mutate({
                  version_id: row.version_id,
                  step_id: row.step_id,
                  destination_id: dest.id,
                  expected_revision: dest.revision,
                  header,
                });
            }}
          >
            {t('auto.js.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
function ReconcileDialog({ slug, row, close }: { slug: string; row: Hold; close: () => void }) {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState('');
  const [status, setStatus] = useState('');
  const [body, setBody] = useState('');
  const save = useAutomationMutation({
    mutationFn: runtimeClient(slug).reconcile,
    invalidate: [runtimeKey(slug)],
    success: t('auto.settings.saved'),
    onSuccess: close,
  });
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('auto.js.reconcile')}</DialogTitle>
        </DialogHeader>
        <p className="text-sm">{t('auto.js.reconcileHint')}</p>
        <Field label={t('auto.js.idempotencyKey')}>
          <div className="flex flex-wrap items-center gap-2">
            <code className="select-all break-all text-xs">{row.idempotency_key}</code>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (navigator.clipboard)
                  void navigator.clipboard.writeText(row.idempotency_key).then(
                    () => toast.success(t('auto.copied')),
                    () => toast.error(t('auto.js.copyKeyHint')),
                  );
                else toast.error(t('auto.js.copyKeyHint'));
              }}
            >
              {t('auto.copy')}
            </Button>
          </div>
        </Field>
        <ChoiceSelect
          value={outcome}
          ariaLabel={t('auto.js.outcome')}
          choices={[
            ...(row.state === 'diverged'
              ? []
              : [
                  { value: 'confirmed', label: t('auto.js.sent') },
                  { value: 'not_sent', label: t('auto.js.notSent') },
                ]),
            { value: 'cancel_position', label: t('auto.js.cancelPosition') },
          ]}
          onChange={setOutcome}
        />
        {outcome === 'confirmed' && (
          <>
            <Field label={t('auto.js.responseStatus')}>
              <Input
                type="number"
                aria-label={t('auto.js.responseStatus')}
                value={status}
                min={100}
                max={599}
                onChange={(e) => setStatus(e.target.value)}
              />
            </Field>
            <Field label={t('auto.js.responseBody')}>
              <Textarea
                aria-label={t('auto.js.responseBody')}
                maxLength={65536}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            </Field>
          </>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {t('auto.cancel')}
          </Button>
          <Button
            disabled={
              save.isPending || !outcome || (outcome === 'confirmed' && !/^[1-5]\d\d$/.test(status))
            }
            onClick={() =>
              save.mutate({
                execution_key: row.execution_key,
                ordinal: row.ordinal,
                ...(outcome === 'confirmed'
                  ? { outcome: 'confirmed', status: Number(status), body }
                  : { outcome: outcome === 'cancel_position' ? 'cancel_position' : 'not_sent' }),
              })
            }
          >
            {t('auto.js.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
