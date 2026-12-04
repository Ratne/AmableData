import type { Role } from '@amable/core';
import { DashboardButton, PageBody, PageToolbar, usePageChrome } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@amable/ui/ui/card';
import { Checkbox } from '@amable/ui/ui/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@amable/ui/ui/table';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { CopyButton, QueryPageState } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { formatDate, formatDateTime } from '../../../lib/dates';
import { useTenantMeQuery } from '../../../lib/feature-hooks';
import { memberKeys, useMembersApi } from '../../members/api';
import { agentErrorKey, agentKeyStatus, enabledClasses, serverAddress } from '../agent-keys';
import { devKeys, useDevelopersApi, type ApiKey } from '../api';
import { Pill, SecretReveal } from '../components';
import { AgentKeyWizard } from '../agent-key-wizard';
import { AgentKeyDetail, describePreset } from '../agent-key-detail';
import { McpAccess } from '../mcp-access';
import { AgentConfiguration, AgentConnectionTest } from '../agent-connection';

const columns = [
  'name',
  'presetPermissions',
  'classes',
  'status',
  'expires',
  'used',
  'creator',
] as const;

export function AgentsPage() {
  const { t } = useI18n();
  const { slug, api } = useDevelopersApi();
  const access = useTenantMeQuery(slug);
  const permissions = access.data?.permissions ?? [];
  const allowed = permissions.includes('api_keys:manage');
  const keys = useQuery({
    queryKey: devKeys.apiKeys(slug),
    queryFn: api.apiKeys.list,
    enabled: allowed,
    retry: false,
  });
  const { api: membersApi } = useMembersApi();
  const members = useQuery({
    queryKey: memberKeys.members(slug),
    queryFn: membersApi.members,
    enabled: allowed && permissions.includes('users:manage'),
  });
  const queryClient = useQueryClient();
  const [wizardOpen, setWizardOpen] = useState(false);
  const [created, setCreated] = useState<{ id: string; key: string; name: string } | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const rows = keys.data?.apiKeys.filter((key) => key.kind === 'agent') ?? [];
  const selected = rows.find((key) => key.id === selectedId);
  const creators = new Map(
    members.data?.members.map((m) => [m.userId, { name: m.name ?? m.email, role: m.role }]),
  );
  const address = serverAddress(window.location.origin, slug);
  usePageChrome({
    title: created ? t('dev.agents.created.title') : (selected?.name ?? t('dev.agents.title')),
  });

  if (access.isSuccess && !allowed)
    return <PageBody className="pt-4 text-sm">{t('dev.noAccess')}</PageBody>;

  return (
    <QueryPageState
      isPending={access.isPending || keys.isPending}
      error={access.error ?? keys.error}
      notice={(error) => <p role="alert">{t(agentErrorKey(error))}</p>}
    >
      {() => (
        <>
          <PageToolbar
            actions={
              created ? (
                <DashboardButton
                  onClick={() => {
                    setSelectedId(created.id);
                    setCreated(null);
                  }}
                >
                  {t('dev.close')}
                </DashboardButton>
              ) : selected ? (
                <DashboardButton onClick={() => setSelectedId(null)}>
                  {t('dev.agents.backToKeys')}
                </DashboardButton>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  {(access.data?.role === 'owner' || access.data?.role === 'admin') && (
                    <McpAccess />
                  )}
                  <DashboardButton variant="primary" onClick={() => setWizardOpen(true)}>
                    {t('dev.agents.new')}
                  </DashboardButton>
                </div>
              )
            }
          />
          {wizardOpen && (
            <AgentKeyWizard
              permissions={permissions}
              onClose={() => setWizardOpen(false)}
              onCreate={async (fields) => {
                const result = await api.apiKeys.create({ ...fields, kind: 'agent' });
                setCreated({ id: result.id, key: result.key, name: fields.name });
                setWizardOpen(false);
                void queryClient.invalidateQueries({ queryKey: devKeys.apiKeys(slug) });
              }}
            />
          )}
          <PageBody className="grid min-w-0 grid-cols-1 gap-4 pt-4">
            {created ? (
              <>
                <SecretReveal
                  title={created.name}
                  value={created.key}
                  hint={t('dev.agents.created.warning')}
                />
                <AgentConfiguration address={address} secret={created.key} />
                <AgentConnectionTest address={address} secret={created.key} />
              </>
            ) : selected ? (
              <AgentKeyDetail
                key={selected.id}
                agentKey={selected}
                address={address}
                permissions={permissions}
                creator={selected.createdBy === null ? undefined : creators.get(selected.createdBy)}
              />
            ) : (
              <>
                <Card>
                  <CardContent className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold">{t('dev.agents.address')}</p>
                      <code className="break-all text-xs">{address}</code>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <CopyButton text={address} />
                      <Button asChild size="sm" variant="outline">
                        <Link to="/docs/api">{t('dev.agents.docs')}</Link>
                      </Button>
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="flex flex-wrap items-center justify-between gap-3">
                    <CardTitle>{t('dev.agents.list')}</CardTitle>
                    {rows.length > 0 && (
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={showRevoked}
                          onCheckedChange={(checked) => setShowRevoked(checked === true)}
                        />
                        {t('dev.agents.showRevoked')}
                      </label>
                    )}
                  </CardHeader>
                  <CardContent>
                    {rows.length === 0 ? (
                      <div className="grid gap-1 py-4 text-center">
                        <p className="font-semibold">{t('dev.agents.empty')}</p>
                        <p className="text-sm text-muted-foreground">{t('dev.agents.emptyHint')}</p>
                        <div className="mt-2">
                          <DashboardButton variant="primary" onClick={() => setWizardOpen(true)}>
                            {t('dev.agents.new')}
                          </DashboardButton>
                        </div>
                      </div>
                    ) : (
                      <AgentTable
                        rows={rows.filter((key) => showRevoked || key.status !== 'revoked')}
                        creators={creators}
                        onSelect={setSelectedId}
                      />
                    )}
                  </CardContent>
                </Card>
              </>
            )}
          </PageBody>
        </>
      )}
    </QueryPageState>
  );
}

function AgentTable({
  rows,
  creators,
  onSelect,
}: {
  rows: ApiKey[];
  creators: Map<string, { name: string; role: Role }>;
  onSelect: (id: string) => void;
}) {
  const { t, formatLocale: locale } = useI18n();
  return (
    <Table className="max-lg:block">
      <TableHeader className="max-lg:sr-only">
        <TableRow>
          {columns.map((column) => (
            <TableHead key={column}>{t(`dev.agents.${column}`)}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody className="max-lg:block">
        {rows.map((key) => {
          const status = agentKeyStatus(key);
          const creator = key.createdBy === null ? undefined : creators.get(key.createdBy);
          const cells: ReactNode[] = [
            <div className="min-w-0">
              <button
                type="button"
                className="cursor-pointer break-words text-left font-semibold underline underline-offset-2"
                onClick={(event) => {
                  event.stopPropagation();
                  onSelect(key.id);
                }}
              >
                {key.name}
              </button>
              {key.description && (
                <p className="break-words text-xs text-muted-foreground">{key.description}</p>
              )}
            </div>,
            <div>
              {t(`agentPreset.${describePreset(key, creator?.role)}.label`)}
              <p className="text-xs text-muted-foreground">
                {t('dev.apiKeys.scopeCount', { count: key.scopes.length })}
              </p>
            </div>,
            <div className="flex flex-wrap gap-1">
              {enabledClasses(key).map((risk) => (
                <Pill key={risk} tone="neutral">
                  {t(`risk.${risk}.label`)}
                </Pill>
              ))}
            </div>,
            <Pill
              tone={status === 'active' ? 'success' : status === 'expiring' ? 'warning' : 'neutral'}
            >
              {t(`dev.agents.status.${status}`)}
            </Pill>,
            key.expiresAt === null ? t('dev.never') : formatDate(locale, key.expiresAt),
            key.lastUsedAt === null ? t('dev.never') : formatDateTime(locale, key.lastUsedAt),
            creator?.name ?? '–',
          ];
          return (
            <TableRow
              key={key.id}
              onClick={() => onSelect(key.id)}
              className="cursor-pointer max-lg:block max-lg:py-2"
            >
              {columns.map((column, index) => (
                <TableCell
                  key={column}
                  className="whitespace-normal align-top max-lg:grid max-lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] max-lg:gap-2"
                >
                  <span className="text-xs text-muted-foreground lg:hidden" aria-hidden>
                    {t(`dev.agents.${column}`)}
                  </span>
                  <div className="min-w-0">{cells[index]}</div>
                </TableCell>
              ))}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
