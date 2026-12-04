import { AGENT_PRESETS, type AgentPreset, type Permission } from '@amable/core';
import { Button } from '@amable/ui/ui/button';
import { Checkbox } from '@amable/ui/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { Textarea } from '@amable/ui/ui/textarea';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n';
import {
  agentErrorKey,
  allowedAgentScopes,
  changedScopes,
  DEFAULT_EXPIRY,
  EXPIRY_DAYS,
  hasClassScope,
  POLICY_CLASSES,
  presetScopes,
  scopesConfirmed,
  type AgentPolicy,
  type ExpiryDays,
} from './agent-keys';
import type { AgentKeyFields } from './api';
import { PermissionPicker } from './permission-picker';

const steps = ['name', 'preset', 'permissions', 'classes', 'expiry', 'summary'] as const;

export function ClassPicker({
  policy,
  scopes,
  onChange,
}: {
  policy: AgentPolicy;
  scopes: readonly Permission[];
  onChange: (policy: AgentPolicy) => void;
}) {
  const { t } = useI18n();
  return (
    <fieldset className="grid gap-3">
      <legend className="font-semibold">{t('dev.agents.wizard.classTitle')}</legend>
      <p className="text-sm text-muted-foreground">{t('dev.agents.wizard.classHint')}</p>
      {POLICY_CLASSES.map((risk) => {
        const checked = policy[risk] === 'allow' || policy[risk] === 'confirm';
        return (
          <label key={risk} className="flex cursor-pointer items-start gap-2 text-sm">
            <Checkbox
              checked={checked}
              className="mt-0.5"
              onCheckedChange={(next) =>
                onChange({ ...policy, [risk]: next === true ? 'allow' : 'deny' })
              }
            />
            <span>
              <span className="block font-medium">{t(`risk.${risk}.label`)}</span>
              <span className="block text-muted-foreground">{t(`risk.${risk}.desc`)}</span>
              {checked && !hasClassScope(risk, scopes) && (
                <span className="block text-amber-800 dark:text-amber-300">
                  {t('dev.agents.wizard.missingScope')}
                </span>
              )}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

export function ExpiryPicker({
  value,
  onChange,
  keep = false,
}: {
  value: ExpiryDays | null | undefined;
  onChange: (value: ExpiryDays | null | undefined) => void;
  keep?: boolean;
}) {
  const { t } = useI18n();
  return (
    <fieldset className="grid gap-2">
      <legend className="font-semibold">{t('dev.agents.wizard.expiry')}</legend>
      {[...(keep ? [undefined] : []), ...EXPIRY_DAYS, null].map((days) => (
        <label key={String(days)} className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="radio"
            name="expiry"
            checked={value === days}
            onChange={() => onChange(days)}
          />
          {days === undefined
            ? t('dev.agents.edit.keepExpiry')
            : days === null
              ? t('dev.agents.wizard.noExpiry')
              : t('dev.agents.wizard.days', { count: days })}
        </label>
      ))}
    </fieldset>
  );
}

export function AgentKeyWizard({
  permissions,
  onClose,
  onCreate,
}: {
  permissions: readonly Permission[];
  onClose: () => void;
  onCreate: (fields: AgentKeyFields) => Promise<void>;
}) {
  const { t, formatLocale: locale } = useI18n();
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [preset, setPreset] = useState<AgentPreset>('drafts');
  const [scopes, setScopes] = useState(() => presetScopes('drafts', permissions));
  const [confirmed, setConfirmed] = useState<Permission[]>([]);
  const [policy, setPolicy] = useState<AgentPolicy>({});
  const [expiry, setExpiry] = useState<ExpiryDays | null>(DEFAULT_EXPIRY);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ReturnType<typeof agentErrorKey> | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const available = allowedAgentScopes(permissions);
  const effective = scopes.filter((scope) => available.includes(scope));
  useEffect(() => {
    heading.current?.focus();
  }, [step]);

  function choosePreset(next: AgentPreset) {
    setPreset(next);
    setScopes(presetScopes(next, permissions));
    setConfirmed([]);
    setPolicy(Object.fromEntries(AGENT_PRESETS[next].classes.map((risk) => [risk, 'allow'])));
  }

  function selectScopes(ids: readonly Permission[], checked: boolean) {
    setScopes((current) => changedScopes(current, ids, checked));
    if (!checked) setConfirmed((current) => changedScopes(current, ids, false));
  }

  const validScopes = effective.length > 0 && scopesConfirmed(effective, confirmed);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || (step === 0 && name.trim() === '') || (step === 2 && !validScopes)) return;
    if (step < steps.length - 1) {
      setStep((current) => current + 1);
      return;
    }
    if (!validScopes || name.trim() === '') return;
    setError(null);
    setPending(true);
    try {
      await onCreate({
        name: name.trim(),
        description: description.trim() || null,
        scopes: effective,
        expires_in_days: expiry,
        policy,
      });
    } catch (reason) {
      setError(agentErrorKey(reason));
    } finally {
      setPending(false);
    }
  }

  const enabled = POLICY_CLASSES.filter((risk) => policy[risk] === 'allow');
  const disabled = POLICY_CLASSES.filter((risk) => policy[risk] !== 'allow');
  const formatClasses = (classes: typeof enabled) =>
    new Intl.ListFormat(locale).format(classes.map((risk) => t(`risk.${risk}.label`)));
  const current = steps[step]!;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[85dvh] max-w-2xl overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>{t('dev.agents.new')}</DialogTitle>
        </DialogHeader>
        <ol className="grid grid-cols-6 gap-1 text-center text-xs">
          {steps.map((label, index) => (
            <li
              key={label}
              aria-current={index === step ? 'step' : undefined}
              className={
                index === step ? 'rounded bg-muted p-1 font-semibold' : 'p-1 text-muted-foreground'
              }
            >
              <span className="sm:hidden" aria-hidden>
                {index + 1}
              </span>
              <span className="max-sm:sr-only">{t(`dev.agents.wizard.${label}`)}</span>
            </li>
          ))}
        </ol>
        <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
          <h2 ref={heading} tabIndex={-1} className="font-semibold outline-none">
            {t(`dev.agents.wizard.${current}`)}
          </h2>
          {current === 'name' && (
            <>
              <label className="grid gap-1 text-sm font-medium">
                {t('dev.agents.wizard.name')}
                <Input
                  required
                  maxLength={80}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm font-medium">
                {t('dev.agents.wizard.description')}
                <Textarea
                  maxLength={500}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </label>
            </>
          )}
          {current === 'preset' && (
            <fieldset className="grid gap-2 sm:grid-cols-2">
              <legend className="mb-2 text-sm">{t('dev.agents.wizard.choosePreset')}</legend>
              {(Object.keys(AGENT_PRESETS) as AgentPreset[]).map((choice) => (
                <label
                  key={choice}
                  className="flex cursor-pointer items-start gap-2 rounded-md border border-border p-2.5 text-sm"
                >
                  <input
                    type="radio"
                    name="preset"
                    className="mt-1"
                    checked={preset === choice}
                    onChange={() => choosePreset(choice)}
                  />
                  <span>
                    <span className="block font-medium">
                      {t(`agentPreset.${choice}.label`)}
                      {choice === 'drafts' && ` · ${t('dev.agents.wizard.recommended')}`}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {t(`agentPreset.${choice}.desc`)}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {current === 'permissions' && (
            <PermissionPicker
              available={available}
              selected={effective}
              confirmed={confirmed}
              onSelect={selectScopes}
              onConfirm={(scope, checked) =>
                setConfirmed((before) => changedScopes(before, [scope], checked))
              }
            />
          )}
          {current === 'classes' && (
            <ClassPicker policy={policy} scopes={effective} onChange={setPolicy} />
          )}
          {current === 'expiry' && (
            <ExpiryPicker
              value={expiry}
              onChange={(days) => setExpiry(days === undefined ? DEFAULT_EXPIRY : days)}
            />
          )}
          {current === 'summary' && (
            <div className="grid gap-2 text-sm">
              <p>
                <strong>{name.trim()}</strong> · {t(`agentPreset.${preset}.label`)} ·{' '}
                {expiry === null
                  ? t('dev.agents.wizard.noExpiry')
                  : t('dev.agents.wizard.days', { count: expiry })}
              </p>
              {preset === 'drafts' &&
                ['templates:write', 'pages:write'].every((scope) =>
                  effective.includes(scope as Permission),
                ) && <p>{t('dev.agents.wizard.draftSummary')}</p>}
              <p>
                {enabled.length > 0
                  ? t('dev.agents.wizard.allowed', { classes: formatClasses(enabled) })
                  : t('dev.agents.wizard.noClasses')}
              </p>
              <p>{t('dev.agents.wizard.selection', { count: effective.length })}</p>
              {disabled.length > 0 && (
                <p>{t('dev.agents.wizard.denied', { classes: formatClasses(disabled) })}</p>
              )}
              <div className="grid gap-2 rounded-md bg-amber-500/10 p-3">
                <p>{t('dev.agents.wizard.creatorWarning')}</p>
                <p>{t('dev.agents.wizard.providerWarning')}</p>
              </div>
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {t(error)}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => (step === 0 ? onClose() : setStep(step - 1))}
            >
              {t(step === 0 ? 'common.cancel' : 'common.back')}
            </Button>
            <Button
              type="submit"
              disabled={
                pending ||
                (step === 0 && name.trim() === '') ||
                ((current === 'permissions' || current === 'summary') && !validScopes)
              }
            >
              {t(
                pending
                  ? 'common.loading'
                  : current === 'summary'
                    ? 'dev.apiKeys.create'
                    : 'common.continue',
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
