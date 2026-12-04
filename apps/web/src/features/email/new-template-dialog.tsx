import { EMAIL_BODY_MAX_CHARS } from '@amable/api-types';
import { EmailPreview, type JSONContent } from '@amable/editor';
import { compileEmail, DEFAULT_EMAIL_THEME, type TiptapDocument } from '@amable/email-render';
import type { MessageKey } from '@amable/i18n';
import { toast } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Label } from '@amable/ui/ui/label';
import { Textarea } from '@amable/ui/ui/textarea';
import { useNavigate } from '@tanstack/react-router';
import { ArrowLeft, Code, FileUp, Plus, TriangleAlert, Info } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { folderKeys } from '../folders/api';
import { landingClient } from '../landing/api/client';
import { emailKeys, useEmailApi, useEmailMutation, usePermissions } from './api';
import { GMAIL_CLIP_BYTES, SAMPLE_CONTEXT } from './components';
import { useBrandTheme } from './editor-props';
import {
  IMPORT_MAX_CHARS,
  imageUrls,
  importEmailHtml,
  type ImportedEmail,
  type ImportWarning,
} from './import-html';
import { copyImages } from './import-images';
import { STARTER_IDS, starterDocument, type StarterId } from './starters';

const STARTER_NAMES: Readonly<Record<StarterId, readonly [MessageKey, MessageKey]>> = {
  newsletter: ['email.starters.newsletter', 'email.starters.newsletterHint'],
  welcome: ['email.starters.welcome', 'email.starters.welcomeHint'],
  promotion: ['email.starters.promotion', 'email.starters.promotionHint'],
  event: ['email.starters.event', 'email.starters.eventHint'],
  receipt: ['email.starters.receipt', 'email.starters.receiptHint'],
  plain: ['email.starters.plain', 'email.starters.plainHint'],
};

interface Draft {
  readonly name: string;
  readonly subject: string;
  readonly body: TiptapDocument;
  /** Copy the images into the media library before saving. */
  readonly images?: boolean;
}

/** New template: empty, from a ready-made one, or from the HTML of an existing email. */
export function NewTemplateDialog({
  folderId,
  onClose,
}: {
  /** Folder of the new template (null = unfiled). */
  folderId: string | null;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { slug, api } = useEmailApi();
  const navigate = useNavigate();
  const [step, setStep] = useState<'gallery' | 'html'>('gallery');
  const [progress, setProgress] = useState<string | null>(null);
  const theme = useBrandTheme();
  const unsubscribeLabel = t('editor.unsubscribeDefault');
  const hasLogo = theme.logoUrl != null;
  const emailTheme = { ...DEFAULT_EMAIL_THEME, ...theme };
  const { primaryColor } = emailTheme;
  const create = useEmailMutation({
    mutationFn: async (draft: Draft) => {
      let body = draft.body;
      if (draft.images === true) {
        const out = await copyImages(body, landingClient(slug).media, (done, total) =>
          setProgress(total === 0 ? null : t('email.import.copying', { done, total })),
        );
        body = out.doc;
        if (out.failed > 0) toast.warning(t('email.import.imagesFailed', { count: out.failed }));
      }
      return api.templates.create({
        name: draft.name.slice(0, 200),
        subject: draft.subject.slice(0, 300),
        body: body as JSONContent & { type: 'doc' },
        folder_id: folderId,
      });
    },
    invalidate: [emailKeys.templates(slug), folderKeys.tree(slug, 'email_template')],
    onSuccess: (template) =>
      void navigate({
        to: '/t/$tenant/templates/$templateId',
        params: { tenant: slug, templateId: template.id },
      }),
  });
  const starters = useMemo(
    () =>
      STARTER_IDS.map((id) => ({
        id,
        body: starterDocument(id, {
          locale: locale === 'it' ? 'it' : 'en',
          unsubscribeLabel,
          logo: hasLogo,
          primaryColor,
        }),
      })),
    [hasLogo, locale, primaryColor, unsubscribeLabel],
  );
  const options = useMemo(
    () => ({ lang: locale, theme, unsubscribeLabel }),
    [locale, theme, unsubscribeLabel],
  );
  const blank = useMemo<TiptapDocument>(
    () => ({
      type: 'doc',
      content: [
        { type: 'paragraph' },
        { type: 'emailFooter', attrs: { unsubscribeLabel }, content: [{ type: 'paragraph' }] },
      ],
    }),
    [unsubscribeLabel],
  );
  const page = emailTheme.backgroundColor;
  return (
    <Dialog open onOpenChange={(open) => (open || create.isPending ? undefined : onClose())}>
      <DialogContent className="flex max-h-[94dvh] w-[min(1180px,96vw)] max-w-none flex-col overflow-y-auto sm:max-w-none">
        {step === 'gallery' ? (
          <>
            <DialogHeader>
              <DialogTitle>{t('email.templates.new')}</DialogTitle>
              <DialogDescription>{t('email.starters.hint')}</DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(14rem,100%),1fr))] gap-4">
              <GalleryCard
                title={t('email.starters.blank')}
                hint={t('email.starters.blankHint')}
                disabled={create.isPending}
                onSelect={() =>
                  create.mutate({ name: t('email.templates.untitled'), subject: '', body: blank })
                }
              >
                <Plus className="size-8" aria-hidden />
              </GalleryCard>
              <GalleryCard
                title={t('email.starters.html')}
                hint={t('email.starters.htmlHint')}
                disabled={create.isPending}
                onSelect={() => setStep('html')}
              >
                <Code className="size-8" aria-hidden />
              </GalleryCard>
              {starters.map(({ id, body }) => (
                <GalleryCard
                  key={id}
                  title={t(STARTER_NAMES[id][0])}
                  hint={t(STARTER_NAMES[id][1])}
                  disabled={create.isPending}
                  onSelect={() =>
                    create.mutate({ name: t(STARTER_NAMES[id][0]), subject: '', body })
                  }
                >
                  <div
                    className="absolute inset-0 overflow-hidden"
                    style={{ backgroundColor: page }}
                  >
                    {/* The email at its real width, made small. */}
                    <div
                      className="pointer-events-none absolute top-0 left-1/2 w-[640px] origin-top -translate-x-1/2 scale-[0.36] [&_iframe]:h-[620px] [&_iframe]:rounded-none [&_iframe]:border-0"
                      inert
                    >
                      <EmailPreview
                        doc={body as JSONContent}
                        context={SAMPLE_CONTEXT}
                        options={options}
                      />
                    </div>
                  </div>
                </GalleryCard>
              ))}
            </div>
          </>
        ) : (
          <ImportStep
            pending={create.isPending}
            progress={progress}
            onBack={() => setStep('gallery')}
            onCreate={(draft) => create.mutate(draft)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function GalleryCard({
  title,
  hint,
  disabled,
  onSelect,
  children,
}: {
  title: string;
  hint: string;
  disabled: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSelect}
      className="group flex cursor-pointer flex-col gap-1 rounded-lg text-left outline-none disabled:cursor-default disabled:opacity-60"
    >
      <span className="relative grid h-52 w-full place-items-center overflow-hidden rounded-lg border bg-(--obsidian-dashboard-shell-muted) text-(--obsidian-dashboard-shell-text-subtle) group-hover:border-current group-focus-visible:ring-2 group-focus-visible:ring-ring">
        {children}
      </span>
      <span className="mt-1 text-sm font-medium">{title}</span>
      <span className="text-sm text-(--obsidian-dashboard-shell-text-subtle)">{hint}</span>
    </button>
  );
}

type Read =
  { readonly imported: ImportedEmail; readonly bytes: number } | { readonly error: MessageKey };

function ImportStep({
  pending,
  progress,
  onBack,
  onCreate,
}: {
  pending: boolean;
  progress: string | null;
  onBack: () => void;
  onCreate: (draft: Draft) => void;
}) {
  const { t, locale } = useI18n();
  const { can } = usePermissions();
  const copies = can('pages:write');
  const theme = useBrandTheme();
  const file = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState({ html: '', name: '' });
  const [read, setRead] = useState<Read | null>(null);
  const unsubscribeLabel = t('editor.unsubscribeDefault');
  const options = useMemo(
    () => ({ lang: locale, theme, unsubscribeLabel }),
    [locale, theme, unsubscribeLabel],
  );

  const convert = (html: string) => {
    if (html.length > IMPORT_MAX_CHARS) return setRead({ error: 'email.import.tooLarge' });
    if (!/<[a-z][\s\S]*>/i.test(html)) return setRead({ error: 'email.import.notHtml' });
    try {
      const imported = importEmailHtml(html, { unsubscribeLabel });
      // Images written inside the HTML become addresses when they are copied.
      const body = JSON.stringify(imported.doc);
      const stored = copies ? body.replace(/data:image\/[^"'\\]+/g, '') : body;
      if (stored.length > EMAIL_BODY_MAX_CHARS)
        return setRead({ error: 'email.import.bodyTooLarge' });
      setRead({
        imported,
        bytes: new Blob([compileEmail(imported.doc, options).htmlTemplate]).size,
      });
    } catch {
      setRead({ error: 'email.import.failed' });
    }
  };
  const pick = async (picked: File | undefined) => {
    if (picked === undefined) return;
    // Checked before reading: a wrong file can be huge.
    if (picked.size > IMPORT_MAX_CHARS * 4) return setRead({ error: 'email.import.tooLarge' });
    const html = await picked.text();
    setSource({ html, name: picked.name.replace(/\.html?$/i, '') });
    convert(html);
  };
  const result = read !== null && 'imported' in read ? read : null;
  const images = result === null ? 0 : imageUrls(result.imported.doc).length;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('email.import.title')}</DialogTitle>
        <DialogDescription>{t('email.import.description')}</DialogDescription>
      </DialogHeader>
      <input
        ref={file}
        type="file"
        accept=".html,.htm,text/html"
        className="hidden"
        onChange={(event) => {
          void pick(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      {result === null ? (
        <div className="grid gap-3">
          <div>
            <Button type="button" variant="outline" onClick={() => file.current?.click()}>
              <FileUp aria-hidden />
              {t('email.import.upload')}
            </Button>
          </div>
          <Label htmlFor="import-html">{t('email.import.paste')}</Label>
          <Textarea
            id="import-html"
            value={source.html}
            spellCheck={false}
            className="field-sizing-fixed h-72 font-mono text-xs"
            onChange={(event) => setSource({ html: event.target.value, name: '' })}
          />
          {read !== null && 'error' in read ? (
            <p role="alert" className="text-sm text-destructive">
              {t(read.error)}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1fr_1fr_18rem]">
          <section className="grid min-w-0 content-start gap-2">
            <h3 className="text-sm font-medium">{t('email.import.original')}</h3>
            <iframe
              title={t('email.import.original')}
              sandbox=""
              srcDoc={source.html}
              className="h-[60vh] w-full rounded-[10px] border bg-white"
            />
          </section>
          <section className="grid min-w-0 content-start gap-2 [&_iframe]:h-[60vh] [&_iframe]:min-h-0">
            <h3 className="text-sm font-medium">{t('email.import.result')}</h3>
            <EmailPreview
              doc={result.imported.doc as JSONContent}
              context={SAMPLE_CONTEXT}
              options={options}
            />
          </section>
          <section className="grid min-w-0 content-start gap-3">
            <h3 className="text-sm font-medium">{t('email.import.check')}</h3>
            <ul className="grid gap-3 text-sm">
              {result.bytes > GMAIL_CLIP_BYTES ? (
                <Notice
                  warn
                  title={t('email.preview.tooLarge', { size: Math.round(result.bytes / 1024) })}
                />
              ) : null}
              {result.imported.warnings.map((warning) => (
                <Warning key={warning.code} warning={warning} />
              ))}
              {images > 0 ? (
                <Notice
                  warn={!copies}
                  title={t(copies ? 'email.import.imagesCopied' : 'email.import.imagesLinked', {
                    count: images,
                  })}
                />
              ) : null}
              {result.imported.warnings.length === 0 &&
              images === 0 &&
              result.bytes <= GMAIL_CLIP_BYTES ? (
                <Notice title={t('email.import.allGood')} />
              ) : null}
            </ul>
          </section>
        </div>
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={result === null ? onBack : () => setRead(null)}
        >
          <ArrowLeft aria-hidden />
          {t(result === null ? 'email.common.back' : 'email.import.change')}
        </Button>
        {result === null ? (
          <Button
            type="button"
            disabled={source.html.trim() === ''}
            onClick={() => convert(source.html)}
          >
            {t('email.import.convert')}
          </Button>
        ) : (
          <Button
            type="button"
            disabled={pending}
            onClick={() =>
              onCreate({
                name: result.imported.title || source.name || t('email.templates.untitled'),
                subject: result.imported.title,
                body: result.imported.doc,
                images: copies,
              })
            }
          >
            {pending ? (progress ?? t('email.import.creating')) : t('email.import.create')}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function Notice({
  title,
  detail,
  warn = false,
}: {
  title: string;
  detail?: string;
  warn?: boolean;
}) {
  const Icon = warn ? TriangleAlert : Info;
  return (
    <li className="flex gap-2">
      <Icon
        className={`mt-0.5 size-4 shrink-0 ${warn ? 'text-amber-600' : 'text-(--obsidian-dashboard-shell-text-subtle)'}`}
        aria-hidden
      />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p>{title}</p>
        {detail === undefined ? null : (
          <p className="text-(--obsidian-dashboard-shell-text-subtle)">{detail}</p>
        )}
      </div>
    </li>
  );
}

function Warning({ warning }: { warning: ImportWarning }) {
  const { t } = useI18n();
  switch (warning.code) {
    case 'raw':
      return (
        <Notice
          warn
          title={t('email.import.raw', { count: warning.count })}
          detail={t('email.import.rawHint')}
        />
      );
    case 'missing_images':
      return (
        <Notice
          warn
          title={t('email.import.missingImages', { count: warning.count })}
          detail={t('email.import.missingImagesHint')}
        />
      );
    case 'unknown_fields':
      return (
        <Notice warn title={t('email.import.unknownFields')} detail={warning.names.join(', ')} />
      );
    case 'empty_links':
      return (
        <Notice
          warn
          title={t('email.import.emptyLinks', { count: warning.count })}
          detail={t('email.import.emptyLinksHint')}
        />
      );
    case 'background_images':
      return (
        <Notice
          warn
          title={t('email.import.backgroundImages', { count: warning.count })}
          detail={t('email.import.backgroundImagesHint')}
        />
      );
    case 'unsupported':
      return (
        <Notice warn title={t('email.import.unsupported')} detail={warning.names.join(', ')} />
      );
    case 'hidden':
      return (
        <Notice
          title={t('email.import.hidden', { count: warning.count })}
          detail={t('email.import.hiddenHint')}
        />
      );
    case 'phone_styles':
      return (
        <Notice title={t('email.import.phoneStyles')} detail={t('email.import.phoneStylesHint')} />
      );
    case 'service_links':
      return (
        <Notice
          title={t('email.import.serviceLinks')}
          detail={t('email.import.serviceLinksHint')}
        />
      );
    case 'fields':
      return <Notice title={t('email.import.fields')} detail={warning.names.join(', ')} />;
  }
}
