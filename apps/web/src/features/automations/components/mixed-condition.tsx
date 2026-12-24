import {
  automationConditionSchema,
  type AutomationCondition,
  type AutomationOutputField,
} from '@amable/api-types';
import { conditionValueSchema, type FieldOperator, type FilterGroup } from '@amable/api-types/crm';
import { Button } from '@amable/ui/ui/button';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../../i18n';
import { ChoiceSelect } from '../../crm/components/inputs';
import type { useFieldCatalog } from '../../crm/field-catalog';
import { QueryBuilder } from '../../search/query-builder';
import { fromFilterGroup, toFilterGroup } from '../../search/query-model';
import type { OutputChoice } from '../lib/output-fields';
import { JsonField, OutputSelect } from './step-forms/data-fields';

type Catalog = ReturnType<typeof useFieldCatalog>;
type OutputRule = Extract<AutomationCondition, { type: 'output' }>;
const emptyFilter: FilterGroup = { type: 'group', op: 'and', conditions: [] };
export const initialOutputRule = (output: OutputChoice): OutputRule => ({
  type: 'output',
  step_id: output.stepId,
  path: output.path,
  operator: 'is_not_empty',
});
function operators(type: AutomationOutputField['type'] | undefined): FieldOperator[] {
  const empty: FieldOperator[] = ['is_empty', 'is_not_empty'];
  if (type === 'object' || !type) return empty;
  if (type === 'list') return [...empty, 'contains', 'not_contains'];
  const common: FieldOperator[] = ['equals', 'not_equals', ...empty, 'in', 'not_in'];
  if (type === 'number' || type === 'date') return [...common, 'gt', 'gte', 'lt', 'lte', 'between'];
  if (type === 'text') return [...common, 'contains', 'not_contains', 'starts_with', 'ends_with'];
  return common;
}
function ContactLeaf({
  filter,
  catalog,
  onChange,
}: {
  filter: FilterGroup;
  catalog: Catalog;
  onChange: (f: FilterGroup) => void;
}) {
  const [root, setRoot] = useState(() => fromFilterGroup(filter));
  const local = useRef(JSON.stringify(filter));
  useEffect(() => {
    const incoming = JSON.stringify(filter);
    if (incoming !== local.current) {
      local.current = incoming;
      setRoot(fromFilterGroup(filter));
    }
  }, [filter]);
  return (
    <QueryBuilder
      root={root}
      fields={catalog.fields}
      allowTags
      onChange={(next) => {
        setRoot(next);
        const f = toFilterGroup(next, catalog.kinds) ?? { ...emptyFilter, op: next.op };
        local.current = JSON.stringify(f);
        onChange(f);
      }}
    />
  );
}
export function MixedCondition({
  value,
  outputs,
  catalog,
  disabled,
  onChange,
  depth = 0,
}: {
  value: AutomationCondition;
  outputs: readonly OutputChoice[];
  catalog: Catalog;
  disabled: boolean;
  onChange: (v: AutomationCondition | null) => void;
  depth?: number;
}) {
  const { t } = useI18n();
  const first = outputs[0];
  const parse = (v: unknown) => {
    const parsed = automationConditionSchema.safeParse(v);
    if (parsed.success) onChange(parsed.data);
  };
  const add = (child: AutomationCondition) => {
    if (value.type === 'group') parse({ ...value, conditions: [...value.conditions, child] });
    else parse({ type: 'group', op: 'and', conditions: [value, child] });
  };
  const output =
    value.type === 'output'
      ? outputs.find(
          (o) =>
            o.stepId === value.step_id && JSON.stringify(o.path) === JSON.stringify(value.path),
        )
      : undefined;
  const empty =
    value.type === 'output' && (value.operator === 'is_empty' || value.operator === 'is_not_empty');
  const controls = value.type === 'group' ? value.conditions.length < 32 : depth === 0;
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-2 rounded-md border p-2">
      {value.type === 'contact' && (
        <ContactLeaf
          filter={value.filter}
          catalog={catalog}
          onChange={(filter) => onChange({ ...value, filter })}
        />
      )}
      {value.type === 'output' && (
        <>
          <OutputSelect
            outputs={outputs}
            stepId={value.step_id}
            path={value.path}
            disabled={disabled}
            onChange={(o) => onChange(initialOutputRule(o))}
          />
          <ChoiceSelect
            ariaLabel={t('auto.js.operator')}
            allowEmpty={false}
            value={value.operator}
            disabled={disabled}
            choices={operators(output?.type).map((op) => ({
              value: op,
              label: t(`search.op.${op}`),
            }))}
            onChange={(op) => {
              const { value: _old, ...rest } = value;
              const operator = op as FieldOperator;
              const scalar =
                output?.type === 'boolean'
                  ? true
                  : output?.type === 'number'
                    ? 0
                    : output?.type === 'date'
                      ? '2026-01-01T00:00:00Z'
                      : output?.type === 'null'
                        ? null
                        : '';
              if (operator === 'is_empty' || operator === 'is_not_empty')
                onChange({ ...rest, operator });
              else if (operator === 'in' || operator === 'not_in')
                onChange({ ...rest, operator, value: [] });
              else if (operator === 'between')
                onChange({ ...rest, operator, value: [scalar ?? '', scalar ?? ''] });
              else onChange({ ...rest, operator, value: scalar });
            }}
          />
          {!empty && (
            <JsonField
              label={t('auto.step.value')}
              value={value.value ?? null}
              disabled={disabled}
              validate={(v) => conditionValueSchema.safeParse(v).success}
              onChange={(v) => {
                const parsed = conditionValueSchema.safeParse(v);
                if (parsed.success) onChange({ ...value, value: parsed.data });
              }}
            />
          )}
        </>
      )}
      {value.type === 'group' && (
        <>
          <ChoiceSelect
            ariaLabel={t('auto.js.groupOp')}
            value={value.op}
            allowEmpty={false}
            disabled={disabled}
            choices={[
              { value: 'and', label: t('auto.js.all') },
              { value: 'or', label: t('auto.js.any') },
            ]}
            onChange={(op) => parse({ ...value, op })}
          />
          {value.conditions.map((child, i) => (
            <MixedCondition
              key={i}
              value={child}
              depth={depth + 1}
              outputs={outputs}
              disabled={disabled}
              catalog={catalog}
              onChange={(next) => {
                const list = value.conditions.flatMap((c, j) =>
                  i === j ? (next ? [next] : []) : [c],
                );
                if (list.length === 0) onChange(null);
                else parse({ ...value, conditions: list });
              }}
            />
          ))}
        </>
      )}
      {!disabled && (
        <div className="flex flex-wrap gap-1">
          {controls && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => add({ type: 'contact', filter: emptyFilter })}
              >
                {t('auto.js.source.contact')}
              </Button>
              {first && (
                <Button variant="outline" size="sm" onClick={() => add(initialOutputRule(first))}>
                  {t('auto.js.output')}
                </Button>
              )}
              {depth < 2 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    add({
                      type: 'group',
                      op: 'and',
                      conditions: [{ type: 'contact', filter: emptyFilter }],
                    })
                  }
                >
                  {t('search.addGroup')}
                </Button>
              )}
            </>
          )}
          <Button variant="ghost" size="sm" onClick={() => onChange(null)}>
            {t('auto.remove')}
          </Button>
        </div>
      )}
    </fieldset>
  );
}
