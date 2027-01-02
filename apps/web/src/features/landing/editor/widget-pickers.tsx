import { Input } from '@amable/ui/ui/input';
import { Spinner } from '@amable/ui/ui/spinner';
import { useI18n } from '../../../i18n';
import { useCheckoutItemOptions, useCheckoutOptions, useEventTypeOptions, useFormOptions, useVideoOptions } from '../api/hooks';
import { Choice } from '../components/common';

/** `form` widget: pick one of the tenant's forms (GET /forms). */
export function FormPicker({ value, onChange, disabled }: { value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const { t } = useI18n();
  const forms = useFormOptions();
  if (forms.isPending) return <Spinner />;
  if (forms.isError) {
    return (
      <div className="grid gap-1">
        <Input className="h-8 text-xs" value={value} disabled={disabled} placeholder={t('landing.editor.formIdPlaceholder')} onChange={(e) => onChange(e.target.value.trim())} />
        <p className="text-[11px] text-muted-foreground">{t('landing.editor.formsUnavailable')}</p>
      </div>
    );
  }
  const options = forms.data.map((f) => ({ value: f.id, label: f.name }));
  if (value && !options.some((o) => o.value === value)) options.unshift({ value, label: t('landing.editor.missingForm', { id: value }) });
  if (options.length === 0) return <p className="text-xs text-muted-foreground">{t('landing.editor.noForms')}</p>;
  return (
    <Choice
      className="h-8 text-xs"
      value={value || null}
      noneLabel={t('landing.editor.chooseForm')}
      options={options}
      disabled={disabled}
      onChange={(next) => onChange(next ?? '')}
    />
  );
}

/** `checkout` widget: pick one of the tenant's checkouts (GET /checkouts, archived ones hidden). */
export function CheckoutPicker({ value, onChange, disabled }: { value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const { t } = useI18n();
  const checkouts = useCheckoutOptions();
  if (checkouts.isPending) return <Spinner />;
  if (checkouts.isError) {
    return (
      <div className="grid gap-1">
        <Input className="h-8 text-xs" value={value} disabled={disabled} placeholder={t('landing.editor.checkoutIdPlaceholder')} onChange={(e) => onChange(e.target.value.trim())} />
        <p className="text-[11px] text-muted-foreground">{t('landing.editor.checkoutsUnavailable')}</p>
      </div>
    );
  }
  const options = checkouts.data.map((c) => ({ value: c.id, label: c.name }));
  if (value && !options.some((o) => o.value === value)) options.unshift({ value, label: t('landing.editor.missingCheckout', { id: value }) });
  if (options.length === 0) return <p className="text-xs text-muted-foreground">{t('landing.editor.noCheckouts')}</p>;
  return (
    <Choice
      className="h-8 text-xs"
      value={value || null}
      noneLabel={t('landing.editor.chooseCheckout')}
      options={options}
      disabled={disabled}
      onChange={(next) => onChange(next ?? '')}
    />
  );
}

/** `checkout-seats` widget: pick an option of the chosen checkout (none: its first one). */
export function CheckoutItemPicker({ checkoutId, value, onChange, disabled }: { checkoutId: string; value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const { t } = useI18n();
  const items = useCheckoutItemOptions(checkoutId);
  if (items.isPending) return <Spinner />;
  const options = (items.data ?? []).map((item) => ({ value: item.id, label: item.name }));
  if (value && !options.some((o) => o.value === value)) options.unshift({ value, label: t('landing.editor.missingOption', { id: value }) });
  return (
    <Choice
      className="h-8 text-xs"
      value={value || null}
      noneLabel={t('landing.editor.firstOption')}
      options={options}
      disabled={disabled}
      onChange={(next) => onChange(next ?? '')}
    />
  );
}

/** `video-embed` and `video-gallery` widgets: pick by name, the embed id is stored. */
export function VideoPicker({ gallery = false, value, onChange, disabled }: { gallery?: boolean; value: string; onChange: (embedId: string) => void; disabled?: boolean }) {
  const { t } = useI18n();
  const videos = useVideoOptions(gallery ? '/videoGalleries' : '/videos');
  if (videos.isPending) return <Spinner />;
  if (videos.isError) {
    return (
      <div className="grid gap-1">
        <Input className="h-8 text-xs" value={value} disabled={disabled} placeholder={t('landing.editor.embedIdPlaceholder')} onChange={(e) => onChange(e.target.value.trim())} />
        <p className="text-[11px] text-muted-foreground">{t('landing.editor.videosUnavailable')}</p>
      </div>
    );
  }
  const options = videos.data.map((v) => ({ value: v.id, label: v.name }));
  if (value && !options.some((o) => o.value === value)) options.unshift({ value, label: t(gallery ? 'landing.editor.missingVideoGallery' : 'landing.editor.missingVideo', { id: value }) });
  if (options.length === 0) return <p className="text-xs text-muted-foreground">{t(gallery ? 'landing.editor.noVideoGalleries' : 'landing.editor.noVideos')}</p>;
  return (
    <Choice
      className="h-8 text-xs"
      value={value || null}
      noneLabel={t(gallery ? 'landing.editor.chooseVideoGallery' : 'landing.editor.chooseVideo')}
      options={options}
      disabled={disabled}
      onChange={(next) => onChange(next ?? '')}
    />
  );
}

/** Container shown during a video: pick one of the videos of the page (none: the first one). */
export function PageVideoPicker({ pageVideos, value, onChange, disabled }: { pageVideos: readonly string[]; value: string; onChange: (embedId: string) => void; disabled?: boolean }) {
  const { t } = useI18n();
  const videos = useVideoOptions('/videos');
  if (pageVideos.length === 0 && !value) return <p className="text-xs text-muted-foreground">{t('landing.editor.noPageVideos')}</p>;
  const options = pageVideos.map((id) => ({ value: id, label: videos.data?.find((v) => v.id === id)?.name ?? id }));
  if (value && !pageVideos.includes(value)) options.unshift({ value, label: t('landing.editor.videoNotOnPage', { id: value }) });
  return (
    <Choice
      className="h-8 text-xs"
      value={value || null}
      noneLabel={t('landing.editor.firstPageVideo')}
      options={options}
      disabled={disabled}
      onChange={(next) => onChange(next ?? '')}
    />
  );
}

/** `booking` widget: pick an event type; a manual slug input when the booking API is not available. */
export function EventTypePicker({ value, onChange, disabled }: { value: string; onChange: (slug: string) => void; disabled?: boolean }) {
  const { t } = useI18n();
  const eventTypes = useEventTypeOptions();
  if (eventTypes.isPending) return <Spinner />;
  if (eventTypes.isError || eventTypes.data === null) {
    return (
      <div className="grid gap-1">
        <Input
          className="h-8 font-mono text-xs"
          value={value}
          disabled={disabled}
          placeholder={t('landing.editor.eventSlugPlaceholder')}
          onChange={(e) => onChange(e.target.value.trim())}
        />
        <p className="text-[11px] text-muted-foreground">{t('landing.editor.bookingUnavailable')}</p>
      </div>
    );
  }
  const options = eventTypes.data.map((e) => ({ value: e.slug, label: e.name }));
  if (value && !options.some((o) => o.value === value)) options.unshift({ value, label: value });
  if (options.length === 0) return <p className="text-xs text-muted-foreground">{t('landing.editor.noEventTypes')}</p>;
  return (
    <Choice
      className="h-8 text-xs"
      value={value || null}
      noneLabel={t('landing.editor.chooseEventType')}
      options={options}
      disabled={disabled}
      onChange={(next) => onChange(next ?? '')}
    />
  );
}
