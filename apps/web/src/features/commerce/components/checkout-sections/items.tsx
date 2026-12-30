import {
  checkoutItemSchema,
  ITEM_SELECTIONS,
  quantityAllowed,
  quantityRulesOf,
  type CheckoutDefinition,
  type CheckoutItem,
} from '@amable/checkout';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Switch } from '@amable/ui/ui/switch';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../../../i18n';
import { ChoiceSelect, FormField, MoneyInput, SectionCard } from '../common';
import { SeatsBar } from '../seats-bar';
import {
  catalogPrice,
  moved,
  newId,
  OptionalNumber,
  PriceOverride,
  QuantityInput,
  refChoices,
  RowShell,
  SalesWindowFields,
  type SectionProps,
} from './shared';

/** The checkout without an item: discounts, fields and participants stop naming it. */
export function withoutItem(definition: CheckoutDefinition, itemId: string): CheckoutDefinition {
  const others = (ids: readonly string[]) => ids.filter((id) => id !== itemId);
  return {
    ...definition,
    items: definition.items.filter((i) => i.id !== itemId),
    discounts: definition.discounts
      .map((r) => ({ ...r, conditions: r.conditions.filter((c) => c.item_id !== itemId) }))
      .filter((r) => r.conditions.length > 0),
    fields: definition.fields.map((f) =>
      f.show_for === null
        ? f
        : { ...f, show_for: { ...f.show_for, items: others(f.show_for.items) } },
    ),
    participants: { ...definition.participants, items: others(definition.participants.items) },
  };
}

/** Prices by quantity: from the second person on, a different price. */
function PriceTiers({
  item,
  currency,
  disabled,
  onChange,
}: {
  item: CheckoutItem;
  currency: string;
  disabled: boolean;
  onChange: (tiers: CheckoutItem['price_tiers']) => void;
}) {
  const { t } = useI18n();
  const tiers = item.price_tiers;
  const patch = (index: number, value: Partial<CheckoutItem['price_tiers'][number]>) =>
    onChange(tiers.map((tier, i) => (i === index ? { ...tier, ...value } : tier)));
  const next = Math.max(1, ...tiers.map((tier) => tier.from_quantity)) + 1;
  return (
    <div className="grid gap-2">
      <span className="text-sm font-medium">{t('checkout.items.tiers')}</span>
      {tiers.map((tier, index) => (
        <div key={index} className="flex flex-wrap items-center gap-2 text-sm">
          <span>{t('checkout.items.tierFrom')}</span>
          <Input
            type="number"
            min={2}
            max={999}
            className="w-20"
            aria-label={t('checkout.items.tierFrom')}
            aria-invalid={tiers.some(
              (other, i) => i !== index && other.from_quantity === tier.from_quantity,
            )}
            value={tier.from_quantity}
            disabled={disabled}
            onChange={(e) =>
              patch(index, {
                from_quantity: Math.max(2, Math.min(999, Math.trunc(Number(e.target.value)) || 2)),
              })
            }
          />
          <span>{t('checkout.items.tierPrice')}</span>
          <MoneyInput
            className="w-36"
            ariaLabel={t('checkout.items.tierPrice')}
            value={tier.price_minor}
            currency={currency}
            disabled={disabled}
            onChange={(price_minor) =>
              price_minor === null ? undefined : patch(index, { price_minor })
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={disabled}
            aria-label={t('commerce.common.remove')}
            onClick={() => onChange(tiers.filter((_, i) => i !== index))}
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-fit"
        disabled={disabled || tiers.length >= 10 || next > 999}
        onClick={() =>
          onChange([
            ...tiers,
            {
              from_quantity: next,
              price_minor: tiers.at(-1)?.price_minor ?? item.price_minor ?? 0,
            },
          ])
        }
      >
        <Plus aria-hidden /> {t('checkout.items.addTier')}
      </Button>
    </div>
  );
}

// ------------------------------------------------------------------ items

export function ItemsSection({ definition, edit, products, currency, disabled }: SectionProps) {
  const { t } = useI18n();
  const items = definition.items;
  const settings = definition.settings;
  const setItems = (next: CheckoutItem[]) => edit({ ...definition, items: next });
  const patch = (id: string, value: Partial<CheckoutItem>) =>
    setItems(items.map((i) => (i.id === id ? { ...i, ...value } : i)));
  const add = (kind: 'product' | 'plan') => {
    const first = refChoices(products, kind)[0];
    if (first === undefined) return;
    setItems([
      ...items,
      checkoutItemSchema.parse({
        id: newId('i'),
        kind,
        ref_id: first.value,
        preselected: items.length === 0,
      }),
    ]);
  };
  return (
    <SectionCard
      title={t('checkout.tab.products')}
      actions={
        <span className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || items.length >= 20 || products.length === 0}
            onClick={() => add('product')}
          >
            <Plus aria-hidden /> {t('checkout.items.addProduct')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || items.length >= 20 || refChoices(products, 'plan').length === 0}
            onClick={() => add('plan')}
          >
            <Plus aria-hidden /> {t('checkout.items.addPlan')}
          </Button>
        </span>
      }
    >
      <div className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField
            label={t('checkout.items.selection')}
            hint={t(`checkout.items.selection.${settings.item_selection}.hint`)}
          >
            {(id) => (
              <ChoiceSelect
                id={id}
                value={settings.item_selection}
                disabled={disabled}
                onChange={(value) =>
                  edit({
                    ...definition,
                    settings: {
                      ...settings,
                      item_selection: ITEM_SELECTIONS.find((s) => s === value) ?? 'all',
                    },
                  })
                }
                choices={ITEM_SELECTIONS.map((value) => ({
                  value,
                  label: t(`checkout.items.selection.${value}`),
                }))}
                className="w-full"
              />
            )}
          </FormField>
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <Switch
              checked={settings.allow_quantity}
              disabled={disabled}
              onCheckedChange={(allow_quantity) =>
                edit({ ...definition, settings: { ...settings, allow_quantity } })
              }
            />
            {t('checkout.items.allowQuantity')}
          </label>
        </div>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('checkout.items.empty')}</p>
        ) : null}
        <ol className="grid gap-3">
          {items.map((item, index) => (
            <RowShell
              key={item.id}
              title={`${t(`checkout.items.kind.${item.kind}`)} · ${refChoices(products, item.kind).find((c) => c.value === item.ref_id)?.label ?? item.ref_id}`}
              index={index}
              count={items.length}
              disabled={disabled}
              onMove={(delta) => setItems(moved(items, index, delta))}
              onRemove={() => edit(withoutItem(definition, item.id))}
            >
              <div className="grid gap-3 sm:grid-cols-3">
                <FormField
                  label={
                    item.kind === 'plan' ? t('commerce.field.plan') : t('commerce.field.product')
                  }
                  className="sm:col-span-2"
                >
                  {(id) => (
                    <ChoiceSelect
                      id={id}
                      value={item.ref_id}
                      disabled={disabled}
                      onChange={(ref_id) => patch(item.id, { ref_id })}
                      choices={refChoices(products, item.kind)}
                      className="w-full"
                    />
                  )}
                </FormField>
                <QuantityInput
                  label={settings.allow_quantity ? t('checkout.items.startQuantity') : undefined}
                  error={
                    settings.allow_quantity &&
                    !quantityAllowed(quantityRulesOf(item, definition.participants), item.quantity)
                      ? t('checkout.items.quantityInvalid')
                      : null
                  }
                  value={item.quantity}
                  disabled={disabled}
                  onChange={(quantity) => patch(item.id, { quantity })}
                />
                {settings.allow_quantity ? (
                  <>
                    <QuantityInput
                      label={t('checkout.items.minQuantity')}
                      value={item.min_quantity}
                      disabled={disabled}
                      onChange={(min_quantity) =>
                        patch(item.id, {
                          min_quantity,
                          quantity: Math.max(item.quantity, min_quantity),
                        })
                      }
                    />
                    <OptionalNumber
                      label={t('checkout.items.maxQuantity')}
                      value={item.max_quantity}
                      disabled={disabled}
                      onChange={(max_quantity) => patch(item.id, { max_quantity })}
                    />
                    <QuantityInput
                      label={t('checkout.items.quantityStep')}
                      value={item.quantity_step}
                      disabled={disabled}
                      onChange={(quantity_step) => patch(item.id, { quantity_step })}
                    />
                  </>
                ) : null}
                <PriceOverride
                  value={item.price_minor}
                  catalog={catalogPrice(products, item.kind, item.ref_id)}
                  currency={currency}
                  disabled={disabled}
                  onChange={(price_minor) => patch(item.id, { price_minor })}
                />
                <FormField label={t('checkout.field.label')} hint={t('checkout.field.labelHint')}>
                  {(id) => (
                    <Input
                      id={id}
                      value={item.label}
                      maxLength={200}
                      disabled={disabled}
                      onChange={(e) => patch(item.id, { label: e.target.value })}
                    />
                  )}
                </FormField>
                <FormField label={t('checkout.field.imageUrl')}>
                  {(id) => (
                    <Input
                      id={id}
                      type="url"
                      value={item.image_url}
                      disabled={disabled}
                      onChange={(e) => patch(item.id, { image_url: e.target.value.trim() })}
                    />
                  )}
                </FormField>
                <FormField label={t('commerce.field.description')} className="sm:col-span-3">
                  {(id) => (
                    <Input
                      id={id}
                      value={item.description}
                      maxLength={1000}
                      disabled={disabled}
                      onChange={(e) => patch(item.id, { description: e.target.value })}
                    />
                  )}
                </FormField>
              </div>
              {settings.item_selection === 'one' ? (
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={item.preselected}
                    disabled={disabled}
                    onCheckedChange={(on) =>
                      setItems(
                        items.map((i) => ({
                          ...i,
                          preselected: i.id === item.id ? on : on ? false : i.preselected,
                        })),
                      )
                    }
                  />
                  {t('checkout.items.preselected')}
                </label>
              ) : settings.item_selection === 'any' ? (
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={item.preselected}
                    disabled={disabled}
                    onCheckedChange={(preselected) => patch(item.id, { preselected })}
                  />
                  {t('checkout.items.checked')}
                </label>
              ) : null}
              <ItemSeats
                productId={item.kind === 'product' ? item.ref_id : ''}
                products={products}
              />
              {item.kind === 'product' &&
              (settings.allow_quantity || item.quantity > 1 || item.price_tiers.length > 0) ? (
                <PriceTiers
                  item={{
                    ...item,
                    price_minor: item.price_minor ?? catalogPrice(products, item.kind, item.ref_id),
                  }}
                  currency={currency}
                  disabled={disabled}
                  onChange={(price_tiers) => patch(item.id, { price_tiers })}
                />
              ) : null}
              <ItemSales
                item={item}
                timezone={settings.sales.timezone}
                disabled={disabled}
                onChange={(value) => patch(item.id, value)}
              />
            </RowShell>
          ))}
        </ol>
      </div>
    </SectionCard>
  );
}

function ItemSeats({
  productId,
  products,
}: {
  productId: string;
  products: SectionProps['products'];
}) {
  const product = products.find((p) => p.id === productId);
  return product === undefined || product.capacity === null ? null : <SeatsBar product={product} />;
}

function ItemSales({
  item,
  timezone,
  disabled,
  onChange,
}: {
  item: CheckoutItem;
  timezone: string;
  disabled: boolean;
  onChange: (patch: Partial<CheckoutItem>) => void;
}) {
  const { t } = useI18n();
  // Only decided once: clearing a time must not fold the section being edited.
  const [open] = useState(item.opens_at !== null || item.closes_at !== null);
  return (
    <details className="text-sm" open={open}>
      <summary className="cursor-pointer font-medium">{t('checkout.sales.itemTitle')}</summary>
      <div className="mt-3 grid gap-2">
        <SalesWindowFields value={item} disabled={disabled} onChange={onChange} />
        <p className="text-xs text-muted-foreground">
          {t('checkout.sales.zone', { zone: timezone })}
        </p>
      </div>
    </details>
  );
}
