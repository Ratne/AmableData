import type { CheckoutField } from '@amable/checkout';
import type { FormDefinition, FormField as FormFieldDef } from '@amable/forms';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Switch } from '@amable/ui/ui/switch';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../../../i18n';
import { FieldList, FieldProperties } from '../../../forms/components/field-editor';
import { ADDABLE_KINDS, newField } from '../../../forms/lib/fields';
import { participantsExportUrl } from '../../api/client';
import { useCommerce, usePermissions } from '../../api/hooks';
import { FormField, SectionCard } from '../common';
import { ItemsFilter, OptionalNumber, type SectionProps } from './shared';

const PERSON_FIELD_KINDS = ADDABLE_KINDS.filter(
  (kind) => kind !== 'file' && kind !== 'page_break' && kind !== 'hidden',
);

type ShowFor = NonNullable<CheckoutField['show_for']>;
const ALWAYS: ShowFor = { items: [], min_quantity: null, max_quantity: null };

/** Condition of a checkout field on the option bought and on how many. */
export function ShowForFields({
  field,
  definition,
  products,
  disabled,
  onChange,
}: Pick<SectionProps, 'definition' | 'products' | 'disabled'> & {
  field: CheckoutField;
  onChange: (value: CheckoutField['show_for']) => void;
}) {
  const { t } = useI18n();
  const rule = field.show_for ?? ALWAYS;
  const patch = (value: Partial<ShowFor>) => {
    const next = { ...rule, ...value };
    const always =
      next.items.length === 0 && next.min_quantity === null && next.max_quantity === null;
    onChange(always ? null : next);
  };
  return (
    <div className="mt-4 grid gap-3 border-t pt-4">
      <ItemsFilter
        label={t('checkout.showFor.items')}
        value={rule.items}
        items={definition.items}
        products={products}
        disabled={disabled}
        onChange={(items) => patch({ items })}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <OptionalNumber
          label={t('checkout.showFor.min')}
          value={rule.min_quantity}
          disabled={disabled}
          onChange={(min_quantity) => patch({ min_quantity })}
        />
        <OptionalNumber
          label={t('checkout.showFor.max')}
          value={rule.max_quantity}
          disabled={disabled}
          onChange={(max_quantity) => patch({ max_quantity })}
        />
      </div>
    </div>
  );
}

/** Fields asked once per person, as many times as the quantity bought. */
export function ParticipantsSection({
  definition,
  edit,
  products,
  disabled,
  checkoutId,
  host,
}: SectionProps & { checkoutId: string; host: FormDefinition }) {
  const { t } = useI18n();
  const { slug } = useCommerce();
  const { can } = usePermissions();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const participants = definition.participants;
  const set = (patch: Partial<typeof participants>) =>
    edit({ ...definition, participants: { ...participants, ...patch } });
  const selected = participants.fields.find((f) => f.id === selectedId) ?? null;
  const patchField = (id: string, patch: Partial<FormFieldDef>) =>
    set({ fields: participants.fields.map((f) => (f.id === id ? { ...f, ...patch } : f)) });
  const enable = (enabled: boolean) => {
    if (!enabled || participants.fields.length > 0) return set({ enabled });
    const first = newField('text', host, t('checkout.participants.firstName'));
    const last = newField(
      'text',
      { ...host, fields: [first] },
      t('checkout.participants.lastName'),
    );
    return set({
      enabled,
      fields: [first, last].map((f) => ({ ...f, required: true, width: 'half', map_to: null })),
    });
  };
  return (
    <>
      <SectionCard
        title={t('checkout.participants.title')}
        actions={
          can('orders:read') &&
          can('contacts:read') &&
          (can('contacts:export') || can('reports:export')) ? (
            <Button asChild variant="outline" size="sm">
              <a href={participantsExportUrl(slug, checkoutId)} download>
                <Download aria-hidden /> {t('checkout.participants.export')}
              </a>
            </Button>
          ) : null
        }
      >
        <div className="grid gap-4">
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Switch checked={participants.enabled} disabled={disabled} onCheckedChange={enable} />
            {t('checkout.participants.enabled')}
          </label>
          {participants.enabled ? (
            <>
              <FormField
                label={t('checkout.participants.heading')}
                hint={t('checkout.settings.defaultHint')}
              >
                {(id) => (
                  <Input
                    id={id}
                    value={participants.title}
                    maxLength={200}
                    disabled={disabled}
                    onChange={(e) => set({ title: e.target.value })}
                  />
                )}
              </FormField>
              <ItemsFilter
                label={t('checkout.participants.items')}
                value={participants.items}
                items={definition.items}
                products={products}
                disabled={disabled}
                onChange={(items) => set({ items })}
              />
            </>
          ) : null}
        </div>
      </SectionCard>
      {participants.enabled ? (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
          <SectionCard title={t('checkout.participants.fields')}>
            <FieldList
              definition={{ ...host, fields: participants.fields }}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onChange={(fields) => set({ fields: fields.map((f) => ({ ...f, map_to: null })) })}
              disabled={disabled}
              kinds={PERSON_FIELD_KINDS}
            />
          </SectionCard>
          <SectionCard
            title={selected ? t(`forms.kind.${selected.kind}`) : t('forms.builder.properties')}
          >
            {selected ? (
              <FieldProperties
                field={selected}
                fields={participants.fields}
                customFields={[]}
                perPerson
                onPatch={(patch) => patchField(selected.id, patch)}
                disabled={disabled}
              />
            ) : (
              <p className="text-sm text-muted-foreground">{t('forms.builder.selectField')}</p>
            )}
          </SectionCard>
        </div>
      ) : null}
    </>
  );
}
