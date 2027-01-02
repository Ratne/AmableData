import {
  VIDEO_CTA_TYPES,
  VIDEO_MAX_CTAS,
  VIDEO_MAX_MOMENTS,
  type VideoCta,
  type VideoCtaType,
  type VideoMoment,
} from '@amable/api-types';
import {
  cn,
  DashboardMenu,
  DashboardMenuContent,
  DashboardMenuItem,
  DashboardMenuTrigger,
  toast,
} from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { ClipboardList, Code, MousePointerClick, Plus, ShoppingCart, Trash2 } from 'lucide-react';
import { useContext, useState } from 'react';
import { Pill, SectionCard } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { SwitchRow } from '../../automations/components/form-bits';
import { byTime, newCta, newMoment, overlapsOf, replaceAt } from '../lib/definition';
import { PreviewContext } from '../lib/preview-controls';
import { formatTime } from '../lib/time';
import { TimeInput, useProblemText } from './common';
import { CtaEditor } from './cta-editor';
import { CtaTimeline } from './cta-timeline';
import type { DefinitionTabProps } from './definition-tab';

const ICONS = {
  button: MousePointerClick,
  form: ClipboardList,
  product: ShoppingCart,
  html: Code,
} as const satisfies Record<VideoCtaType, unknown>;

/** What appears at a second of the video, and the seconds that start something else. */
export function CtasTab(
  props: DefinitionTabProps & { durationS: number | null; canHtml: boolean },
) {
  return (
    <div className="grid gap-4">
      <Ctas {...props} />
      <Moments {...props} />
    </div>
  );
}

function useNowSecond(): () => number {
  const preview = useContext(PreviewContext);
  return () => Math.round(preview?.seconds() ?? 0);
}

function Ctas({
  definition,
  edit,
  problems,
  disabled,
  durationS,
  canHtml,
}: DefinitionTabProps & { durationS: number | null; canHtml: boolean }) {
  const { t } = useI18n();
  const now = useNowSecond();
  const { ctas } = definition;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const index = ctas.findIndex((cta) => cta.id === selectedId);
  const selected = ctas[index];
  const overlaps = overlapsOf(ctas);

  const add = (type: VideoCtaType) => {
    const cta = newCta(ctas, type, t('videos.cta.newLabel', { n: ctas.length + 1 }), now());
    edit((current) => ({ ...current, ctas: [...current.ctas, cta] }));
    setSelectedId(cta.id);
  };
  const remove = (cta: VideoCta) => {
    edit((current) => ({ ...current, ctas: current.ctas.filter((item) => item.id !== cta.id) }));
    toast.success(t('videos.cta.removed', { name: cta.label }), {
      action: {
        label: t('list.undo'),
        onClick: () => edit((current) => ({ ...current, ctas: [...current.ctas, cta] })),
      },
    });
  };
  const summary = (cta: VideoCta) =>
    [
      `${formatTime(cta.start_s)} → ${cta.end_s === null ? t('videos.cta.endNever') : formatTime(cta.end_s)}`,
      t(`videos.ctaType.${cta.type}`),
      t(`videos.placement.${cta.placement}`),
    ].join(' · ');

  return (
    <>
      <SectionCard
        title={t('videos.cta.title')}
        actions={
          disabled || ctas.length >= VIDEO_MAX_CTAS ? null : (
            <DashboardMenu>
              <DashboardMenuTrigger asChild>
                <Button type="button" size="sm" className="cursor-pointer">
                  <Plus aria-hidden /> {t('videos.cta.add')}
                </Button>
              </DashboardMenuTrigger>
              <DashboardMenuContent align="end">
                {VIDEO_CTA_TYPES.filter((type) => type !== 'html' || canHtml).map((type) => {
                  const Icon = ICONS[type];
                  return (
                    <DashboardMenuItem key={type} onSelect={() => add(type)}>
                      <Icon aria-hidden /> {t(`videos.ctaType.${type}`)}
                    </DashboardMenuItem>
                  );
                })}
              </DashboardMenuContent>
            </DashboardMenu>
          )
        }
      >
        {ctas.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('videos.cta.empty')}</p>
        ) : (
          <div className="grid gap-4">
            {durationS === null ? null : (
              <CtaTimeline
                definition={definition}
                durationS={durationS}
                selected={selectedId}
                conflicts={new Set(overlaps.keys())}
                onSelect={setSelectedId}
              />
            )}
            <ul className="grid gap-1.5">
              {byTime(ctas, (cta) => cta.start_s).map(([at, cta]) => {
                const Icon = ICONS[cta.type];
                const wrong = [...problems.keys()].some((path) =>
                  path.startsWith(`ctas.${String(at)}.`),
                );
                return (
                  <li key={cta.id}>
                    <button
                      type="button"
                      aria-pressed={cta.id === selectedId}
                      className={cn(
                        'flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-lg border p-2.5 text-left hover:bg-muted/60',
                        cta.id === selectedId && 'border-primary bg-primary/5',
                      )}
                      onClick={() => setSelectedId(cta.id === selectedId ? null : cta.id)}
                    >
                      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className="truncate text-sm font-medium">
                          {cta.label || t('videos.cta.untitled')}
                        </span>
                        <span className="text-xs text-muted-foreground">{summary(cta)}</span>
                      </span>
                      {wrong ? <Pill tone="danger">{t('videos.toFix')}</Pill> : null}
                      {cta.countdown === null ? null : (
                        <span className="hidden sm:block">
                          <Pill tone="neutral">{t('videos.countdown.title')}</Pill>
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </SectionCard>
      {selected === undefined ? null : (
        <CtaEditor
          key={selected.id}
          cta={selected}
          path={`ctas.${String(index)}`}
          problems={problems}
          overlaps={overlaps.get(selected.id) ?? []}
          canHtml={canHtml}
          disabled={disabled}
          onChange={(next) =>
            edit((current) => ({
              ...current,
              ctas: current.ctas.map((cta) => (cta.id === next.id ? next : cta)),
            }))
          }
          onDelete={() => remove(selected)}
        />
      )}
    </>
  );
}

function Moments({ definition, edit, problems, disabled }: DefinitionTabProps) {
  const { t } = useI18n();
  const now = useNowSecond();
  const problem = useProblemText(problems);
  const { moments } = definition;
  const save = (next: VideoMoment[]) => edit((current) => ({ ...current, moments: next }));
  return (
    <SectionCard
      title={t('videos.moments.title')}
      actions={
        disabled || moments.length >= VIDEO_MAX_MOMENTS ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="cursor-pointer"
            onClick={() =>
              save([
                ...moments,
                newMoment(t('videos.moments.newName', { n: moments.length + 1 }), now()),
              ])
            }
          >
            <Plus aria-hidden /> {t('videos.moments.add')}
          </Button>
        )
      }
    >
      <div className="grid gap-3">
        <p className="text-xs text-muted-foreground">{t('videos.moments.body')}</p>
        {moments.length === 0 ? null : (
          <ul className="grid gap-2">
            {byTime(moments, (moment) => moment.at_s).map(([index, moment]) => {
              const set = (patch: Partial<VideoMoment>) =>
                save(replaceAt(moments, index, { ...moment, ...patch }));
              const wrong = problem(`moments.${String(index)}.name`);
              return (
                <li key={moment.id} className="grid gap-2 rounded-lg border p-2.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Input
                      value={moment.name}
                      maxLength={80}
                      disabled={disabled}
                      aria-label={t('videos.moments.name')}
                      aria-invalid={wrong !== null || undefined}
                      className="h-9 min-w-40 flex-1"
                      onChange={(event) => set({ name: event.target.value })}
                    />
                    <div className="w-36">
                      <TimeInput
                        value={moment.at_s}
                        disabled={disabled}
                        ariaLabel={t('videos.moments.at')}
                        onChange={(at_s) => set({ at_s: at_s ?? 0 })}
                      />
                    </div>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-8 shrink-0 cursor-pointer"
                      disabled={disabled}
                      aria-label={t('videos.deleteItem', { name: moment.name })}
                      onClick={() => save(moments.filter((item) => item.id !== moment.id))}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                  {wrong === null ? null : (
                    <p className="text-xs text-destructive" role="alert">
                      {wrong}
                    </p>
                  )}
                  <SwitchRow
                    label={t('videos.moments.once')}
                    checked={moment.once}
                    disabled={disabled}
                    onChange={(once) => set({ once })}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </SectionCard>
  );
}
