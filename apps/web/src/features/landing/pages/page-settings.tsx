import { folderSite, type Folder } from '@amable/api-types';
import { cn, DashboardButton, PageBody, PageToolbar } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Switch } from '@amable/ui/ui/switch';
import { Textarea } from '@amable/ui/ui/textarea';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from '@tanstack/react-router';
import { PenTool, Rocket, Save } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '../../../i18n';
import { useFolderTree } from '../../folders/api';
import { addressText } from '../../folders/lib/address';
import { indexFolders } from '../../folders/lib/tree';
import { fieldError, landingKeys, useAnalyticsSites, useDates, useLanding, useLandingMutation, usePage, usePageHosts, usePermissions } from '../api/hooks';
import type { LandingPage, LandingPageWithDraft } from '../api/types';

type Seo = LandingPage['seo'];
import { Choice, FormField, normalizePath, PageAddress, PageState, Pill, SectionCard } from '../components/common';
import { MediaInput } from '../components/media-library';
import { useLandingChrome } from '../components/page-chrome';
import { LiveLink, PublishDialog, UnpublishButton, VersionsPanel } from '../components/publish';

import { changedFields, hostChoices, joinPath, pageAddress, splitPath } from '../lib/address';
import { PreviewMediaBase } from '../lib/preview-policy';

export function PageSettingsPage() {
  const { pageId = '' } = useParams({ strict: false }) as { pageId?: string };
  const page = usePage(pageId);
  const { tree } = useFolderTree('page');
  const folders = tree.data?.data ?? [];
  useLandingChrome(pageId, page.data, 'settings');
  // Only what the form edits: a folder that changes address must not undo what is being typed.
  const formKey = ({ id, updated_at, folder_id, host, path }: LandingPage) => {
    const site = folderSite(indexFolders(folders).byId, folder_id);
    const { own } = splitPath(site?.prefix ?? '', path);
    return [id, updated_at, own, site === null ? host : ''].join(' ');
  };
  return (
    <PageState isPending={page.isPending || tree.isPending} error={page.error}>
      {() => page.data ? (
        <PreviewMediaBase.Provider value={page.data.preview_media_base}>
          <SettingsForm key={formKey(page.data)} page={page.data} folders={folders} />
        </PreviewMediaBase.Provider>
      ) : null}
    </PageState>
  );
}

interface FormState {
  title: string;
  /** Without the part given by the folders. */
  path: string;
  host: string | null;
  seo: Seo;
  analyticsSiteId: string | null;
  favicon: string;
  lang: string;
  optimizeImages: boolean;
}

function initialState(page: LandingPageWithDraft, path: string): FormState {
  return {
    title: page.title,
    path,
    host: page.host,
    seo: { ...page.seo },
    analyticsSiteId: page.settings.analytics_site_id ?? null,
    favicon: page.settings.favicon ?? '',
    lang: page.settings.lang ?? '',
    optimizeImages: page.settings.optimize_images,
  };
}

const nullable = (value: string | null): string | null => (value === null || value.trim() === '' ? null : value.trim());

const pageInput = (form: FormState, fixedPath: string) => ({
  title: form.title.trim(),
  path: joinPath(fixedPath, normalizePath(form.path)),
  host: form.host,
  seo: {
    title: nullable(form.seo.title),
    description: nullable(form.seo.description),
    og_image: nullable(form.seo.og_image),
    canonical: nullable(form.seo.canonical),
    noindex: form.seo.noindex,
  },
  settings: {
    analytics_site_id: form.analyticsSiteId,
    favicon: nullable(form.favicon),
    lang: nullable(form.lang),
    optimize_images: form.optimizeImages,
  },
});

function SettingsForm({ page, folders }: { page: LandingPageWithDraft; folders: readonly Folder[] }) {
  const { t } = useI18n();
  const { slug, api } = useLanding();
  const { can } = usePermissions();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { dateTime } = useDates();
  const sites = useAnalyticsSites();
  const hosts = usePageHosts();
  const writable = can('pages:write');
  const site = folderSite(indexFolders(folders).byId, page.folder_id);
  const { fixed, own } = splitPath(site?.prefix ?? '', page.path);
  const saved = initialState(page, own);
  const [form, setForm] = useState<FormState>(saved);
  const [dirty, setDirty] = useState(false);
  const [publishing, setPublishing] = useState(false);

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const patch = (next: Partial<FormState>) => {
    setForm((current) => ({ ...current, ...next }));
    setDirty(true);
    if (save.isError) save.reset();
  };
  const patchSeo = (next: Partial<Seo>) => patch({ seo: { ...form.seo, ...next } });

  const save = useLandingMutation({
    mutationFn: () => api.pages.update(page.id, changedFields(pageInput(saved, fixed), next)),
    success: t('landing.settings.saved'),
    onSuccess: (updated) => {
      queryClient.setQueryData(landingKeys.page(slug, page.id), updated);
      setDirty(false);
    },
    onError: (error) => fieldError(t, error, 'path') !== null || fieldError(t, error, 'host') !== null,
  });
  const pathError = fieldError(t, save.error, 'path');
  const hostError = fieldError(t, save.error, 'host');
  // In a folder with a domain the host is not the form's: it follows the folder.
  const next = { ...pageInput(form, fixed), ...(site === null ? {} : { host: page.host }) };
  const address = addressText({ host: site?.host ?? next.host, path: next.path }, hosts.data?.default_base_url ?? '');
  const moved = next.path !== page.path || next.host !== page.host;

  const siteOptions = (sites.data ?? []).map((site) => ({ value: site.id, label: `${site.name} (${site.hostnames.join(', ')})` }));
  const valid = form.title.trim() !== '' && normalizePath(form.path).length > 0;

  return (
    <>
      <PageToolbar
        filters={
          <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
            <PageAddress text={pageAddress(page)} path={page.path} />
            <LiveLink page={page} />
          </div>
        }
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void navigate({ to: '/t/$tenant/landing-pages/$pageId/edit', params: { tenant: slug, pageId: page.id } })}
            >
              <PenTool aria-hidden /> {t('landing.action.edit')}
            </Button>
            {writable ? (
              <DashboardButton variant="primary" disabled={!dirty || !valid || save.isPending} onClick={() => save.mutate(undefined)}>
                <Save aria-hidden /> {dirty ? t('common.save') : t('landing.settings.saved')}
              </DashboardButton>
            ) : null}
          </>
        }
      />
      <PageBody className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
        <div className="grid min-w-0 content-start gap-4">
          <SectionCard title={t('landing.settings.general')}>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label={t('landing.field.title')} className="sm:col-span-2">
                {(id) => <Input id={id} value={form.title} maxLength={200} disabled={!writable} onChange={(e) => patch({ title: e.target.value })} />}
              </FormField>
              <FormField
                label={t('landing.field.path')}
                hint={
                  <>
                    <PageAddress wrap text={address} path={next.path} />
                    {moved && page.published_version_id !== null ? (
                      <span className="mt-1 block">{t('landing.settings.pathHint')}</span>
                    ) : null}
                  </>
                }
                error={pathError}
              >
                {(id) => (
                  <div className="flex">
                    {fixed === '' ? null : (
                      <span
                        id={`${id}-folder`}
                        className="flex max-w-1/2 items-center rounded-l-md border border-r-0 border-input bg-muted px-2 font-mono text-sm text-muted-foreground"
                        title={fixed}
                      >
                        <span className="truncate">{fixed}</span>
                      </span>
                    )}
                    <Input
                      id={id}
                      value={form.path}
                      maxLength={300 - fixed.length}
                      className={cn('font-mono', fixed !== '' && 'rounded-l-none')}
                      disabled={!writable}
                      aria-invalid={pathError !== null}
                      aria-describedby={fixed === '' ? undefined : `${id}-folder`}
                      onChange={(e) => patch({ path: e.target.value })}
                      onBlur={() => setForm((current) => ({ ...current, path: normalizePath(current.path) }))}
                    />
                  </div>
                )}
              </FormField>
              {site !== null ? (
                <FormField label={t('landing.field.host')} hint={t('landing.settings.hostFolder', { folder: site.folder.name })} error={hostError}>
                  {(id) => <Input id={id} value={site.host} readOnly className="text-muted-foreground" />}
                </FormField>
              ) : (
                <FormField label={t('landing.field.host')} error={hostError}>
                  {(id) => (
                    <Choice
                      id={id}
                      value={form.host}
                      noneLabel={t('landing.host.none')}
                      options={hostChoices(hosts.data?.data ?? [], folders, page.host).map((host) => ({ value: host, label: host }))}
                      disabled={!writable || hosts.isPending}
                      onChange={(host) => patch({ host })}
                    />
                  )}
                </FormField>
              )}
              <FormField label={t('landing.settings.lang')} hint={t('landing.settings.langHint')}>
                {(id) => (
                  <Input id={id} value={form.lang} placeholder="en" maxLength={35} disabled={!writable} onChange={(e) => patch({ lang: e.target.value.trim() })} />
                )}
              </FormField>
              <FormField label={t('landing.settings.favicon')} hint={t('landing.settings.faviconHint')}>
                {(id) => <MediaInput id={id} value={form.favicon} disabled={!writable} onChange={(favicon) => patch({ favicon })} />}
              </FormField>
              {page.editor_kind === 'html' ? (
                <FormField label={t('landing.settings.optimizeImages')} hint={t('landing.settings.optimizeImagesHint')}>
                  {(id) => (
                    <Switch
                      id={id}
                      checked={form.optimizeImages}
                      disabled={!writable}
                      onCheckedChange={(optimizeImages) => patch({ optimizeImages })}
                    />
                  )}
                </FormField>
              ) : null}
            </div>
          </SectionCard>
          <SectionCard title={t('landing.settings.seo')}>
            <div className="grid gap-3">
              <FormField label={t('landing.seo.title')} hint={t('landing.seo.titleHint')}>
                {(id) => (
                  <Input id={id} value={form.seo.title ?? ''} maxLength={200} disabled={!writable} onChange={(e) => patchSeo({ title: e.target.value })} />
                )}
              </FormField>
              <FormField label={t('landing.seo.description')} hint={t('landing.seo.descriptionHint', { count: (form.seo.description ?? '').length })}>
                {(id) => (
                  <Textarea
                    id={id}
                    rows={3}
                    maxLength={500}
                    value={form.seo.description ?? ''}
                    disabled={!writable}
                    onChange={(e) => patchSeo({ description: e.target.value })}
                  />
                )}
              </FormField>
              <FormField label={t('landing.seo.ogImage')} hint={t('landing.seo.ogImageHint')}>
                {(id) => <MediaInput id={id} value={form.seo.og_image ?? ''} disabled={!writable} onChange={(og_image) => patchSeo({ og_image })} />}
              </FormField>
              <FormField label={t('landing.seo.canonical')} hint={t('landing.seo.canonicalHint')}>
                {(id) => (
                  <Input
                    id={id}
                    type="url"
                    value={form.seo.canonical ?? ''}
                    placeholder="https://"
                    disabled={!writable}
                    onChange={(e) => patchSeo({ canonical: e.target.value.trim() })}
                  />
                )}
              </FormField>
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={form.seo.noindex} disabled={!writable} onCheckedChange={(noindex) => patchSeo({ noindex })} />
                {t('landing.seo.noindex')}
              </label>
            </div>
          </SectionCard>
          <SectionCard title={t('landing.settings.analytics')}>
            <FormField label={t('landing.settings.analyticsSite')} hint={t('landing.settings.analyticsHint')}>
              {(id) => (
                <Choice
                  id={id}
                  value={form.analyticsSiteId}
                  noneLabel={t('landing.settings.analyticsAuto')}
                  options={siteOptions}
                  disabled={!writable || sites.isError}
                  onChange={(analyticsSiteId) => patch({ analyticsSiteId })}
                />
              )}
            </FormField>
            {sites.isError ? <p className="mt-2 text-xs text-muted-foreground">{t('landing.settings.analyticsUnavailable')}</p> : null}
          </SectionCard>
        </div>
        <aside className="grid min-w-0 grid-cols-1 content-start gap-4">
          <SectionCard title={t('landing.publish.section')}>
            <div className="grid grid-cols-1 gap-3">
              <div className="flex items-center gap-2 text-sm">
                <Pill tone={page.status === 'published' ? 'success' : 'neutral'}>{t(`landing.status.${page.status}`)}</Pill>
                {page.published_at ? (
                  <span className="text-muted-foreground">{t('landing.publish.lastPublished', { date: dateTime(page.published_at) })}</span>
                ) : null}
              </div>
              {page.public_url ? <code className="block truncate rounded bg-muted px-2 py-1 text-xs">{page.public_url}</code> : null}
              {can('pages:publish') ? (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" disabled={dirty} onClick={() => setPublishing(true)}>
                    <Rocket aria-hidden /> {t('landing.publish.action')}
                  </Button>
                  {page.status === 'published' ? <UnpublishButton page={page} /> : null}
                </div>
              ) : null}
              {dirty ? <p className="text-xs text-amber-700 dark:text-amber-300">{t('landing.settings.saveFirst')}</p> : null}
            </div>
          </SectionCard>
          <SectionCard title={t('landing.versions.title')}>
            <VersionsPanel page={page} />
          </SectionCard>
        </aside>
      </PageBody>
      {publishing ? <PublishDialog page={page} onClose={() => setPublishing(false)} /> : null}
    </>
  );
}
