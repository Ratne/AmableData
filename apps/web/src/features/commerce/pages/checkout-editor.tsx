import type { Checkout } from '@amable/api-types';
import {
  ADDRESS_LINE2_MODES,
  CHECKOUT_STATUSES,
  CONTACT_FIELD_MODES,
  REUSABLE_PAYMENT_METHOD_TYPES,
  STRIPE_PAYMENT_METHOD_TYPES,
  checkoutDefinitionSchema,
  defaultCheckoutDefinition,
  type CheckoutDefinition,
  type CheckoutField,
  type CheckoutStatus,
  type ContactFieldMode,
} from '@amable/checkout';
import {
  FORM_LOCALES,
  formDefinitionSchema,
  readableDefinition,
  type FormDefinition,
} from '@amable/forms';
import { cn, DashboardButton, PageBody, PageToolbar, toast, usePageChrome } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Checkbox } from '@amable/ui/ui/checkbox';
import { Input } from '@amable/ui/ui/input';
import { Switch } from '@amable/ui/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@amable/ui/ui/tabs';
import { Textarea } from '@amable/ui/ui/textarea';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import {
  CreditCard,
  ExternalLink,
  Save,
  ShoppingBag,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../../i18n';
import { EditLockBanner } from '../../../lib/edit-lock/edit-lock-banner';
import { editLockPath, useEditLock } from '../../../lib/edit-lock/use-edit-lock';
import { TagPicker } from '../../crm/components/tag-picker';
import { useInstalledExtensions } from '../../apps/api';
import { useCrmReferences } from '../../forms/api/hooks';
import { FieldList, FieldProperties } from '../../forms/components/field-editor';
import { ADDABLE_KINDS } from '../../forms/lib/fields';
import {
  commerceKeys,
  useCatalog,
  useCommerce,
  useCommerceMutation,
  useCommerceSettings,
  usePermissions,
} from '../api/hooks';
import { CheckoutIntegrations } from '../components/checkout-integrations';
import {
  CheckoutPreview,
  previewAvailability,
  previewCheckoutConfig,
} from '../components/checkout-preview';
import {
  AfterPurchaseSection,
  BumpsSection,
  DiscountsSection,
  ItemsSection,
  OffersSection,
  ParticipantsSection,
  SalesSection,
  SeatsSection,
  ShowForFields,
  TestLinkSection,
} from '../components/checkout-sections';
import {
  ChoiceSelect,
  CopyButton,
  ErrorNotice,
  FormField,
  PageState,
  SectionCard,
} from '../components/common';

/** Checkouts take no file uploads. */
const CHECKOUT_FIELD_KINDS = ADDABLE_KINDS.filter((kind) => kind !== 'file');

type EditorTab = 'products' | 'fields' | 'bumps' | 'offers' | 'design' | 'settings' | 'integrations';

/** Editor sections, grouped: the group on top, its tabs underneath. */
const TAB_GROUPS: ReadonlyArray<{
  id: 'offer' | 'checkout';
  icon: LucideIcon;
  tabs: readonly [EditorTab, ...EditorTab[]];
}> = [
  { id: 'offer', icon: ShoppingBag, tabs: ['products', 'bumps', 'offers'] },
  { id: 'checkout', icon: CreditCard, tabs: ['fields', 'design', 'settings', 'integrations'] },
];

function EditorNav({ tab, onTab }: { tab: EditorTab; onTab: (tab: EditorTab) => void }) {
  const { t } = useI18n();
  const [lastByGroup, setLastByGroup] = useState<Partial<Record<string, EditorTab>>>({});
  const current = TAB_GROUPS.find((g) => g.tabs.includes(tab)) ?? TAB_GROUPS[0]!;
  useEffect(() => setLastByGroup((prev) => ({ ...prev, [current.id]: tab })), [tab, current.id]);
  return (
    <div className="grid gap-2">
      <div className="bg-muted inline-flex w-fit flex-wrap gap-1 rounded-lg p-1">
        {TAB_GROUPS.map((g) => {
          const Icon = g.icon;
          const active = g.id === current.id;
          return (
            <button
              key={g.id}
              type="button"
              aria-pressed={active}
              onClick={() => onTab(lastByGroup[g.id] ?? g.tabs[0])}
              className={cn(
                'inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                active
                  ? 'bg-background text-foreground shadow-sm dark:bg-input/30'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon aria-hidden className="size-4" />
              {t(`checkout.tabGroup.${g.id}`)}
            </button>
          );
        })}
      </div>
      <TabsList className="h-auto w-full justify-start gap-5 rounded-none border-b bg-transparent p-0">
        {current.tabs.map((value) => (
          <TabsTrigger
            key={value}
            value={value}
            className="text-muted-foreground hover:text-foreground data-[state=active]:text-foreground data-[state=active]:border-b-primary h-auto flex-none rounded-none border-0 border-b-2 border-transparent px-0.5 pt-1 pb-2 data-[state=active]:bg-transparent data-[state=active]:shadow-none dark:data-[state=active]:border-transparent dark:data-[state=active]:border-b-primary dark:data-[state=active]:bg-transparent"
          >
            {t(`checkout.tab.${value}`)}
          </TabsTrigger>
        ))}
      </TabsList>
    </div>
  );
}

const FIELD_HOST: FormDefinition = formDefinitionSchema.parse({});

function parseDefinition(raw: unknown): CheckoutDefinition {
  const parsed = checkoutDefinitionSchema.safeParse(readableDefinition(raw));
  return parsed.success ? parsed.data : defaultCheckoutDefinition();
}

export function CheckoutEditorPage() {
  const { checkoutId = '' } = useParams({ strict: false }) as { checkoutId?: string };
  const { slug, api } = useCommerce();
  const { t } = useI18n();
  const checkout = useQuery({
    queryKey: commerceKeys.checkout(slug, checkoutId),
    queryFn: () => api.checkouts.get(checkoutId),
  });
  usePageChrome({ title: checkout.data?.name ?? t('nav.checkouts') });
  return (
    <PageState isPending={checkout.isPending} error={checkout.error}>
      {() => (checkout.data ? <Editor key={checkout.data.id} checkout={checkout.data} /> : null)}
    </PageState>
  );
}

function Editor({ checkout }: { checkout: Checkout }) {
  const { t } = useI18n();
  const { slug, api } = useCommerce();
  const { can } = usePermissions();
  const catalog = useCatalog();
  const settingsQuery = useCommerceSettings();
  const refs = useCrmReferences();
  const queryClient = useQueryClient();
  const canWrite = can('checkouts:write');
  const reloadRef = useRef<() => Promise<void>>(async () => undefined);
  const lock = useEditLock(canWrite ? editLockPath(slug, 'checkouts', checkout.id) : null, {
    onLost: (holder) =>
      toast.warning(
        holder
          ? t('common.lock.takenOver', { name: holder.user_name })
          : t('common.lock.takenOverSomeone'),
      ),
    onStale: () => void reloadRef.current(),
  });
  const writable = canWrite && lock.canEdit;
  const [name, setName] = useState(checkout.name);
  const [status, setStatus] = useState<CheckoutStatus>(checkout.status);
  const [revision, setRevision] = useState(checkout.revision);
  const [definition, setDefinition] = useState<CheckoutDefinition>(() =>
    parseDefinition(checkout.definition),
  );
  const [selectedField, setSelectedField] = useState<string | null>(null);
  const [tab, setTab] = useState<EditorTab>('products');
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  reloadRef.current = async () => {
    try {
      const fresh = await api.checkouts.get(checkout.id);
      queryClient.setQueryData(commerceKeys.checkout(slug, checkout.id), fresh);
      setName(fresh.name);
      setStatus(fresh.status);
      setRevision(fresh.revision);
      setDefinition(parseDefinition(fresh.definition));
      setDirty(false);
    } catch {
      // next poll or lock change retries
    }
  };

  const edit = (next: CheckoutDefinition) => {
    setDefinition(next);
    setDirty(true);
  };
  const settings = definition.settings;
  const setSettings = (patch: Partial<CheckoutDefinition['settings']>) =>
    edit({ ...definition, settings: { ...settings, ...patch } });
  const style = definition.style;
  const setStyle = (patch: Partial<CheckoutDefinition['style']>) =>
    edit({ ...definition, style: { ...style, ...patch } });
  const contact = definition.contact;
  const setContact = (patch: Partial<CheckoutDefinition['contact']>) =>
    edit({ ...definition, contact: { ...contact, ...patch } });
  const crm = definition.crm;
  const setCrm = (patch: Partial<CheckoutDefinition['crm']>) =>
    edit({ ...definition, crm: { ...crm, ...patch } });

  const validation = useMemo(() => checkoutDefinitionSchema.safeParse(definition), [definition]);
  const firstIssue = validation.success ? null : validation.error.issues[0];
  const save = useCommerceMutation({
    mutationFn: () =>
      api.checkouts.update(checkout.id, { name: name.trim(), status, definition, revision }),
    success: t('checkout.editor.saved'),
    onSuccess: (saved) => {
      setRevision(saved.revision);
      setDirty(false);
    },
  });

  const currency =
    catalog.products.find((p) =>
      definition.items.some(
        (i) => i.ref_id === p.id || p.plans.some((plan) => plan.id === i.ref_id),
      ),
    )?.currency ??
    settingsQuery.data?.default_currency ??
    'EUR';
  const config = useMemo(
    () => previewCheckoutConfig(checkout.id, name, slug, currency, definition, catalog.products),
    [checkout.id, name, slug, currency, definition, catalog.products],
  );
  const availability = useMemo(
    () => previewAvailability(definition, catalog.products),
    [definition, catalog.products],
  );
  const selected = definition.fields.find((f) => f.id === selectedField) ?? null;
  const patchField = (id: string, patch: Partial<CheckoutField>) =>
    edit({
      ...definition,
      fields: definition.fields.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    });
  const sectionProps = {
    definition,
    edit,
    products: catalog.products,
    currency,
    disabled: !writable,
  };

  const modeChoice = (
    key: 'name' | 'phone' | 'company' | 'address' | 'address_line2',
    modes: readonly ContactFieldMode[] = CONTACT_FIELD_MODES,
    disabled = !writable,
  ) => (
    <FormField label={t(`checkout.contact.${key}`)}>
      {(id) => (
        <ChoiceSelect
          id={id}
          value={contact[key]}
          disabled={disabled}
          onChange={(value) =>
            setContact({
              [key]: (modes as readonly string[]).includes(value)
                ? (value as ContactFieldMode)
                : 'optional',
            })
          }
          choices={modes.map((value) => ({
            value,
            label: t(`checkout.contact.mode.${value}`),
          }))}
          className="w-full"
        />
      )}
    </FormField>
  );

  const text = (
    key: 'heading' | 'button_label' | 'success_message' | 'terms_label',
    multiline = false,
  ) => (
    <FormField
      label={t(`checkout.settings.${key}`)}
      hint={t('checkout.settings.defaultHint')}
      className={multiline ? 'sm:col-span-2' : undefined}
    >
      {(id) =>
        multiline ? (
          <Textarea
            id={id}
            rows={2}
            value={settings[key]}
            disabled={!writable}
            onChange={(e) => setSettings({ [key]: e.target.value })}
          />
        ) : (
          <Input
            id={id}
            value={settings[key]}
            disabled={!writable}
            onChange={(e) => setSettings({ [key]: e.target.value })}
          />
        )
      }
    </FormField>
  );

  return (
    <>
      <PageToolbar
        filters={
          <div className="flex flex-wrap items-center gap-3">
            <Input
              aria-label={t('commerce.field.name')}
              value={name}
              disabled={!writable}
              maxLength={200}
              className="h-8 w-64"
              onChange={(e) => {
                setName(e.target.value);
                setDirty(true);
              }}
            />
            <ChoiceSelect
              ariaLabel={t('commerce.field.status')}
              value={status}
              disabled={!writable}
              onChange={(value) => {
                setStatus(
                  (CHECKOUT_STATUSES as readonly string[]).includes(value)
                    ? (value as CheckoutStatus)
                    : 'draft',
                );
                setDirty(true);
              }}
              choices={CHECKOUT_STATUSES.map((value) => ({
                value,
                label: t(`checkout.status.${value}`),
              }))}
            />
          </div>
        }
        actions={
          canWrite ? (
            <DashboardButton
              variant="primary"
              disabled={
                !writable || !dirty || save.isPending || !validation.success || name.trim() === ''
              }
              onClick={() => save.mutate(undefined)}
            >
              <Save aria-hidden /> {dirty ? t('common.save') : t('checkout.editor.saved')}
            </DashboardButton>
          ) : null
        }
      />
      <EditLockBanner lock={lock} canTakeover={canWrite} />
      <PageBody className="grid gap-4 pt-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,520px)]">
        <div className="grid min-w-0 content-start gap-4">
          {firstIssue ? (
            <p
              className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              {firstIssue.path.join('.')}: {firstIssue.message}
            </p>
          ) : null}
          {status === 'active' && definition.items.length === 0 ? (
            <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
              {t('checkout.editor.noItems')}
            </p>
          ) : null}
          <Tabs value={tab} onValueChange={(value) => setTab(value as EditorTab)}>
            <EditorNav tab={tab} onTab={setTab} />
            <TabsContent value="products" className="grid gap-4 pt-3">
              <ItemsSection {...sectionProps} />
              <DiscountsSection {...sectionProps} />
            </TabsContent>
            <TabsContent value="fields" className="grid gap-4 pt-3">
              <SectionCard title={t('checkout.contact.title')}>
                <div className="grid gap-3 sm:grid-cols-4">
                  {modeChoice('name')}
                  {modeChoice('phone')}
                  {modeChoice('company')}
                  {modeChoice('address')}
                  {modeChoice(
                    'address_line2',
                    ADDRESS_LINE2_MODES,
                    // Billing always asks for the address.
                    !writable || (contact.address === 'hidden' && !settings.billing_enabled),
                  )}
                  <FormField label={t('checkout.contact.defaultCountry')}>
                    {(id) => (
                      <Input
                        id={id}
                        value={contact.default_country}
                        maxLength={2}
                        className="font-mono uppercase"
                        disabled={!writable}
                        onChange={(e) =>
                          setContact({
                            default_country: e.target.value
                              .toUpperCase()
                              .replace(/[^A-Z]/g, '')
                              .slice(0, 2),
                          })
                        }
                      />
                    )}
                  </FormField>
                  <label className="flex items-center gap-2 self-end pb-2 text-sm sm:col-span-2">
                    <Switch
                      checked={contact.address_autocomplete}
                      disabled={!writable || contact.address === 'hidden'}
                      onCheckedChange={(address_autocomplete) =>
                        setContact({ address_autocomplete })
                      }
                    />
                    {t('checkout.contact.autocomplete')}
                  </label>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {t('checkout.contact.emailAlways')}
                </p>
              </SectionCard>
              <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
                <SectionCard title={t('checkout.fields.custom')}>
                  <p className="mb-3 text-sm text-muted-foreground">
                    {t('checkout.fields.prefillHint')}
                  </p>
                  <FieldList
                    definition={{ ...FIELD_HOST, fields: definition.fields }}
                    selectedId={selectedField}
                    onSelect={setSelectedField}
                    onChange={(fields) =>
                      edit({
                        ...definition,
                        fields: fields.map((f) => ({ show_for: null, ...f })),
                      })
                    }
                    disabled={!writable}
                    kinds={CHECKOUT_FIELD_KINDS}
                  />
                </SectionCard>
                <SectionCard
                  title={
                    selected ? t(`forms.kind.${selected.kind}`) : t('forms.builder.properties')
                  }
                >
                  {selected ? (
                    <>
                      <FieldProperties
                        field={selected}
                        fields={definition.fields}
                        customFields={refs.customFields}
                        onPatch={(patch) => patchField(selected.id, patch)}
                        disabled={!writable}
                      />
                      {selected.kind === 'page_break' ? null : (
                        <ShowForFields
                          field={selected}
                          definition={definition}
                          products={catalog.products}
                          disabled={!writable}
                          onChange={(show_for) => patchField(selected.id, { show_for })}
                        />
                      )}
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {t('forms.builder.selectField')}
                    </p>
                  )}
                </SectionCard>
              </div>
              <ParticipantsSection {...sectionProps} checkoutId={checkout.id} host={FIELD_HOST} />
            </TabsContent>
            <TabsContent value="bumps" className="pt-3">
              <BumpsSection {...sectionProps} />
            </TabsContent>
            <TabsContent value="offers" className="pt-3">
              <OffersSection {...sectionProps} />
            </TabsContent>
            <TabsContent value="integrations" className="pt-3">
              <CheckoutIntegrations checkoutId={checkout.id} writable={writable} />
            </TabsContent>
            <TabsContent value="design" className="pt-3">
              <SectionCard title={t('checkout.tab.design')}>
                <div className="grid gap-3 sm:grid-cols-3">
                  <FormField label={t('checkout.design.layout')}>
                    {(id) => (
                      <ChoiceSelect
                        id={id}
                        value={style.layout}
                        disabled={!writable}
                        onChange={(value) =>
                          setStyle({
                            layout: value === 'one_column' ? 'one_column' : 'two_columns',
                          })
                        }
                        choices={(['two_columns', 'one_column'] as const).map((value) => ({
                          value,
                          label: t(`checkout.design.layout.${value}`),
                        }))}
                        className="w-full"
                      />
                    )}
                  </FormField>
                  {text('heading')}
                  {text('button_label')}
                  {(
                    [
                      'primary_color',
                      'text_color',
                      'background_color',
                      'input_background',
                      'border_color',
                      'button_text_color',
                      'summary_background',
                    ] as const
                  ).map((key) => (
                    <FormField
                      key={key}
                      label={
                        key === 'summary_background'
                          ? t('checkout.design.summaryBackground')
                          : t(`forms.style.${key}`)
                      }
                    >
                      {(id) => (
                        <div className="flex gap-2">
                          <input
                            type="color"
                            aria-label={key}
                            className="h-9 w-10 cursor-pointer rounded border bg-transparent"
                            disabled={!writable}
                            value={/^#[0-9a-f]{6}$/i.test(style[key]) ? style[key] : '#ffffff'}
                            onChange={(e) => setStyle({ [key]: e.target.value })}
                          />
                          <Input
                            id={id}
                            value={style[key]}
                            disabled={!writable}
                            onChange={(e) => setStyle({ [key]: e.target.value })}
                          />
                        </div>
                      )}
                    </FormField>
                  ))}
                  {(['radius', 'font_size', 'gap', 'max_width'] as const).map((key) => (
                    <FormField key={key} label={t(`forms.style.${key}`)}>
                      {(id) => (
                        <Input
                          id={id}
                          value={style[key]}
                          disabled={!writable}
                          onChange={(e) => setStyle({ [key]: e.target.value })}
                        />
                      )}
                    </FormField>
                  ))}
                  <FormField label={t('forms.style.font_family')} className="sm:col-span-2">
                    {(id) => (
                      <Input
                        id={id}
                        value={style.font_family}
                        disabled={!writable}
                        onChange={(e) => setStyle({ font_family: e.target.value })}
                      />
                    )}
                  </FormField>
                  <FormField
                    label={t('forms.style.custom_css')}
                    hint={t('forms.style.customCssHint')}
                    className="sm:col-span-3"
                  >
                    {(id) => (
                      <Textarea
                        id={id}
                        rows={6}
                        className="font-mono text-xs"
                        value={style.custom_css}
                        disabled={!writable}
                        onChange={(e) => setStyle({ custom_css: e.target.value })}
                      />
                    )}
                  </FormField>
                </div>
              </SectionCard>
            </TabsContent>
            <TabsContent value="settings" className="grid gap-4 pt-3">
              <PaymentsSection definition={definition} edit={edit} disabled={!writable} />
              <SalesSection {...sectionProps} />
              <SeatsSection {...sectionProps} />
              <SectionCard title={t('checkout.settings.purchase')}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="flex items-center gap-2 text-sm sm:col-span-2">
                    <Switch
                      checked={settings.promo_codes}
                      disabled={!writable}
                      onCheckedChange={(promo_codes) => setSettings({ promo_codes })}
                    />
                    {t('checkout.settings.promoCodes')}
                  </label>
                  {settings.promo_codes ? (
                    <FormField
                      label={t('checkout.settings.promoParam')}
                      hint={t('checkout.settings.promoParamHint', {
                        param: settings.promo_param || 'promo',
                      })}
                    >
                      {(id) => (
                        <Input
                          id={id}
                          className="font-mono"
                          value={settings.promo_param}
                          disabled={!writable}
                          onChange={(e) =>
                            setSettings({
                              promo_param: e.target.value
                                .replace(/[^A-Za-z0-9_.-]/g, '')
                                .slice(0, 64),
                            })
                          }
                        />
                      )}
                    </FormField>
                  ) : null}
                  <label className="flex items-center gap-2 text-sm sm:col-span-2">
                    <Switch
                      checked={settings.two_step}
                      disabled={!writable}
                      onCheckedChange={(two_step) => setSettings({ two_step })}
                    />
                    {t('checkout.twoStep.label')}
                  </label>
                  {settings.two_step ? (
                    <FormField
                      label={t('checkout.twoStep.continueLabel')}
                      hint={`${t('checkout.settings.defaultHint')} ${t('checkout.twoStep.hint')}`}
                      className="sm:col-span-2"
                    >
                      {(id) => (
                        <Input
                          id={id}
                          value={settings.continue_label}
                          disabled={!writable}
                          onChange={(e) => setSettings({ continue_label: e.target.value })}
                        />
                      )}
                    </FormField>
                  ) : null}
                  <FormField
                    label={t('checkout.settings.thankYouUrl')}
                    hint={t('checkout.settings.thankYouHint')}
                    className="sm:col-span-2"
                  >
                    {(id) => (
                      <Input
                        id={id}
                        type="url"
                        value={settings.thank_you_url}
                        disabled={!writable}
                        onChange={(e) => setSettings({ thank_you_url: e.target.value.trim() })}
                      />
                    )}
                  </FormField>
                  {text('success_message', true)}
                  <FormField
                    label={t('checkout.settings.termsUrl')}
                    hint={t('checkout.settings.termsHint')}
                  >
                    {(id) => (
                      <Input
                        id={id}
                        type="url"
                        value={settings.terms_url}
                        disabled={!writable}
                        onChange={(e) => setSettings({ terms_url: e.target.value.trim() })}
                      />
                    )}
                  </FormField>
                  {text('terms_label')}
                  <FormField label={t('forms.settings.locale')}>
                    {(id) => (
                      <ChoiceSelect
                        id={id}
                        value={settings.locale}
                        disabled={!writable}
                        onChange={(value) =>
                          setSettings({ locale: FORM_LOCALES.find((l) => l === value) ?? 'auto' })
                        }
                        choices={FORM_LOCALES.map((value) => ({
                          value,
                          label: t(`forms.settings.locale.${value}`),
                        }))}
                        className="w-full"
                      />
                    )}
                  </FormField>
                  <FormField
                    label={t('forms.settings.allowedDomains')}
                    hint={t('forms.settings.allowedDomainsHint')}
                  >
                    {(id) => (
                      <Input
                        id={id}
                        value={settings.allowed_domains.join(', ')}
                        disabled={!writable}
                        onChange={(e) =>
                          setSettings({
                            allowed_domains: e.target.value
                              .split(/[\s,]+/)
                              .map((d) => d.trim().toLowerCase())
                              .filter((d) => d !== ''),
                          })
                        }
                      />
                    )}
                  </FormField>
                  <label className="flex items-center gap-2 text-sm sm:col-span-2">
                    <Switch
                      checked={settings.hosted_enabled}
                      disabled={!writable}
                      onCheckedChange={(hosted_enabled) => setSettings({ hosted_enabled })}
                    />
                    {t('checkout.settings.hosted')}
                  </label>
                </div>
              </SectionCard>
              <AfterPurchaseSection {...sectionProps} />
              <SectionCard title={t('forms.builder.tab.crm')}>
                <div className="grid gap-3 sm:grid-cols-3">
                  <FormField
                    label={t('forms.crm.updatePolicy')}
                    hint={t(`forms.crm.policy.${crm.update_policy}.hint`)}
                  >
                    {(id) => (
                      <ChoiceSelect
                        id={id}
                        value={crm.update_policy}
                        disabled={!writable}
                        onChange={(value) =>
                          setCrm({
                            update_policy: value === 'overwrite' ? 'overwrite' : 'fill_empty',
                          })
                        }
                        choices={(['fill_empty', 'overwrite'] as const).map((value) => ({
                          value,
                          label: t(`forms.crm.policy.${value}`),
                        }))}
                        className="w-full"
                      />
                    )}
                  </FormField>
                  <FormField label={t('forms.crm.leadSource')}>
                    {(id) => (
                      <ChoiceSelect
                        id={id}
                        value={crm.lead_source_id ?? ''}
                        disabled={!writable}
                        emptyLabel={t('forms.crm.none')}
                        onChange={(value) =>
                          setCrm({ lead_source_id: value === '' ? null : value })
                        }
                        choices={refs.leadSources.map((s) => ({ value: s.id, label: s.name }))}
                        className="w-full"
                      />
                    )}
                  </FormField>
                  <FormField label={t('forms.crm.owner')}>
                    {(id) => (
                      <ChoiceSelect
                        id={id}
                        value={crm.owner_id ?? ''}
                        disabled={!writable}
                        emptyLabel={t('forms.crm.none')}
                        onChange={(value) => setCrm({ owner_id: value === '' ? null : value })}
                        choices={refs.members.map((m) => ({ value: m.id, label: m.name }))}
                        className="w-full"
                      />
                    )}
                  </FormField>
                  <FormField
                    label={t('forms.crm.tags')}
                    hint={t('checkout.settings.tagsHint')}
                    className="sm:col-span-3"
                  >
                    {(id) => (
                      <TagPicker
                        id={id}
                        value={crm.tag_ids}
                        onChange={(tag_ids) => setCrm({ tag_ids })}
                        disabled={!writable}
                        className="w-full"
                      />
                    )}
                  </FormField>
                  <p className="text-xs text-muted-foreground sm:col-span-3">
                    {t('checkout.settings.attribution')}
                  </p>
                </div>
              </SectionCard>
              <SectionCard title={t('checkout.abandoned.title')}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="flex items-center gap-2 text-sm sm:col-span-2">
                    <Switch
                      checked={settings.abandoned_cart.enabled}
                      disabled={!writable}
                      onCheckedChange={(enabled) =>
                        setSettings({ abandoned_cart: { ...settings.abandoned_cart, enabled } })
                      }
                    />
                    {t('checkout.abandoned.enabled')}
                  </label>
                  {settings.abandoned_cart.enabled && (
                    <FormField
                      label={t('checkout.abandoned.delay')}
                      hint={t('checkout.abandoned.delayHint')}
                    >
                      {(id) => (
                        <ChoiceSelect
                          id={id}
                          value={String(settings.abandoned_cart.delay_minutes)}
                          disabled={!writable}
                          onChange={(value) =>
                            setSettings({
                              abandoned_cart: {
                                ...settings.abandoned_cart,
                                delay_minutes: Number(value),
                              },
                            })
                          }
                          choices={delayChoices(settings.abandoned_cart.delay_minutes).map(
                            (minutes) => ({
                              value: String(minutes),
                              label:
                                minutes % 1440 === 0
                                  ? t('checkout.abandoned.days', { n: minutes / 1440 })
                                  : minutes % 60 === 0
                                    ? t('checkout.abandoned.hours', { n: minutes / 60 })
                                    : t('checkout.abandoned.minutes', { n: minutes }),
                            }),
                          )}
                          className="w-full"
                        />
                      )}
                    </FormField>
                  )}
                  <p className="text-xs text-muted-foreground sm:col-span-2">
                    {t('checkout.abandoned.hint')}
                  </p>
                  {settings.abandoned_cart.enabled && (
                    <p className="text-xs text-muted-foreground sm:col-span-2">
                      {t('checkout.abandoned.privacy')}
                    </p>
                  )}
                </div>
              </SectionCard>
              <TestLinkSection
                checkoutId={checkout.id}
                active={checkout.test_link}
                dirty={dirty}
                disabled={!canWrite}
              />
              <EmbedPanel checkoutId={checkout.id} dirty={dirty} />
            </TabsContent>
          </Tabs>
        </div>
        <aside className="min-w-0 xl:sticky xl:top-4 xl:self-start">
          <SectionCard title={t('checkout.preview.title')}>
            <div className="rounded-lg border bg-white p-4 text-black">
              <CheckoutPreview config={config} availability={availability} />
            </div>
          </SectionCard>
        </aside>
      </PageBody>
    </>
  );
}

function EmbedPanel({ checkoutId, dirty }: { checkoutId: string; dirty: boolean }) {
  const { t } = useI18n();
  const { slug, api } = useCommerce();
  const embed = useQuery({
    queryKey: commerceKeys.checkoutEmbed(slug, checkoutId),
    queryFn: () => api.checkouts.embed(checkoutId),
  });
  if (embed.error) return <ErrorNotice error={embed.error} />;
  const data = embed.data;
  return (
    <SectionCard title={t('checkout.embed.title')}>
      <div className="grid gap-4">
        {dirty ? (
          <p className="text-sm text-amber-700 dark:text-amber-300">
            {t('checkout.embed.unsaved')}
          </p>
        ) : null}
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">{t('checkout.embed.snippet')}</span>
            {data ? <CopyButton text={data.snippet} /> : null}
          </div>
          <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs">
            <code>{data?.snippet ?? '…'}</code>
          </pre>
        </div>
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">{t('checkout.embed.offerSnippet')}</span>
            {data ? <CopyButton text={data.offer_snippet} /> : null}
          </div>
          <p className="text-xs text-muted-foreground">{t('checkout.embed.offerHint')}</p>
          <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs">
            <code>{data?.offer_snippet ?? '…'}</code>
          </pre>
        </div>
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">{t('checkout.embed.hosted')}</span>
            {data ? (
              <span className="flex gap-2">
                <CopyButton text={data.hosted_url} />
                <Button asChild variant="outline" size="sm">
                  <a href={data.hosted_url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink aria-hidden /> {t('checkout.embed.open')}
                  </a>
                </Button>
              </span>
            ) : null}
          </div>
          <code className="block overflow-x-auto rounded-lg bg-muted p-3 text-xs">
            {data?.hosted_url ?? '…'}
          </code>
        </div>
        <p className="text-xs text-muted-foreground">{t('checkout.embed.landingHint')}</p>
      </div>
    </SectionCard>
  );
}

const ABANDON_DELAYS = [15, 30, 60, 120, 360, 720, 1440, 2880, 4320, 10080];

/** Preset delays, plus the saved one when set through the API to another value. */
function delayChoices(current: number): number[] {
  return ABANDON_DELAYS.includes(current)
    ? ABANDON_DELAYS
    : [...ABANDON_DELAYS, current].sort((a, b) => a - b);
}

function PaymentsSection({
  definition,
  edit,
  disabled,
}: {
  definition: CheckoutDefinition;
  edit: (next: CheckoutDefinition) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const { slug, api } = useCommerce();
  const installedApps = useInstalledExtensions();
  const accounts = useQuery({
    queryKey: commerceKeys.bankAccounts(slug),
    queryFn: () => api.bankAccounts.list(),
  });
  const stripe = useQuery({
    queryKey: commerceKeys.stripe(slug),
    queryFn: () => api.stripe.get(),
    retry: false,
  });
  const payments = definition.payments;
  const settings = definition.settings;
  const bank = payments.bank_transfer;
  const methods = payments.stripe_methods;
  const billingEnabled = settings.billing_enabled;
  const billingAppActive = (installedApps.data?.data ?? []).some(
    (app) => app.app_id === 'fattureincloud' && app.status === 'active',
  );
  const setPayments = (patch: Partial<CheckoutDefinition['payments']>) =>
    edit({ ...definition, payments: { ...payments, ...patch } });
  const setBank = (patch: Partial<CheckoutDefinition['payments']['bank_transfer']>) =>
    setPayments({ bank_transfer: { ...bank, ...patch } });
  const setMethods = (patch: Partial<CheckoutDefinition['payments']['stripe_methods']>) =>
    setPayments({ stripe_methods: { ...methods, ...patch } });
  const list = accounts.data?.data ?? [];
  const hasPlan = definition.items.some((i) => i.kind === 'plan');
  const saves = hasPlan || definition.settings.first_offer !== '';
  const managed = stripe.data?.managed_payments === true;
  const managedBillingBlocked = managed && (!bank.enabled || !list.some((a) => a.id === bank.account_id) || hasPlan || saves);
  const setBilling = (enabled: boolean) =>
    edit({
      ...definition,
      settings: { ...settings, billing_enabled: enabled },
      payments:
        enabled && managed
          ? { ...payments, card: false }
          : payments,
    });
  const dropped =
    saves && methods.mode === 'custom'
      ? methods.types.filter((m) => !REUSABLE_PAYMENT_METHOD_TYPES.includes(m))
      : [];
  return (
    <SectionCard title={t('checkout.payments.title')}>
      <div className="grid gap-3">
        {billingAppActive || billingEnabled ? (
          <div className="grid gap-2 rounded-md border p-3">
            <label className="flex items-center gap-2 text-sm">
              <Switch
                checked={billingEnabled}
                disabled={
                  disabled ||
                  (!billingAppActive && !billingEnabled) ||
                  (managed && managedBillingBlocked && !billingEnabled)
                }
                onCheckedChange={setBilling}
              />
              {t('checkout.payments.fattureincloud')}
            </label>
            <p className="text-xs text-muted-foreground">
              {!billingAppActive
                ? t('checkout.payments.fattureincloudAppRequired')
                : managed && managedBillingBlocked
                  ? t('checkout.payments.fattureincloudManagedUnavailable')
                  : managed
                    ? t('checkout.payments.fattureincloudManaged')
                    : t('checkout.payments.fattureincloudHint')}
            </p>
          </div>
        ) : null}
        <label className="flex items-center gap-2 text-sm">
          <Switch
            checked={payments.card}
            disabled={disabled || (billingEnabled && managed)}
            onCheckedChange={(card) => setPayments({ card })}
          />
          {t('checkout.payments.card')}
        </label>
        {payments.card ? (
          <div className="grid gap-3 border-l-2 pl-4">
            {stripe.data?.managed_payments === true ? (
              <p className="text-xs text-muted-foreground">
                {t('checkout.payments.managedMethods')}
              </p>
            ) : null}
            <FormField label={t('checkout.payments.methods')}>
              {(id) => (
                <ChoiceSelect
                  id={id}
                  value={methods.mode}
                  disabled={disabled}
                  onChange={(value) =>
                    setMethods({ mode: value === 'custom' ? 'custom' : 'automatic' })
                  }
                  choices={(['automatic', 'custom'] as const).map((value) => ({
                    value,
                    label: t(`checkout.payments.methods.${value}`),
                  }))}
                  className="w-full"
                />
              )}
            </FormField>
            <p className="text-xs text-muted-foreground">
              {t(`checkout.payments.methods.${methods.mode}Hint`)}
            </p>
            {methods.mode === 'custom' ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {STRIPE_PAYMENT_METHOD_TYPES.map((type) => (
                  <label key={type} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={type === 'card' || methods.types.includes(type)}
                      disabled={disabled || type === 'card'}
                      onCheckedChange={(on) =>
                        setMethods({
                          types:
                            on === true
                              ? [...methods.types.filter((m) => m !== type), type]
                              : methods.types.filter((m) => m !== type),
                        })
                      }
                    />
                    {t(`checkout.payments.method.${type}`)}
                  </label>
                ))}
              </div>
            ) : null}
            {dropped.length > 0 ? (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                {t('checkout.payments.methodsDropped', {
                  methods: dropped.map((m) => t(`checkout.payments.method.${m}`)).join(', '),
                })}
              </p>
            ) : null}
            <label className="flex items-center gap-2 text-sm">
              <Switch
                checked={methods.wallets}
                disabled={disabled}
                onCheckedChange={(wallets) => setMethods({ wallets })}
              />
              {t('checkout.payments.wallets')}
            </label>
            <p className="text-xs text-muted-foreground">{t('checkout.payments.walletsHint')}</p>
          </div>
        ) : null}
        <label className="flex items-center gap-2 text-sm">
          <Switch
            checked={bank.enabled}
            disabled={disabled || (billingEnabled && managed)}
            onCheckedChange={(enabled) =>
              setBank({ enabled, account_id: bank.account_id || (list[0]?.id ?? '') })
            }
          />
          {t('checkout.payments.bankTransfer')}
        </label>
        {bank.enabled ? (
          <>
            {accounts.error ? <ErrorNotice error={accounts.error} /> : null}
            {accounts.data && list.length === 0 ? (
              <p className="text-sm text-amber-700 dark:text-amber-300">
                {t('checkout.payments.noAccounts')}
              </p>
            ) : (
              <FormField
                label={t('checkout.payments.account')}
                hint={t('checkout.payments.bankHint')}
              >
                {(id) => (
                  <ChoiceSelect
                    id={id}
                    value={bank.account_id}
                    disabled={disabled}
                    onChange={(account_id) => setBank({ account_id })}
                    choices={list.map((a) => ({
                      value: a.id,
                      label: `${a.label} · ${a.iban.slice(-4)}`,
                    }))}
                    placeholder={t('checkout.payments.pickAccount')}
                    className="w-full"
                  />
                )}
              </FormField>
            )}
            {hasPlan ? (
              <p className="text-xs text-muted-foreground">
                {t('checkout.payments.plansCardOnly')}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </SectionCard>
  );
}
