import { SEATS_PARTIAL_REFUND, SEATS_SHOW, type CheckoutDefinition } from '@amable/checkout';
import { Input } from '@amable/ui/ui/input';
import { Switch } from '@amable/ui/ui/switch';
import { Textarea } from '@amable/ui/ui/textarea';
import { TimeZoneSelect } from '../../../../components/locale/timezone-select';
import { useI18n } from '../../../../i18n';
import { ChoiceSelect, FormField, SectionCard } from '../common';
import { OptionalNumber, SalesWindowFields, type SectionProps } from './shared';

type Settings = CheckoutDefinition['settings'];

function useSettings({ definition, edit }: Pick<SectionProps, 'definition' | 'edit'>) {
  const settings = definition.settings;
  return {
    settings,
    set: (patch: Partial<Settings>) => edit({ ...definition, settings: { ...settings, ...patch } }),
  };
}

/** When the whole checkout sells. */
export function SalesSection({ disabled, ...props }: SectionProps) {
  const { t } = useI18n();
  const { settings, set } = useSettings(props);
  const patch = (value: Partial<Settings['sales']>) =>
    set({ sales: { ...settings.sales, ...value } });
  return (
    <SectionCard title={t('checkout.sales.title')}>
      <div className="grid gap-3">
        <SalesWindowFields value={settings.sales} disabled={disabled} onChange={patch} />
        <FormField label={t('checkout.sales.timezone')} hint={t('checkout.sales.timezoneHint')}>
          {(id) => (
            <TimeZoneSelect
              id={id}
              value={settings.sales.timezone}
              allowEmpty={false}
              disabled={disabled}
              onChange={(timezone) => patch({ timezone })}
              className="w-full"
            />
          )}
        </FormField>
      </div>
    </SectionCard>
  );
}

const HOLD_MINUTES = [10, 15, 20, 30, 45, 60, 90, 120];

/** Seats of the products with a capacity. */
export function SeatsSection({ disabled, products, ...props }: SectionProps) {
  const { t } = useI18n();
  const { settings, set } = useSettings(props);
  const seats = settings.seats;
  const patch = (value: Partial<Settings['seats']>) => set({ seats: { ...seats, ...value } });
  const sold = new Set([
    ...props.definition.items.filter((i) => i.kind === 'product').map((i) => i.ref_id),
    ...props.definition.bumps.map((b) => b.product_id),
    ...props.definition.offers.filter((o) => o.item_kind === 'product').map((o) => o.ref_id),
  ]);
  const limited = products.some((p) => p.capacity !== null && sold.has(p.id));
  const minutes = HOLD_MINUTES.includes(seats.hold_minutes)
    ? HOLD_MINUTES
    : [...HOLD_MINUTES, seats.hold_minutes].sort((a, b) => a - b);
  return (
    <SectionCard title={t('checkout.seats.title')}>
      {limited ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label={t('checkout.seats.show')}>
            {(id) => (
              <ChoiceSelect
                id={id}
                value={seats.show}
                disabled={disabled}
                onChange={(value) =>
                  patch({ show: SEATS_SHOW.find((s) => s === value) ?? 'always' })
                }
                choices={SEATS_SHOW.map((value) => ({
                  value,
                  label: t(`checkout.seats.show.${value}`),
                }))}
                className="w-full"
              />
            )}
          </FormField>
          {seats.show === 'low' ? (
            <OptionalNumber
              label={t('checkout.seats.threshold')}
              value={seats.low_threshold}
              disabled={disabled}
              onChange={(n) => patch({ low_threshold: n ?? 1 })}
            />
          ) : null}
          <FormField label={t('checkout.seats.hold')} hint={t('checkout.seats.holdHint')}>
            {(id) => (
              <ChoiceSelect
                id={id}
                value={String(seats.hold_minutes)}
                disabled={disabled}
                onChange={(value) => patch({ hold_minutes: Number(value) })}
                choices={minutes.map((n) => ({
                  value: String(n),
                  label: t('checkout.abandoned.minutes', { n }),
                }))}
                className="w-full"
              />
            )}
          </FormField>
          <FormField label={t('checkout.seats.partialRefund')}>
            {(id) => (
              <ChoiceSelect
                id={id}
                value={seats.partial_refund}
                disabled={disabled}
                onChange={(value) =>
                  patch({
                    partial_refund: SEATS_PARTIAL_REFUND.find((s) => s === value) ?? 'manual',
                  })
                }
                choices={SEATS_PARTIAL_REFUND.map((value) => ({
                  value,
                  label: t(`checkout.seats.partialRefund.${value}`),
                }))}
                className="w-full"
              />
            )}
          </FormField>
          {props.definition.payments.bank_transfer.enabled ? (
            <OptionalNumber
              label={t('checkout.seats.bankDays')}
              hint={t('checkout.seats.bankDaysHint')}
              max={60}
              value={seats.bank_transfer_days}
              disabled={disabled}
              onChange={(bank_transfer_days) => patch({ bank_transfer_days })}
            />
          ) : null}
          <FormField
            label={t('checkout.seats.soldOutMessage')}
            hint={t('checkout.settings.defaultHint')}
            className="sm:col-span-2"
          >
            {(id) => (
              <Input
                id={id}
                value={settings.sales.sold_out_message}
                maxLength={500}
                disabled={disabled}
                onChange={(e) =>
                  set({ sales: { ...settings.sales, sold_out_message: e.target.value } })
                }
              />
            )}
          </FormField>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t('checkout.seats.none')}</p>
      )}
    </SectionCard>
  );
}

/** Purchase details on the thank-you page and in the confirmation email. */
export function AfterPurchaseSection({ disabled, ...props }: SectionProps) {
  const { t } = useI18n();
  const { settings, set } = useSettings(props);
  const email = settings.confirmation_email;
  const patch = (value: Partial<Settings['confirmation_email']>) =>
    set({ confirmation_email: { ...email, ...value } });
  return (
    <SectionCard title={t('checkout.after.title')}>
      <div className="grid gap-3">
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Switch
            checked={settings.thank_you_details}
            disabled={disabled}
            onCheckedChange={(thank_you_details) => set({ thank_you_details })}
          />
          {t('checkout.after.details')}
        </label>
        {settings.thank_you_details && settings.thank_you_url !== '' ? (
          <p className="text-xs text-muted-foreground">{t('checkout.after.detailsHint')}</p>
        ) : null}
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Switch
            checked={email.enabled}
            disabled={disabled}
            onCheckedChange={(enabled) => patch({ enabled })}
          />
          {t('checkout.after.email')}
        </label>
        {email.enabled ? (
          <>
            <FormField
              label={t('checkout.after.emailSubject')}
              hint={t('checkout.settings.defaultHint')}
            >
              {(id) => (
                <Input
                  id={id}
                  value={email.subject}
                  maxLength={200}
                  disabled={disabled}
                  onChange={(e) => patch({ subject: e.target.value })}
                />
              )}
            </FormField>
            <FormField
              label={t('checkout.after.emailIntro')}
              hint={t('checkout.settings.defaultHint')}
            >
              {(id) => (
                <Textarea
                  id={id}
                  rows={3}
                  value={email.intro}
                  maxLength={2000}
                  disabled={disabled}
                  onChange={(e) => patch({ intro: e.target.value })}
                />
              )}
            </FormField>
          </>
        ) : null}
      </div>
    </SectionCard>
  );
}
