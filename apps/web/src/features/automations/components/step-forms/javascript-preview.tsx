import { isAutomationJson, runtimeFixtureSchema, type AutomationJson } from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Textarea } from '@amable/ui/ui/textarea';
import { useMutation } from '@tanstack/react-query';
import { Loader2, Play } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../../../i18n';
import { ContactPicker, type PickedContact } from '../../../commerce/components/contact-picker';
import { errorMessage, usePermissions } from '../../../crm/api/hooks';
import { automationClient } from '../../api/client';
import { runtimeClient, type RuntimePreview } from '../../api/runtime';
import { inferOutputFields } from '../../lib/output-fields';
import { Field, SwitchRow } from '../form-bits';
import type { FormProps } from './shared';

export function JavaScriptPreview({ step, ctx, onChange, disabled }: FormProps<'javascript'>) {
  const { t } = useI18n();
  const { can } = usePermissions();
  const [values, setValues] = useState(() =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries(step.inputs).flatMap(([name, s]) =>
          s.type === 'literal' || s.type === 'clock'
            ? []
            : [[name, 'fallback' in s ? (s.fallback ?? null) : null]],
        ),
      ),
      null,
      2,
    ),
  );
  const [clock, setClock] = useState('');
  const [detect, setDetect] = useState(false);
  const [fixtures, setFixtures] = useState('[]');
  const [usingContact, setUsingContact] = useState(false);
  const [contact, setContact] = useState<PickedContact | null>(null);
  const signature = JSON.stringify([
    step,
    values,
    clock,
    fixtures,
    usingContact && contact?.id,
    detect,
  ]);
  const preview = useMutation({
    mutationFn: ({ input }: { key: string; input: RuntimePreview }) =>
      runtimeClient(ctx.slug).preview(input),
  });
  const simulator = useMutation({
    mutationFn: ({
      input,
    }: {
      key: string;
      input: Parameters<ReturnType<typeof automationClient>['simulate']>[1];
    }) => automationClient(ctx.slug).simulate(ctx.automationId, input),
  });
  const [localError, setLocalError] = useState('');
  const current = signature === preview.variables?.key;
  const result = current ? preview.data : undefined;
  const simKey = JSON.stringify([signature, ctx.graph, result?.output]);
  const run = () => {
    try {
      const data: unknown = JSON.parse(values);
      const samples = runtimeFixtureSchema.array().max(5).safeParse(JSON.parse(fixtures));
      if (
        clock &&
        (!/T.*(?:Z|[+-]\d\d:\d\d)$/i.test(clock) || !Number.isFinite(Date.parse(clock)))
      ) {
        setLocalError(t('auto.js.clockInvalid'));
        return;
      }
      if (
        !isAutomationJson(data) ||
        data === null ||
        typeof data !== 'object' ||
        Array.isArray(data) ||
        !samples.success
      ) {
        setLocalError(t('auto.js.invalid'));
        return;
      }
      setLocalError('');
      preview.mutate({
        key: signature,
        input: {
          step: detect ? { ...step, outputs: [] } : step,
          inputData: data,
          fixtures: samples.data,
          ...(clock ? { now: new Date(clock).toISOString() } : {}),
          ...(usingContact && contact ? { contact_id: contact.id } : {}),
        },
      });
    } catch {
      setLocalError(t('auto.js.invalid'));
    }
  };
  return (
    <section className="grid gap-3">
      {step.outputs.length > 0 && (
        <SwitchRow label={t('auto.js.detectSchema')} checked={detect} onChange={setDetect} />
      )}
      <Field label={t('auto.js.samples')} hint={t('auto.js.sampleHint')}>
        <Textarea
          aria-label={t('auto.js.samples')}
          className="font-mono text-xs"
          rows={4}
          value={values}
          onChange={(e) => setValues(e.target.value)}
        />
      </Field>
      <Field label={t('auto.js.testClock')}>
        <Input
          aria-label={t('auto.js.testClock')}
          value={clock}
          placeholder="2026-03-29T01:00:00Z"
          onChange={(e) => setClock(e.target.value)}
        />
      </Field>
      {can('contacts:read') && (
        <SwitchRow
          label={t('auto.js.testContact')}
          checked={usingContact}
          onChange={setUsingContact}
        />
      )}
      {usingContact && <ContactPicker value={contact} onChange={setContact} />}
      <Field label={t('auto.js.fixtures')} hint={t('auto.js.fixtureHint')}>
        <Textarea
          aria-label={t('auto.js.fixtures')}
          className="font-mono text-xs"
          rows={3}
          value={fixtures}
          onChange={(e) => setFixtures(e.target.value)}
        />
      </Field>
      <Button
        className="justify-self-start"
        disabled={disabled || preview.isPending || (usingContact && !contact)}
        onClick={run}
      >
        {preview.isPending ? <Loader2 className="animate-spin" /> : <Play />}
        {t('auto.js.run')}
      </Button>
      {(localError || (current && preview.error)) && (
        <p role="alert" className="break-words text-sm text-destructive">
          {localError || errorMessage(t, preview.error)}
        </p>
      )}
      {result && (
        <div className="grid min-w-0 gap-2 rounded-lg border p-3" aria-live="polite">
          <h3 className="text-sm font-semibold">{t('auto.js.result')}</h3>
          <p className="text-xs text-muted-foreground">
            {t('auto.js.metrics', {
              ms: String(result.elapsed_ms),
              requests: String(result.requests),
            })}
          </p>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">
            {JSON.stringify(result.output, null, 2)}
          </pre>
          {result.logs.length > 0 && (
            <Field label="Console">
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all text-xs">
                {result.logs.join('\n')}
              </pre>
            </Field>
          )}
          <Button
            variant="outline"
            size="sm"
            className="justify-self-start"
            disabled={disabled}
            onClick={() => onChange({ ...step, outputs: inferOutputFields(result.output) })}
          >
            {t('auto.js.useSchema')}
          </Button>
          {usingContact && contact && (
            <Button
              variant="outline"
              size="sm"
              className="justify-self-start"
              disabled={disabled || simulator.isPending}
              onClick={() =>
                simulator.mutate({
                  key: simKey,
                  input: {
                    contact_id: contact.id,
                    graph: ctx.graph,
                    step_outputs: { [step.id]: result.output as AutomationJson },
                  },
                })
              }
            >
              {t('auto.js.simulate')}
            </Button>
          )}
          {simulator.variables?.key === simKey && simulator.error && (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(t, simulator.error)}
            </p>
          )}
          {simulator.variables?.key === simKey && simulator.data && (
            <div>
              <ol className="space-y-1 text-xs">
                {simulator.data.path.map((p, i) => (
                  <li key={i}>
                    {p.node_id}
                    {p.step_id ? ' / ' + p.step_id : ''}: {p.action}
                    {p.branch ? ' → ' + p.branch : ''}
                  </li>
                ))}
              </ol>
              <p className="mt-1 text-xs text-muted-foreground">
                {simulator.data.stopped_reason} · {simulator.data.limitations}
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
