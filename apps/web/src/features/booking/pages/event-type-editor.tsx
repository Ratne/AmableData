import { BOOKING_LOCALES, type BookingEventType, type UpdateBookingEventTypeInput } from '@amable/api-types';
import { PageBody, PageToolbar, DashboardButton } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Checkbox } from '@amable/ui/ui/checkbox';
import { Input } from '@amable/ui/ui/input';
import { Switch } from '@amable/ui/ui/switch';
import { Textarea } from '@amable/ui/ui/textarea';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { Copy, ExternalLink, Plus, Save, Trash2 } from 'lucide-react';
import { toast } from '@amable/ui';
import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../../i18n';
import { bookingKeys, useBooking, useBookingMutation, useCalendars, usePermissions, useReferences } from '../api/hooks';
import { Choice, Field, PageState, SectionCard, useBookingChrome } from '../components/common';
import { QuestionsEditor } from '../components/questions';
import { TagPicker } from '../../crm/components/tag-picker';

const num = (value: string, fallback: number): number => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : fallback;
};

const weightTotal = (weights: Record<string, number>): number => Object.values(weights).reduce((sum, w) => sum + w, 0);

/** Integer percentages as even as possible (the first hosts take the remainder). */
function evenWeights(hostIds: readonly string[]): Record<string, number> {
  const base = Math.floor(100 / hostIds.length);
  const rest = 100 - base * hostIds.length;
  return Object.fromEntries(hostIds.map((id, index) => [id, base + (index < rest ? 1 : 0)]));
}

function HostWeights({
  hostIds,
  names,
  weights,
  onChange,
}: {
  hostIds: readonly string[];
  names: ReadonlyMap<string, string>;
  weights: Record<string, number>;
  onChange: (weights: Record<string, number>) => void;
}) {
  const { t } = useI18n();
  const custom = Object.keys(weights).length > 0;
  const total = weightTotal(weights);
  return (
    <div className="grid gap-2 rounded-md border p-3">
      <label className="flex items-center gap-2 text-sm font-medium">
        <Switch checked={custom} onCheckedChange={(on) => onChange(on ? evenWeights(hostIds) : {})} />
        {t('booking.weights.custom')}
      </label>
      <p className="text-xs text-muted-foreground">{t(custom ? 'booking.weights.customHint' : 'booking.weights.evenHint')}</p>
      {custom ? (
        <>
          {hostIds.map((id) => (
            <label key={id} className="flex items-center justify-between gap-3 text-sm">
              <span className="truncate">{names.get(id) ?? id}</span>
              <span className="flex items-center gap-1">
                <Input
                  type="number"
                  min={0}
                  max={100}
                  className="h-8 w-20 text-right"
                  aria-label={t('booking.weights.share', { name: names.get(id) ?? id })}
                  value={weights[id] ?? 0}
                  onChange={(e) => onChange({ ...weights, [id]: Math.min(100, Math.max(0, num(e.target.value, 0))) })}
                />
                %
              </span>
            </label>
          ))}
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className={total === 100 ? 'text-muted-foreground' : 'font-medium text-destructive'} role="status">
              {t(total === 100 ? 'booking.weights.total' : 'booking.weights.totalInvalid', { total })}
            </span>
            <Button type="button" variant="outline" size="sm" onClick={() => onChange(evenWeights(hostIds))}>
              {t('booking.weights.even')}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

type Notification = BookingEventType['notifications'][number];
type Unit = 'minutes' | 'hours' | 'days';
const UNIT_MINUTES: Record<Unit, number> = { minutes: 1, hours: 60, days: 1440 };
const MIN_OFFSET = 5;
const MAX_OFFSET = 20_160;

const unitOf = (minutes: number): Unit => (minutes % 1440 === 0 ? 'days' : minutes % 60 === 0 ? 'hours' : 'minutes');
const offsetValid = (minutes: number): boolean => Number.isInteger(minutes) && minutes >= MIN_OFFSET && minutes <= MAX_OFFSET;

/** Offsets in range and no two emails at the same time on the same side. */
function notificationsValid(list: readonly Notification[]): boolean {
  const keys = list.map((n) => `${n.when}:${String(n.offset_minutes)}`);
  return list.every((n) => offsetValid(n.offset_minutes)) && new Set(keys).size === keys.length;
}

function NotificationRow({
  value,
  duplicate,
  onChange,
  onRemove,
}: {
  value: Notification;
  duplicate: boolean;
  onChange: (value: Notification) => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const [unit, setUnit] = useState<Unit>(() => unitOf(value.offset_minutes));
  const amount = value.offset_minutes / UNIT_MINUTES[unit];
  const invalid = !offsetValid(value.offset_minutes) || duplicate;
  return (
    <div className="grid gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Input
          type="number"
          min={1}
          className="h-8 w-20"
          aria-label={t('booking.notify.amount')}
          aria-invalid={invalid}
          value={Number.isInteger(amount) ? amount : Math.round(amount * 100) / 100}
          onChange={(e) => onChange({ ...value, offset_minutes: Math.max(0, num(e.target.value, 0)) * UNIT_MINUTES[unit] })}
        />
        <select
          className="h-8 rounded-md border bg-background px-2 text-sm"
          aria-label={t('booking.notify.unit')}
          value={unit}
          onChange={(e) => {
            const next = e.target.value as Unit;
            setUnit(next);
            onChange({ ...value, offset_minutes: Math.max(1, Math.round(amount)) * UNIT_MINUTES[next] });
          }}
        >
          {(['minutes', 'hours', 'days'] as const).map((u) => (
            <option key={u} value={u}>
              {t(`booking.notify.unit.${u}`)}
            </option>
          ))}
        </select>
        <span className="text-muted-foreground">{t(value.when === 'before' ? 'booking.notify.beforeSuffix' : 'booking.notify.afterSuffix')}</span>
        <Button type="button" variant="ghost" size="sm" className="ml-auto" aria-label={t('booking.notify.remove')} onClick={onRemove}>
          <Trash2 aria-hidden />
        </Button>
      </div>
      {invalid ? (
        <p className="text-xs text-destructive" role="alert">
          {t(duplicate ? 'booking.notify.duplicate' : 'booking.notify.range')}
        </p>
      ) : null}
      <Field label={t('booking.notify.subject')}>
        {(id) => <Input id={id} value={value.subject} maxLength={300} placeholder={t('booking.editor.defaultText')} onChange={(e) => onChange({ ...value, subject: e.target.value })} />}
      </Field>
      <Field label={t('booking.notify.body')}>
        {(id) => <Textarea id={id} rows={4} value={value.body} placeholder={t('booking.editor.defaultText')} onChange={(e) => onChange({ ...value, body: e.target.value })} />}
      </Field>
    </div>
  );
}

/** Up to `MAX_PER_SIDE` emails before the start and after the end. */
function NotificationsEditor({ value, onChange }: { value: readonly Notification[]; onChange: (value: Notification[]) => void }) {
  const { t } = useI18n();
  const MAX_PER_SIDE = 3;
  return (
    <>
      {(['before', 'after'] as const).map((when) => {
        const rows = value.map((n, index) => ({ n, index })).filter((r) => r.n.when === when);
        const add = () => {
          const used = new Set(rows.map((r) => r.n.offset_minutes));
          const offset = (when === 'before' ? [1440, 60, 15, 2880] : [60, 1440, 4320]).find((m) => !used.has(m)) ?? 30;
          onChange([...value, { when, offset_minutes: offset, subject: '', body: '' }]);
        };
        return (
          <div key={when} className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">{t(when === 'before' ? 'booking.notify.before' : 'booking.notify.after')}</span>
              <Button type="button" variant="outline" size="sm" disabled={rows.length >= MAX_PER_SIDE} onClick={add}>
                <Plus aria-hidden /> {t('booking.notify.add')}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t(when === 'before' ? 'booking.notify.beforeHint' : 'booking.notify.afterHint')}</p>
            {rows.map(({ n, index }, position) => (
              <NotificationRow
                key={`${when}:${String(position)}:${String(rows.length)}`}
                value={n}
                duplicate={rows.some((r) => r.index !== index && r.n.offset_minutes === n.offset_minutes)}
                onChange={(next) => onChange(value.map((item, i) => (i === index ? next : item)))}
                onRemove={() => onChange(value.filter((_, i) => i !== index))}
              />
            ))}
          </div>
        );
      })}
    </>
  );
}

export function EventTypeEditorPage() {
  const { eventTypeId } = useParams({ strict: false }) as { eventTypeId: string };
  const { slug, api } = useBooking();
  const { t } = useI18n();
  const query = useQuery({ queryKey: bookingKeys.eventType(slug, eventTypeId), queryFn: () => api.eventTypes.get(eventTypeId) });
  useBookingChrome('eventTypes', query.data?.title ?? t('booking.tab.eventTypes'));
  return (
    <PageState isPending={query.isPending} error={query.error}>
      {() => (query.data === undefined ? null : <Editor key={query.data.updated_at} initial={query.data} />)}
    </PageState>
  );
}

function Editor({ initial }: { initial: BookingEventType }) {
  const { t } = useI18n();
  const { api } = useBooking();
  const { can } = usePermissions();
  const calendars = useCalendars();
  const { customFields } = useReferences();
  const [draft, setDraft] = useState(initial);
  const writable = can('booking:write');
  const set = <K extends keyof BookingEventType>(key: K, value: BookingEventType[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const weightsValid = weightTotal(draft.host_weights) === 100 || Object.keys(draft.host_weights).length === 0;
  const valid = weightsValid && notificationsValid(draft.notifications);

  const save = useBookingMutation({
    mutationFn: () => {
      const { id: _id, created_at: _c, updated_at: _u, ...data } = draft;
      return api.eventTypes.update(initial.id, data satisfies UpdateBookingEventTypeInput);
    },
    success: t('booking.eventTypes.saved'),
  });

  const disabled = !writable;
  return (
    <>
      <PageToolbar
        actions={
          writable ? (
            <DashboardButton variant="primary" disabled={!dirty || !valid || save.isPending} onClick={() => save.mutate(undefined)}>
              <Save aria-hidden /> {t('common.save')}
            </DashboardButton>
          ) : null
        }
      />
      <PageBody className="grid gap-4 pb-10 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <fieldset disabled={disabled} className="grid content-start gap-4">
          <SectionCard title={t('booking.editor.basics')}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('booking.field.title')}>{(id) => <Input id={id} value={draft.title} maxLength={200} onChange={(e) => set('title', e.target.value)} />}</Field>
              <Field label={t('booking.field.slug')} hint={t('booking.eventTypes.slugHint')}>
                {(id) => <Input id={id} value={draft.slug} maxLength={80} onChange={(e) => set('slug', e.target.value.toLowerCase())} />}
              </Field>
              <Field label={t('booking.field.description')} className="sm:col-span-2">
                {(id) => <Textarea id={id} value={draft.description} maxLength={5000} onChange={(e) => set('description', e.target.value)} />}
              </Field>
              <Field label={t('booking.field.location')} hint={t('booking.editor.locationHint')}>
                {(id) => <Input id={id} value={draft.location} maxLength={500} onChange={(e) => set('location', e.target.value)} />}
              </Field>
              <Field label={t('booking.field.color')}>{(id) => <Input id={id} type="color" className="h-9 w-20 p-1" value={draft.color} onChange={(e) => set('color', e.target.value)} />}</Field>
              <Field label={t('booking.field.locale')}>
                {(id) => (
                  <Choice id={id} value={draft.locale} onChange={(v) => set('locale', (v ?? 'auto') as BookingEventType['locale'])} options={BOOKING_LOCALES.map((l) => ({ value: l, label: t(`booking.locale.${l}`) }))} />
                )}
              </Field>
              <label className="flex items-center gap-2 self-end text-sm">
                <Switch checked={draft.active} onCheckedChange={(v) => set('active', v)} />
                {t('booking.editor.active')}
              </label>
            </div>
          </SectionCard>

          <SectionCard title={t('booking.editor.scheduling')}>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label={t('booking.field.durationMinutes')}>
                {(id) => <Input id={id} type="number" min={5} max={720} step={5} value={draft.duration_minutes} onChange={(e) => set('duration_minutes', num(e.target.value, 30))} />}
              </Field>
              <Field label={t('booking.field.interval')} hint={t('booking.editor.intervalHint')}>
                {(id) => (
                  <Input id={id} type="number" min={5} max={720} step={5} value={draft.slot_interval_minutes ?? ''} onChange={(e) => set('slot_interval_minutes', e.target.value === '' ? null : num(e.target.value, 30))} />
                )}
              </Field>
              <Field label={t('booking.field.dailyCap')} hint={t('booking.editor.dailyCapHint')}>
                {(id) => <Input id={id} type="number" min={1} max={100} value={draft.max_per_day ?? ''} onChange={(e) => set('max_per_day', e.target.value === '' ? null : num(e.target.value, 1))} />}
              </Field>
              <Field label={t('booking.field.bufferBefore')}>
                {(id) => <Input id={id} type="number" min={0} max={240} step={5} value={draft.buffer_before_minutes} onChange={(e) => set('buffer_before_minutes', num(e.target.value, 0))} />}
              </Field>
              <Field label={t('booking.field.bufferAfter')}>
                {(id) => <Input id={id} type="number" min={0} max={240} step={5} value={draft.buffer_after_minutes} onChange={(e) => set('buffer_after_minutes', num(e.target.value, 0))} />}
              </Field>
              <Field label={t('booking.field.minNotice')} hint={t('booking.editor.minutesHint')}>
                {(id) => <Input id={id} type="number" min={0} max={43200} step={15} value={draft.min_notice_minutes} onChange={(e) => set('min_notice_minutes', num(e.target.value, 0))} />}
              </Field>
              <Field label={t('booking.field.maxDaysAhead')}>
                {(id) => <Input id={id} type="number" min={1} max={365} value={draft.max_days_ahead} onChange={(e) => set('max_days_ahead', num(e.target.value, 60))} />}
              </Field>
            </div>
          </SectionCard>

          <SectionCard title={t('booking.field.hosts')}>
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                {(calendars.data ?? []).map((calendar) => (
                  <label key={calendar.id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={draft.host_calendar_ids.includes(calendar.id)}
                      onCheckedChange={(checked) =>
                        setDraft((d) => ({
                          ...d,
                          host_calendar_ids: checked === true ? [...d.host_calendar_ids, calendar.id] : d.host_calendar_ids.filter((id) => id !== calendar.id),
                          host_weights: {},
                        }))
                      }
                    />
                    {calendar.name} <span className="text-muted-foreground">· {calendar.time_zone}</span>
                  </label>
                ))}
              </div>
              {draft.host_calendar_ids.length > 1 ? (
                <Field label={t('booking.field.assignment')} hint={t(`booking.assignment.${draft.assignment}Hint`)}>
                  {(id) => (
                    <Choice
                      id={id}
                      value={draft.assignment}
                      onChange={(v) =>
                        setDraft((d) => ({ ...d, assignment: (v ?? 'round_robin') as BookingEventType['assignment'], host_weights: {} }))
                      }
                      options={(['round_robin', 'collective'] as const).map((a) => ({ value: a, label: t(`booking.assignment.${a}`) }))}
                    />
                  )}
                </Field>
              ) : null}
              {draft.host_calendar_ids.length > 1 && draft.assignment === 'round_robin' ? (
                <HostWeights
                  hostIds={draft.host_calendar_ids}
                  names={new Map((calendars.data ?? []).map((c) => [c.id, c.name]))}
                  weights={draft.host_weights}
                  onChange={(weights) => set('host_weights', weights)}
                />
              ) : null}
            </div>
          </SectionCard>

          <SectionCard title={t('booking.editor.form')}>
            <div className="grid gap-4">
              <Field label={t('booking.field.phone')}>
                {(id) => (
                  <Choice id={id} value={draft.phone} onChange={(v) => set('phone', (v ?? 'optional') as BookingEventType['phone'])} options={(['hidden', 'optional', 'required'] as const).map((m) => ({ value: m, label: t(`booking.phone.${m}`) }))} />
                )}
              </Field>
              <QuestionsEditor questions={draft.questions} onChange={(questions) => set('questions', questions)} customFields={customFields} />
            </div>
          </SectionCard>

          <SectionCard title={t('booking.editor.crm')}>
            <p className="mb-2 text-xs text-muted-foreground">{t('booking.editor.tagsHint')}</p>
            <TagPicker
              value={draft.tag_ids}
              onChange={(tagIds) => set('tag_ids', tagIds)}
              ariaLabel={t('booking.editor.crm')}
              className="w-full"
            />
          </SectionCard>

          <SectionCard title={t('booking.editor.notifications')}>
            <div className="grid gap-4">
              <p className="text-xs text-muted-foreground">{t('booking.editor.messagesHint')}</p>
              <div className="grid gap-2">
                <Field label={t('booking.editor.confirmationSubject')}>
                  {(id) => <Input id={id} value={draft.messages.confirmation_subject} maxLength={300} placeholder={t('booking.editor.defaultText')} onChange={(e) => set('messages', { ...draft.messages, confirmation_subject: e.target.value })} />}
                </Field>
                <Field label={t('booking.editor.confirmationBody')}>
                  {(id) => <Textarea id={id} rows={5} value={draft.messages.confirmation_body} placeholder={t('booking.editor.defaultText')} onChange={(e) => set('messages', { ...draft.messages, confirmation_body: e.target.value })} />}
                </Field>
              </div>
              <NotificationsEditor value={draft.notifications} onChange={(list) => set('notifications', list)} />
            </div>
          </SectionCard>

          <SectionCard title={t('booking.editor.afterBooking')}>
            <div className="grid gap-3">
              <Field label={t('booking.field.successMessage')}>{(id) => <Textarea id={id} value={draft.success_message} maxLength={2000} onChange={(e) => set('success_message', e.target.value)} />}</Field>
              <Field label={t('booking.field.redirectUrl')} hint={t('booking.editor.redirectHint')}>
                {(id) => <Input id={id} type="url" value={draft.redirect_url} maxLength={2048} placeholder="https://" onChange={(e) => set('redirect_url', e.target.value)} />}
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={draft.allow_reschedule} onCheckedChange={(v) => set('allow_reschedule', v)} />
                {t('booking.permissions.reschedule')}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={draft.allow_cancel} onCheckedChange={(v) => set('allow_cancel', v)} />
                {t('booking.permissions.cancel')}
              </label>
              <p className="text-xs text-muted-foreground">{t('booking.permissions.hint')}</p>
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={draft.turnstile_enabled} onCheckedChange={(v) => set('turnstile_enabled', v)} />
                {t('booking.editor.turnstile')}
              </label>
            </div>
          </SectionCard>
        </fieldset>
        <div className="grid content-start gap-4">
          <EmbedCard eventTypeId={initial.id} />
          <PreviewCard eventTypeId={initial.id} dirty={dirty} />
        </div>
      </PageBody>
    </>
  );
}

function EmbedCard({ eventTypeId }: { eventTypeId: string }) {
  const { t } = useI18n();
  const { slug, api } = useBooking();
  const embed = useQuery({ queryKey: bookingKeys.embed(slug, eventTypeId), queryFn: () => api.eventTypes.embed(eventTypeId) });
  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).then(
      () => toast.success(t('booking.embed.copied')),
      () => toast.error(t('common.error')),
    );
  return (
    <SectionCard title={t('booking.embed.title')}>
      {embed.data === undefined ? null : (
        <div className="grid gap-3">
          <Field label={t('booking.embed.hostedLink')}>
            {(id) => (
              <div className="flex gap-1.5">
                <Input id={id} readOnly value={embed.data.hosted_url} />
                <Button type="button" size="icon" variant="outline" aria-label={t('booking.embed.copy')} onClick={() => copy(embed.data.hosted_url)}>
                  <Copy aria-hidden />
                </Button>
                <Button type="button" size="icon" variant="outline" aria-label={t('booking.embed.open')} onClick={() => window.open(embed.data.hosted_url, '_blank', 'noopener')}>
                  <ExternalLink aria-hidden />
                </Button>
              </div>
            )}
          </Field>
          <Field label={t('booking.embed.snippet')} hint={t('booking.embed.snippetHint')}>
            {(id) => <Textarea id={id} readOnly rows={4} className="font-mono text-xs" value={embed.data.snippet} />}
          </Field>
          <Button type="button" variant="outline" className="w-fit" onClick={() => copy(embed.data.snippet)}>
            <Copy aria-hidden /> {t('booking.embed.copySnippet')}
          </Button>
        </div>
      )}
    </SectionCard>
  );
}

function isoDate(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function PreviewCard({ eventTypeId, dirty }: { eventTypeId: string; dirty: boolean }) {
  const { t, formatLocale: locale } = useI18n();
  const { slug, api } = useBooking();
  const [offset, setOffset] = useState(0);
  const from = isoDate(Date.now() + offset * 7 * 86_400_000);
  const to = isoDate(Date.now() + (offset * 7 + 6) * 86_400_000);
  const preview = useQuery({
    queryKey: bookingKeys.preview(slug, eventTypeId, from),
    queryFn: () => api.eventTypes.availability(eventTypeId, from, to, Intl.DateTimeFormat().resolvedOptions().timeZone),
  });
  useEffect(() => {
    if (!dirty) void preview.refetch();
  }, [dirty]);
  const days = useMemo(() => {
    const dayFormat = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' });
    const timeFormat = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });
    const map = new Map<string, string[]>();
    for (const slot of preview.data?.slots ?? []) {
      const ms = Date.parse(slot.start);
      const key = dayFormat.format(ms);
      map.set(key, [...(map.get(key) ?? []), timeFormat.format(ms)]);
    }
    return [...map.entries()];
  }, [preview.data, locale]);
  return (
    <SectionCard
      title={t('booking.preview.title')}
      actions={
        <>
          <Button type="button" size="sm" variant="ghost" disabled={offset === 0} onClick={() => setOffset(offset - 1)}>
            ‹
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setOffset(offset + 1)}>
            ›
          </Button>
        </>
      }
    >
      {dirty ? <p className="mb-2 text-xs text-amber-600">{t('booking.preview.unsaved')}</p> : null}
      {preview.isPending ? <p className="text-sm text-muted-foreground">{t('booking.preview.loading')}</p> : null}
      {!preview.isPending && days.length === 0 ? <p className="text-sm text-muted-foreground">{t('booking.preview.empty')}</p> : null}
      <div className="grid gap-2">
        {days.map(([day, times]) => (
          <div key={day} className="text-sm">
            <div className="font-medium capitalize">{day}</div>
            <div className="text-muted-foreground">{times.join(' · ')}</div>
          </div>
        ))}
      </div>
    </SectionCard>
  );
}
