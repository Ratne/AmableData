import {
  destinationMethodSchema,
  destinationWriteSchema,
  type AutomationDestinationInfo,
  type AutomationDestinationWrite,
} from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useI18n } from '../../../i18n';
import { errorMessage } from '../../crm/api/hooks';
import { ChoiceSelect } from '../../crm/components/inputs';
import { runtimeClient, runtimeKey } from '../api/runtime';
import { Field, SwitchRow } from './form-bits';

export function RuntimeDestination({
  value,
  slug,
  onClose,
}: {
  value: AutomationDestinationInfo | null;
  slug: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [id] = useState(() => value?.id ?? crypto.randomUUID());
  const [form, setForm] = useState<AutomationDestinationWrite>(() => ({
    label: value?.label ?? '',
    url: value?.url ?? '',
    methods: value?.methods ?? ['GET'],
    query_keys: value?.query_keys ?? [],
    enabled: value?.enabled ?? true,
    timeout_ms: value?.timeout_ms ?? 5000,
    retry_window_s: value?.retry_window_s ?? 0,
    requests_per_minute: value?.requests_per_minute ?? 30,
    expected_revision: value?.revision ?? 0,
  }));
  const [keys, setKeys] = useState(form.query_keys.join(', '));
  const [mode, setMode] = useState('keep');
  const [header, setHeader] = useState(value?.credential_header ?? 'Authorization');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const close = () => {
    setSecret('');
    onClose();
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    const parsed = destinationWriteSchema.safeParse({
      ...form,
      query_keys: keys
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      ...(mode === 'replace'
        ? { credential: { header, value: secret } }
        : mode === 'remove'
          ? { credential: null }
          : {}),
    });
    if (!parsed.success) {
      setError(
        t('auto.js.invalid') +
          ' (' +
          parsed.error.issues.map((i) => i.path.join('.')).join(', ') +
          ')',
      );
      return;
    }
    setPending(true);
    setError('');
    try {
      await runtimeClient(slug).destination(id, parsed.data);
      await client.invalidateQueries({ queryKey: runtimeKey(slug) });
      close();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('auto.js.destination')}</DialogTitle>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => void save(e)}>
          <fieldset className="grid gap-3" disabled={pending}>
            <Field label={t('auto.name')}>
              <Input
                aria-label={t('auto.name')}
                required
                maxLength={100}
                value={form.label}
                onChange={(e) => setForm({ ...form, label: e.target.value })}
              />
            </Field>
            <Field label={t('auto.step.url')}>
              <Input
                aria-label={t('auto.step.url')}
                type="url"
                required
                placeholder="https://api.example.com/orders"
                value={form.url}
                onChange={(e) => setForm({ ...form, url: e.target.value })}
              />
            </Field>
            <Field label={t('auto.step.method')}>
              <div className="flex flex-wrap gap-2">
                {destinationMethodSchema.options.map((method) => (
                  <label key={method} className="flex cursor-pointer items-center gap-1 text-sm">
                    <input
                      type="checkbox"
                      checked={form.methods.includes(method)}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          methods: e.target.checked
                            ? [...form.methods, method]
                            : form.methods.filter((m) => m !== method),
                        })
                      }
                    />
                    {method}
                  </label>
                ))}
              </div>
            </Field>
            <Field label={t('auto.js.query')}>
              <Input
                aria-label={t('auto.js.query')}
                value={keys}
                placeholder="id, locale"
                onChange={(e) => setKeys(e.target.value)}
              />
            </Field>
            {(
              [
                ['requests_per_minute', 'rpm', 1, 1000],
                ['timeout_ms', 'timeout', 500, 15000],
                ['retry_window_s', 'dedup', 0, 86400],
              ] as const
            ).map(([field, label, min, max]) => (
              <Field
                key={field}
                label={t(`auto.js.${label}`)}
                hint={field === 'retry_window_s' ? t('auto.js.dedupHint') : undefined}
              >
                <Input
                  aria-label={t(`auto.js.${label}`)}
                  type="number"
                  min={min}
                  max={max}
                  required
                  value={form[field]}
                  onChange={(e) => setForm({ ...form, [field]: e.target.valueAsNumber || 0 })}
                />
              </Field>
            ))}
            <Field label={t('auto.js.credential')}>
              <ChoiceSelect
                ariaLabel={t('auto.js.credential')}
                value={mode}
                disabled={pending}
                allowEmpty={false}
                choices={[
                  {
                    value: 'keep',
                    label: value?.credential_header
                      ? value.credential_header
                      : t('auto.js.noCredential'),
                  },
                  { value: 'replace', label: t('auto.js.setCredential') },
                  ...(value?.credential_header
                    ? [{ value: 'remove', label: t('auto.js.removeCredential') }]
                    : []),
                ]}
                onChange={(v) => {
                  setMode(v);
                  setSecret('');
                }}
              />
            </Field>
            {mode === 'replace' && (
              <div className="grid gap-2 sm:grid-cols-2">
                <Field label={t('auto.step.headerName')}>
                  <Input
                    aria-label={t('auto.step.headerName')}
                    required
                    value={header}
                    onChange={(e) => setHeader(e.target.value)}
                  />
                </Field>
                <Field label={t('auto.js.credential')}>
                  <Input
                    aria-label={t('auto.js.credential')}
                    type="password"
                    autoComplete="new-password"
                    value={secret}
                    required
                    maxLength={2048}
                    onChange={(e) => setSecret(e.target.value)}
                  />
                </Field>
              </div>
            )}
            <SwitchRow
              label={t('auto.js.enabled')}
              disabled={pending}
              checked={form.enabled}
              onChange={(enabled) => setForm({ ...form, enabled })}
            />
          </fieldset>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={close}>
              {t('auto.cancel')}
            </Button>
            <Button disabled={pending} type="submit">
              {pending ? t('auto.loading') : t('auto.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
