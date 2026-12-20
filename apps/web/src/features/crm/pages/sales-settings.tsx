import type {
  CreateSalesGroupInput,
  SalesGroup,
  SalesSettings,
  UpdateSalesSettingsInput,
  SalesCallOutcome,
  SalesFollowUpRule,
  SalesFollowUpRulesPage,
  UpdateSalesFollowUpRulesInput,
} from '@amable/api-types';
import { usePageChrome } from '@amable/ui';
import { Badge } from '@amable/ui/ui/badge';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Label } from '@amable/ui/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { useQuery } from '@tanstack/react-query';
import { Plus, Settings2, Users } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useI18n } from '../../../i18n';
import { crmKeys, useCrm, useCrmMutation, usePermissions } from '../api/hooks';
import { ErrorNotice } from '../components/states';

const FOLLOW_UP_OUTCOMES: SalesCallOutcome[] = [
  'answered',
  'callback',
  'no_answer',
  'voicemail',
  'busy',
  'invalid_number',
];

function followUpOutcomeKey(outcome: SalesCallOutcome) {
  return (
    {
      answered: 'sales.followUp.outcome.answered',
      callback: 'sales.followUp.outcome.callback',
      no_answer: 'sales.followUp.outcome.no_answer',
      voicemail: 'sales.followUp.outcome.voicemail',
      busy: 'sales.followUp.outcome.busy',
      invalid_number: 'sales.followUp.outcome.invalid_number',
    } as const
  )[outcome];
}

function FollowUpRulesEditor({ canEdit }: { canEdit: boolean }) {
  const { t } = useI18n();
  const { slug, api } = useCrm();
  const pipelines = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'pipelines'],
    queryFn: () => api.sales.pipelines.list(),
  });
  const config = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'follow-up-rules'],
    queryFn: () => api.sales.followUp.list(),
  });
  const [selectedPipeline, setSelectedPipeline] = useState('');
  const [rules, setRules] = useState<SalesFollowUpRule[]>([]);
  const [schedule, setSchedule] = useState<SalesFollowUpRulesPage['schedule']>({
    working_days: [1, 2, 3, 4, 5],
    day_start: '09:00',
    day_end: '18:00',
    holidays: [],
  });
  const [version, setVersion] = useState(0);
  const update = useCrmMutation({
    mutationFn: (input: UpdateSalesFollowUpRulesInput) => api.sales.followUp.update(input),
    success: t('sales.followUp.saved'),
    onSuccess: (saved) => {
      setRules(saved.data);
      setSchedule(saved.schedule);
      setVersion(saved.version);
    },
  });
  const pipelineRows = pipelines.data?.data ?? [];
  useEffect(() => {
    if (pipelineRows.length > 0 && !pipelineRows.some(({ id }) => id === selectedPipeline)) {
      setSelectedPipeline(
        pipelineRows.find(({ is_default }) => is_default)?.id ?? pipelineRows[0]!.id,
      );
    }
  }, [pipelineRows, selectedPipeline]);
  useEffect(() => {
    if (!config.data || pipelineRows.length === 0) return;
    const saved = new Map(
      config.data.data.map((rule) => [`${rule.pipeline_id}:${rule.outcome}`, rule]),
    );
    setRules(
      pipelineRows.flatMap((pipeline) =>
        FOLLOW_UP_OUTCOMES.map(
          (outcome) =>
            saved.get(`${pipeline.id}:${outcome}`) ?? {
              pipeline_id: pipeline.id,
              outcome,
              enabled: false,
              task_title: t(followUpOutcomeKey(outcome)),
              task_type: 'call',
              delay_minutes: 0,
              version: 1,
            },
        ),
      ),
    );
    setSchedule(config.data.schedule);
    setVersion(config.data.version);
  }, [config.data, pipelineRows, t]);
  const selectedRules = rules.filter((rule) => rule.pipeline_id === selectedPipeline);
  const updateRule = (outcome: SalesCallOutcome, patch: Partial<SalesFollowUpRule>) => {
    setRules((current) =>
      current.map((rule) =>
        rule.pipeline_id === selectedPipeline && rule.outcome === outcome
          ? { ...rule, ...patch }
          : rule,
      ),
    );
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!canEdit) return;
    update.mutate({
      rules: rules.map(({ version: _version, ...rule }) => rule),
      schedule,
      version,
    });
  };

  return (
    <section className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
      <header>
        <h2 className="font-semibold">{t('sales.followUp.title')}</h2>
      </header>
      {config.isPending || pipelines.isPending ? (
        <div className="h-28 animate-pulse rounded-md bg-muted/40" aria-busy="true" />
      ) : config.isError ? (
        <ErrorNotice error={config.error} />
      ) : pipelines.isError ? (
        <ErrorNotice error={pipelines.error} />
      ) : pipelineRows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('sales.settings.empty')}</p>
      ) : (
        <form onSubmit={save} className="grid gap-5">
          <div className="grid gap-1.5 sm:max-w-sm">
            <Label htmlFor="sales-follow-up-pipeline">{t('sales.followUp.pipeline')}</Label>
            <select
              id="sales-follow-up-pipeline"
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
              value={selectedPipeline}
              onChange={(event) => setSelectedPipeline(event.target.value)}
            >
              {pipelineRows.map((pipeline) => (
                <option key={pipeline.id} value={pipeline.id}>
                  {pipeline.name}
                </option>
              ))}
            </select>
          </div>
          <ul className="divide-y rounded-lg border">
            {selectedRules.map((rule) => (
              <li
                key={rule.outcome}
                className="grid gap-3 p-3 lg:grid-cols-[12rem_minmax(0,1fr)_10rem_9rem_auto] lg:items-end"
              >
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    disabled={!canEdit}
                    onChange={(event) =>
                      updateRule(rule.outcome, { enabled: event.target.checked })
                    }
                  />
                  {t(followUpOutcomeKey(rule.outcome))}
                </label>
                <div className="grid gap-1.5">
                  <Label htmlFor={`sales-follow-up-title-${rule.outcome}`}>
                    {t('sales.followUp.taskTitle')}
                  </Label>
                  <Input
                    id={`sales-follow-up-title-${rule.outcome}`}
                    value={rule.task_title}
                    maxLength={255}
                    disabled={!canEdit}
                    onChange={(event) =>
                      updateRule(rule.outcome, { task_title: event.target.value })
                    }
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`sales-follow-up-type-${rule.outcome}`}>
                    {t('sales.followUp.taskType')}
                  </Label>
                  <select
                    id={`sales-follow-up-type-${rule.outcome}`}
                    className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                    value={rule.task_type}
                    disabled={!canEdit}
                    onChange={(event) =>
                      updateRule(rule.outcome, {
                        task_type: event.target.value as SalesFollowUpRule['task_type'],
                      })
                    }
                  >
                    {(
                      [
                        ['call', 'sales.call.taskType.call'],
                        ['todo', 'sales.call.taskType.todo'],
                        ['email', 'sales.call.taskType.email'],
                        ['meeting', 'sales.call.taskType.meeting'],
                        ['other', 'sales.call.taskType.other'],
                      ] as const
                    ).map(([type, label]) => (
                      <option key={type} value={type}>
                        {t(label)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`sales-follow-up-delay-${rule.outcome}`}>
                    {t('sales.followUp.delay')}
                  </Label>
                  <Input
                    id={`sales-follow-up-delay-${rule.outcome}`}
                    type="number"
                    min={0}
                    max={525600}
                    step={15}
                    value={rule.delay_minutes}
                    disabled={!canEdit || !rule.enabled}
                    onChange={(event) =>
                      updateRule(rule.outcome, { delay_minutes: Number(event.target.value) || 0 })
                    }
                  />
                </div>
              </li>
            ))}
          </ul>
          <fieldset
            disabled={!canEdit}
            className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2 lg:grid-cols-4"
          >
            <legend className="px-1 text-sm font-medium">{t('sales.followUp.days')}</legend>
            <div className="flex flex-wrap gap-3 sm:col-span-2 lg:col-span-4">
              {([1, 2, 3, 4, 5, 6, 7] as const).map((day) => (
                <label key={day} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={schedule.working_days.includes(day)}
                    onChange={(event) =>
                      setSchedule((current) => ({
                        ...current,
                        working_days: event.target.checked
                          ? [...current.working_days, day].sort()
                          : current.working_days.filter((value) => value !== day),
                      }))
                    }
                  />
                  {t(`sales.followUp.day.${day}` as const)}
                </label>
              ))}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="sales-follow-up-start">{t('sales.followUp.start')}</Label>
              <Input
                id="sales-follow-up-start"
                type="time"
                value={schedule.day_start}
                onChange={(event) =>
                  setSchedule((current) => ({ ...current, day_start: event.target.value }))
                }
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="sales-follow-up-end">{t('sales.followUp.end')}</Label>
              <Input
                id="sales-follow-up-end"
                type="time"
                value={schedule.day_end}
                onChange={(event) =>
                  setSchedule((current) => ({ ...current, day_end: event.target.value }))
                }
              />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="sales-follow-up-holidays">{t('sales.followUp.holidays')}</Label>
              <Input
                id="sales-follow-up-holidays"
                value={schedule.holidays.join(', ')}
                onChange={(event) =>
                  setSchedule((current) => ({
                    ...current,
                    holidays: event.target.value
                      .split(',')
                      .map((date) => date.trim())
                      .filter(Boolean),
                  }))
                }
              />
            </div>
          </fieldset>
          {canEdit ? (
            <div>
              <Button type="submit" disabled={update.isPending || rules.length === 0}>
                {t('sales.followUp.save')}
              </Button>
            </div>
          ) : null}
        </form>
      )}
    </section>
  );
}

type GroupMemberInput = CreateSalesGroupInput['members'][number];

function memberInput(member: SalesGroup['members'][number]): GroupMemberInput {
  return {
    user_id: member.user_id,
    member_role: member.member_role,
    active: member.active,
    round_robin: member.round_robin,
    position: member.position,
  };
}

function GroupEditor({
  group,
  canManage,
  availableMembers,
  onClose,
}: {
  group: SalesGroup;
  canManage: boolean;
  availableMembers: Array<{ id: string; name: string | null }>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { slug, api } = useCrm();
  const mayEdit = canManage;
  const [name, setName] = useState(group.name);
  const [mode, setMode] = useState(group.mode);
  const [enabled, setEnabled] = useState(group.enabled);
  const [members, setMembers] = useState(group.members.map(memberInput));
  const [addMemberId, setAddMemberId] = useState('');
  const query = useCrmMutation({
    mutationFn: (input: Parameters<typeof api.sales.groups.update>[1]) =>
      api.sales.groups.update(group.id, input),
    success: t('common.save'),
    onSuccess: onClose,
  });
  const addedIds = new Set(members.map((member) => member.user_id));
  const candidates = availableMembers.filter((member) => !addedIds.has(member.id));

  const setMember = (userIdToUpdate: string, patch: Partial<GroupMemberInput>) => {
    setMembers((current) =>
      current.map((member) =>
        member.user_id === userIdToUpdate ? { ...member, ...patch } : member,
      ),
    );
  };

  const addMember = () => {
    if (!addMemberId || addedIds.has(addMemberId)) return;
    setMembers((current) => [
      ...current,
      {
        user_id: addMemberId,
        member_role: 'seller',
        active: true,
        round_robin: true,
        position: current.length,
      },
    ]);
    setAddMemberId('');
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!mayEdit || name.trim() === '') return;
    query.mutate({
      name: name.trim(),
      mode,
      enabled,
      version: group.version,
      members,
    });
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl">
        <form onSubmit={save} className="grid gap-5">
          <DialogHeader>
            <DialogTitle>{group.name}</DialogTitle>
            <DialogDescription>{t('sales.settings.members')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="sales-group-name">{t('sales.settings.groupName')}</Label>
              <Input
                id="sales-group-name"
                value={name}
                disabled={!mayEdit}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="sales-group-mode">{t('sales.settings.mode')}</Label>
              <select
                id="sales-group-mode"
                className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                value={mode}
                disabled={!mayEdit}
                onChange={(event) => setMode(event.target.value as SalesGroup['mode'])}
              >
                <option value="round_robin">{t('sales.settings.roundRobin')}</option>
                <option value="manual">{t('sales.settings.manual')}</option>
                <option value="queue">{t('sales.settings.queue')}</option>
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input
                type="checkbox"
                checked={enabled}
                disabled={!mayEdit}
                onChange={(event) => setEnabled(event.target.checked)}
              />
              {t('sales.settings.enabledGroup')}
            </label>
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold">{t('sales.settings.members')}</h3>
            {members.length === 0 ? (
              <p className="rounded-md border px-3 py-4 text-sm text-muted-foreground">
                {t('sales.settings.empty')}
              </p>
            ) : (
              <ul className="divide-y rounded-md border">
                {members.map((member) => {
                  const person = group.members.find(({ user_id }) => user_id === member.user_id);
                  const candidate = availableMembers.find(({ id }) => id === member.user_id);
                  return (
                    <li
                      key={member.user_id}
                      className="grid gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_8rem_6rem_auto_auto_auto] sm:items-center"
                    >
                      <span className="min-w-0 truncate text-sm">
                        {candidate?.name ?? person?.name ?? member.user_id}
                      </span>
                      <select
                        aria-label={`${t('sales.settings.manager')} / ${t('sales.settings.seller')}`}
                        className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                        value={member.member_role}
                        disabled={!mayEdit}
                        onChange={(event) =>
                          setMember(member.user_id, {
                            member_role: event.target.value as GroupMemberInput['member_role'],
                          })
                        }
                      >
                        <option value="seller">{t('sales.settings.seller')}</option>
                        <option value="manager">{t('sales.settings.manager')}</option>
                      </select>
                      <label className="flex items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={member.active}
                          disabled={!mayEdit}
                          onChange={(event) =>
                            setMember(member.user_id, { active: event.target.checked })
                          }
                        />
                        {t('sales.settings.active')}
                      </label>
                      <label className="flex items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={member.round_robin}
                          disabled={!mayEdit || member.member_role !== 'seller'}
                          onChange={(event) =>
                            setMember(member.user_id, { round_robin: event.target.checked })
                          }
                        />
                        {t('sales.settings.takeTurns')}
                      </label>
                      <Input
                        aria-label={t('sales.settings.position')}
                        className="w-20"
                        type="number"
                        min={0}
                        max={10_000}
                        value={member.position}
                        disabled={!mayEdit}
                        onChange={(event) =>
                          setMember(member.user_id, { position: Number(event.target.value) || 0 })
                        }
                      />
                      {canManage ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setMembers((current) =>
                              current.filter((entry) => entry.user_id !== member.user_id),
                            )
                          }
                        >
                          {t('crm.common.remove')}
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {canManage && candidates.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                <select
                  aria-label={t('sales.settings.addMember')}
                  className="h-9 min-w-48 rounded-md border border-input bg-background px-3 text-sm"
                  value={addMemberId}
                  onChange={(event) => setAddMemberId(event.target.value)}
                >
                  <option value="">{t('sales.settings.addMember')}</option>
                  {candidates.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name ?? member.id}
                    </option>
                  ))}
                </select>
                <Button type="button" variant="outline" onClick={addMember} disabled={!addMemberId}>
                  <Plus aria-hidden="true" /> {t('sales.settings.addMember')}
                </Button>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            {mayEdit ? (
              <Button type="submit" disabled={query.isPending || name.trim() === ''}>
                {t('sales.settings.saveGroup')}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function SalesSettingsPage() {
  const { t } = useI18n();
  const { slug, api } = useCrm();
  const { can } = usePermissions();
  const canManage = can('sales:manage');
  const settings = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'settings'],
    queryFn: () => api.sales.settings.get(),
  });
  const groups = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'groups'],
    queryFn: () => api.sales.groups.list(),
  });
  const members = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'members'],
    queryFn: () => api.sales.members.list(),
    enabled: canManage,
  });
  const [draft, setDraft] = useState<UpdateSalesSettingsInput | null>(null);
  const [editing, setEditing] = useState<SalesGroup | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const updateSettings = useCrmMutation({
    mutationFn: (input: UpdateSalesSettingsInput) => api.sales.settings.update(input),
    success: t('sales.settings.save'),
    onSuccess: (saved) => setDraft(settingsDraft(saved)),
  });
  const createGroup = useCrmMutation({
    mutationFn: (input: CreateSalesGroupInput) => api.sales.groups.create(input),
    success: t('sales.settings.saveGroup'),
    onSuccess: () => setCreateOpen(false),
  });
  useEffect(() => {
    if (settings.data !== undefined) setDraft(settingsDraft(settings.data));
  }, [settings.data]);
  usePageChrome({ title: t('sales.settings.title') });

  const groupRows = groups.data?.data ?? [];
  const candidateMembers = members.data?.data ?? [];
  const availableGroups = useMemo(() => groupRows.filter(({ enabled }) => enabled), [groupRows]);
  const canEditFollowUp = canManage;

  const saveSettings = (event: FormEvent) => {
    event.preventDefault();
    if (!canManage || settings.data === undefined || draft === null) return;
    updateSettings.mutate({
      enabled: draft.enabled,
      time_zone: draft.time_zone,
      default_group_id: draft.default_group_id,
      recordings_enabled: draft.recordings_enabled,
      recordings_policy_reference: draft.recordings_policy_reference,
      recordings_retention_days: draft.recordings_retention_days,
      version: settings.data.version,
    });
  };

  const openNewGroup = () => {
    if (canManage) setCreateOpen(true);
  };

  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('sales.settings.title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('sales.settings.membersOnly')}</p>
        </div>
        {canManage ? (
          <Button type="button" onClick={openNewGroup}>
            <Plus aria-hidden="true" /> {t('sales.settings.newGroup')}
          </Button>
        ) : null}
      </header>

      <section className="rounded-lg border bg-card p-4 sm:p-5">
        <h2 className="mb-4 flex items-center gap-2 font-semibold">
          <Settings2 className="size-4" aria-hidden="true" /> {t('sales.settings.title')}
        </h2>
        {settings.isPending ? (
          <div className="h-24 animate-pulse rounded-md bg-muted/40" aria-busy="true" />
        ) : settings.isError ? (
          <ErrorNotice error={settings.error} />
        ) : draft ? (
          <form onSubmit={saveSettings} className="grid gap-4 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input
                type="checkbox"
                checked={draft.enabled === true}
                disabled={!canManage}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, enabled: event.target.checked } : current,
                  )
                }
              />
              {t('sales.settings.enabled')}
            </label>
            <div className="grid gap-1.5">
              <Label htmlFor="sales-time-zone">{t('sales.settings.timeZone')}</Label>
              <Input
                id="sales-time-zone"
                value={draft.time_zone ?? 'Europe/Rome'}
                disabled={!canManage}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, time_zone: event.target.value } : current,
                  )
                }
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="sales-default-group">{t('sales.settings.defaultGroup')}</Label>
              <select
                id="sales-default-group"
                className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                value={draft.default_group_id ?? ''}
                disabled={!canManage}
                onChange={(event) =>
                  setDraft((current) =>
                    current
                      ? { ...current, default_group_id: event.target.value || null }
                      : current,
                  )
                }
              >
                <option value="">{t('sales.settings.defaultGroup')}</option>
                {availableGroups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input
                type="checkbox"
                checked={draft.recordings_enabled === true}
                disabled={!canManage || !draft.recordings_policy_reference?.trim()}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, recordings_enabled: event.target.checked } : current,
                  )
                }
              />
              {t('sales.settings.recordingsEnabled')}
            </label>
            <div className="grid gap-1.5">
              <Label htmlFor="sales-recordings-policy">
                {t('sales.settings.recordingsPolicy')}
              </Label>
              <Input
                id="sales-recordings-policy"
                value={draft.recordings_policy_reference ?? ''}
                maxLength={200}
                disabled={!canManage}
                onChange={(event) =>
                  setDraft((current) =>
                    current
                      ? { ...current, recordings_policy_reference: event.target.value || null }
                      : current,
                  )
                }
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="sales-recordings-retention">
                {t('sales.settings.recordingsRetention')}
              </Label>
              <Input
                id="sales-recordings-retention"
                type="number"
                min={1}
                max={365}
                value={draft.recordings_retention_days ?? 30}
                disabled={!canManage}
                onChange={(event) =>
                  setDraft((current) =>
                    current
                      ? { ...current, recordings_retention_days: Number(event.target.value) || 30 }
                      : current,
                  )
                }
              />
            </div>
            {canManage ? (
              <div className="sm:col-span-2">
                <Button type="submit" disabled={updateSettings.isPending}>
                  {t('sales.settings.save')}
                </Button>
              </div>
            ) : null}
          </form>
        ) : null}
      </section>

      {canManage || can('sales:write') ? <FollowUpRulesEditor canEdit={canEditFollowUp} /> : null}

      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Users className="size-4" aria-hidden="true" />
          <h2 className="font-semibold">{t('sales.settings.members')}</h2>
        </div>
        {groups.isPending ? (
          <div className="h-24 animate-pulse rounded-lg border bg-muted/40" aria-busy="true" />
        ) : groups.isError ? (
          <ErrorNotice error={groups.error} />
        ) : groupRows.length === 0 ? (
          <p className="rounded-lg border bg-card p-5 text-sm text-muted-foreground">
            {t('sales.settings.empty')}
          </p>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {groupRows.map((group) => {
              return (
                <li key={group.id}>
                  <article className="flex h-full flex-col gap-3 rounded-lg border bg-card p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="truncate font-medium">{group.name}</h3>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {t(
                            `sales.settings.${group.mode === 'round_robin' ? 'roundRobin' : group.mode}`,
                          )}
                          {' · '}
                          {group.members.filter((member) => member.active).length}
                        </p>
                      </div>
                      <Badge variant={group.enabled ? 'secondary' : 'outline'}>
                        {group.enabled
                          ? t('sales.settings.enabledGroup')
                          : t('sales.settings.disabledGroup')}
                      </Badge>
                    </div>
                    <ul className="space-y-1 text-sm text-muted-foreground">
                      {group.members
                        .slice()
                        .sort((a, b) => a.position - b.position)
                        .map((member) => (
                          <li key={member.user_id} className="flex justify-between gap-3">
                            <span className="truncate">{member.name ?? member.user_id}</span>
                            <span>{t(`sales.settings.${member.member_role}`)}</span>
                          </li>
                        ))}
                    </ul>
                    {canManage ? (
                      <div className="mt-auto flex justify-end">
                        <Button type="button" variant="outline" onClick={() => setEditing(group)}>
                          {t('crm.common.edit')}
                        </Button>
                      </div>
                    ) : null}
                  </article>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {editing ? (
        <GroupEditor
          key={`${editing.id}:${editing.version}`}
          group={editing}
          canManage={canManage}
          availableMembers={candidateMembers}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {canManage ? (
        <CreateGroupDialog
          open={createOpen}
          members={candidateMembers}
          onClose={() => setCreateOpen(false)}
          onCreate={(input) => createGroup.mutate(input)}
          pending={createGroup.isPending}
        />
      ) : null}
    </main>
  );
}

function settingsDraft(settings: SalesSettings): UpdateSalesSettingsInput {
  return {
    version: settings.version,
    enabled: settings.enabled,
    default_group_id: settings.default_group_id,
    time_zone: settings.time_zone,
    recordings_enabled: settings.recordings_enabled,
    recordings_policy_reference: settings.recordings_policy_reference,
    recordings_retention_days: settings.recordings_retention_days,
  };
}

function CreateGroupDialog({
  open,
  members,
  pending,
  onClose,
  onCreate,
}: {
  open: boolean;
  members: Array<{ id: string; name: string | null }>;
  pending: boolean;
  onClose: () => void;
  onCreate: (input: CreateSalesGroupInput) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [mode, setMode] = useState<SalesGroup['mode']>('round_robin');
  const [selected, setSelected] = useState<Record<string, 'seller' | 'manager'>>({});

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() === '') return;
    onCreate({
      name: name.trim(),
      mode,
      members: members
        .filter((member) => selected[member.id] !== undefined)
        .map((member, position) => ({
          user_id: member.id,
          member_role: selected[member.id] ?? 'seller',
          active: true,
          round_robin: true,
          position,
        })),
    });
  };

  return (
    <Dialog open={open} onOpenChange={(value) => (value ? undefined : onClose())}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('sales.settings.newGroup')}</DialogTitle>
            <DialogDescription>{t('sales.settings.members')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="new-sales-group-name">{t('sales.settings.groupName')}</Label>
            <Input
              id="new-sales-group-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="new-sales-group-mode">{t('sales.settings.mode')}</Label>
            <select
              id="new-sales-group-mode"
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
              value={mode}
              onChange={(event) => setMode(event.target.value as SalesGroup['mode'])}
            >
              <option value="round_robin">{t('sales.settings.roundRobin')}</option>
              <option value="manual">{t('sales.settings.manual')}</option>
              <option value="queue">{t('sales.settings.queue')}</option>
            </select>
          </div>
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">{t('sales.settings.members')}</legend>
            {members.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('sales.settings.empty')}</p>
            ) : (
              <ul className="max-h-64 divide-y overflow-y-auto rounded-md border">
                {members.map((member) => (
                  <li key={member.id} className="flex items-center justify-between gap-3 p-2.5">
                    <label className="flex min-w-0 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={selected[member.id] !== undefined}
                        onChange={(event) =>
                          setSelected((current) => {
                            const next = { ...current };
                            if (event.target.checked) next[member.id] = 'seller';
                            else delete next[member.id];
                            return next;
                          })
                        }
                      />
                      <span className="truncate">{member.name ?? member.id}</span>
                    </label>
                    {selected[member.id] !== undefined ? (
                      <select
                        aria-label={member.name ?? member.id}
                        className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                        value={selected[member.id]}
                        onChange={(event) =>
                          setSelected((current) => ({
                            ...current,
                            [member.id]: event.target.value as 'seller' | 'manager',
                          }))
                        }
                      >
                        <option value="seller">{t('sales.settings.seller')}</option>
                        <option value="manager">{t('sales.settings.manager')}</option>
                      </select>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={pending || name.trim() === ''}>
              {t('crm.common.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
