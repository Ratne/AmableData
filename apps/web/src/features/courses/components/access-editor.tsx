import { COURSE_ACCESS_MAX_TAGS } from '@amable/api-types';
import { Badge } from '@amable/ui/ui/badge';
import { Label } from '@amable/ui/ui/label';
import { RadioGroup, RadioGroupItem } from '@amable/ui/ui/radio-group';
import { TriangleAlert, X } from 'lucide-react';
import { useId } from 'react';
import { useI18n } from '../../../i18n';
import { TagPicker } from '../../crm/components/tag-picker';
import {
  accessCopy,
  removeAccessTag,
  setAccessTags,
  type AccessDraft,
  type AccessList,
} from '../lib/access';
import { Pill } from './common';

/**
 * Access rules of an event, course, module or lesson: tags that open the
 * content ("Accesso a chi ha", any or all of them) and tags that hide it
 * ("Nascondi a chi ha"). Rules on deleted tags stay visible with a badge
 * until the admin removes them.
 */
export function AccessRulesEditor({
  value,
  deleted,
  onChange,
  disabled = false,
  top = false,
}: {
  value: AccessDraft;
  /** Deleted tags still in the saved rules, id → name. */
  deleted: ReadonlyMap<string, string>;
  onChange: (next: AccessDraft) => void;
  disabled?: boolean;
  /** No level above (an event, a course outside any event): no tags means open to everyone. */
  top?: boolean;
}) {
  const { t } = useI18n();
  const matchId = useId();
  const copy = accessCopy(value, deleted, top);
  const liveOf = (list: AccessList) => value[list].filter((id) => !deleted.has(id));
  const deletedOf = (list: AccessList) => value[list].filter((id) => deleted.has(id));
  const blocked = [...value.include, ...value.exclude].some((id) => deleted.has(id));

  const list = (key: AccessList) => {
    const live = liveOf(key);
    const gone = deletedOf(key);
    return (
      <div className="grid gap-1.5">
        <Label htmlFor={`${matchId}-${key}`}>{t(`courses.access.${key}`)}</Label>
        <TagPicker
          id={`${matchId}-${key}`}
          value={live}
          max={COURSE_ACCESS_MAX_TAGS - gone.length}
          disabled={disabled}
          ariaLabel={t(`courses.access.${key}`)}
          placeholder={
            key === 'exclude'
              ? t('courses.access.excludePlaceholder')
              : copy.includePlaceholder === null
                ? undefined
                : t(copy.includePlaceholder)
          }
          onChange={(ids) => onChange(setAccessTags(value, key, [...gone, ...ids]))}
        />
        {gone.map((id) => (
          <div key={id} className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary" className="max-w-48 gap-1 pr-0.5 line-through">
              <span className="truncate">{deleted.get(id)}</span>
              {disabled ? null : (
                <button
                  type="button"
                  className="cursor-pointer rounded-sm p-0.5 hover:bg-muted-foreground/20"
                  onClick={() => onChange(removeAccessTag(value, id))}
                  aria-label={t('crm.tagPicker.remove', { name: deleted.get(id) ?? '' })}
                >
                  <X className="size-3" aria-hidden />
                </button>
              )}
            </Badge>
            <Pill tone="warning">
              {t(
                key === 'include'
                  ? 'courses.access.deletedInclude'
                  : 'courses.access.deletedExclude',
              )}
            </Pill>
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="grid gap-4">
      <p className="text-xs text-muted-foreground">{t(copy.help)}</p>
      {list('include')}
      {value.include.length > 1 || value.match === 'all' ? (
        <RadioGroup
          value={value.match}
          onValueChange={(match) => onChange({ ...value, match: match === 'all' ? 'all' : 'any' })}
          disabled={disabled}
          aria-label={t('courses.access.match')}
          className="grid gap-2"
        >
          {(['any', 'all'] as const).map((match) => (
            <div key={match} className="flex items-center gap-2">
              <RadioGroupItem id={`${matchId}-${match}`} value={match} className="cursor-pointer" />
              <Label htmlFor={`${matchId}-${match}`} className="cursor-pointer font-normal">
                {t(`courses.access.match.${match}`)}
              </Label>
            </div>
          ))}
        </RadioGroup>
      ) : null}
      {list('exclude')}
      {blocked && !disabled ? (
        <p
          className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300"
          role="alert"
        >
          <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          {t('courses.access.removeDeleted')}
        </p>
      ) : null}
    </div>
  );
}
