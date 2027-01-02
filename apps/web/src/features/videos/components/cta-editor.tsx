import {
  VIDEO_CTA_HTML_MAX,
  VIDEO_CTA_PLACEMENTS,
  VIDEO_CTA_TYPES,
  type VideoCountdown,
  type VideoCta,
  type VideoCtaPlacement,
  type VideoCtaType,
} from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Textarea } from '@amable/ui/ui/textarea';
import { Eye, Trash2 } from 'lucide-react';
import { useContext } from 'react';
import { Choice, FormField, SectionCard } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { NumberInput, SwitchRow } from '../../automations/components/form-bits';
import { CheckoutPicker, FormPicker } from '../../landing/editor/widget-pickers';
import { fromLocalInput, toLocalInput } from '../../shortlinks/lib/links';
import { withCtaType, type VideoProblems } from '../lib/definition';
import { PreviewContext } from '../lib/preview-controls';
import { ColorInput, Notice, TimeInput, useProblemText } from './common';

const TWO = 'grid gap-4 sm:grid-cols-2';
const COUNTDOWN: VideoCountdown = {
  kind: 'relative',
  minutes: 15,
  deadline: null,
  text: '',
  on_expire: 'hide',
  expired_text: '',
  url: '',
};

/** Form of one call to action. */
export function CtaEditor({
  cta,
  path,
  problems,
  overlaps,
  canHtml,
  disabled,
  onChange,
  onDelete,
}: {
  cta: VideoCta;
  /** Where it is in the settings: `ctas.0`. */
  path: string;
  problems: VideoProblems;
  /** Names of the calls to action it covers. */
  overlaps: readonly string[];
  /** May write custom HTML. */
  canHtml: boolean;
  disabled: boolean;
  onChange: (cta: VideoCta) => void;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const preview = useContext(PreviewContext);
  const text = useProblemText(problems);
  const problem = (field: string) => text(`${path}.${field}`);
  const set = (patch: Partial<VideoCta>) => onChange({ ...cta, ...patch });
  // Who cannot write custom HTML still moves or deletes the one already there.
  const types = VIDEO_CTA_TYPES.filter((type) => type !== 'html' || canHtml || cta.type === 'html');
  return (
    <SectionCard
      title={<span className="break-words">{cta.label || t('videos.cta.untitled')}</span>}
      actions={
        <>
          {preview === null ? null : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer"
              onClick={() => preview.seek(cta.start_s)}
            >
              <Eye aria-hidden /> {t('videos.cta.show')}
            </Button>
          )}
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-8 cursor-pointer"
            disabled={disabled}
            aria-label={t('videos.deleteItem', { name: cta.label })}
            onClick={onDelete}
          >
            <Trash2 aria-hidden />
          </Button>
        </>
      }
    >
      <div className="grid gap-5">
        {overlaps.length === 0 ? null : (
          <Notice tone="danger">
            {t('videos.cta.overlaps', { names: overlaps.map((name) => `«${name}»`).join(', ') })}
          </Notice>
        )}
        <div className={TWO}>
          <FormField
            label={t('videos.cta.label')}
            hint={t('videos.cta.labelHint')}
            error={problem('label')}
          >
            {(id) => (
              <Input
                id={id}
                value={cta.label}
                maxLength={120}
                disabled={disabled}
                onChange={(event) => set({ label: event.target.value })}
              />
            )}
          </FormField>
          <FormField label={t('videos.cta.type')}>
            {(id) => (
              <Choice
                id={id}
                value={cta.type}
                disabled={disabled || types.length === 1}
                options={types.map((type) => ({ value: type, label: t(`videos.ctaType.${type}`) }))}
                onChange={(type) => onChange(withCtaType(cta, type as VideoCtaType))}
              />
            )}
          </FormField>
          <FormField label={t('videos.cta.start')}>
            {(id) => (
              <TimeInput
                id={id}
                value={cta.start_s}
                disabled={disabled}
                onChange={(start_s) => set({ start_s: start_s ?? 0 })}
              />
            )}
          </FormField>
          <FormField
            label={t('videos.cta.end')}
            hint={cta.end_s === null ? t('videos.cta.endHint') : undefined}
            error={problem('end_s')}
          >
            {(id) => (
              <TimeInput
                id={id}
                value={cta.end_s}
                emptyAllowed
                placeholder={t('videos.cta.endNever')}
                disabled={disabled}
                onChange={(end_s) => set({ end_s })}
              />
            )}
          </FormField>
          <FormField label={t('videos.cta.placement')}>
            {(id) => (
              <Choice
                id={id}
                value={cta.placement}
                disabled={disabled}
                options={VIDEO_CTA_PLACEMENTS.map((placement) => ({
                  value: placement,
                  label: t(`videos.placement.${placement}`),
                }))}
                onChange={(placement) => set({ placement: placement as VideoCtaPlacement })}
              />
            )}
          </FormField>
        </div>

        <div className="grid gap-4 border-t pt-4">
          <CtaContent cta={cta} problem={problem} canHtml={canHtml} disabled={disabled} set={set} />
        </div>

        <div className="grid gap-3 border-t pt-4">
          <SwitchRow
            label={t('videos.cta.pauseOnShow')}
            checked={cta.pause_on_show}
            disabled={disabled}
            onChange={(pause_on_show) => set({ pause_on_show })}
          />
          <SwitchRow
            label={t('videos.cta.sticky')}
            checked={cta.sticky}
            disabled={disabled}
            onChange={(sticky) => set({ sticky })}
          />
          <SwitchRow
            label={t('videos.cta.afterEnd')}
            checked={cta.after_end}
            disabled={disabled}
            onChange={(after_end) => set({ after_end })}
          />
          <SwitchRow
            label={t('videos.cta.once')}
            checked={cta.once}
            disabled={disabled}
            onChange={(once) => set({ once })}
          />
        </div>

        <div className="grid gap-4 border-t pt-4">
          <SwitchRow
            label={t('videos.countdown.title')}
            checked={cta.countdown !== null}
            disabled={disabled}
            onChange={(on) => set({ countdown: on ? COUNTDOWN : null })}
          />
          {cta.countdown === null ? null : (
            <CountdownFields
              value={cta.countdown}
              problem={(field) => problem(`countdown.${field}`)}
              disabled={disabled}
              onChange={(countdown) => set({ countdown })}
            />
          )}
        </div>
      </div>
    </SectionCard>
  );
}

function CtaContent({
  cta,
  problem,
  canHtml,
  disabled,
  set,
}: {
  cta: VideoCta;
  problem: (field: string) => string | null;
  canHtml: boolean;
  disabled: boolean;
  set: (patch: Partial<VideoCta>) => void;
}) {
  const { t } = useI18n();
  const { button, product, form, html } = cta;
  if (cta.type === 'form') {
    return (
      <>
        <FormField
          label={t('videos.cta.form')}
          error={problem('form.form_id')}
          className="sm:max-w-sm"
        >
          {() => (
            <div role="group" aria-label={t('videos.cta.form')}>
              <FormPicker
                value={form?.form_id ?? ''}
                disabled={disabled}
                onChange={(form_id) =>
                  set({ form: { resume_on_submit: form?.resume_on_submit ?? true, form_id } })
                }
              />
            </div>
          )}
        </FormField>
        <SwitchRow
          label={t('videos.cta.resumeOnSubmit')}
          checked={form?.resume_on_submit ?? true}
          disabled={disabled}
          onChange={(resume_on_submit) =>
            set({ form: { form_id: form?.form_id ?? '', resume_on_submit } })
          }
        />
      </>
    );
  }
  if (cta.type === 'html') {
    if (html === null) return null;
    return (
      <>
        <Notice>{t('videos.cta.htmlWarning')}</Notice>
        {canHtml ? null : <Notice>{t('videos.error.htmlForbidden')}</Notice>}
        <FormField label={t('videos.cta.html')} error={problem('html.content')}>
          {(id) => (
            <Textarea
              id={id}
              value={html.content}
              maxLength={VIDEO_CTA_HTML_MAX}
              disabled={disabled || !canHtml}
              spellCheck={false}
              rows={8}
              className="max-h-96 font-mono text-xs break-all"
              onChange={(event) => set({ html: { ...html, content: event.target.value } })}
            />
          )}
        </FormField>
        <SwitchRow
          label={t('videos.cta.isolated')}
          checked={html.isolated}
          disabled={disabled || !canHtml}
          onChange={(isolated) => set({ html: { ...html, isolated } })}
        />
        <div className="grid gap-1.5">
          <span className="text-sm font-medium">{t('videos.cta.htmlPreview')}</span>
          {/* No permission at all in the frame: the code never touches the dashboard. */}
          <iframe
            title={t('videos.cta.htmlPreview')}
            sandbox=""
            srcDoc={html.content}
            className="h-40 w-full rounded-md border bg-white"
          />
          <p className="text-xs text-muted-foreground">{t('videos.cta.htmlPreviewHint')}</p>
        </div>
      </>
    );
  }
  const kind = cta.type;
  const shared = kind === 'button' ? button : product;
  if (shared === null) return null;
  const patch = (next: Partial<typeof shared>) =>
    kind === 'button'
      ? button !== null && set({ button: { ...button, ...next } })
      : product !== null && set({ product: { ...product, ...next } });
  return (
    <div className={TWO}>
      {product !== null && kind === 'product' ? (
        <FormField
          label={t('videos.cta.product')}
          error={problem('product.checkout_id')}
          className="sm:col-span-2"
        >
          {() => (
            <div role="group" aria-label={t('videos.cta.product')}>
              <CheckoutPicker
                value={product.checkout_id}
                disabled={disabled}
                onChange={(checkout_id) => set({ product: { ...product, checkout_id } })}
              />
            </div>
          )}
        </FormField>
      ) : null}
      <FormField label={t('videos.cta.text')} error={problem(`${kind}.text`)}>
        {(id) => (
          <Input
            id={id}
            value={shared.text}
            maxLength={120}
            disabled={disabled}
            onChange={(event) => patch({ text: event.target.value })}
          />
        )}
      </FormField>
      <FormField label={t('videos.cta.subtext')}>
        {(id) => (
          <Input
            id={id}
            value={shared.subtext}
            maxLength={160}
            disabled={disabled}
            onChange={(event) => patch({ subtext: event.target.value })}
          />
        )}
      </FormField>
      {button !== null && kind === 'button' ? (
        <>
          <FormField label={t('videos.cta.url')} error={problem('button.url')}>
            {(id) => (
              <Input
                id={id}
                value={button.url}
                maxLength={2000}
                placeholder="https://"
                disabled={disabled}
                onChange={(event) => set({ button: { ...button, url: event.target.value } })}
              />
            )}
          </FormField>
          <FormField label={t('videos.cta.size')}>
            {(id) => (
              <Choice
                id={id}
                value={button.size}
                disabled={disabled}
                options={(['medium', 'large'] as const).map((size) => ({
                  value: size,
                  label: t(`videos.size.${size}`),
                }))}
                onChange={(size) =>
                  set({ button: { ...button, size: size === 'medium' ? 'medium' : 'large' } })
                }
              />
            )}
          </FormField>
        </>
      ) : null}
      <FormField label={t('videos.cta.color')} error={problem(`${kind}.color`)}>
        {(id) => (
          <ColorInput
            id={id}
            value={shared.color}
            disabled={disabled}
            onChange={(color) => patch({ color })}
          />
        )}
      </FormField>
      <FormField label={t('videos.cta.textColor')} error={problem(`${kind}.text_color`)}>
        {(id) => (
          <ColorInput
            id={id}
            value={shared.text_color}
            disabled={disabled}
            onChange={(text_color) => patch({ text_color })}
          />
        )}
      </FormField>
      {button !== null && kind === 'button' ? (
        <div className="sm:col-span-2">
          <SwitchRow
            label={t('videos.newTab')}
            checked={button.new_tab}
            disabled={disabled}
            onChange={(new_tab) => set({ button: { ...button, new_tab } })}
          />
        </div>
      ) : null}
    </div>
  );
}

function CountdownFields({
  value,
  problem,
  disabled,
  onChange,
}: {
  value: VideoCountdown;
  problem: (field: string) => string | null;
  disabled: boolean;
  onChange: (value: VideoCountdown) => void;
}) {
  const { t } = useI18n();
  const set = (patch: Partial<VideoCountdown>) => onChange({ ...value, ...patch });
  return (
    <div className={TWO}>
      <FormField label={t('videos.countdown.kind')}>
        {(id) => (
          <Choice
            id={id}
            value={value.kind}
            disabled={disabled}
            options={(['relative', 'absolute'] as const).map((kind) => ({
              value: kind,
              label: t(`videos.countdown.${kind}`),
            }))}
            onChange={(kind) => set({ kind: kind === 'absolute' ? 'absolute' : 'relative' })}
          />
        )}
      </FormField>
      {value.kind === 'relative' ? (
        <FormField label={t('videos.countdown.minutes')} error={problem('minutes')}>
          {() => (
            <NumberInput
              value={value.minutes}
              min={1}
              max={10_080}
              disabled={disabled}
              ariaLabel={t('videos.countdown.minutes')}
              className="h-9"
              onChange={(minutes) => set({ minutes: minutes ?? 0 })}
            />
          )}
        </FormField>
      ) : (
        <FormField label={t('videos.countdown.deadline')} error={problem('deadline')}>
          {(id) => (
            <Input
              id={id}
              type="datetime-local"
              value={toLocalInput(value.deadline)}
              disabled={disabled}
              onChange={(event) => set({ deadline: fromLocalInput(event.target.value) })}
            />
          )}
        </FormField>
      )}
      <FormField
        label={t('videos.countdown.text')}
        hint={t('videos.text.timeHint', { time: '{time}' })}
      >
        {(id) => (
          <Input
            id={id}
            value={value.text}
            maxLength={160}
            disabled={disabled}
            placeholder={t('videos.countdown.textPlaceholder', { time: '{time}' })}
            onChange={(event) => set({ text: event.target.value })}
          />
        )}
      </FormField>
      <FormField label={t('videos.countdown.onExpire')}>
        {(id) => (
          <Choice
            id={id}
            value={value.on_expire}
            disabled={disabled}
            options={(['hide', 'text', 'redirect'] as const).map((action) => ({
              value: action,
              label: t(`videos.countdown.expire.${action}`),
            }))}
            onChange={(action) =>
              set({
                on_expire: action as VideoCountdown['on_expire'],
                // Once out of sight, a wrong address would keep "Salva" off.
                ...(problem('url') === null ? {} : { url: '' }),
              })
            }
          />
        )}
      </FormField>
      {value.on_expire === 'text' ? (
        <FormField label={t('videos.countdown.expiredText')} className="sm:col-span-2">
          {(id) => (
            <Input
              id={id}
              value={value.expired_text}
              maxLength={200}
              disabled={disabled}
              onChange={(event) => set({ expired_text: event.target.value })}
            />
          )}
        </FormField>
      ) : null}
      {value.on_expire === 'redirect' ? (
        <FormField
          label={t('videos.countdown.url')}
          error={problem('url')}
          className="sm:col-span-2"
        >
          {(id) => (
            <Input
              id={id}
              value={value.url}
              maxLength={2000}
              placeholder="https://"
              disabled={disabled}
              onChange={(event) => set({ url: event.target.value })}
            />
          )}
        </FormField>
      ) : null}
    </div>
  );
}
