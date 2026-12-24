import {
  AUTOMATION_CONTACT_FIELDS,
  AUTOMATION_EVENT_FIELDS,
  automationContactFieldSchema,
  automationOutputFieldSchema,
  automationInputsSchema,
  isAutomationJson,
  type AutomationJson,
  type AutomationOutputField,
  type AutomationValueSource,
} from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import { toast } from '@amable/ui';
import { Input } from '@amable/ui/ui/input';
import { Textarea } from '@amable/ui/ui/textarea';
import { useState } from 'react';
import { useI18n } from '../../../../i18n';
import { useCustomFields } from '../../../crm/api/hooks';
import { ChoiceSelect } from '../../../crm/components/inputs';
import { outputId, type OutputChoice } from '../../lib/output-fields';
import { Field, SwitchRow } from '../form-bits';

export function JsonField({
  label,
  value,
  disabled,
  onChange,
  validate = isAutomationJson,
}: {
  label: string;
  value: AutomationJson;
  disabled: boolean;
  onChange: (value: AutomationJson) => void;
  validate?: (v: unknown) => boolean;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? JSON.stringify(value);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const valid = isAutomationJson(parsed) && validate(parsed);
  return (
    <Field label={label}>
      <Textarea
        aria-label={label}
        rows={2}
        className="font-mono text-xs"
        disabled={disabled}
        value={text}
        aria-invalid={!valid}
        onChange={(e) => setDraft(e.target.value)}
      />
      {draft !== null && (
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!valid || disabled}
            onClick={() => {
              if (isAutomationJson(parsed) && validate(parsed)) {
                onChange(parsed);
                setDraft(null);
              }
            }}
          >
            {t('auto.js.apply')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            {t('auto.cancel')}
          </Button>
          {!valid && (
            <span role="alert" className="text-xs text-destructive">
              {t('auto.js.invalid')}
            </span>
          )}
        </div>
      )}
    </Field>
  );
}

export function OutputSelect({
  outputs,
  stepId,
  path,
  disabled,
  onChange,
}: {
  outputs: readonly OutputChoice[];
  stepId: string;
  path: string[];
  disabled: boolean;
  onChange: (value: OutputChoice) => void;
}) {
  const { t } = useI18n();
  const value = outputId(stepId, path);
  const options = outputs.map((o) => ({
    value: outputId(o.stepId, o.path),
    label: o.label + (o.partial ? ' · ' + t('auto.js.optional') : ''),
  }));
  if (!options.some((o) => o.value === value))
    options.push({
      value,
      label: t('auto.js.missing') + ' · ' + stepId + ' ' + JSON.stringify(path),
    });
  return (
    <ChoiceSelect
      allowEmpty={false}
      ariaLabel={t('auto.js.output')}
      className="w-full min-w-0"
      disabled={disabled}
      value={value}
      choices={options}
      onChange={(id) => {
        const output = outputs.find((o) => outputId(o.stepId, o.path) === id);
        if (output) onChange(output);
      }}
    />
  );
}

export function SourceField({
  source,
  outputs,
  disabled,
  onChange,
}: {
  source: AutomationValueSource;
  outputs: readonly OutputChoice[];
  disabled: boolean;
  onChange: (v: AutomationValueSource) => void;
}) {
  const { t } = useI18n();
  const custom = useCustomFields('contacts');
  const first = outputs[0];
  const types = (['literal', 'contact', 'event', 'clock', 'output'] as const).filter(
    (type) => type !== 'output' || first || source.type === 'output',
  );
  const changeType = (type: string) => {
    if (type === 'contact') onChange({ type, field: 'given_name' });
    else if (type === 'event') onChange({ type, field: 'type' });
    else if (type === 'clock') onChange({ type });
    else if (type === 'output' && first)
      onChange({
        type,
        step_id: first.stepId,
        path: first.path,
        ...(first.partial ? { fallback: null } : {}),
      });
    else onChange({ type: 'literal', value: '' });
  };
  return (
    <div className="grid gap-2">
      <ChoiceSelect
        value={source.type}
        allowEmpty={false}
        ariaLabel={t('auto.js.source')}
        disabled={disabled}
        choices={types.map((type) => ({ value: type, label: t(`auto.js.source.${type}`) }))}
        onChange={changeType}
      />
      {source.type === 'literal' && (
        <JsonField
          label={t('auto.step.value')}
          value={source.value}
          onChange={(value) => onChange({ ...source, value })}
          disabled={disabled}
        />
      )}
      {source.type === 'contact' && (
        <ChoiceSelect
          ariaLabel={t('auto.step.field')}
          value={source.field}
          allowEmpty={false}
          disabled={disabled}
          choices={[
            ...new Set([
              ...AUTOMATION_CONTACT_FIELDS,
              ...custom.fields.map((f) => 'custom.' + f.key),
              source.field,
            ]),
          ].map((field) => ({
            value: field,
            label: custom.fields.find((f) => 'custom.' + f.key === field)?.label ?? field,
          }))}
          onChange={(field) => {
            const parsed = automationContactFieldSchema.safeParse(field);
            if (parsed.success) onChange({ ...source, field: parsed.data });
          }}
        />
      )}
      {source.type === 'event' && (
        <ChoiceSelect
          ariaLabel={t('auto.step.field')}
          value={source.field}
          allowEmpty={false}
          disabled={disabled}
          choices={AUTOMATION_EVENT_FIELDS.map((field) => ({ value: field, label: field }))}
          onChange={(field) => onChange({ ...source, field: field as typeof source.field })}
        />
      )}
      {source.type === 'output' && (
        <OutputSelect
          outputs={outputs}
          stepId={source.step_id}
          path={source.path}
          disabled={disabled}
          onChange={(o) =>
            onChange({
              ...source,
              step_id: o.stepId,
              path: o.path,
              ...(o.partial && source.fallback === undefined ? { fallback: null } : {}),
            })
          }
        />
      )}
      {(source.type === 'output' || source.type === 'event') && (
        <>
          <SwitchRow
            label={t('auto.js.fallback')}
            disabled={disabled}
            checked={source.fallback !== undefined}
            onChange={(on) => {
              const { fallback, ...rest } = source;
              onChange(on ? { ...rest, fallback: null } : rest);
            }}
          />
          {source.fallback !== undefined && (
            <JsonField
              label={t('auto.js.fallback')}
              value={source.fallback}
              disabled={disabled}
              onChange={(fallback) => onChange({ ...source, fallback })}
            />
          )}
        </>
      )}
    </div>
  );
}

function InputName({
  name,
  disabled,
  taken,
  onChange,
}: {
  name: string;
  disabled: boolean;
  taken: string[];
  onChange: (newName: string) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(name);
  const valid =
    draft === name ||
    (!taken.includes(draft) &&
      automationInputsSchema.safeParse({ [draft]: { type: 'clock' } }).success);
  const save = () => {
    if (valid && draft !== name) onChange(draft);
  };
  return (
    <>
      <Input
        aria-label={t('auto.name')}
        className="h-8 font-mono"
        disabled={disabled}
        value={draft}
        aria-invalid={!valid}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            save();
          }
        }}
      />
      {!valid && (
        <span role="alert" className="text-xs text-destructive">
          {t('auto.js.invalidName')}
        </span>
      )}
    </>
  );
}

type Sources = Record<string, AutomationValueSource>;
export function InputBindings({
  inputs,
  outputs,
  disabled,
  onChange,
  templates = false,
}: {
  inputs: Sources;
  outputs: readonly OutputChoice[];
  disabled: boolean;
  onChange: (v: Sources) => void;
  templates?: boolean;
}) {
  const { t } = useI18n();
  const entries = Object.entries(inputs);
  return (
    <div className="grid min-w-0 gap-2">
      {entries.map(([key, source]) => (
        <div key={key} className="grid min-w-0 gap-2 rounded-md border p-2">
          <InputName
            name={key}
            taken={Object.keys(inputs)}
            disabled={disabled}
            onChange={(name) =>
              onChange(Object.fromEntries(entries.map(([k, v]) => [k === key ? name : k, v])))
            }
          />
          <SourceField
            source={source}
            outputs={outputs}
            disabled={disabled}
            onChange={(v) => onChange({ ...inputs, [key]: v })}
          />
          {templates && (
            <div className="flex flex-wrap items-center gap-1">
              <code className="select-all break-all text-xs">{'{{ inputData.' + key + ' }}'}</code>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (!navigator.clipboard) {
                    toast.error(t('auto.js.copyFailed'));
                    return;
                  }
                  void navigator.clipboard.writeText('{{ inputData.' + key + ' }}').then(
                    () => toast.success(t('auto.js.copiedInput')),
                    () => toast.error(t('auto.js.copyFailed')),
                  );
                }}
              >
                {t('auto.copy')}
              </Button>
            </div>
          )}
          {!disabled && (
            <Button
              variant="ghost"
              size="sm"
              className="justify-self-end"
              onClick={() => onChange(Object.fromEntries(entries.filter(([k]) => k !== key)))}
            >
              {t('auto.remove')}
            </Button>
          )}
        </div>
      ))}
      {!disabled && (
        <Button
          size="sm"
          variant="outline"
          disabled={entries.length >= 64}
          onClick={() => {
            let i = 1;
            while (Object.hasOwn(inputs, 'input' + i)) i++;
            onChange({ ...inputs, ['input' + i]: { type: 'literal', value: '' } });
          }}
        >
          {t('auto.js.addInput')}
        </Button>
      )}
    </div>
  );
}

export function OutputFields({
  fields,
  onChange,
  disabled,
}: {
  fields: AutomationOutputField[];
  onChange: (v: AutomationOutputField[]) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const types = automationOutputFieldSchema.shape.type.options;
  const update = (index: number, patch: Partial<AutomationOutputField>) =>
    onChange(fields.map((f, i) => (i === index ? { ...f, ...patch } : f)));
  return (
    <div className="grid gap-2">
      {fields.map((field, i) => (
        <div className="grid gap-2 rounded-md border p-2" key={JSON.stringify(field.path)}>
          <JsonField
            label={t('auto.js.path')}
            disabled={disabled}
            value={field.path}
            validate={(path) =>
              automationOutputFieldSchema.shape.path.safeParse(path).success &&
              !fields.some((f, j) => i !== j && JSON.stringify(f.path) === JSON.stringify(path))
            }
            onChange={(path) => update(i, { path: path as string[] })}
          />
          <ChoiceSelect
            ariaLabel={t('auto.js.type')}
            value={field.type}
            disabled={disabled}
            allowEmpty={false}
            choices={types.map((type) => ({ value: type, label: t(`auto.js.type.${type}`) }))}
            onChange={(type) => update(i, { type: type as typeof field.type })}
          />
          <SwitchRow
            label={t('auto.js.optional')}
            disabled={disabled}
            checked={!!field.optional}
            onChange={(optional) => update(i, { optional })}
          />
          {!disabled && (
            <Button
              variant="ghost"
              size="sm"
              className="justify-self-end"
              onClick={() => onChange(fields.filter((_, j) => i !== j))}
            >
              {t('auto.remove')}
            </Button>
          )}
        </div>
      ))}
      {!disabled && (
        <Button
          size="sm"
          variant="outline"
          disabled={fields.length >= 128}
          onClick={() => {
            let n = 1;
            while (fields.some((f) => f.path.length === 1 && f.path[0] === 'field' + n)) n++;
            onChange([...fields, { path: ['field' + n], type: 'text' }]);
          }}
        >
          {t('auto.js.addOutput')}
        </Button>
      )}
    </div>
  );
}
