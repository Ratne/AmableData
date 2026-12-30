import type { Product } from '@amable/api-types';
import type { CheckoutDefinition, CheckoutItem } from '@amable/checkout';
import { Button } from '@amable/ui/ui/button';
import { Checkbox } from '@amable/ui/ui/checkbox';
import { Input } from '@amable/ui/ui/input';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useI18n } from '../../../../i18n';
import { useMoney } from '../../api/hooks';
import { FormField, MoneyInput } from '../common';

type Edit = (next: CheckoutDefinition) => void;

export interface SectionProps {
  definition: CheckoutDefinition;
  edit: Edit;
  products: readonly Product[];
  currency: string;
  disabled: boolean;
}

export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 8)}`;

export function moved<T>(list: readonly T[], index: number, delta: number): T[] {
  const next = [...list];
  const [item] = next.splice(index, 1);
  if (item === undefined) return next;
  next.splice(index + delta, 0, item);
  return next;
}

export function RowShell({
  title,
  index,
  count,
  disabled,
  onMove,
  onRemove,
  children,
}: {
  title: ReactNode;
  index: number;
  count: number;
  disabled: boolean;
  onMove: (delta: number) => void;
  onRemove: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <li className="grid gap-3 rounded-lg border bg-card p-3">
      <div className="flex items-center gap-2">
        <span className="w-0 flex-1 truncate text-sm font-medium">{title}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled || index === 0}
          aria-label={t('checkout.action.moveUp')}
          onClick={() => onMove(-1)}
        >
          <ArrowUp aria-hidden />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled || index === count - 1}
          aria-label={t('checkout.action.moveDown')}
          onClick={() => onMove(1)}
        >
          <ArrowDown aria-hidden />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled}
          aria-label={t('commerce.common.remove')}
          onClick={onRemove}
        >
          <Trash2 aria-hidden />
        </Button>
      </div>
      {children}
    </li>
  );
}

export function refChoices(products: readonly Product[], kind: 'product' | 'plan') {
  return kind === 'product'
    ? products.map((p) => ({ value: p.id, label: p.name }))
    : products.flatMap((p) =>
        p.plans.map((plan) => ({ value: plan.id, label: `${p.name} — ${plan.name}` })),
      );
}

export function catalogPrice(
  products: readonly Product[],
  kind: 'product' | 'plan',
  refId: string,
): number | null {
  for (const p of products) {
    if (kind === 'product' && p.id === refId) return p.price_minor;
    const plan = p.plans.find((x) => x.id === refId);
    if (kind === 'plan' && plan !== undefined) return plan.price_minor;
  }
  return null;
}

export function PriceOverride({
  value,
  catalog,
  currency,
  disabled,
  onChange,
}: {
  value: number | null;
  catalog: number | null;
  currency: string;
  disabled: boolean;
  onChange: (value: number | null) => void;
}) {
  const { t } = useI18n();
  const money = useMoney();
  return (
    <FormField
      label={t('checkout.field.price')}
      hint={
        catalog === null
          ? null
          : t('checkout.field.catalogPrice', { price: money(catalog, currency) })
      }
    >
      {(id) => (
        <MoneyInput
          id={id}
          value={value}
          onChange={onChange}
          currency={currency}
          disabled={disabled}
          placeholder={t('checkout.field.priceCatalog')}
        />
      )}
    </FormField>
  );
}

export function QuantityInput({
  value,
  label,
  error,
  disabled,
  onChange,
}: {
  value: number;
  label?: string;
  error?: string | null;
  disabled: boolean;
  onChange: (n: number) => void;
}) {
  const { t } = useI18n();
  return (
    <FormField label={label ?? t('commerce.field.quantity')} error={error}>
      {(id) => (
        <Input
          id={id}
          type="number"
          min={1}
          max={999}
          value={value}
          disabled={disabled}
          onChange={(e) =>
            onChange(Math.max(1, Math.min(999, Math.trunc(Number(e.target.value)) || 1)))
          }
        />
      )}
    </FormField>
  );
}

/** Whole number that can be left empty (no limit). */
export function OptionalNumber({
  label,
  hint,
  value,
  max = 999,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number | null;
  max?: number;
  disabled: boolean;
  onChange: (n: number | null) => void;
}) {
  const { t } = useI18n();
  return (
    <FormField label={label} hint={hint}>
      {(id) => (
        <Input
          id={id}
          type="number"
          min={1}
          max={max}
          value={value ?? ''}
          placeholder={t('checkout.common.noLimit')}
          disabled={disabled}
          onChange={(e) => {
            const n = Math.trunc(Number(e.target.value));
            onChange(n >= 1 ? Math.min(max, n) : null);
          }}
        />
      )}
    </FormField>
  );
}

/** Name of an option as the buyer reads it. */
function itemName(item: CheckoutItem, products: readonly Product[]): string {
  return (
    item.label ||
    (refChoices(products, item.kind).find((c) => c.value === item.ref_id)?.label ?? item.ref_id)
  );
}

/** Options a rule applies to; an empty list stands for all of them. */
export function ItemsFilter({
  label,
  value,
  items,
  products,
  disabled,
  onChange,
}: {
  label: string;
  value: readonly string[];
  items: readonly CheckoutItem[];
  products: readonly Product[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  const { t } = useI18n();
  return (
    <fieldset className="grid gap-2" disabled={disabled}>
      <legend className="mb-2 text-sm font-medium">{label}</legend>
      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <Checkbox checked={value.length === 0} onCheckedChange={() => onChange([])} />
        {t('checkout.common.allOptions')}
      </label>
      {items.map((item) => (
        <label key={item.id} className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox
            checked={value.includes(item.id)}
            onCheckedChange={(on) =>
              onChange(
                on === true
                  ? [...value, item.id]
                  : value.filter((selected) => selected !== item.id),
              )
            }
          />
          <span className="min-w-0 truncate">{itemName(item, products)}</span>
        </label>
      ))}
    </fieldset>
  );
}

type SalesWindow = Pick<
  CheckoutItem,
  'opens_at' | 'closes_at' | 'before_message' | 'after_message'
>;

/** Opening and closing time, each with the message shown outside it. */
export function SalesWindowFields({
  value,
  disabled,
  onChange,
}: {
  value: SalesWindow;
  disabled: boolean;
  onChange: (patch: Partial<SalesWindow>) => void;
}) {
  const { t } = useI18n();
  const time = (key: 'opens_at' | 'closes_at', error: string | null = null) => (
    <FormField label={t(`checkout.sales.${key}`)} error={error}>
      {(id) => (
        <Input
          id={id}
          type="datetime-local"
          value={value[key] ?? ''}
          disabled={disabled}
          onChange={(e) => onChange({ [key]: e.target.value.slice(0, 16) || null })}
        />
      )}
    </FormField>
  );
  const message = (key: 'before_message' | 'after_message') => (
    <FormField
      label={t(`checkout.sales.${key}`)}
      hint={t('checkout.settings.defaultHint')}
      className="sm:col-span-2"
    >
      {(id) => (
        <Input
          id={id}
          value={value[key]}
          maxLength={500}
          disabled={disabled}
          onChange={(e) => onChange({ [key]: e.target.value })}
        />
      )}
    </FormField>
  );
  const reversed =
    value.opens_at !== null && value.closes_at !== null && value.closes_at <= value.opens_at;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {time('opens_at')}
      {time('closes_at', reversed ? t('checkout.sales.reversed') : null)}
      {value.opens_at === null ? null : message('before_message')}
      {value.closes_at === null ? null : message('after_message')}
    </div>
  );
}
