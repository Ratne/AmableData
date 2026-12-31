import { bareHost } from '@amable/api-types';
import { DashboardConfirmDialog, PageBody, toast, usePageChrome } from '@amable/ui';
import { Alert, AlertDescription, AlertTitle } from '@amable/ui/ui/alert';
import { Button } from '@amable/ui/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@amable/ui/ui/card';
import { Checkbox } from '@amable/ui/ui/checkbox';
import { Input } from '@amable/ui/ui/input';
import { Label } from '@amable/ui/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@amable/ui/ui/table';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Circle, Cloud, Globe, GraduationCap, Link2, Mail, Plus, ShieldCheck, Trash2, TriangleAlert, Waypoints } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../../i18n';
import { apiErrorCode, devKeys, errorMessage, useDevelopersApi, useDevMutation, useTenantAccess, type DomainKind, type TenantDomain } from '../api';
import { Pill, SendingDomainBanner, useStepUp } from '../components';
import { formatDateTime } from '../../../lib/dates';
import { CopyButton } from '../../../components/feature-kit';
import { useFolderTree } from '../../folders/api';
import { landingKeys } from '../../landing/api/hooks';

const KIND_ICON = { sending: Mail, tracking: Link2, app: Globe, shortlink: Waypoints, portal: GraduationCap } as const;

function Step({ done, label }: { done: boolean; label: string }) {
  return (
    <span className={`flex items-center gap-1 text-xs ${done ? 'text-emerald-600' : 'text-(--obsidian-dashboard-shell-text-subtle)'}`}>
      {done ? <CheckCircle2 className="size-3.5" /> : <Circle className="size-3.5" />}
      {label}
    </span>
  );
}

const isWww = (hostname: string) => /^(https?:\/\/)?www\./i.test(hostname.trim());

/** Shared error path of the mutations that connect a hostname: some of them may already be there, so the list reloads. */
function useConnectError() {
  const { t } = useI18n();
  const { slug } = useDevelopersApi();
  const client = useQueryClient();
  const { guard } = useStepUp();
  return (error: unknown): boolean => {
    void client.invalidateQueries({ queryKey: devKeys.domains(slug) });
    if (guard(error, () => undefined)) return true;
    if (apiErrorCode(error) !== 'hostname_taken') return false;
    toast.error(t('dev.domains.hostnameTaken'));
    return true;
  };
}

function StatusPill({ status }: { status: TenantDomain['status'] }) {
  const { t } = useI18n();
  return <Pill tone={status === 'verified' ? 'success' : status === 'failed' ? 'danger' : 'warning'}>{t(`dev.domains.status.${status}`)}</Pill>;
}

/** Landing folders that use the domain, with or without `www.`. */
function DomainFolders({ hostname }: { hostname: string }) {
  const { t } = useI18n();
  const { tree } = useFolderTree('page');
  if (tree.isPending) return t('common.loading');
  const folders = (tree.data?.data ?? []).filter((f) => f.host !== null && bareHost(f.host) === bareHost(hostname));
  return folders.length === 0 ? null : t('dev.domains.removeFolders', { folders: folders.map((f) => f.name).join(', ') });
}

function DomainCard({
  domain,
  automation,
  canAddWww,
  canReadPages,
}: {
  domain: TenantDomain;
  automation: 'cloudflare' | 'fake' | 'manual';
  /** Site without its `www.` twin, not included for a site on some paths. */
  canAddWww: boolean;
  canReadPages: boolean;
}) {
  const { t, formatLocale: locale } = useI18n();
  const { slug, api } = useDevelopersApi();
  // Landing pages show the domains they can take and the links that work now.
  const invalidate = [devKeys.domains(slug), devKeys.sending(slug), ['email'], landingKeys.root(slug)];
  const { guard, dialog: stepUpDialog } = useStepUp();
  const apply = useDevMutation({
    mutationFn: () => api.domains.applyDns(domain.id),
    invalidate,
    success: t('dev.domains.dnsApplied'),
    onError: (error) => guard(error, () => apply.mutate(undefined)),
  });
  const verify = useDevMutation({ mutationFn: () => api.domains.verify(domain.id), invalidate });
  const remove = useDevMutation({
    mutationFn: () => api.domains.remove(domain.id),
    invalidate,
    success: t('dev.domains.removed'),
    onError: (error) => guard(error, () => remove.mutate(undefined)),
  });
  const connectError = useConnectError();
  const addWww = useDevMutation({
    mutationFn: async () => {
      const www = await api.domains.add({ kind: 'app', hostname: `www.${domain.hostname}`, paths: domain.paths });
      return automation === 'manual' ? www : api.domains.applyDns(www.id);
    },
    invalidate,
    success: t(automation === 'manual' ? 'dev.domains.wwwAddedManual' : 'dev.domains.wwwAdded'),
    onError: connectError,
  });
  const [removing, setRemoving] = useState(false);
  const Icon = KIND_ICON[domain.kind];
  const verified = domain.status === 'verified';
  const pathSite = domain.kind === 'app' && domain.paths.length > 0;
  const dnsChanged = domain.dns_changed_at !== null;
  const applyLabel = domain.dns_applied_at ? t('dev.domains.reapply') : t('dev.domains.apply');
  const problem = (host: string, error: string) =>
    error === 'dns_record_exists'
      ? t('dev.error.dns_record_exists', { host, button: applyLabel })
      : t('dev.domains.lastError', { error });

  return (
    <Card data-testid={`domain-${domain.kind}`} className={dnsChanged ? 'border-amber-500 ring-1 ring-amber-500' : undefined}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <Icon className="size-4" />
            <span className="font-mono text-sm">{domain.hostname}</span>
            <Pill tone="neutral">{t(`dev.domains.kind.${domain.kind}`)}</Pill>
            <StatusPill status={domain.status} />
            {dnsChanged ? <Pill tone="warning">{t('dev.domains.dnsChanged.pill')}</Pill> : null}
          </span>
          <span className="flex flex-wrap gap-2">
            {canAddWww ? (
              <Button size="sm" variant="outline" disabled={addWww.isPending} onClick={() => addWww.mutate(undefined)}>
                <Plus className="size-4" />
                {t('dev.domains.addWww')}
              </Button>
            ) : null}
            {automation !== 'manual' ? (
              <Button size="sm" variant="outline" disabled={apply.isPending} onClick={() => apply.mutate(undefined)}>
                <Cloud className="size-4" />
                {applyLabel}
              </Button>
            ) : null}
            <Button size="sm" disabled={verify.isPending} onClick={() => verify.mutate(undefined)}>
              <ShieldCheck className="size-4" />
              {t('dev.domains.verify')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('dev.domains.remove')}
              disabled={remove.isPending}
              onClick={() => setRemoving(true)}
            >
              <Trash2 className="size-4" />
            </Button>
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {dnsChanged ? (
          <Alert data-testid="domain-dns-changed">
            <TriangleAlert className="size-4" />
            <AlertTitle>{t('dev.domains.dnsChanged.title')}</AlertTitle>
            <AlertDescription className="grid gap-1">
              <p>{t('dev.domains.dnsChanged.body', { at: formatDateTime(locale, domain.dns_changed_at) })}</p>
              <p>
                {automation === 'manual'
                  ? t('dev.domains.dnsChanged.stepManual')
                  : t('dev.domains.dnsChanged.stepAuto', { button: applyLabel })}
              </p>
              <p>{t('dev.domains.dnsChanged.stepVerify', { button: t('dev.domains.verify') })}</p>
            </AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-wrap gap-4">
          <Step done label={t('dev.domains.step.added')} />
          <Step done={domain.dns_applied_at !== null || verified} label={automation === 'manual' ? t('dev.domains.step.dnsManual') : t('dev.domains.step.dns')} />
          <Step done={verified} label={t('dev.domains.step.verified')} />
        </div>
        {domain.www ? (
          <div className="flex flex-wrap items-center gap-2" data-testid="domain-www">
            <span className="font-mono">{domain.www.hostname}</span>
            <StatusPill status={domain.www.status} />
            {domain.www.last_error ? (
              <span className="text-xs text-red-600">{problem(domain.www.hostname, domain.www.last_error)}</span>
            ) : null}
          </div>
        ) : null}
        <p className="text-(--obsidian-dashboard-shell-text-subtle)">{t(`dev.domains.help.${pathSite ? 'paths' : domain.kind}`)}</p>
        {domain.records.length > 0 ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('dev.domains.type')}</TableHead>
                <TableHead>{t('dev.domains.name')}</TableHead>
                <TableHead>{t('dev.domains.value')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {domain.records.map((r) => (
                <TableRow key={`${r.type}:${r.name}:${r.value}`}>
                  <TableCell className="font-mono text-xs">{r.type}</TableCell>
                  <TableCell className="font-mono text-xs break-all">{r.name}</TableCell>
                  <TableCell className="font-mono text-xs break-all">{r.value}</TableCell>
                  <TableCell className="text-right">
                    <CopyButton text={r.value} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
        {domain.routes.length > 0 ? (
          <div className="grid gap-1">
            <Label>{t('dev.domains.routes')}</Label>
            <ul className="grid gap-0.5 font-mono text-xs">
              {domain.routes.map((r) => (
                <li key={r}>{r} → amable-edge</li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-(--obsidian-dashboard-shell-text-subtle)">
          {domain.zone_id ? <span>{t('dev.domains.zone', { zone: domain.zone_id })}</span> : null}
          <span>{t('dev.domains.checked', { at: formatDateTime(locale, domain.checked_at) })}</span>
          {domain.last_error ? (
            <span className="text-red-600">{problem(domain.hostname, domain.last_error)}</span>
          ) : null}
          {apply.error && !['step_up_required', domain.last_error].includes(apiErrorCode(apply.error)) ? (
            <span className="text-red-600">{errorMessage(t, apply.error)}</span>
          ) : null}
        </div>
      </CardContent>
      {stepUpDialog}
      <DashboardConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={t('dev.domains.confirmRemove', { host: domain.hostname })}
        description={
          domain.kind === 'app' ? (
            <>
              {t('dev.domains.removeLinks', { host: domain.hostname })}{' '}
              {canReadPages ? <DomainFolders hostname={domain.hostname} /> : null}
            </>
          ) : undefined
        }
        confirmLabel={t('dev.domains.remove')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        onConfirm={() => {
          remove.mutate(undefined);
          setRemoving(false);
        }}
      />
    </Card>
  );
}

export function DomainsPage() {
  const { t } = useI18n();
  const { slug, api } = useDevelopersApi();
  const access = useTenantAccess();
  usePageChrome({ title: t('dev.domains.title') });
  const allowed = access.can('domains:manage');
  const domains = useQuery({ queryKey: devKeys.domains(slug), queryFn: api.domains.list, enabled: allowed });
  const [kind, setKind] = useState<DomainKind>('sending');
  const [hostname, setHostname] = useState('');
  const [paths, setPaths] = useState('');
  const [www, setWww] = useState(false);
  const connectError = useConnectError();
  const hasSite = (host: string) => (domains.data?.data ?? []).some((d) => d.kind === 'app' && d.hostname === host);
  const add = useDevMutation({
    mutationFn: async () => {
      const site = kind === 'app' ? { paths: paths.split(/[\s,]+/).filter((p) => p !== '') } : {};
      const domain = await api.domains.add({ kind, hostname: hostname.trim(), ...site });
      const twin = `www.${domain.hostname}`;
      if (kind === 'app' && domain.paths.length > 0 && www && !isWww(domain.hostname) && !hasSite(twin)) {
        // The site itself is connected: the card offers www again.
        await api.domains.add({ kind, hostname: twin, ...site }).catch(() => toast.error(t('dev.domains.wwwFailed', { host: twin })));
      }
      return domain;
    },
    invalidate: [devKeys.domains(slug), devKeys.sending(slug), landingKeys.root(slug)],
    success: t('dev.domains.added'),
    onSuccess: () => {
      setHostname('');
      setPaths('');
      setWww(false);
    },
    onError: connectError,
  });

  if (access.ready && !allowed) return <PageBody className="pt-4 text-sm">{t('dev.noAccess')}</PageBody>;
  const list = domains.data;
  const automation = list?.automation ?? 'manual';

  return (
    <PageBody className="grid max-w-5xl gap-4 pt-4">
      <SendingDomainBanner slug={slug} />
      <Card>
        <CardHeader>
          <CardTitle>{t('dev.domains.connect')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <p className="text-sm text-(--obsidian-dashboard-shell-text-subtle)">
            {t(`dev.domains.automation.${automation}`)}
            {list ? ` ${t('dev.domains.edgeHost', { host: list.edge_hostname })}` : ''}
          </p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {(['sending', 'tracking', 'app', 'shortlink', 'portal'] as const).map((k) => {
              const Icon = KIND_ICON[k];
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKind(k)}
                  className={`grid gap-1 rounded-lg border p-3 text-left text-sm transition ${kind === k ? 'border-primary ring-1 ring-primary' : 'border-border hover:bg-accent'}`}
                >
                  <span className="flex items-center gap-2 font-medium">
                    <Icon className="size-4" />
                    {t(`dev.domains.kind.${k}`)}
                  </span>
                  <span className="text-xs text-(--obsidian-dashboard-shell-text-subtle)">{t(`dev.domains.kindHelp.${k}`)}</span>
                </button>
              );
            })}
          </div>
          <form
            className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate(undefined);
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="domain-host">{t('dev.domains.hostname')}</Label>
              <Input
                id="domain-host"
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
                placeholder={
                  kind === 'sending'
                    ? 'mail.example.com'
                    : kind === 'tracking'
                      ? 'links.example.com'
                      : kind === 'shortlink'
                        ? 'go.example.com'
                        : kind === 'portal'
                          ? 'learn.example.com'
                          : 'www.example.com'
                }
              />
            </div>
            {kind === 'app' ? (
              <div className="grid gap-1.5">
                <Label htmlFor="domain-paths">{t('dev.domains.paths')}</Label>
                <Input id="domain-paths" value={paths} onChange={(e) => setPaths(e.target.value)} placeholder="/offers, /events" />
              </div>
            ) : (
              <div />
            )}
            <Button type="submit" disabled={hostname.trim() === '' || add.isPending}>
              {t('dev.domains.add')}
            </Button>
          </form>
          {kind === 'app' && paths.trim() !== '' && !isWww(hostname) ? (
            <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
              <Checkbox checked={www} onCheckedChange={(checked) => setWww(checked === true)} />
              {t('dev.domains.www')}
            </label>
          ) : null}
          {kind === 'app' ? <p className="text-xs text-(--obsidian-dashboard-shell-text-subtle)">{t('dev.domains.pathsHelp')}</p> : null}
        </CardContent>
      </Card>
      {(list?.data ?? []).map((domain) => (
        <DomainCard
          key={domain.id}
          domain={domain}
          automation={automation}
          canAddWww={domain.kind === 'app' && domain.www === null && !isWww(domain.hostname) && !hasSite(`www.${domain.hostname}`)}
          canReadPages={access.can('pages:read')}
        />
      ))}
      {list?.data.length === 0 ? <p className="text-sm">{t('dev.domains.empty')}</p> : null}
    </PageBody>
  );
}
