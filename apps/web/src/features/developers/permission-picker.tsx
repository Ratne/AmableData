import {
  AGENT_WARNING_SCOPES,
  PERMISSION_GROUPS,
  type Permission,
  type PermissionKind,
} from '@amable/core';
import { Checkbox } from '@amable/ui/ui/checkbox';
import { Input } from '@amable/ui/ui/input';
import { useId, useState } from 'react';
import { useI18n } from '../../i18n';
import { Pill } from './components';

type ScopeEntry = [Permission, PermissionKind];

export function PermissionPicker({
  available,
  selected,
  confirmed,
  onSelect,
  onConfirm,
}: {
  available: readonly Permission[];
  selected: readonly Permission[];
  confirmed: readonly Permission[];
  onSelect: (scopes: readonly Permission[], checked: boolean) => void;
  onConfirm: (scope: Permission, checked: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const searchId = useId();
  const [query, setQuery] = useState('');
  const term = query.trim().toLocaleLowerCase(locale);
  const groups = Object.entries(PERMISSION_GROUPS)
    .map(([group, entries]) => ({
      group: group as keyof typeof PERMISSION_GROUPS,
      entries: (Object.entries(entries) as ScopeEntry[]).filter(
        ([scope]) =>
          available.includes(scope) &&
          [scope, t(`perm.${scope}.label`), t(`perm.${scope}.desc`)].some((text) =>
            text.toLocaleLowerCase(locale).includes(term),
          ),
      ),
    }))
    .filter(({ entries }) => entries.length > 0);

  return (
    <div className="grid gap-3">
      <label className="grid gap-1 text-sm font-medium" htmlFor={searchId}>
        {t('dev.agents.wizard.search')}
        <Input
          id={searchId}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('dev.agents.wizard.searchHint')}
        />
      </label>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {t('dev.agents.wizard.selection', { count: selected.length })}
      </p>
      {groups.length === 0 && <p className="text-sm">{t('dev.agents.wizard.noPermissions')}</p>}
      {groups.map(({ group, entries }, index) => {
        const ids = entries.map(([scope]) => scope);
        const count = ids.filter((scope) => selected.includes(scope)).length;
        const groupLabel = t(`perm.group.${group}`);
        return (
          <details
            key={`${group}:${term !== ''}`}
            open={term !== '' || index === 0}
            className="rounded-lg border border-border"
          >
            <summary className="cursor-pointer rounded-lg px-3 py-2 text-sm font-semibold">
              {groupLabel}
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {count}/{ids.length}
              </span>
            </summary>
            <div className="grid gap-2 p-3 pt-1">
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={count === ids.length ? true : count > 0 ? 'indeterminate' : false}
                  onCheckedChange={(checked) => onSelect(ids, checked === true)}
                />
                {t('dev.agents.wizard.selectAll', { group: groupLabel })}
              </label>
              {entries.map(([scope, kind]) => (
                <div key={scope} className="grid gap-2 rounded-md border border-border p-2.5">
                  <label className="flex cursor-pointer items-start gap-2 text-sm">
                    <Checkbox
                      checked={selected.includes(scope)}
                      onCheckedChange={(checked) => onSelect([scope], checked === true)}
                      className="mt-0.5"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{t(`perm.${scope}.label`)}</span>
                      <span className="block text-xs text-muted-foreground">
                        {t(`perm.${scope}.desc`)}
                      </span>
                    </span>
                    <Pill tone="neutral">{t(`perm.kind.${kind}`)}</Pill>
                  </label>
                  {kind === 'outbound' && selected.includes(scope) && (
                    <p className="text-xs text-muted-foreground">
                      {t(
                        scope === 'esign:write'
                          ? 'dev.agents.wizard.esignScope'
                          : 'dev.agents.wizard.outboundScope',
                      )}
                    </p>
                  )}
                  {AGENT_WARNING_SCOPES.includes(scope) && selected.includes(scope) && (
                    <div className="grid gap-2 rounded bg-amber-500/10 p-2 text-xs">
                      <p>{t('dev.agents.wizard.sensitive')}</p>
                      <label className="flex cursor-pointer items-center gap-2">
                        <Checkbox
                          checked={confirmed.includes(scope)}
                          onCheckedChange={(checked) => onConfirm(scope, checked === true)}
                        />
                        {t('dev.agents.wizard.confirmScope')}
                        <span className="sr-only">{t(`perm.${scope}.label`)}</span>
                      </label>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </details>
        );
      })}
    </div>
  );
}
