import type { Contact } from '@amable/api-types';
import { defaultLiquidFields, EmailPreview, type JSONContent, type LiquidFieldGroup } from '@amable/editor';
import { compileEmail, type TiptapDocument } from '@amable/email-render';
import { toast } from '@amable/ui';
import { Alert, AlertDescription, AlertTitle } from '@amable/ui/ui/alert';
import { Button } from '@amable/ui/ui/button';
import { Checkbox } from '@amable/ui/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { Label } from '@amable/ui/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@amable/ui/ui/tabs';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Clock, Copy, Monitor, Send, Smartphone, X } from 'lucide-react';
import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { useI18n } from '../../i18n';
import { useMe } from '../../lib/api';
import { emailKeys, useEmailApi, useEmailMutation } from './api';
import { useBrandTheme } from './editor-props';
import { contactLabel } from './format';

/**
 * Gentle notice while the sending limit is reached: emails wait in the queue
 * and go out by themselves. Never shows the plan or the numbers.
 */
export function CapacityNotice({ className }: { className?: string }) {
  const { t, formatLocale: locale } = useI18n();
  const { slug, api } = useEmailApi();
  const settings = useQuery({
    queryKey: emailKeys.settings(slug),
    queryFn: api.settings.get,
    refetchInterval: (query) => (query.state.data?.capacity.limited === true ? 60_000 : false),
  });
  const s = settings.data;
  if (s?.capacity.limited !== true) return null;
  const time = s.capacity.until === null ? '' : new Date(s.capacity.until).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return (
    <Alert className={className}>
      <Clock className="size-4" />
      <AlertTitle>{t('email.capacity.title')}</AlertTitle>
      <AlertDescription>
        <p>{s.capacity.window === 'day' ? t('email.capacity.day') : t('email.capacity.hour', { time })}</p>
        {s.rate_managed ? (
          <Link to="/t/$tenant/settings/billing" params={{ tenant: slug }} className="font-medium underline">
            {s.rate_dedicated ? t('email.capacity.change') : t('email.capacity.increase')}
          </Link>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

/** Liquid fields of the `{{` picker: built-ins, contact custom fields and Dynamic Content snippets. */
export function useLiquidFields(): LiquidFieldGroup[] {
  const { slug, api } = useEmailApi();
  const { t } = useI18n();
  const custom = useQuery({ queryKey: emailKeys.crm(slug, 'customFields'), queryFn: api.crm.customFields, staleTime: 60_000 });
  const snippets = useQuery({ queryKey: emailKeys.snippets(slug), queryFn: api.snippets.list, staleTime: 30_000 });
  return useMemo(() => {
    const groups = defaultLiquidFields(
      (custom.data?.data ?? []).map((field) => ({ key: field.key, label: field.label })),
    );
    const list = snippets.data?.data ?? [];
    if (list.length > 0) {
      groups.push({
        id: 'snippets',
        label: t('email.snippets.group'),
        fields: list.map((s) => ({ path: `snippets.${s.key}`, label: s.name })),
      });
    }
    return groups;
  }, [custom.data, snippets.data, t]);
}

/** Search-as-you-type contact picker (preview with a real contact). */
function ContactPicker({
  value,
  onChange,
}: {
  value: Contact | null;
  onChange: (contact: Contact | null) => void;
}) {
  const { t } = useI18n();
  const { slug, api } = useEmailApi();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(q.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [q]);
  const results = useQuery({
    queryKey: emailKeys.crm(slug, `contacts:${debounced}`),
    queryFn: () => api.crm.searchContacts(debounced),
    enabled: value === null,
  });
  if (value !== null) {
    return (
      <div className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm">
        <span className="min-w-0 flex-1 truncate">{contactLabel(value)}</span>
        <Button type="button" size="icon" variant="ghost" className="size-6" onClick={() => onChange(null)} aria-label={t('email.preview.sample')}>
          <X className="size-3.5" />
        </Button>
      </div>
    );
  }
  return (
    <div className="grid gap-1">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('email.preview.searchContact')} />
      {(results.data?.data.length ?? 0) > 0 && q !== '' ? (
        <ul className="max-h-48 overflow-auto rounded-md border text-sm">
          {results.data?.data.map((contact) => (
            <li key={contact.id}>
              <button
                type="button"
                className="w-full truncate px-2 py-1.5 text-left hover:bg-(--obsidian-dashboard-shell-muted)"
                onClick={() => {
                  onChange(contact);
                  setQ('');
                }}
              >
                {contactLabel(contact)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export const SAMPLE_CONTEXT = {
  contact: { first_name: 'Ada', last_name: 'Lovelace', full_name: 'Ada Lovelace', email: 'ada@example.com', tags: [], custom: {} },
  owner: { name: 'Marco Rossi', email: 'marco@example.com' },
  company: { name: 'Analytical Engines Srl' },
  snippets: {},
};

/** Gmail hides what comes after about 102 KB. */
export const GMAIL_CLIP_BYTES = 100 * 1024;

type PreviewView = 'html' | 'text' | 'code';

/** Live preview of the email as a sample or a real contact receives it. */
function EmailPreviewPanel({
  doc,
  subject,
  preheader,
  contact,
  onContactChange,
}: {
  doc: JSONContent;
  subject: string;
  /** Written outside the document (automation steps). */
  preheader?: string | undefined;
  contact: Contact | null;
  onContactChange: (contact: Contact | null) => void;
}) {
  const { t } = useI18n();
  const { slug, api } = useEmailApi();
  const theme = useBrandTheme();
  const [view, setView] = useState<PreviewView>('html');
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const settings = useQuery({ queryKey: emailKeys.settings(slug), queryFn: api.settings.get, staleTime: 30_000 });
  const context = useQuery({
    queryKey: emailKeys.crm(slug, `preview:${contact?.id ?? ''}`),
    queryFn: () => api.previewContext(contact?.id ?? ''),
    enabled: contact !== null,
  });
  // As when sending: a document without its own footer gets the default one, not in the language of the app.
  const options = useMemo(
    () => ({
      subject,
      preheader,
      theme,
      ...(settings.data?.physical_address ? { footerAddress: settings.data.physical_address } : {}),
      ...(settings.data?.timezone ? { timezone: settings.data.timezone } : {}),
    }),
    [preheader, settings.data?.physical_address, settings.data?.timezone, subject, theme],
  );
  const html = useMemo(() => {
    try {
      return compileEmail(doc as TiptapDocument, options).htmlTemplate;
    } catch {
      return ''; // EmailPreview shows the error
    }
  }, [doc, options]);
  const bytes = new Blob([html]).size;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid min-w-64 flex-1 gap-1.5">
          <Label>{t('email.preview.as')}</Label>
          <ContactPicker value={contact} onChange={onContactChange} />
        </div>
        <div className="flex flex-wrap gap-2">
          {view === 'html' ? (
            <Tabs value={device} onValueChange={(value) => setDevice(value === 'mobile' ? 'mobile' : 'desktop')}>
              <TabsList>
                <TabsTrigger value="desktop" aria-label={t('email.preview.desktop')}>
                  <Monitor className="size-3.5" aria-hidden />
                  {t('email.preview.desktop')}
                </TabsTrigger>
                <TabsTrigger value="mobile" aria-label={t('email.preview.mobile')}>
                  <Smartphone className="size-3.5" aria-hidden />
                  {t('email.preview.mobile')}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          ) : null}
          {view === 'code' ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => void navigator.clipboard.writeText(html).then(() => toast.success(t('email.preview.copied')))}
            >
              <Copy aria-hidden />
              {t('email.preview.copy')}
            </Button>
          ) : null}
          <Tabs value={view} onValueChange={(value) => setView(value as PreviewView)}>
            <TabsList>
              <TabsTrigger value="html">{t('email.preview.email')}</TabsTrigger>
              <TabsTrigger value="text">{t('email.preview.text')}</TabsTrigger>
              <TabsTrigger value="code">{t('email.preview.html')}</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </div>
      {bytes > GMAIL_CLIP_BYTES ? (
        <p className="text-sm text-amber-600" role="status">
          {t('email.preview.tooLarge', { size: Math.round(bytes / 1024) })}
        </p>
      ) : null}
      {view === 'code' ? (
        <pre className="max-h-[70vh] overflow-auto rounded-lg border p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
          {html}
        </pre>
      ) : (
        <div
          className={
            device === 'mobile' && view === 'html'
              ? 'mx-auto w-[375px] max-w-full overflow-hidden rounded-[1.5rem] border-8 border-(--obsidian-dashboard-shell-muted)'
              : 'w-full'
          }
          data-device={device}
        >
          <EmailPreview
            doc={doc}
            context={contact !== null && context.data ? context.data.context : SAMPLE_CONTEXT}
            options={options}
            view={view}
          />
        </div>
      )}
    </div>
  );
}

/** The preview behind the button of the email editors, so the canvas keeps the whole width. */
export function EmailPreviewDialog({
  open,
  onOpenChange,
  ...preview
}: { open: boolean; onOpenChange: (open: boolean) => void } & ComponentProps<typeof EmailPreviewPanel>) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94dvh] w-[min(900px,96vw)] max-w-none overflow-y-auto sm:max-w-none">
        <DialogHeader>
          <DialogTitle>{t('email.preview.title')}</DialogTitle>
        </DialogHeader>
        <EmailPreviewPanel {...preview} />
      </DialogContent>
    </Dialog>
  );
}

/** Test send to workspace members only (server enforces it too). */
export function TestSendDialog({
  open,
  onOpenChange,
  send,
  contact,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  send: (input: { user_ids: string[]; contact_id?: string }) => Promise<{ sent: { email: string }[] }>;
  contact: Contact | null;
}) {
  const { t } = useI18n();
  const { slug, api } = useEmailApi();
  const me = useMe();
  const directory = useQuery({ queryKey: emailKeys.crm(slug, 'directory'), queryFn: api.tenant.directory, enabled: open });
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    if (open && me.data?.user.id) setSelected([me.data.user.id]);
  }, [open, me.data?.user.id]);
  const mutation = useEmailMutation({
    mutationFn: () => send({ user_ids: selected, ...(contact === null ? {} : { contact_id: contact.id }) }),
    success: (out) => t('email.test.sent', { emails: out.sent.map((s) => s.email).join(', ') }),
    onSuccess: () => onOpenChange(false),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('email.test.title')}</DialogTitle>
          <DialogDescription>{t('email.test.body')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Label>{t('email.test.recipients')}</Label>
          {(directory.data?.members ?? []).map((member) => (
            <label key={member.id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={selected.includes(member.id)}
                onCheckedChange={(checked) =>
                  setSelected((current) =>
                    checked === true ? [...new Set([...current, member.id])] : current.filter((id) => id !== member.id),
                  )
                }
              />
              {member.name}
            </label>
          ))}
          <p className="text-xs text-(--obsidian-dashboard-shell-text-subtle)">
            {t('email.test.contact')}: {contact === null ? t('email.preview.sample') : contactLabel(contact)}
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('email.common.cancel')}
          </Button>
          <Button disabled={selected.length === 0 || mutation.isPending} onClick={() => mutation.mutate(undefined)}>
            <Send className="size-4" />
            {t('email.test.send')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
