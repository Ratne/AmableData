import { VIDEO_CTA_PLACEMENTS, type VideoDefinition } from '@amable/api-types';
import { cn } from '@amable/ui';
import { useContext } from 'react';
import { useI18n } from '../../../i18n';
import { PreviewContext, usePreviewSecond } from '../lib/preview-controls';
import { formatTime } from '../lib/time';

/**
 * Calls to action on the length of the video, one line per place, with the
 * moments across them. A click on a line moves the preview there.
 */
export function CtaTimeline({
  definition,
  durationS,
  selected,
  conflicts,
  onSelect,
}: {
  definition: VideoDefinition;
  durationS: number;
  selected: string | null;
  /** Ids of the calls to action that cover another one. */
  conflicts: ReadonlySet<string>;
  onSelect: (id: string) => void;
}) {
  const { t } = useI18n();
  const preview = useContext(PreviewContext);
  const second = usePreviewSecond();
  const left = (seconds: number) => `${String(Math.min(100, (seconds / durationS) * 100))}%`;
  return (
    <div className="grid gap-1.5">
      <div className="relative grid gap-1.5">
        {VIDEO_CTA_PLACEMENTS.map((placement) => (
          <div key={placement} className="grid gap-0.5">
            <span className="text-[11px] text-muted-foreground">
              {t(`videos.placement.${placement}`)}
            </span>
            <div
              className={cn(
                'relative h-8 overflow-hidden rounded-md bg-muted',
                preview !== null && 'cursor-pointer',
              )}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                preview?.seek(((event.clientX - box.left) / box.width) * durationS);
              }}
            >
              {definition.ctas
                .filter((cta) => cta.placement === placement && cta.start_s < durationS)
                .map((cta) => (
                  <button
                    key={cta.id}
                    type="button"
                    title={`${cta.label} · ${formatTime(cta.start_s)}`}
                    aria-pressed={cta.id === selected}
                    className={cn(
                      'absolute inset-y-1 min-w-2 cursor-pointer truncate rounded border px-1.5 text-left text-[11px] font-medium',
                      conflicts.has(cta.id)
                        ? 'border-destructive bg-destructive/15 text-destructive'
                        : cta.id === selected
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-primary/40 bg-primary/15 text-foreground hover:bg-primary/25',
                    )}
                    style={{
                      left: left(cta.start_s),
                      right: `calc(100% - ${left(Math.min(cta.end_s ?? durationS, durationS))})`,
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelect(cta.id);
                    }}
                  >
                    {cta.label}
                  </button>
                ))}
              {definition.moments
                .filter((moment) => moment.at_s <= durationS)
                .map((moment) => (
                  <span
                    key={moment.id}
                    title={`${moment.name} · ${formatTime(moment.at_s)}`}
                    className="absolute inset-y-0 w-0.5 bg-(--chart-3)"
                    style={{ left: left(moment.at_s) }}
                  />
                ))}
              {second === null || second === 0 ? null : (
                <span
                  className="pointer-events-none absolute inset-y-0 w-0.5 bg-foreground"
                  style={{ left: left(second) }}
                />
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums">
        {[0, 0.25, 0.5, 0.75, 1].map((share) => (
          <span key={share}>{formatTime(Math.round(durationS * share))}</span>
        ))}
      </div>
      {definition.moments.length === 0 ? null : (
        <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span className="h-3 w-0.5 bg-(--chart-3)" aria-hidden /> {t('videos.moments.title')}
        </p>
      )}
    </div>
  );
}
