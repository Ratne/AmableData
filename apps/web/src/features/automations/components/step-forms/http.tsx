import type { StepOf } from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Textarea } from '@amable/ui/ui/textarea';
import { Plus, Trash2 } from 'lucide-react';
import { useI18n } from '../../../../i18n';
import { ChoiceSelect } from '../../../crm/components/inputs';
import { clean } from '../../lib/clean';
import { Field, NumberInput, SwitchRow } from '../form-bits';
import type { FormProps } from './shared';
import { SigningInfo } from './signature';
import { useRuntimeCatalog } from '../../api/runtime';
import { useAutomationPermissions } from '../../api/hooks';
import { OutputFields } from './data-fields';
import { errorMessage } from '../../../crm/api/hooks';

/** True when the text parses as a JSON object (mirrors the publish validation). */
function isJsonObjectText(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

export function HttpForm({ step, onChange, disabled, ctx }: FormProps<'http_request'>) {
  const { t } = useI18n();
  const { canWrite } = useAutomationPermissions();
  const catalog = useRuntimeCatalog(ctx.slug, canWrite);
  const destinations =
    catalog.data?.destinations.filter(
      (d) => d.id === step.destination_id || (d.enabled && d.methods.some((m) => m !== 'HEAD')),
    ) ?? [];
  const destination = destinations.find((d) => d.id === step.destination_id);
  const headers = Object.entries(step.headers ?? {});
  const payloadKind = step.payload ?? (step.method === 'GET' ? 'none' : 'contact');
  const setHeaders = (entries: Array<[string, string]>) =>
    onChange(
      clean({ ...step, headers: entries.length > 0 ? Object.fromEntries(entries) : undefined }),
    );
  return (
    <div className="grid gap-3">
      {catalog.error && (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(t, catalog.error)}
        </p>
      )}
      <Field label={t('auto.js.destination')}>
        <ChoiceSelect
          ariaLabel={t('auto.js.destination')}
          value={step.destination_id ?? ''}
          disabled={disabled || catalog.isPending}
          choices={destinations.map((d) => ({ value: d.id, label: d.label }))}
          onChange={(id) => {
            const d = destinations.find((item) => item.id === id);
            const { destination_id, ...rest } = step;
            if (!d) {
              onChange(rest);
              return;
            }
            const methods = d.methods.filter((m) => m !== 'HEAD');
            onChange({
              ...step,
              destination_id: id,
              url: d.url,
              method: methods.includes(step.method) ? step.method : (methods[0] ?? step.method),
            });
          }}
        />
      </Field>
      <div className="flex gap-1.5">
        <ChoiceSelect
          value={step.method}
          allowEmpty={false}
          disabled={disabled}
          className="w-28 min-w-0"
          ariaLabel={t('auto.step.method')}
          choices={(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const)
            .filter((m) => !destination || destination.methods.includes(m))
            .map((m) => ({
              value: m,
              label: m,
            }))}
          onChange={(method) =>
            onChange({ ...step, method: method as StepOf<'http_request'>['method'] })
          }
        />
        <Input
          value={step.url}
          disabled={disabled}
          aria-label={t('auto.step.url')}
          className="h-8 font-mono text-xs"
          onChange={(e) => onChange({ ...step, url: e.target.value.trim() })}
        />
      </div>
      <div className="grid gap-1.5">
        <p className="text-xs font-medium text-muted-foreground">{t('auto.step.headers')}</p>
        {headers.map(([name, value], index) => (
          <div key={index} className="flex gap-1.5">
            <Input
              value={name}
              placeholder={t('auto.step.headerName')}
              disabled={disabled}
              className="h-8 w-36 font-mono text-xs"
              onChange={(e) =>
                setHeaders(headers.map((h, i) => (i === index ? [e.target.value, h[1]] : h)))
              }
            />
            <Input
              value={value}
              placeholder={t('auto.step.headerValue')}
              disabled={disabled}
              className="h-8 font-mono text-xs"
              onChange={(e) =>
                setHeaders(headers.map((h, i) => (i === index ? [h[0], e.target.value] : h)))
              }
            />
            {!disabled ? (
              <Button
                variant="ghost"
                size="icon"
                className="size-8"
                aria-label={t('auto.remove')}
                onClick={() => setHeaders(headers.filter((_, i) => i !== index))}
              >
                <Trash2 className="size-3.5" aria-hidden />
              </Button>
            ) : null}
          </div>
        ))}
        {!disabled ? (
          <Button
            variant="outline"
            size="sm"
            className="h-7 justify-self-start"
            onClick={() => setHeaders([...headers, [`X-Header-${headers.length + 1}`, '']])}
          >
            <Plus className="size-3.5" aria-hidden /> {t('auto.step.addHeader')}
          </Button>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label={t('auto.step.payload')}>
          <ChoiceSelect
            value={payloadKind}
            allowEmpty={false}
            disabled={disabled}
            className="w-full"
            choices={(['contact', 'minimal', 'none', 'custom'] as const).map((p) => ({
              value: p,
              label: t(`auto.step.payload.${p}`),
            }))}
            onChange={(payload) =>
              onChange({ ...step, payload: payload as StepOf<'http_request'>['payload'] })
            }
          />
        </Field>
        <Field label={t('auto.step.timeout')}>
          <NumberInput
            value={step.timeout_ms ?? 10_000}
            min={500}
            max={30_000}
            disabled={disabled}
            onChange={(n) => onChange(clean({ ...step, timeout_ms: n ?? undefined }))}
          />
        </Field>
      </div>
      {payloadKind === 'custom' ? (
        <Field label={t('auto.step.bodyTemplate')} hint={t('auto.step.bodyTemplateHint')}>
          <Textarea
            value={step.body ?? ''}
            rows={6}
            disabled={disabled}
            className="font-mono text-xs"
            placeholder={'{\n  "email": "{{ contact.email }}"\n}'}
            onChange={(e) =>
              onChange(clean({ ...step, body: e.target.value === '' ? undefined : e.target.value }))
            }
          />
          {!isJsonObjectText(step.body ?? '') ? (
            <p className="text-[11px] leading-snug text-destructive">
              {t('auto.step.bodyInvalid')}
            </p>
          ) : null}
        </Field>
      ) : null}
      <SwitchRow
        label={t('auto.step.sign')}
        checked={step.sign !== false}
        disabled={disabled}
        onChange={(on) => onChange(clean({ ...step, sign: on ? undefined : false }))}
      />
      {step.sign !== false ? <SigningInfo ctx={ctx} /> : null}
      <Field label={t('auto.js.capture')} hint={t('auto.js.captureHint')}>
        <ChoiceSelect
          ariaLabel={t('auto.js.capture')}
          value={step.capture ?? ''}
          disabled={disabled}
          choices={[
            { value: 'json', label: 'JSON' },
            { value: 'text', label: t('auto.js.type.text') },
          ]}
          onChange={(value) => {
            const { capture, outputs, ...rest } = step;
            onChange(
              value
                ? {
                    ...rest,
                    capture: value as 'json' | 'text',
                    outputs: outputs ?? [
                      { path: ['status'], type: 'number' },
                      ...(value === 'text' ? [{ path: ['body'], type: 'text' as const }] : []),
                    ],
                  }
                : rest,
            );
          }}
        />
      </Field>
      {step.capture && (
        <OutputFields
          disabled={disabled}
          fields={step.outputs ?? []}
          onChange={(outputs) => onChange({ ...step, outputs })}
        />
      )}
    </div>
  );
}
