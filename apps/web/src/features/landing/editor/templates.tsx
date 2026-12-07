import { cloneNodeWithNewIds, TEMPLATE_REF_TYPE, type BuilderDocument, type ElementNode } from '@amable/builder';
import { Button } from '@amable/ui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { Spinner } from '@amable/ui/ui/spinner';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, RefreshCw } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useI18n } from '../../../i18n';
import { landingKeys, useDates, useLanding, useLandingMutation, useTemplates, useTemplateUsage } from '../api/hooks';
import type { LandingPage } from '../api/types';
import { Choice, FormField } from '../components/common';

/** Editor address of a page or template, for links that open in a new tab. */
export const editorHref = (slug: string, pageId: string) =>
  `/t/${encodeURIComponent(slug)}/landing-pages/${encodeURIComponent(pageId)}/edit`;

/** Panel of a synced template block: which template, and the way to edit it. */
export function TemplateRefPanel({
  node,
  disabled,
  onChange,
}: {
  node: ElementNode;
  disabled?: boolean;
  onChange: (templateId: string | null) => void;
}) {
  const { t } = useI18n();
  const { slug } = useLanding();
  const templates = useTemplates();
  const current = typeof node.settings.templateId === 'string' ? node.settings.templateId : null;
  const options = (templates.data ?? []).map((tpl) => ({
    value: tpl.id,
    label: tpl.published_version_id === null ? t('landing.templates.unpublishedOption', { name: tpl.title }) : tpl.title,
  }));
  if (current !== null && !options.some((o) => o.value === current)) {
    options.unshift({ value: current, label: t('landing.templates.missingOption') });
  }
  return (
    <div className="grid gap-3 p-3">
      <FormField label={t('landing.templates.pick')}>
        {(id) =>
          templates.isPending ? (
            <Spinner />
          ) : (
            <Choice id={id} value={current} options={options} noneLabel={t('landing.templates.none')} disabled={disabled} onChange={onChange} />
          )
        }
      </FormField>
      {current !== null ? (
        <Button asChild variant="outline" size="sm" className="w-full">
          <a href={editorHref(slug, current)} target="_blank" rel="noopener noreferrer">
            <ExternalLink aria-hidden /> {t('landing.templates.open')}
          </a>
        </Button>
      ) : null}
      <p className="text-xs text-muted-foreground">{t('landing.templates.readOnly')}</p>
    </div>
  );
}

/** Head of the template editor: where it is used and how the last update of the pages went. */
export function TemplateBanner({ template, canPublish }: { template: LandingPage; canPublish: boolean }) {
  const { t } = useI18n();
  const { slug, api } = useLanding();
  const { dateTime } = useDates();
  const usage = useTemplateUsage(template.id);
  const [open, setOpen] = useState(false);
  const meta = useQuery({
    queryKey: [...landingKeys.page(slug, template.id), 'meta'],
    queryFn: () => api.pages.meta(template.id),
    initialData: template,
    refetchInterval: (query) => (query.state.data?.template_sync?.state === 'running' ? 2000 : false),
  });
  const sync = meta.data.template_sync;
  const retry = useLandingMutation({
    mutationFn: () => api.templates.updatePages(template.id),
    invalidate: [landingKeys.page(slug, template.id)],
    success: t('landing.templates.retryStarted'),
  });
  const pages = usage.data?.data ?? [];
  const live = pages.filter((p) => p.live).length;
  return (
    <div className="grid gap-1 border-b bg-violet-500/5 px-4 py-2 text-sm" data-testid="template-banner">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium text-violet-700 dark:text-violet-300">{t('landing.templates.kind')}</span>
        {usage.isPending ? (
          <Spinner />
        ) : (
          <button type="button" className="cursor-pointer underline-offset-2 hover:underline" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {t('landing.templates.usedIn', { count: pages.length, live })}
          </button>
        )}
        <span className="text-xs text-muted-foreground">{t('landing.templates.howItWorks')}</span>
        {sync?.state === 'running' ? (
          <span className="flex items-center gap-1.5 text-xs">
            <Spinner /> {t('landing.templates.syncRunning', { count: sync.pages })}
          </span>
        ) : sync?.state === 'done' ? (
          <span className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 aria-hidden className="size-3.5" /> {t('landing.templates.syncDone', { count: sync.pages, date: dateTime(sync.at) })}
          </span>
        ) : sync?.state === 'failed' ? (
          <span className="flex flex-wrap items-center gap-1.5 text-xs text-destructive" role="alert">
            <AlertTriangle aria-hidden className="size-3.5" /> {t('landing.templates.syncFailed', { count: sync.pages })}
            {canPublish ? (
              <Button type="button" variant="outline" size="sm" className="h-6" disabled={retry.isPending} onClick={() => retry.mutate(undefined)}>
                <RefreshCw aria-hidden /> {t('landing.templates.retry')}
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
      {open ? (
        pages.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('landing.templates.unused')}</p>
        ) : (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {pages.map((p) => (
              <li key={p.id}>
                <a className="cursor-pointer underline underline-offset-2" href={editorHref(slug, p.id)} target="_blank" rel="noopener noreferrer">
                  {p.title}
                </a>{' '}
                <span className="text-muted-foreground">
                  {p.live ? t('landing.templates.pageLive') : t('landing.templates.pageDraft')}
                </span>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

/**
 * "Save as template": the block becomes a template (published at once when the
 * user may publish) and the page keeps a reference to it in the same place.
 */
export function SaveTemplateDialog({
  node,
  doc,
  folderId,
  canPublish,
  onClose,
  onCreated,
}: {
  node: ElementNode;
  doc: BuilderDocument;
  folderId: string | null;
  canPublish: boolean;
  onClose: () => void;
  onCreated: (ref: ElementNode) => void;
}) {
  const { t } = useI18n();
  const { slug, api } = useLanding();
  const [name, setName] = useState('');
  const create = useLandingMutation({
    mutationFn: async () => {
      const document: BuilderDocument = { editorKind: 'canvas', tokens: doc.tokens, body: [cloneNodeWithNewIds(node)] };
      const template = await api.templates.create({ title: name.trim(), document, folder_id: folderId });
      let published = false;
      if (canPublish) {
        const fresh = await api.pages.get(template.id);
        await api.pages.publish(template.id, fresh.draft_revision);
        published = true;
      }
      return { template, published };
    },
    invalidate: [landingKeys.root(slug)],
    success: ({ template, published }) =>
      t(published ? 'landing.templates.created' : 'landing.templates.createdUnpublished', { name: template.title }),
    onSuccess: ({ template }) => {
      onCreated({ id: node.id, type: TEMPLATE_REF_TYPE, settings: { templateId: template.id }, styles: [], children: [], locked: false });
      onClose();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() !== '') create.mutate(undefined);
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('landing.templates.saveTitle')}</DialogTitle>
            <DialogDescription>{t('landing.templates.saveHint')}</DialogDescription>
          </DialogHeader>
          <FormField label={t('landing.templates.name')}>
            {(id) => <Input id={id} autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />}
          </FormField>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={name.trim() === '' || create.isPending}>
              {create.isPending ? <Spinner /> : null} {t('landing.templates.saveAction')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
