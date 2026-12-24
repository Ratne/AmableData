import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Code } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { useI18n } from '../../../../i18n';
import { errorMessage } from '../../../crm/api/hooks';
import { useRuntimeCatalog } from '../../api/runtime';
import { useAutomationPermissions } from '../../api/hooks';
import { Field, SwitchRow } from '../form-bits';
import { InputBindings, OutputFields } from './data-fields';
import { JavaScriptPreview } from './javascript-preview';
import type { FormProps } from './shared';

const CodeEditor = lazy(() => import('./code-editor'));
const tabs = ['code', 'inputs', 'outputs', 'resources', 'test'] as const;
export function JavaScriptForm(props: FormProps<'javascript'>) {
  const { step, onChange, ctx, disabled } = props;
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<(typeof tabs)[number]>('code');
  const { canWrite } = useAutomationPermissions();
  const catalog = useRuntimeCatalog(ctx.slug, open && canWrite);
  const toggle = (next: boolean) => {
    setOpen(next);
    ctx.onCodeDialogChange?.(next);
  };
  return (
    <>
      <pre className="line-clamp-3 whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">
        {step.code}
      </pre>
      <Button size="sm" variant="outline" onClick={() => toggle(true)}>
        <Code />
        {t('auto.js.open')}
      </Button>
      <Dialog open={open} onOpenChange={toggle}>
        <DialogContent
          className="flex max-h-[92dvh] w-[96vw] min-w-0 flex-col gap-3 sm:max-w-4xl"
          onEscapeKeyDown={(event) => {
            const editor = document.activeElement?.closest('.cm-editor');
            if (editor?.querySelector('.cm-tooltip-autocomplete')) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('auto.step.javascript')}</DialogTitle>
            <DialogDescription>{t('auto.js.description')}</DialogDescription>
          </DialogHeader>
          <div
            className="flex flex-wrap gap-1 border-b pb-2"
            role="group"
            aria-label={t('auto.step.javascript')}
          >
            {tabs.map((key) => (
              <Button
                key={key}
                type="button"
                size="sm"
                variant={tab === key ? 'secondary' : 'ghost'}
                aria-pressed={tab === key}
                onClick={() => setTab(key)}
              >
                {t(`auto.js.tab.${key}`)}
              </Button>
            ))}
          </div>
          <div className="grid min-h-0 min-w-0 gap-4 overflow-y-auto p-1">
            {catalog.data && !catalog.data.settings.enabled && (
              <p role="status" className="rounded border p-2 text-sm">
                {t('auto.js.whenDisabled')}
              </p>
            )}
            {tab === 'code' && (
              <Suspense fallback={<p role="status">{t('auto.loading')}</p>}>
                <CodeEditor
                  label={t('auto.js.tab.code')}
                  value={step.code}
                  onChange={(code) => onChange({ ...step, code })}
                  disabled={disabled}
                  names={Object.keys(step.inputs)}
                  libraries={(step.libraries ?? []).map((l) => l.name)}
                />
              </Suspense>
            )}
            {tab === 'inputs' && (
              <InputBindings
                disabled={disabled}
                inputs={step.inputs}
                outputs={ctx.outputs}
                onChange={(inputs) => onChange({ ...step, inputs })}
              />
            )}
            {tab === 'outputs' && (
              <>
                <p className="text-sm text-muted-foreground">{t('auto.js.schemaChanged')}</p>
                <OutputFields
                  disabled={disabled}
                  fields={step.outputs}
                  onChange={(outputs) => onChange({ ...step, outputs })}
                />
              </>
            )}
            {tab === 'resources' && (
              <>
                {!canWrite && (
                  <dl className="grid gap-1 text-sm">
                    <dt>{t('auto.js.destinations')}</dt>
                    <dd>{(step.destination_ids ?? []).join(', ') || t('auto.js.empty')}</dd>
                    <dt>{t('auto.js.libraries')}</dt>
                    <dd>
                      {(step.libraries ?? []).map((l) => l.name + '@' + l.version).join(', ') ||
                        t('auto.js.empty')}
                    </dd>
                  </dl>
                )}
                {canWrite && catalog.isPending && <p role="status">{t('auto.loading')}</p>}
                {catalog.error && (
                  <p role="alert" className="text-sm text-destructive">
                    {errorMessage(t, catalog.error)}
                  </p>
                )}
                {catalog.data && (
                  <>
                    <Field label={t('auto.js.destinations')}>
                      {catalog.data.destinations
                        .filter((d) => d.enabled || step.destination_ids?.includes(d.id))
                        .map((d) => (
                          <SwitchRow
                            key={d.id}
                            label={
                              <span>
                                {d.label}
                                <small className="block break-all text-muted-foreground">
                                  {d.methods.join(', ')} {d.url}
                                </small>
                              </span>
                            }
                            checked={step.destination_ids?.includes(d.id) ?? false}
                            disabled={
                              disabled || (!d.enabled && !step.destination_ids?.includes(d.id))
                            }
                            onChange={(checked) =>
                              onChange({
                                ...step,
                                destination_ids: checked
                                  ? [...(step.destination_ids ?? []), d.id]
                                  : (step.destination_ids ?? []).filter((id) => id !== d.id),
                              })
                            }
                          />
                        ))}
                      {catalog.data.destinations.length === 0 && (
                        <p className="text-sm text-muted-foreground">{t('auto.js.empty')}</p>
                      )}
                    </Field>
                    <Field label={t('auto.js.libraries')}>
                      {catalog.data.libraries
                        .filter(
                          (l) =>
                            l.state === 'ready' ||
                            step.libraries?.some(
                              (r) => r.name === l.name && r.version === l.version,
                            ),
                        )
                        .map((l) => {
                          const selected =
                            step.libraries?.some(
                              (r) => r.name === l.name && r.version === l.version,
                            ) ?? false;
                          return (
                            <SwitchRow
                              key={l.name + '@' + l.version}
                              label={
                                l.name + '@' + l.version + ' · ' + t(`auto.js.state.${l.state}`)
                              }
                              checked={selected}
                              disabled={disabled || (!selected && l.state !== 'ready')}
                              onChange={(on) => {
                                const refs = (step.libraries ?? []).filter(
                                  (r) => r.name !== l.name,
                                );
                                onChange({
                                  ...step,
                                  libraries: on
                                    ? [...refs, { name: l.name, version: l.version }]
                                    : refs,
                                });
                              }}
                            />
                          );
                        })}
                      {catalog.data.libraries.length === 0 && (
                        <p className="text-sm text-muted-foreground">{t('auto.js.empty')}</p>
                      )}
                    </Field>
                  </>
                )}
              </>
            )}
            {tab === 'test' && <JavaScriptPreview {...props} />}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
