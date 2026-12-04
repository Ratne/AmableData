import {
  AGENT_PRESETS,
  type AgentPreset,
  type Permission,
  type Role,
  ROLE_PERMISSIONS,
} from '@amable/core';
import { DashboardConfirmDialog } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@amable/ui/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@amable/ui/ui/tabs';
import { Textarea } from '@amable/ui/ui/textarea';
import { useState, type FormEvent } from 'react';
import { Facts } from '../../components/feature-kit';
import { useI18n } from '../../i18n';
import { formatDate } from '../../lib/dates';
import { useApiMutation } from '../../lib/feature-hooks';
import { isStepUpRequired } from '../../lib/step-up';
import { AgentConfiguration } from './agent-connection';
import { AgentKeyActivity } from './agent-key-activity';
import { ClassPicker, ExpiryPicker } from './agent-key-wizard';
import {
  agentErrorKey,
  agentKeyStatus,
  allowedAgentScopes,
  changedScopes,
  POLICY_CLASSES,
  presetScopes,
  scopesConfirmed,
  type ExpiryDays,
} from './agent-keys';
import { devKeys, useDevelopersApi, type AgentKeyFields, type ApiKey } from './api';
import { Pill } from './components';
import { PermissionPicker } from './permission-picker';

const tabs = ['summary', 'permissions', 'activity', 'configuration'] as const;

export function describePreset(key: ApiKey, creatorRole: Role | undefined): AgentPreset {
  if (creatorRole === undefined) return 'custom';
  const matches = (Object.keys(AGENT_PRESETS) as AgentPreset[]).filter((preset) => {
    const candidate = presetScopes(preset, ROLE_PERMISSIONS[creatorRole]);
    const enabled = POLICY_CLASSES.filter((risk) => key.policy?.[risk] === 'allow');
    const classes: readonly string[] = AGENT_PRESETS[preset].classes;
    return (
      candidate.length === key.scopes.length &&
      candidate.every((scope) => key.scopes.includes(scope)) &&
      enabled.length === classes.length &&
      enabled.every((risk) => classes.includes(risk)) &&
      !POLICY_CLASSES.some((risk) => key.policy?.[risk] === 'confirm')
    );
  });
  return matches.length === 1 ? matches[0]! : 'custom';
}

export function AgentKeyDetail({
  agentKey,
  address,
  permissions,
  creator,
}: {
  agentKey: ApiKey;
  address: string;
  permissions: readonly Permission[];
  creator?: { name: string; role: Role };
}) {
  const { t, formatLocale: locale } = useI18n();
  const { slug, api } = useDevelopersApi();
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const status = agentKeyStatus(agentKey);
  const revoke = useApiMutation(
    {
      mutationFn: () => api.apiKeys.revoke(agentKey.id),
      success: t('dev.agents.revoke.done'),
      onError: isStepUpRequired,
    },
    devKeys.apiKeys(slug),
    (translate, error) => translate(agentErrorKey(error)),
  );

  return (
    <>
      <Tabs defaultValue="summary">
        <TabsList className="grid h-auto w-full grid-cols-2 gap-1 sm:inline-flex sm:w-fit">
          {tabs.map((tab) => (
            <TabsTrigger key={tab} value={tab} className="h-auto min-h-9">
              {t(`dev.agents.detail.${tab}`)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="summary">
          <Card>
            <CardHeader>
              <CardTitle>{t('dev.agents.detail.summary')}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              {agentKey.description && (
                <p className="break-words text-sm">{agentKey.description}</p>
              )}
              <Facts
                rows={[
                  [
                    t('dev.agents.presetPermissions'),
                    `${t(`agentPreset.${describePreset(agentKey, creator?.role)}.label`)} · ${t('dev.apiKeys.scopeCount', { count: agentKey.scopes.length })}`,
                  ],
                  [t('dev.agents.status'), t(`dev.agents.status.${status}`)],
                  [
                    t('dev.agents.expires'),
                    agentKey.expiresAt === null
                      ? t('dev.never')
                      : formatDate(locale, agentKey.expiresAt),
                  ],
                  [t('dev.agents.creator'), creator?.name ?? '–'],
                ]}
              />
              {status === 'creator_inactive' && (
                <p className="rounded-md bg-amber-500/10 p-3 text-sm">
                  {t('dev.agents.detail.inactive')}
                </p>
              )}
              {status !== 'revoked' && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    onClick={() => setEditing(true)}
                    disabled={revoke.isPending}
                  >
                    {t('dev.agents.edit.open')}
                  </Button>
                  <Button
                    variant="destructive"
                    onClick={() => setConfirm(true)}
                    disabled={revoke.isPending}
                  >
                    {t(revoke.isPending ? 'common.loading' : 'dev.agents.revoke.action')}
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="permissions">
          <Card>
            <CardHeader>
              <CardTitle>{t('dev.agents.detail.classHeading')}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3">
              {(['read', 'write', ...POLICY_CLASSES] as const).map((risk) => {
                const mode =
                  risk === 'read' || risk === 'write'
                    ? 'byPermissions'
                    : agentKey.policy?.[risk] === 'allow'
                      ? 'allowed'
                      : agentKey.policy?.[risk] === 'confirm'
                        ? 'confirm'
                        : 'denied';
                return (
                  <div
                    key={risk}
                    className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-2 text-sm"
                  >
                    <div>
                      <p className="font-medium">{t(`risk.${risk}.label`)}</p>
                      <p className="text-muted-foreground">{t(`risk.${risk}.desc`)}</p>
                    </div>
                    <Pill tone={mode === 'allowed' ? 'success' : 'neutral'}>
                      {t(`dev.agents.detail.${mode}`)}
                    </Pill>
                  </div>
                );
              })}
              <ul className="grid gap-1 text-sm sm:grid-cols-2">
                {agentKey.scopes.map((scope) => (
                  <li key={scope}>{t(`perm.${scope}.label`)}</li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="activity">
          <AgentKeyActivity id={agentKey.id} />
        </TabsContent>
        <TabsContent value="configuration">
          <AgentConfiguration address={address} />
        </TabsContent>
      </Tabs>
      {editing && (
        <EditAgentKey
          agentKey={agentKey}
          permissions={permissions}
          onClose={() => setEditing(false)}
        />
      )}
      <DashboardConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('dev.agents.revoke.title')}
        description={t('dev.agents.revoke.body')}
        cancelLabel={t('common.cancel')}
        confirmLabel={t('dev.agents.revoke.action')}
        tone="danger"
        onConfirm={() => revoke.mutate(undefined)}
      />
    </>
  );
}

function EditAgentKey({
  agentKey,
  permissions,
  onClose,
}: {
  agentKey: ApiKey;
  permissions: readonly Permission[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { slug, api } = useDevelopersApi();
  const [name, setName] = useState(agentKey.name);
  const [description, setDescription] = useState(agentKey.description ?? '');
  const [scopes, setScopes] = useState(agentKey.scopes);
  const [confirmed, setConfirmed] = useState(agentKey.scopes);
  const [policy, setPolicy] = useState(agentKey.policy ?? {});
  const [expiry, setExpiry] = useState<ExpiryDays | null>();
  const [error, setError] = useState<ReturnType<typeof agentErrorKey> | null>(null);
  const available = allowedAgentScopes([...new Set([...permissions, ...agentKey.scopes])]);
  const update = useApiMutation(
    {
      mutationFn: (fields: Partial<AgentKeyFields>) => api.apiKeys.update(agentKey.id, fields),
      success: t('dev.agents.edit.saved'),
      onSuccess: onClose,
      onError: (reason) => {
        if (!isStepUpRequired(reason)) setError(agentErrorKey(reason));
        return true;
      },
    },
    devKeys.apiKeys(slug),
    (translate, reason) => translate(agentErrorKey(reason)),
  );

  const patch: Partial<AgentKeyFields> = {};
  if (agentKey.name !== name.trim()) patch.name = name.trim();
  if (agentKey.description !== (description.trim() || null))
    patch.description = description.trim() || null;
  if (
    scopes.length !== agentKey.scopes.length ||
    scopes.some((scope) => !agentKey.scopes.includes(scope))
  )
    patch.scopes = scopes;
  if (expiry !== undefined) patch.expires_in_days = expiry;
  if (
    POLICY_CLASSES.some((risk) => (policy[risk] ?? 'deny') !== (agentKey.policy?.[risk] ?? 'deny'))
  )
    patch.policy = policy;
  const valid =
    name.trim() !== '' &&
    scopes.length > 0 &&
    scopesConfirmed(scopes, confirmed) &&
    Object.keys(patch).length > 0;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || update.isPending) return;
    setError(null);
    update.mutate(patch);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !update.isPending) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[85dvh] max-w-2xl overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>{t('dev.agents.edit.title')}</DialogTitle>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit}>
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
          <ExpiryPicker value={expiry} onChange={setExpiry} keep />
          <ClassPicker scopes={scopes} policy={policy} onChange={setPolicy} />
          <PermissionPicker
            selected={scopes}
            available={available}
            confirmed={confirmed}
            onSelect={(ids, checked) => {
              setScopes((current) =>
                changedScopes(
                  current,
                  ids.filter((id) => !checked || permissions.includes(id)),
                  checked,
                ),
              );
              if (!checked) setConfirmed((current) => changedScopes(current, ids, false));
            }}
            onConfirm={(scope, checked) =>
              setConfirmed((current) => changedScopes(current, [scope], checked))
            }
          />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {t(error)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={update.isPending}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!valid || update.isPending}>
              {t(update.isPending ? 'common.loading' : 'common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
