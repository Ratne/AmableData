import type { Contact } from '@amable/api-types/crm';
import type {
  EmailMessage,
  SalesEmailDraft,
  SalesEmailReply,
  SaveSalesEmailDraftInput,
  SalesSendEmailInput,
} from '@amable/api-types';
import { AmableEditor, defaultLiquidFields, type JSONContent } from '@amable/editor';
import { brandTheme } from '@amable/email-render';
import { Button } from '@amable/ui/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { Label } from '@amable/ui/ui/label';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Mail, Send } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../../i18n';
import { editorLabels } from '../../../lib/labels';
import { EmailPreview } from '@amable/editor';
import { ErrorNotice } from './states';
import { crmKeys, useCrm, useCrmMutation } from '../api/hooks';

const EMPTY_BODY: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };

type TimelineEntry =
  | { kind: 'sent'; id: string; at: string; message: EmailMessage }
  | { kind: 'reply'; id: string; at: string; message: SalesEmailReply };

export function SalesEmailPanel({ contact }: { contact: Contact }) {
  const { t, formatLocale: locale } = useI18n();
  const { slug, api } = useCrm();
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState<JSONContent>(EMPTY_BODY);
  const [version, setVersion] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const editVersion = useRef(0);
  const lastSaveAttemptVersion = useRef<number | null>(null);
  const pendingSend = useRef<{ fingerprint: string; key: string } | null>(null);
  const settings = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'email', 'settings'],
    queryFn: api.sales.emails.settings,
    staleTime: 30_000,
  });
  const draft = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'email', 'draft', contact.id],
    queryFn: () => api.sales.emails.draft(contact.id),
    enabled: contact.id !== '',
  });
  const outbound = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'email', 'outbound', contact.id],
    queryFn: () => api.sales.emails.outbound(contact.id, { limit: 50 }),
    enabled: contact.id !== '',
    refetchInterval: 15_000,
  });
  const replies = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'email', 'replies', contact.id],
    queryFn: () => api.sales.emails.replies(contact.id, { limit: 50 }),
    enabled: contact.id !== '',
    refetchInterval: 15_000,
  });
  const saveDraft = useCrmMutation<
    SaveSalesEmailDraftInput & { edit_version: number },
    SalesEmailDraft
  >({
    mutationFn: ({ edit_version: _editVersion, ...input }) =>
      api.sales.emails.saveDraft(contact.id, input),
    onSuccess: (saved, input) => {
      setVersion(saved.version);
      if (editVersion.current === input.edit_version) setDirty(false);
    },
  });
  const send = useCrmMutation<
    SalesSendEmailInput,
    { request_id: string; queued: true; reply_address: string }
  >({
    mutationFn: (input) => api.sales.emails.send(contact.id, input),
    success: t('sales.email.sent'),
    onSuccess: () => {
      pendingSend.current = null;
      setSubject('');
      setBody(EMPTY_BODY);
      editVersion.current += 1;
      setDirty(true);
      void queryClient.invalidateQueries({
        queryKey: [...crmKeys.root(slug), 'sales', 'email', 'outbound', contact.id],
      });
    },
  });
  useEffect(() => {
    if (draft.data === undefined || hydrated) return;
    setSubject(draft.data.subject);
    setBody(draft.data.body as JSONContent);
    setVersion(draft.data.version);
    setHydrated(true);
  }, [draft.data, hydrated]);
  useEffect(() => {
    if (
      !hydrated ||
      !dirty ||
      saveDraft.isPending ||
      lastSaveAttemptVersion.current === editVersion.current
    )
      return;
    const timer = window.setTimeout(() => {
      lastSaveAttemptVersion.current = editVersion.current;
      saveDraft.mutate({
        subject,
        body: body as SaveSalesEmailDraftInput['body'],
        expected_version: version,
        edit_version: editVersion.current,
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [body, dirty, hydrated, saveDraft.isPending, subject, version]);

  const labels = useMemo(() => editorLabels(t), [t]);
  const fields = useMemo(() => defaultLiquidFields(), []);
  const options = useMemo(
    () => ({
      subject,
      theme: brandTheme(settings.data?.brand ?? null),
      ...(settings.data?.physical_address ? { footerAddress: settings.data.physical_address } : {}),
      ...(settings.data?.timezone ? { timezone: settings.data.timezone } : {}),
    }),
    [settings.data?.brand, settings.data?.physical_address, settings.data?.timezone, subject],
  );
  const context = useMemo(() => {
    const first = contact.given_name ?? '';
    const last = contact.family_name ?? '';
    return {
      contact: {
        first_name: first,
        last_name: last,
        full_name: [first, last].filter(Boolean).join(' '),
        email: contact.emails[0]?.email ?? '',
        phone: contact.phones[0]?.number ?? '',
        tags: [],
        custom: {},
      },
      owner: { name: '', email: settings.data?.owner_email ?? '', signature: '' },
      company: { name: '' },
      snippets: {},
    };
  }, [contact, settings.data?.owner_email]);
  const timeline = useMemo<TimelineEntry[]>(() => {
    const sent: TimelineEntry[] = (outbound.data?.data ?? []).map((message) => ({
      kind: 'sent',
      id: message.id,
      at: message.sent_at ?? message.created_at,
      message,
    }));
    const received: TimelineEntry[] = (replies.data?.data ?? []).map((message) => ({
      kind: 'reply',
      id: message.id,
      at: message.received_at,
      message,
    }));
    return [...sent, ...received].sort(
      (a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id),
    );
  }, [outbound.data, replies.data]);
  const canSend =
    settings.data?.can_send === true &&
    settings.data.replies_configured &&
    Boolean(settings.data.from_email) &&
    Boolean(contact.emails[0]?.email) &&
    hydrated &&
    !dirty &&
    !saveDraft.isPending &&
    !send.isPending;

  return (
    <section className="space-y-4 rounded-lg border bg-card p-5 sm:p-6">
      <header className="flex items-center gap-2">
        <Mail className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-lg font-semibold">{t('sales.email.title')}</h2>
        {saveDraft.isPending ? (
          <span className="text-xs text-muted-foreground" aria-live="polite">
            {t('sales.email.saving')}
          </span>
        ) : hydrated && !dirty ? (
          <span className="text-xs text-muted-foreground" aria-live="polite">
            {t('sales.email.saved')}
          </span>
        ) : null}
      </header>
      {draft.isError ? <ErrorNotice error={draft.error} /> : null}
      {settings.isPending || draft.isPending ? (
        <div className="h-28 animate-pulse rounded border bg-muted/40" aria-busy="true" />
      ) : settings.isError ? (
        <ErrorNotice error={settings.error} />
      ) : (
        <>
          {!settings.data.replies_configured ? (
            <p
              className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
              role="status"
            >
              {t('sales.email.replySetup')}
            </p>
          ) : null}
          {!settings.data.can_send ? (
            <p
              className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
              role="status"
            >
              {settings.data.block_reason ?? t('sales.email.senderUnavailable')}
            </p>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>{t('sales.email.recipient')}</Label>
              <p className="min-h-9 rounded-md border bg-muted/30 px-3 py-2 text-sm">
                {contact.emails[0]?.email ?? t('sales.email.senderUnavailable')}
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label>{t('sales.email.sender')}</Label>
              <p className="min-h-9 rounded-md border bg-muted/30 px-3 py-2 text-sm">
                {settings.data.from_name
                  ? `${settings.data.from_name} <${settings.data.from_email ?? ''}>`
                  : (settings.data.from_email ?? t('sales.email.senderUnavailable'))}
              </p>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`sales-email-subject-${contact.id}`}>{t('sales.email.subject')}</Label>
            <Input
              id={`sales-email-subject-${contact.id}`}
              value={subject}
              maxLength={300}
              disabled={!hydrated || send.isPending}
              onChange={(event) => {
                editVersion.current += 1;
                setSubject(event.target.value);
                setDirty(true);
              }}
            />
          </div>
          <div className="grid gap-1.5">
            <Label>{t('sales.email.body')}</Label>
            <AmableEditor
              key={`${contact.id}:${locale}`}
              mode="email"
              value={body}
              onChange={(next) => {
                editVersion.current += 1;
                setBody(next);
                setDirty(true);
              }}
              editable={hydrated && !send.isPending}
              liquidFields={fields}
              labels={labels}
              placeholder={t('editor.placeholder')}
              className="min-h-64 rounded-md border"
            />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={!hydrated}
              onClick={() => setPreviewOpen(true)}
            >
              <Eye aria-hidden="true" /> {t('sales.email.preview')}
            </Button>
            <Button
              type="button"
              disabled={!canSend || subject.trim() === ''}
              onClick={() => {
                const fingerprint = JSON.stringify([contact.id, subject.trim(), body]);
                if (pendingSend.current?.fingerprint !== fingerprint) {
                  pendingSend.current = { fingerprint, key: crypto.randomUUID() };
                }
                send.mutate({
                  request_key: pendingSend.current.key,
                  subject: subject.trim(),
                  body: body as SalesSendEmailInput['body'],
                });
              }}
            >
              <Send aria-hidden="true" />{' '}
              {send.isPending ? t('common.loading') : t('sales.email.send')}
            </Button>
          </div>
          {saveDraft.isError ? <ErrorNotice error={saveDraft.error} /> : null}
          <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
            <DialogContent className="max-h-[92dvh] w-[min(900px,96vw)] max-w-none overflow-y-auto sm:max-w-none">
              <DialogHeader>
                <DialogTitle>{t('sales.email.preview')}</DialogTitle>
              </DialogHeader>
              <div className="rounded-md border p-3">
                <EmailPreview
                  doc={body}
                  context={context}
                  options={options}
                  labels={{ error: t('sales.email.saveError') }}
                />
              </div>
            </DialogContent>
          </Dialog>
        </>
      )}

      <div className="space-y-3 border-t pt-4">
        <h3 className="font-medium">{t('sales.email.replies')}</h3>
        {outbound.isPending || replies.isPending ? (
          <div className="h-16 animate-pulse rounded border bg-muted/40" aria-busy="true" />
        ) : outbound.isError ? (
          <ErrorNotice error={outbound.error} />
        ) : replies.isError ? (
          <ErrorNotice error={replies.error} />
        ) : timeline.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('sales.email.empty')}</p>
        ) : (
          <ol className="divide-y rounded-lg border">
            {timeline.map((entry) => (
              <li key={`${entry.kind}:${entry.id}`} className="space-y-1 px-3 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {entry.kind === 'reply'
                      ? t('sales.email.replyFrom', { email: entry.message.from_email })
                      : (entry.message.subject ?? t('sales.email.title'))}
                  </span>
                  <time className="text-xs text-muted-foreground" dateTime={entry.at}>
                    {new Date(entry.at).toLocaleString(locale)}
                  </time>
                </div>
                {entry.kind === 'reply' ? (
                  <>
                    {entry.message.subject ? (
                      <p className="text-sm font-medium">{entry.message.subject}</p>
                    ) : null}
                    <p className="whitespace-pre-wrap break-words text-sm">
                      {entry.message.body_text}
                    </p>
                    {entry.message.has_attachments ? (
                      <p className="text-xs text-muted-foreground">
                        {t('sales.email.attachments')}
                      </p>
                    ) : null}
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">{entry.message.status}</p>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
