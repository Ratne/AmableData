import {
  libraryRefSchema,
  type AutomationDestinationInfo,
  type AutomationLibraryInfo,
  type AutomationRuntimeSettings,
} from '@amable/api-types';
import { usePageChrome } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useI18n } from '../../../i18n';
import { errorMessage } from '../../crm/api/hooks';
import { useAutomationApi, useAutomationMutation, useAutomationPermissions } from '../api/hooks';
import { runtimeClient, runtimeKey, useRuntimeCatalog } from '../api/runtime';
import { Field, SwitchRow } from '../components/form-bits';
import { RuntimeDestination } from '../components/runtime-destination';
import { RuntimeReview } from '../components/runtime-review';

const tabs = ['settings', 'destinations', 'libraries', 'inventory', 'holds'] as const;
export function RuntimeSettingsPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { slug } = useAutomationApi();
  const perms = useAutomationPermissions();
  const allowed = perms.canWrite && perms.canManageSettings;
  const catalog = useRuntimeCatalog(slug, allowed);
  const [tab, setTab] = useState<(typeof tabs)[number]>('settings');
  const [dest, setDest] = useState<AutomationDestinationInfo | null | undefined>(undefined);
  usePageChrome({
    title: t('auto.js.admin'),
    tabs: tabs.map((value) => ({ value, label: t(`auto.js.${value}`) })),
    tab,
    onTabChange: (v) => {
      if (tabs.some((tab) => tab === v)) setTab(v as typeof tab);
    },
  });
  return (
    <main className="mx-auto grid w-full max-w-4xl gap-4 p-4 sm:p-6">
      <Button
        size="sm"
        variant="outline"
        className="justify-self-start"
        onClick={() => void navigate({ to: '/t/$tenant/automations', params: { tenant: slug } })}
      >
        {t('auto.title')}
      </Button>
      {!perms.ready ? (
        <p role="status">{t('auto.loading')}</p>
      ) : !allowed ? (
        <p role="alert">{t('auto.js.permission')}</p>
      ) : catalog.error ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(t, catalog.error)}
        </p>
      ) : catalog.isPending ? (
        <p role="status">{t('auto.loading')}</p>
      ) : (
        <>
          {tab === 'settings' && (
            <SettingsForm
              key={catalog.data.settings.generation}
              slug={slug}
              settings={catalog.data.settings}
            />
          )}
          {tab === 'destinations' && (
            <div className="grid gap-3">
              <Button size="sm" className="justify-self-start" onClick={() => setDest(null)}>
                {t('auto.js.addDestination')}
              </Button>
              {catalog.data.destinations.map((d) => (
                <button
                  type="button"
                  className="grid cursor-pointer gap-1 rounded-lg border p-3 text-left hover:bg-muted/50"
                  key={d.id}
                  onClick={() => setDest(d)}
                >
                  <strong className="text-sm">{d.label}</strong>
                  <code className="break-all text-xs">
                    {d.methods.join(', ')} {d.url}
                  </code>
                  <span className="text-xs text-muted-foreground">
                    {d.enabled ? t('auto.js.enabled') : t('auto.js.disabled')}
                    {d.credential_header ? ' · ' + d.credential_header : ''}
                  </span>
                </button>
              ))}
              {!catalog.data.destinations.length && (
                <p className="text-sm text-muted-foreground">{t('auto.js.empty')}</p>
              )}
            </div>
          )}
          {tab === 'libraries' && (
            <Libraries
              slug={slug}
              libraries={catalog.data.libraries}
              available={catalog.data.settings.builder_available}
            />
          )}
          {(tab === 'inventory' || tab === 'holds') && (
            <RuntimeReview
              key={tab}
              tab={tab}
              slug={slug}
              destinations={catalog.data.destinations}
            />
          )}
        </>
      )}
      {dest !== undefined && (
        <RuntimeDestination value={dest} slug={slug} onClose={() => setDest(undefined)} />
      )}
    </main>
  );
}
function SettingsForm({ slug, settings }: { slug: string; settings: AutomationRuntimeSettings }) {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [limit, setLimit] = useState(String(settings.daily_limit));
  const [confirm, setConfirm] = useState(false);
  const patch = useAutomationMutation({
    mutationFn: runtimeClient(slug).settings,
    invalidate: [runtimeKey(slug)],
    success: t('auto.settings.saved'),
    onSuccess: () => setConfirm(false),
  });
  return (
    <section className="grid max-w-lg gap-4">
      {!settings.available && (
        <p role="status" className="rounded-md border p-3 text-sm">
          {t('auto.js.runtimeUnavailable')}
        </p>
      )}
      <SwitchRow
        label={t('auto.js.enableRuntime')}
        checked={enabled}
        disabled={
          patch.isPending || (!settings.enabled && (!settings.available || !settings.enforce_http))
        }
        onChange={setEnabled}
      />
      <Field label={t('auto.js.daily')}>
        <Input
          aria-label={t('auto.js.daily')}
          value={limit}
          min={1}
          max={100000}
          type="number"
          step={1}
          onChange={(e) => setLimit(e.target.value)}
        />
      </Field>
      <Button
        size="sm"
        className="justify-self-start"
        disabled={
          patch.isPending ||
          !Number.isInteger(Number(limit)) ||
          Number(limit) < 1 ||
          Number(limit) > 100000 ||
          (enabled === settings.enabled && Number(limit) === settings.daily_limit)
        }
        onClick={() =>
          patch.mutate({
            expected_generation: settings.generation,
            enabled,
            daily_limit: Number(limit),
          })
        }
      >
        {t('auto.save')}
      </Button>
      <p className="text-sm">
        {settings.enforce_http ? t('auto.js.enforced') : t('auto.js.enforceHint')}
      </p>
      {!settings.enforce_http && (
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          onClick={() => setConfirm(true)}
        >
          {t('auto.js.enforce')}
        </Button>
      )}
      {confirm && (
        <Dialog open onOpenChange={setConfirm}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('auto.js.enforce')}</DialogTitle>
            </DialogHeader>
            <p className="text-sm">{t('auto.js.enforceConfirm')}</p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirm(false)}>
                {t('auto.cancel')}
              </Button>
              <Button
                disabled={patch.isPending}
                onClick={() =>
                  patch.mutate({ enforce_http: true, expected_generation: settings.generation })
                }
              >
                {t('auto.js.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
function Libraries({
  slug,
  libraries,
  available,
}: {
  slug: string;
  libraries: AutomationLibraryInfo[];
  available: boolean;
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [version, setVersion] = useState('');
  const [toggle, setToggle] = useState<AutomationLibraryInfo | null>(null);
  const save = useAutomationMutation({
    mutationFn: runtimeClient(slug).library,
    invalidate: [runtimeKey(slug)],
    success: t('auto.settings.saved'),
    onSuccess: () => {
      setToggle(null);
      setName('');
      setVersion('');
    },
  });
  return (
    <section className="grid gap-3">
      {!available && (
        <p role="status" className="text-sm">
          {t('auto.js.builderUnavailable')}
        </p>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (available && libraryRefSchema.safeParse({ name, version }).success)
            save.mutate({ name, version });
        }}
      >
        <Field label={t('auto.js.package')}>
          <Input
            aria-label={t('auto.js.package')}
            value={name}
            onChange={(e) => setName(e.target.value.trim())}
            placeholder="decimal.js"
            disabled={!available}
          />
        </Field>
        <Field label={t('auto.js.version')}>
          <Input
            aria-label={t('auto.js.version')}
            value={version}
            placeholder="10.6.0"
            onChange={(e) => setVersion(e.target.value.trim())}
            disabled={!available}
          />
        </Field>
        <Button
          size="sm"
          type="submit"
          disabled={
            !available || save.isPending || !libraryRefSchema.safeParse({ name, version }).success
          }
        >
          {t('auto.js.install')}
        </Button>
      </form>
      {libraries.map((lib) => (
        <article
          key={lib.name + '@' + lib.version}
          className="grid min-w-0 gap-1 rounded-lg border p-3"
        >
          <h3 className="break-all font-mono text-sm">
            {lib.name}@{lib.version}
          </h3>
          <p className="text-xs">
            {t(`auto.js.state.${lib.state}`)}
            {lib.license ? ' · ' + lib.license : ''}
            {lib.bytes !== null ? ' · ' + lib.bytes + ' B' : ''}
          </p>
          {lib.digest && (
            <code className="break-all text-xs text-muted-foreground">{lib.digest}</code>
          )}
          {lib.last_error && <p className="text-xs text-destructive">{lib.last_error}</p>}
          {(lib.state === 'ready' || lib.state === 'revoked') && (
            <Button
              variant="outline"
              size="sm"
              className="justify-self-start"
              onClick={() => setToggle(lib)}
            >
              {t(lib.state === 'ready' ? 'auto.js.revoke' : 'auto.js.enable')}
            </Button>
          )}
        </article>
      ))}
      {!libraries.length && <p className="text-sm text-muted-foreground">{t('auto.js.empty')}</p>}
      {toggle && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) setToggle(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {t(toggle.state === 'ready' ? 'auto.js.revoke' : 'auto.js.enable')}
              </DialogTitle>
            </DialogHeader>
            <p className="font-mono text-sm">
              {toggle.name}@{toggle.version}
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setToggle(null)}>
                {t('auto.cancel')}
              </Button>
              <Button
                disabled={save.isPending}
                onClick={() =>
                  save.mutate({
                    name: toggle.name,
                    version: toggle.version,
                    enabled: toggle.state !== 'ready',
                  })
                }
              >
                {t('auto.js.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
