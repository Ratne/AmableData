import type { Contact, Opportunity, SalesGroup, Pipeline } from '@amable/api-types/crm';
import type {
  CreateSalesCallIntentInput,
  CreateSalesIntakeInput,
  RecordSalesCallInput,
  SalesCallIntent,
  SalesBookingOutcomeType,
  SalesHostBooking,
  SalesRecording,
  TransferSalesBatchInput,
  TransferSalesBatchResult,
} from '@amable/api-types';
import { Badge } from '@amable/ui/ui/badge';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import { Label } from '@amable/ui/ui/label';
import { Textarea } from '@amable/ui/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import {
  ArrowLeft,
  ArrowRightLeft,
  CalendarDays,
  Phone,
  Plus,
  Search,
  UserRound,
} from 'lucide-react';
import { useDeferredValue, useEffect, useState, type FormEvent } from 'react';
import { useI18n } from '../../../i18n';
import { formatDate } from '../../../lib/dates';
import { crmKeys, useCrm, useCrmMutation, usePermissions, useTenantMe } from '../api/hooks';
import { ErrorNotice } from '../components/states';
import { usePageChrome } from '@amable/ui';
import { ContactConversations } from '../../conversations/contact-panel';
import { SalesEmailPanel } from '../components/sales-email-panel';
import {
  clearSalesTransferCheckpoint,
  readSalesTransferCheckpoint,
  writeSalesTransferCheckpoint,
  type SalesTransferCheckpoint,
} from '../sales-transfer-checkpoint';

function displayName(contact: Contact, unnamed: string): string {
  return (
    [contact.given_name, contact.family_name].filter(Boolean).join(' ') ||
    contact.emails[0]?.email ||
    unnamed
  );
}

export function SalesWorkspacePage() {
  const { t } = useI18n();
  const { slug, api } = useCrm();
  const { can } = usePermissions();
  const me = useTenantMe();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Record<string, Contact>>({});
  const [batchTransfer, setBatchTransfer] = useState(false);
  const [transferCheckpoint, setTransferCheckpoint] = useState<SalesTransferCheckpoint | null>(
    null,
  );
  const transferCheckpointKey = me.data?.user?.id
    ? `sales-transfer:${slug}:${me.data.user.id}`
    : null;
  const q = useDeferredValue(search.trim());
  const contacts = useInfiniteQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'contacts', q],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.sales.contacts.list({
        limit: 50,
        ...(q ? { q } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  });
  const groups = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'groups'],
    queryFn: () => api.sales.groups.list(),
    enabled: can('sales:manage') || can('sales:write'),
  });
  usePageChrome({ title: t('sales.title') });
  const selectedContacts = Object.values(selected);
  const visibleContacts = contacts.data?.pages.flatMap((page) => page.data) ?? [];
  const managerGroups = (groups.data?.data ?? []).filter(
    (group) =>
      can('sales:manage') ||
      group.members.some(
        (member) =>
          member.user_id === me.data?.user?.id && member.member_role === 'manager' && member.active,
      ),
  );
  const canTransfer = managerGroups.length > 0;
  useEffect(() => {
    if (transferCheckpointKey !== null) {
      setTransferCheckpoint(readSalesTransferCheckpoint(transferCheckpointKey));
    }
  }, [transferCheckpointKey]);

  return (
    <main className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('sales.title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('sales.contacts.total', { count: contacts.data?.pages[0]?.total ?? 0 })}
          </p>
        </div>
        <Badge variant="secondary">{t('sales.contacts.assigned')}</Badge>
      </header>

      <SalesHostBookings />

      {canTransfer && selectedContacts.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-3">
          <span className="text-sm font-medium">
            {t('sales.transfer.selected', { count: selectedContacts.length })}
          </span>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => setSelected({})}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              disabled={groups.isPending || groups.isError || (groups.data?.data.length ?? 0) === 0}
              onClick={() => setBatchTransfer(true)}
            >
              <ArrowRightLeft aria-hidden="true" /> {t('sales.transfer.action')}
            </Button>
          </div>
        </div>
      ) : null}

      {canTransfer && transferCheckpoint !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3">
          <span className="text-sm">
            {t('sales.transfer.resumeProgress', {
              completed: transferCheckpoint.next_offset,
              total: transferCheckpoint.input.rows.length,
            })}
          </span>
          <Button type="button" variant="outline" onClick={() => setBatchTransfer(true)}>
            {t('sales.transfer.resume')}
          </Button>
        </div>
      ) : null}

      {canTransfer && visibleContacts.length > 0 ? (
        <label className="flex w-fit items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={visibleContacts.every((contact) => selected[contact.id] !== undefined)}
            onChange={(event) => {
              setSelected((current) => {
                const next = { ...current };
                for (const contact of visibleContacts) {
                  if (event.target.checked) next[contact.id] = contact;
                  else delete next[contact.id];
                }
                return next;
              });
            }}
          />
          {t('sales.transfer.selectVisible')}
        </label>
      ) : null}

      <div className="max-w-md space-y-1.5">
        <Label htmlFor="sales-contact-search">{t('sales.contacts.search')}</Label>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            id="sales-contact-search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('sales.contacts.searchPlaceholder')}
            className="pl-9"
            type="search"
          />
        </div>
      </div>

      {contacts.isPending ? (
        <div className="space-y-3" aria-label={t('common.loading')} aria-busy="true">
          {[0, 1, 2].map((row) => (
            <div key={row} className="h-20 animate-pulse rounded-lg border bg-muted/40" />
          ))}
        </div>
      ) : contacts.isError ? (
        <ErrorNotice error={contacts.error} />
      ) : (contacts.data?.pages.flatMap((page) => page.data).length ?? 0) === 0 ? (
        <div className="rounded-lg border bg-card px-5 py-12 text-center">
          <UserRound className="mx-auto size-8 text-muted-foreground" aria-hidden="true" />
          <p className="mt-3 font-medium">{t('sales.contacts.empty')}</p>
        </div>
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          {visibleContacts.map((contact) => {
            const name = displayName(contact, t('crm.contacts.unnamed'));
            const phone = contact.phones[0]?.number ?? null;
            const email = contact.emails[0]?.email ?? null;
            return (
              <li key={contact.id} className="flex items-center gap-3">
                {can('sales:manage') ? (
                  <input
                    type="checkbox"
                    className="ml-4 size-4 shrink-0"
                    aria-label={t('sales.transfer.selectContact', { name })}
                    checked={selected[contact.id] !== undefined}
                    onChange={(event) =>
                      setSelected((current) => {
                        const next = { ...current };
                        if (event.target.checked) next[contact.id] = contact;
                        else delete next[contact.id];
                        return next;
                      })
                    }
                  />
                ) : null}
                <Link
                  to="/t/$tenant/sales/contacts/$contactId"
                  params={{ tenant: slug, contactId: contact.id }}
                  className="flex min-h-20 items-center gap-3 p-4 outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium">
                    {name.slice(0, 2).toLocaleUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{name}</span>
                    <span className="mt-1 block truncate text-sm text-muted-foreground">
                      {phone ?? email ?? t('sales.contacts.noDetails')}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {contacts.hasNextPage ? (
        <div className="flex justify-center">
          <Button
            variant="outline"
            disabled={contacts.isFetchingNextPage}
            onClick={() => void contacts.fetchNextPage()}
          >
            {contacts.isFetchingNextPage ? t('common.loading') : t('sales.contacts.more')}
          </Button>
        </div>
      ) : null}
      {batchTransfer && managerGroups.length > 0 && transferCheckpointKey !== null ? (
        <SalesBatchTransferDialog
          contacts={transferCheckpoint ? [] : selectedContacts}
          groups={managerGroups}
          checkpoint={transferCheckpoint}
          checkpointKey={transferCheckpointKey}
          onCheckpoint={setTransferCheckpoint}
          onClose={() => setBatchTransfer(false)}
          onTransferred={(result) => {
            const completed = new Set(
              result.data
                .filter((row) => row.status === 'transferred')
                .map((row) => row.contact_id),
            );
            setSelected((current) =>
              Object.fromEntries(Object.entries(current).filter(([id]) => !completed.has(id))),
            );
            setBatchTransfer(false);
            setTransferCheckpoint(null);
            void queryClient.invalidateQueries({ queryKey: [...crmKeys.root(slug), 'sales'] });
          }}
        />
      ) : null}
    </main>
  );
}

function SalesHostBookings() {
  const { t, formatLocale: locale } = useI18n();
  const { slug, api } = useCrm();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<SalesHostBooking | null>(null);
  const [outcome, setOutcome] = useState<SalesBookingOutcomeType>('attended');
  const [note, setNote] = useState('');
  const bookings = useInfiniteQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'bookings', 'hosted'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.sales.bookings.hosted({ limit: 50, ...(pageParam ? { cursor: pageParam } : {}) }),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    staleTime: 15_000,
  });
  const report = useCrmMutation({
    mutationFn: () => {
      if (selected === null) throw new Error('No appointment selected');
      return api.sales.bookings.reportOutcome(selected.id, {
        expected_version: selected.outcome_version ?? 0,
        outcome,
        note: note.trim() || null,
      });
    },
    success: t('sales.booking.saved'),
    onSuccess: () => {
      setSelected(null);
      void queryClient.invalidateQueries({
        queryKey: [...crmKeys.root(slug), 'sales', 'bookings'],
      });
      void queryClient.invalidateQueries({ queryKey: [...crmKeys.root(slug), 'sales', 'tasks'] });
    },
  });
  const list = bookings.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <section className="space-y-3 rounded-lg border bg-card p-5 sm:p-6">
      <div className="flex items-center gap-2">
        <CalendarDays className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-lg font-semibold">{t('sales.booking.title')}</h2>
      </div>
      {bookings.isPending ? (
        <div className="h-16 animate-pulse rounded border bg-muted/40" aria-busy="true" />
      ) : bookings.isError ? (
        <ErrorNotice error={bookings.error} />
      ) : list.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('sales.booking.empty')}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {list.map((booking) => {
            const ended = Date.parse(booking.ends_at) <= Date.now();
            const resultLabel =
              booking.outcome === null ? null : t(`sales.booking.outcome.${booking.outcome}`);
            return (
              <li
                key={booking.id}
                className="flex flex-wrap items-center justify-between gap-3 p-3"
              >
                <div className="min-w-0">
                  <p className="font-medium">
                    {booking.event_title} · {booking.invitee_name}
                  </p>
                  <p className="mt-1 break-all text-sm text-muted-foreground">
                    {formatDate(locale, booking.starts_at, true)} · {booking.invitee_email}
                  </p>
                </div>
                {booking.outcome !== null ? (
                  <Badge variant="secondary">{resultLabel}</Badge>
                ) : ended ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setOutcome('attended');
                      setNote('');
                      setSelected(booking);
                    }}
                  >
                    {t('sales.booking.outcome')}
                  </Button>
                ) : (
                  <span className="text-sm text-muted-foreground">
                    {formatDate(locale, booking.ends_at, true)}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {bookings.hasNextPage ? (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            disabled={bookings.isFetchingNextPage}
            onClick={() => void bookings.fetchNextPage()}
          >
            {bookings.isFetchingNextPage ? t('common.loading') : t('sales.booking.more')}
          </Button>
        </div>
      ) : null}
      {selected !== null ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : setSelected(null))}>
          <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                report.mutate();
              }}
            >
              <DialogHeader>
                <DialogTitle>{t('sales.booking.outcome')}</DialogTitle>
                <DialogDescription>
                  {selected.event_title} · {selected.invitee_name}
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-1.5">
                <Label htmlFor="sales-booking-outcome">{t('sales.booking.outcome')}</Label>
                <select
                  id="sales-booking-outcome"
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={outcome}
                  disabled={report.isPending}
                  onChange={(event) => setOutcome(event.target.value as SalesBookingOutcomeType)}
                >
                  {(['attended', 'no_show', 'reschedule'] as const).map((value) => (
                    <option key={value} value={value}>
                      {t(`sales.booking.outcome.${value}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="sales-booking-note">{t('sales.booking.note')}</Label>
                <Textarea
                  id="sales-booking-note"
                  value={note}
                  maxLength={4_000}
                  rows={4}
                  disabled={report.isPending}
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={report.isPending}
                  onClick={() => setSelected(null)}
                >
                  {t('common.cancel')}
                </Button>
                <Button type="submit" disabled={report.isPending}>
                  {report.isPending ? t('common.loading') : t('sales.booking.report')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}

export function SalesContactDetailPage() {
  const { t, formatLocale: locale } = useI18n();
  const { slug, api } = useCrm();
  const { can } = usePermissions();
  const me = useTenantMe();
  const queryClient = useQueryClient();
  const params = useParams({ strict: false });
  const search = useSearch({ strict: false }) as { task_id?: unknown; opportunity_id?: unknown };
  const contactId = typeof params['contactId'] === 'string' ? params['contactId'] : '';
  const [starting, setStarting] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [transferred, setTransferred] = useState(false);
  const [callIntent, setCallIntent] = useState<SalesCallIntent | null>(null);
  const callIntentStorageKey = `sales-call-intent:${slug}:${contactId}`;
  const contact = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'contact', contactId],
    queryFn: () => api.sales.contacts.get(contactId),
    enabled: contactId !== '',
  });
  const calls = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'calls', contactId],
    queryFn: () => api.sales.calls.list(contactId, { limit: 50 }),
    enabled: contactId !== '',
  });
  const salesSettings = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'settings'],
    queryFn: () => api.sales.settings.get(),
    enabled: can('sales:read') || can('sales:write'),
  });
  const uploadRecording = useCrmMutation({
    mutationFn: ({
      callId,
      file,
      contentType,
    }: {
      callId: string;
      file: File;
      contentType: SalesRecording['content_type'];
    }) => api.sales.recordings.upload(callId, file, contentType),
    success: t('sales.call.recording.uploaded'),
  });
  const archiveRecording = useCrmMutation({
    mutationFn: (recordingId: string) => api.sales.recordings.archive(recordingId),
    success: t('sales.call.recording.archived'),
  });
  const restoreRecording = useCrmMutation({
    mutationFn: (recordingId: string) => api.sales.recordings.restore(recordingId),
    success: t('sales.call.recording.restored'),
  });
  const groups = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'groups'],
    queryFn: () => api.sales.groups.list(),
    enabled: can('sales:write') || can('sales:manage'),
  });
  const startCall = useCrmMutation({
    mutationFn: (input: CreateSalesCallIntentInput) => api.sales.calls.start(input),
    success: t('sales.call.intentCreated'),
    onSuccess: (intent) => {
      sessionStorage.setItem(callIntentStorageKey, JSON.stringify(intent));
      setCallIntent(intent);
    },
  });
  useEffect(() => {
    const stored = sessionStorage.getItem(callIntentStorageKey);
    if (stored === null) return;
    try {
      const parsed = JSON.parse(stored) as SalesCallIntent;
      if (parsed.contact_id === contactId && parsed.status === 'open') setCallIntent(parsed);
    } catch {
      sessionStorage.removeItem(callIntentStorageKey);
    }
  }, [callIntentStorageKey, contactId]);
  usePageChrome({ title: t('sales.contacts.detail') });

  if (transferred) {
    return (
      <main className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6">
        <p className="mb-4 rounded-lg border bg-card p-4 text-sm">{t('sales.transfer.saved')}</p>
        <Button asChild variant="outline">
          <Link to="/t/$tenant/sales" params={{ tenant: slug }}>
            {t('sales.contacts.back')}
          </Link>
        </Button>
      </main>
    );
  }

  if (contact.isPending) {
    return (
      <main className="mx-auto w-full max-w-4xl space-y-3 px-4 py-6 sm:px-6" aria-busy="true">
        <div className="h-9 w-48 animate-pulse rounded bg-muted" />
        <div className="h-52 animate-pulse rounded-lg border bg-muted/40" />
      </main>
    );
  }
  if (contact.isError) {
    return (
      <main className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6">
        <ErrorNotice error={contact.error} />
      </main>
    );
  }

  const name = displayName(contact.data, t('crm.contacts.unnamed'));
  const phone = contact.data.phones[0]?.number ?? null;
  const email = contact.data.emails[0]?.email ?? null;
  const startPhoneCall = () => {
    if (!phone || startCall.isPending) return;
    startCall.mutate({
      intent_key: crypto.randomUUID(),
      contact_id: contact.data.id,
      ...(typeof search.opportunity_id === 'string'
        ? { opportunity_id: search.opportunity_id }
        : {}),
      ...(typeof search.task_id === 'string' ? { task_id: search.task_id } : {}),
    });
  };
  const managerGroups = (groups.data?.data ?? []).filter(
    (group) =>
      can('sales:manage') ||
      group.members.some(
        (member) =>
          member.member_role === 'manager' && member.active && member.user_id === me.data?.user?.id,
      ),
  );
  return (
    <main className="mx-auto w-full max-w-4xl space-y-5 px-4 py-6 sm:px-6">
      <Button asChild variant="ghost" className="-ml-3">
        <Link to="/t/$tenant/sales" params={{ tenant: slug }}>
          <ArrowLeft aria-hidden="true" /> {t('sales.contacts.back')}
        </Link>
      </Button>
      <section className="rounded-lg border bg-card p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-semibold tracking-tight">{name}</h1>
            {email ? <p className="mt-2 break-all text-sm text-muted-foreground">{email}</p> : null}
            {phone ? <p className="mt-1 text-sm text-muted-foreground">{phone}</p> : null}
          </div>
          {phone ? (
            <Button type="button" disabled={startCall.isPending} onClick={startPhoneCall}>
              <Phone aria-hidden="true" />
              {startCall.isPending ? t('common.loading') : t('sales.contacts.callShort')}
            </Button>
          ) : null}
          {can('sales:write') ? (
            <Button type="button" variant="outline" onClick={() => setStarting(true)}>
              <Plus aria-hidden="true" /> {t('sales.intake.start')}
            </Button>
          ) : null}
          {managerGroups.length > 0 ? (
            <Button type="button" variant="outline" onClick={() => setTransferring(true)}>
              <ArrowRightLeft aria-hidden="true" /> {t('sales.transfer.action')}
            </Button>
          ) : null}
        </div>
      </section>
      <ContactConversations contactId={contact.data.id} />
      <SalesEmailPanel contact={contact.data} />
      <SalesContactOpportunities contactId={contact.data.id} />
      <SalesContactTimeline contactId={contact.data.id} />
      {starting ? (
        <StartSalesIntakeDialog contact={contact.data} onClose={() => setStarting(false)} />
      ) : null}
      {transferring && contact.data.owner_id !== null ? (
        <SalesTransferDialog
          contactId={contact.data.id}
          currentOwnerId={contact.data.owner_id}
          groups={managerGroups}
          onClose={() => setTransferring(false)}
          onTransferred={() => {
            sessionStorage.removeItem(callIntentStorageKey);
            queryClient.removeQueries({
              queryKey: [...crmKeys.root(slug), 'sales', 'contact', contactId],
            });
            setTransferring(false);
            setTransferred(true);
          }}
        />
      ) : null}
      <section className="space-y-3 rounded-lg border bg-card p-5 sm:p-6">
        <h2 className="text-lg font-semibold">{t('sales.call.history')}</h2>
        {calls.isPending ? (
          <div className="h-16 animate-pulse rounded border bg-muted/40" aria-busy="true" />
        ) : calls.isError ? (
          <ErrorNotice error={calls.error} />
        ) : calls.data.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('sales.call.empty')}</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {calls.data.data.map((call) => (
              <li key={call.id} className="space-y-1 px-3 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {t(
                      (
                        {
                          answered: 'sales.call.outcome.answered',
                          callback: 'sales.call.outcome.callback',
                          no_answer: 'sales.call.outcome.no_answer',
                          voicemail: 'sales.call.outcome.voicemail',
                          busy: 'sales.call.outcome.busy',
                          invalid_number: 'sales.call.outcome.invalid_number',
                        } as const
                      )[call.outcome],
                    )}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {formatDate(locale, call.started_at, true)}
                  </span>
                </div>
                {call.duration_seconds === null ? null : (
                  <p className="text-sm text-muted-foreground">
                    {t('sales.call.durationValue', { seconds: call.duration_seconds })}
                  </p>
                )}
                {call.note ? <p className="whitespace-pre-wrap text-sm">{call.note}</p> : null}
                {call.recording?.archived_at === null && call.recording ? (
                  <div className="mt-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                    <audio
                      className="h-10 w-full"
                      controls
                      preload="none"
                      src={api.sales.recordings.contentUrl(call.recording.id)}
                    />
                    <div className="flex flex-wrap gap-2 sm:justify-end">
                      {can('sales:recordings:download') ? (
                        <Button asChild size="sm" variant="outline">
                          <a href={api.sales.recordings.downloadUrl(call.recording.id)} download>
                            {t('sales.call.recording.download')}
                          </a>
                        </Button>
                      ) : null}
                      {can('sales:write') ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={archiveRecording.isPending}
                          onClick={() => archiveRecording.mutate(call.recording!.id)}
                        >
                          {t('sales.call.recording.archive')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : call.recording?.archived_at ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-xs text-muted-foreground">
                      {t('sales.call.recording.inTrash')}
                    </span>
                    {can('sales:write') ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={restoreRecording.isPending}
                        onClick={() => restoreRecording.mutate(call.recording!.id)}
                      >
                        {t('sales.call.recording.restore')}
                      </Button>
                    ) : null}
                  </div>
                ) : salesSettings.data?.recordings_enabled && can('sales:write') ? (
                  <label className="inline-flex cursor-pointer items-center gap-2 pt-1 text-sm text-primary">
                    <span>{t('sales.call.recording.upload')}</span>
                    <input
                      className="sr-only"
                      type="file"
                      accept="audio/mpeg,audio/mp4,audio/wav,.mp3,.m4a,.wav"
                      disabled={uploadRecording.isPending}
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        const type = recordingContentType(file);
                        event.currentTarget.value = '';
                        if (file !== undefined && type !== null) {
                          uploadRecording.mutate({ callId: call.id, file, contentType: type });
                        }
                      }}
                    />
                  </label>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      {callIntent !== null && phone !== null ? (
        <SalesCallOutcomeDialog
          phone={phone}
          intent={callIntent}
          onClose={() => setCallIntent(null)}
          onResolved={() => {
            sessionStorage.removeItem(callIntentStorageKey);
            setCallIntent(null);
          }}
        />
      ) : null}
    </main>
  );
}

function SalesContactOpportunities({ contactId }: { contactId: string }) {
  const { t } = useI18n();
  const { slug, api } = useCrm();
  const { can } = usePermissions();
  const queryClient = useQueryClient();
  const [reopening, setReopening] = useState<{ opportunityId: string; stageId: string } | null>(
    null,
  );
  const [reopenReason, setReopenReason] = useState('');
  const opportunities = useInfiniteQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'opportunities', contactId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.sales.opportunities.list(contactId, {
        limit: 50,
        ...(pageParam === undefined ? {} : { cursor: pageParam }),
      }),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  });
  const pipelines = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'pipelines'],
    queryFn: () => api.sales.pipelines.list(),
  });
  const updateStage = useCrmMutation({
    mutationFn: ({
      opportunityId,
      stageId,
      reopen_reason,
    }: {
      opportunityId: string;
      stageId: string;
      reopen_reason?: string;
    }) =>
      api.sales.opportunities.updateStage(opportunityId, {
        stage_id: stageId,
        ...(reopen_reason === undefined ? {} : { reopen_reason }),
      }),
    success: t('sales.opportunities.stageSaved'),
    onSuccess: () => {
      setReopening(null);
      void queryClient.invalidateQueries({
        queryKey: [...crmKeys.root(slug), 'sales', 'opportunities', contactId],
      });
      void queryClient.invalidateQueries({
        queryKey: [...crmKeys.root(slug), 'sales', 'analytics'],
      });
    },
  });
  const items = opportunities.data?.pages.flatMap((page) => page.data) ?? [];
  const pipelineRows = pipelines.data?.data ?? [];
  const move = (opportunity: Opportunity, stageId: string) => {
    const stage = pipelineRows
      .find(({ id }) => id === opportunity.pipeline_id)
      ?.stages.find(({ id }) => id === stageId);
    if (stage === undefined) return;
    if (opportunity.status !== 'open' && stage.kind === 'open') {
      setReopenReason('');
      setReopening({ opportunityId: opportunity.id, stageId });
      return;
    }
    updateStage.mutate({ opportunityId: opportunity.id, stageId });
  };

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4 sm:p-5">
      <h2 className="font-semibold">{t('sales.opportunities.title')}</h2>
      {opportunities.isPending || pipelines.isPending ? (
        <div className="h-24 animate-pulse rounded-md bg-muted/40" aria-busy="true" />
      ) : opportunities.isError ? (
        <ErrorNotice error={opportunities.error} />
      ) : pipelines.isError ? (
        <ErrorNotice error={pipelines.error} />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('sales.opportunities.empty')}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {items.map((opportunity) => {
            const pipeline = pipelineRows.find(({ id }) => id === opportunity.pipeline_id);
            const stage = pipeline?.stages.find(({ id }) => id === opportunity.stage_id);
            return (
              <li
                key={opportunity.id}
                className="grid gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(12rem,auto)] sm:items-center"
              >
                <span className="min-w-0">
                  <span className="block break-words font-medium">{opportunity.title}</span>
                  <span className="mt-1 block text-sm text-muted-foreground">
                    {pipeline?.name ?? opportunity.pipeline_id}
                    {stage ? ` · ${stage.name}` : ''}
                  </span>
                </span>
                <div className="grid gap-1.5">
                  <Label htmlFor={`sales-opportunity-stage-${opportunity.id}`}>
                    {t('sales.opportunities.stage')}
                  </Label>
                  <select
                    id={`sales-opportunity-stage-${opportunity.id}`}
                    className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                    value={opportunity.stage_id}
                    disabled={!can('sales:write') || updateStage.isPending || !pipeline}
                    onChange={(event) => move(opportunity, event.target.value)}
                  >
                    {pipeline?.stages.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {opportunities.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={opportunities.isFetchingNextPage}
          onClick={() => void opportunities.fetchNextPage()}
        >
          {opportunities.isFetchingNextPage ? t('common.loading') : t('sales.contacts.more')}
        </Button>
      ) : null}
      {reopening ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : setReopening(null))}>
          <DialogContent className="sm:max-w-lg">
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (reopenReason.trim() === '' || updateStage.isPending) return;
                updateStage.mutate({
                  opportunityId: reopening.opportunityId,
                  stageId: reopening.stageId,
                  reopen_reason: reopenReason.trim(),
                });
              }}
            >
              <DialogHeader>
                <DialogTitle>{t('sales.opportunities.reopenTitle')}</DialogTitle>
                <DialogDescription>{t('sales.opportunities.reopenDescription')}</DialogDescription>
              </DialogHeader>
              <div className="grid gap-1.5">
                <Label htmlFor="sales-opportunity-reopen-reason">
                  {t('sales.opportunities.reopenReason')}
                </Label>
                <Textarea
                  id="sales-opportunity-reopen-reason"
                  value={reopenReason}
                  maxLength={500}
                  required
                  onChange={(event) => setReopenReason(event.target.value)}
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setReopening(null)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  type="submit"
                  disabled={updateStage.isPending || reopenReason.trim() === ''}
                >
                  {updateStage.isPending
                    ? t('common.loading')
                    : t('sales.opportunities.reopenTitle')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}

function SalesContactTimeline({ contactId }: { contactId: string }) {
  const { t, formatLocale: locale } = useI18n();
  const { slug, api } = useCrm();
  const { can } = usePermissions();
  const [bodyText, setBodyText] = useState('');
  const timeline = useInfiniteQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'timeline', contactId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.sales.timeline.list(contactId, {
        limit: 30,
        ...(pageParam === undefined ? {} : { cursor: pageParam }),
      }),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    refetchInterval: 15_000,
  });
  const createNote = useCrmMutation({
    mutationFn: (input: { body_text: string }) => api.sales.timeline.createNote(contactId, input),
    success: t('sales.timeline.saved'),
    onSuccess: () => setBodyText(''),
  });
  const save = (event: FormEvent) => {
    event.preventDefault();
    const text = bodyText.trim();
    if (text !== '') createNote.mutate({ body_text: text });
  };
  const items = timeline.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <section className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
      <header className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">{t('sales.timeline.title')}</h2>
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {timeline.isFetching ? t('common.loading') : null}
        </span>
      </header>
      {can('sales:write') ? (
        <form onSubmit={save} className="grid gap-2">
          <Label htmlFor="sales-contact-note">{t('sales.timeline.addNote')}</Label>
          <Textarea
            id="sales-contact-note"
            value={bodyText}
            maxLength={20_000}
            onChange={(event) => setBodyText(event.target.value)}
          />
          <div className="flex justify-end">
            <Button
              type="submit"
              size="sm"
              disabled={createNote.isPending || bodyText.trim() === ''}
            >
              {createNote.isPending ? t('common.loading') : t('sales.timeline.saveNote')}
            </Button>
          </div>
        </form>
      ) : null}
      {timeline.isPending ? (
        <div className="h-28 animate-pulse rounded-md bg-muted/40" aria-busy="true" />
      ) : timeline.isError ? (
        <ErrorNotice error={timeline.error} />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('sales.timeline.empty')}</p>
      ) : (
        <ol className="space-y-3 border-l pl-4">
          {items.map((item) => (
            <li key={`${item.kind}:${item.id}`} className="relative grid gap-1">
              <span className="absolute -left-[1.32rem] top-1 size-2 rounded-full bg-primary" />
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium">
                  {item.kind === 'note'
                    ? t('sales.timeline.note')
                    : item.type === 'sales.booking.outcome.attended'
                      ? t('sales.booking.outcome.attended')
                      : item.type === 'sales.booking.outcome.no_show'
                        ? t('sales.booking.outcome.no_show')
                        : item.type === 'sales.booking.outcome.reschedule'
                          ? t('sales.booking.outcome.reschedule')
                          : item.type.replaceAll('.', ' · ')}
                </span>
                <time className="text-xs text-muted-foreground">
                  {formatDate(locale, item.occurred_at, true)}
                </time>
              </div>
              {item.actor_name ? (
                <span className="text-xs text-muted-foreground">
                  {t('sales.timeline.by', { name: item.actor_name })}
                </span>
              ) : null}
              {item.title ? <p className="text-sm font-medium">{item.title}</p> : null}
              {item.body_text ? (
                <p className="whitespace-pre-wrap text-sm">{item.body_text}</p>
              ) : null}
            </li>
          ))}
        </ol>
      )}
      {timeline.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={timeline.isFetchingNextPage}
          onClick={() => void timeline.fetchNextPage()}
        >
          {timeline.isFetchingNextPage ? t('common.loading') : t('sales.timeline.more')}
        </Button>
      ) : null}
    </section>
  );
}

function recordingContentType(file: File | undefined): SalesRecording['content_type'] | null {
  if (file === undefined) return null;
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  if (extension === 'mp3') return 'audio/mpeg';
  if (extension === 'm4a') return 'audio/mp4';
  if (extension === 'wav') return 'audio/wav';
  if (file.type === 'audio/mpeg' || file.type === 'audio/mp4' || file.type === 'audio/wav') {
    return file.type;
  }
  return null;
}

function localDateTimeValue(iso: string): string {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}

function SalesCallOutcomeDialog({
  phone,
  intent,
  onClose,
  onResolved,
}: {
  phone: string;
  intent: SalesCallIntent;
  onClose: () => void;
  onResolved: () => void;
}) {
  const { t } = useI18n();
  const { api, slug } = useCrm();
  const [startedAt, setStartedAt] = useState(localDateTimeValue(intent.started_at));
  const [outcome, setOutcome] = useState<
    'answered' | 'callback' | 'no_answer' | 'voicemail' | 'busy' | 'invalid_number'
  >('no_answer');
  const [duration, setDuration] = useState('');
  const [note, setNote] = useState('');
  const [nextTaskTitle, setNextTaskTitle] = useState('');
  const [nextTaskDue, setNextTaskDue] = useState('');
  const [nextTaskType, setNextTaskType] = useState<'todo' | 'call' | 'email' | 'meeting' | 'other'>(
    'call',
  );
  const [includeNextTask, setIncludeNextTask] = useState(false);
  const [taskEdited, setTaskEdited] = useState(false);
  const [suggestedForOutcome, setSuggestedForOutcome] = useState<string | null>(null);
  const suggestion = useQuery({
    queryKey: [
      ...crmKeys.root(slug),
      'sales',
      'follow-up-suggestion',
      intent.opportunity_id,
      outcome,
    ],
    queryFn: () => api.sales.followUp.suggest({ opportunity_id: intent.opportunity_id!, outcome }),
    enabled: intent.opportunity_id !== null,
  });
  useEffect(() => {
    if (suggestion.data === undefined || taskEdited || suggestedForOutcome === outcome) return;
    const suggested = suggestion.data.suggestion;
    setNextTaskTitle(suggested?.title ?? '');
    setNextTaskDue(suggested?.due_at ? localDateTimeValue(suggested.due_at) : '');
    setNextTaskType(suggested?.type ?? 'call');
    setIncludeNextTask(suggested !== null);
    setSuggestedForOutcome(outcome);
  }, [outcome, suggestedForOutcome, suggestion.data, taskEdited]);
  const record = useCrmMutation({
    mutationFn: (input: RecordSalesCallInput) => api.sales.calls.record(intent.id, input),
    success: t('sales.call.saved'),
    onSuccess: onResolved,
  });
  const cancel = useCrmMutation({
    mutationFn: () => api.sales.calls.cancel(intent.id, intent.version),
    success: t('sales.call.discarded'),
    onSuccess: onResolved,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!startedAt || (includeNextTask && nextTaskTitle.trim() === '')) return;
    const durationSeconds = duration.trim() === '' ? null : Number(duration);
    if (durationSeconds !== null && !Number.isInteger(durationSeconds)) return;
    const input: RecordSalesCallInput = {
      version: intent.version,
      started_at: new Date(startedAt).toISOString(),
      outcome,
      duration_seconds: outcome === 'answered' || outcome === 'callback' ? durationSeconds : null,
      note: note.trim() || null,
      ...(!includeNextTask || nextTaskTitle.trim() === ''
        ? {}
        : {
            next_task: {
              title: nextTaskTitle.trim(),
              due_at: nextTaskDue === '' ? null : new Date(nextTaskDue).toISOString(),
              type: nextTaskType,
            },
          }),
      ...(!includeNextTask ? { next_task: null } : {}),
    };
    record.mutate(input);
  };
  const disabled = record.isPending || cancel.isPending || suggestion.isFetching;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('sales.call.title')}</DialogTitle>
            <DialogDescription>{t('sales.call.intentHint')}</DialogDescription>
          </DialogHeader>
          <Button asChild variant="outline" className="w-full sm:w-fit">
            <a href={`tel:${phone}`}>
              <Phone aria-hidden="true" /> {t('sales.call.openPhone')}
            </a>
          </Button>
          <div className="grid gap-1.5">
            <Label htmlFor="sales-call-started-at">{t('sales.call.startedAt')}</Label>
            <Input
              id="sales-call-started-at"
              type="datetime-local"
              step="1"
              value={startedAt}
              disabled={disabled}
              onChange={(event) => setStartedAt(event.target.value)}
              required
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="sales-call-outcome">{t('sales.call.outcomeLabel')}</Label>
            <select
              id="sales-call-outcome"
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
              value={outcome}
              disabled={disabled}
              onChange={(event) => {
                setTaskEdited(false);
                setSuggestedForOutcome(null);
                setOutcome(event.target.value as typeof outcome);
              }}
            >
              {(
                [
                  'answered',
                  'callback',
                  'no_answer',
                  'voicemail',
                  'busy',
                  'invalid_number',
                ] as const
              ).map((value) => (
                <option key={value} value={value}>
                  {t(
                    (
                      {
                        answered: 'sales.call.outcome.answered',
                        callback: 'sales.call.outcome.callback',
                        no_answer: 'sales.call.outcome.no_answer',
                        voicemail: 'sales.call.outcome.voicemail',
                        busy: 'sales.call.outcome.busy',
                        invalid_number: 'sales.call.outcome.invalid_number',
                      } as const
                    )[value],
                  )}
                </option>
              ))}
            </select>
          </div>
          {outcome === 'answered' || outcome === 'callback' ? (
            <div className="grid gap-1.5">
              <Label htmlFor="sales-call-duration">{t('sales.call.duration')}</Label>
              <Input
                id="sales-call-duration"
                type="number"
                min={0}
                max={43_200}
                step={1}
                value={duration}
                disabled={disabled}
                onChange={(event) => setDuration(event.target.value)}
                placeholder={t('sales.call.durationUnknown')}
              />
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="sales-call-note">{t('sales.call.note')}</Label>
            <Textarea
              id="sales-call-note"
              value={note}
              disabled={disabled}
              maxLength={4_000}
              rows={3}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={includeNextTask}
                disabled={disabled}
                onChange={(event) => {
                  setTaskEdited(true);
                  setIncludeNextTask(event.target.checked);
                }}
              />
              {t('sales.call.includeNextTask')}
            </label>
          </div>
          {includeNextTask ? (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="sales-call-next-task">{t('sales.call.nextTask')}</Label>
                <Input
                  id="sales-call-next-task"
                  value={nextTaskTitle}
                  disabled={disabled}
                  maxLength={255}
                  onChange={(event) => {
                    setTaskEdited(true);
                    setNextTaskTitle(event.target.value);
                  }}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="sales-call-next-task-type">{t('sales.call.nextTaskType')}</Label>
                <select
                  id="sales-call-next-task-type"
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={nextTaskType}
                  disabled={disabled}
                  onChange={(event) => {
                    setTaskEdited(true);
                    setNextTaskType(event.target.value as typeof nextTaskType);
                  }}
                >
                  {(['call', 'todo', 'email', 'meeting', 'other'] as const).map((type) => (
                    <option key={type} value={type}>
                      {t(`sales.call.taskType.${type}`)}
                    </option>
                  ))}
                </select>
              </div>
              {nextTaskTitle.trim() !== '' ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="sales-call-next-task-due">{t('sales.call.nextTaskDue')}</Label>
                  <Input
                    id="sales-call-next-task-due"
                    type="datetime-local"
                    value={nextTaskDue}
                    disabled={disabled}
                    onChange={(event) => {
                      setTaskEdited(true);
                      setNextTaskDue(event.target.value);
                    }}
                  />
                </div>
              ) : null}
            </>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={disabled}
              onClick={() => cancel.mutate()}
            >
              {t('sales.call.discard')}
            </Button>
            <Button type="submit" disabled={disabled || startedAt === ''}>
              {record.isPending ? t('common.loading') : t('sales.call.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SalesTransferDialog({
  contactId,
  currentOwnerId,
  groups,
  onClose,
  onTransferred,
}: {
  contactId: string;
  currentOwnerId: string;
  groups: SalesGroup[];
  onClose: () => void;
  onTransferred: () => void;
}) {
  const { t } = useI18n();
  const { api } = useCrm();
  const [groupId, setGroupId] = useState(groups[0]?.id ?? '');
  const [newOwnerId, setNewOwnerId] = useState('');
  const [reason, setReason] = useState('');
  const group = groups.find(({ id }) => id === groupId);
  const sellers = (group?.members ?? []).filter(
    (member) =>
      member.member_role === 'seller' && member.active && member.user_id !== currentOwnerId,
  );
  const transfer = useCrmMutation({
    mutationFn: () =>
      api.sales.contacts.transfer(contactId, {
        transfer_key: crypto.randomUUID(),
        expected_owner_id: currentOwnerId,
        new_owner_id: newOwnerId,
        group_id: groupId,
        reason: reason.trim(),
      }),
    success: t('sales.transfer.saved'),
    onSuccess: onTransferred,
  });
  useEffect(() => {
    if (groupId === '' && groups[0] !== undefined) setGroupId(groups[0].id);
  }, [groupId, groups]);
  useEffect(() => {
    if (!sellers.some(({ user_id }) => user_id === newOwnerId)) {
      setNewOwnerId(sellers[0]?.user_id ?? '');
    }
  }, [newOwnerId, sellers]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!group || !newOwnerId || reason.trim() === '' || transfer.isPending) return;
    transfer.mutate();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('sales.transfer.title')}</DialogTitle>
            <DialogDescription>{t('sales.transfer.description')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="sales-transfer-group">{t('sales.settings.members')}</Label>
            <select
              id="sales-transfer-group"
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
              value={groupId}
              disabled={transfer.isPending}
              onChange={(event) => setGroupId(event.target.value)}
            >
              {groups.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="sales-transfer-owner">{t('sales.transfer.newOwner')}</Label>
            <select
              id="sales-transfer-owner"
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
              value={newOwnerId}
              disabled={transfer.isPending || sellers.length === 0}
              onChange={(event) => setNewOwnerId(event.target.value)}
            >
              {sellers.map((member) => (
                <option key={member.user_id} value={member.user_id}>
                  {member.name ?? member.user_id}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="sales-transfer-reason">{t('sales.transfer.reason')}</Label>
            <Textarea
              id="sales-transfer-reason"
              value={reason}
              maxLength={500}
              rows={3}
              disabled={transfer.isPending}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={transfer.isPending}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              disabled={transfer.isPending || !newOwnerId || reason.trim() === ''}
            >
              {transfer.isPending ? t('common.loading') : t('sales.transfer.confirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SalesBatchTransferDialog({
  contacts,
  groups,
  checkpoint,
  checkpointKey,
  onCheckpoint,
  onClose,
  onTransferred,
}: {
  contacts: Contact[];
  groups: SalesGroup[];
  checkpoint: SalesTransferCheckpoint | null;
  checkpointKey: string;
  onCheckpoint: (checkpoint: SalesTransferCheckpoint | null) => void;
  onClose: () => void;
  onTransferred: (result: TransferSalesBatchResult) => void;
}) {
  const { t } = useI18n();
  const { api } = useCrm();
  const [groupId, setGroupId] = useState(checkpoint?.input.group_id ?? groups[0]?.id ?? '');
  const [newOwnerId, setNewOwnerId] = useState(checkpoint?.input.new_owner_id ?? '');
  const [reason, setReason] = useState(checkpoint?.input.rows[0]?.reason ?? '');
  const [result, setResult] = useState<TransferSalesBatchResult | null>(null);
  const [activeCheckpoint, setActiveCheckpoint] = useState(checkpoint);
  const group = groups.find(({ id }) => id === groupId);
  const sellers = (group?.members ?? []).filter(
    (member) => member.member_role === 'seller' && member.active,
  );
  const transfer = useCrmMutation({
    mutationFn: async (initial: SalesTransferCheckpoint) => {
      let current = initial;
      writeSalesTransferCheckpoint(checkpointKey, current);
      setActiveCheckpoint(current);
      onCheckpoint(current);
      while (current.next_offset < current.input.rows.length) {
        const offset = current.next_offset;
        const page = await api.sales.contacts.transferBatch({
          ...current.input,
          rows: current.input.rows.slice(offset, offset + 100),
        });
        current = {
          ...current,
          next_offset: offset + Math.min(100, current.input.rows.length - offset),
          data: [...current.data, ...page.data],
        };
        writeSalesTransferCheckpoint(checkpointKey, current);
        setActiveCheckpoint(current);
        onCheckpoint(current);
      }
      clearSalesTransferCheckpoint(checkpointKey);
      onCheckpoint(null);
      return {
        data: current.data,
        total: current.data.length,
        transferred: current.data.filter((row) => row.status === 'transferred').length,
        failed: current.data.filter((row) => row.status === 'failed').length,
      } satisfies TransferSalesBatchResult;
    },
    success: (value) =>
      t('sales.transfer.result', {
        transferred: value.transferred,
        failed: value.failed,
        total: value.total,
      }),
    onSuccess: (value) => {
      setResult(value);
      if (value.failed === 0) onTransferred(value);
    },
  });
  useEffect(() => {
    if (!sellers.some(({ user_id }) => user_id === newOwnerId)) {
      setNewOwnerId(sellers[0]?.user_id ?? '');
    }
  }, [newOwnerId, sellers]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (activeCheckpoint !== null) {
      if (!transfer.isPending) transfer.mutate(activeCheckpoint);
      return;
    }
    if (!group || !newOwnerId || reason.trim() === '' || transfer.isPending) return;
    const next: SalesTransferCheckpoint = {
      version: 1,
      input: {
        batch_key: crypto.randomUUID(),
        new_owner_id: newOwnerId,
        group_id: groupId,
        rows: contacts.map((contact) => ({
          contact_id: contact.id,
          expected_owner_id: contact.owner_id,
          reason: reason.trim(),
        })),
      },
      next_offset: 0,
      data: [],
    };
    setActiveCheckpoint(next);
    transfer.mutate(next);
  };
  const rowCount = activeCheckpoint?.input.rows.length ?? contacts.length;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('sales.transfer.batchTitle')}</DialogTitle>
            <DialogDescription>
              {t('sales.transfer.selected', { count: rowCount })}
            </DialogDescription>
          </DialogHeader>
          {result ? (
            <div className="space-y-2 rounded-md border p-3 text-sm" role="status">
              <p>
                {t('sales.transfer.result', {
                  transferred: result.transferred,
                  failed: result.failed,
                  total: result.total,
                })}
              </p>
              {result.failed > 0 ? (
                <ul className="divide-y">
                  {result.data
                    .filter((row) => row.status === 'failed')
                    .map((row) => {
                      const contact = contacts.find(({ id }) => id === row.contact_id);
                      return (
                        <li key={row.contact_id} className="py-2">
                          <span className="font-medium">
                            {contact ? displayName(contact, row.contact_id) : row.contact_id}
                          </span>
                          <span className="block text-muted-foreground">{row.message}</span>
                        </li>
                      );
                    })}
                </ul>
              ) : null}
            </div>
          ) : (
            <>
              {activeCheckpoint ? (
                <p className="rounded-md border p-3 text-sm" role="status">
                  {t('sales.transfer.resumeProgress', {
                    completed: activeCheckpoint.next_offset,
                    total: activeCheckpoint.input.rows.length,
                  })}
                </p>
              ) : (
                <div className="rounded-md border p-3 text-sm">
                  <p className="font-medium">{t('sales.transfer.preview')}</p>
                  <ul className="mt-2 max-h-32 divide-y overflow-y-auto">
                    {contacts.slice(0, 5).map((contact) => (
                      <li key={contact.id} className="py-1.5">
                        {displayName(contact, t('crm.contacts.unnamed'))}
                      </li>
                    ))}
                  </ul>
                  {contacts.length > 5 ? (
                    <p className="mt-1 text-muted-foreground">
                      {t('sales.transfer.previewMore', { count: contacts.length - 5 })}
                    </p>
                  ) : null}
                </div>
              )}
              <div className="grid gap-1.5">
                <Label htmlFor="sales-batch-group">{t('sales.settings.members')}</Label>
                <select
                  id="sales-batch-group"
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={groupId}
                  disabled={transfer.isPending || activeCheckpoint !== null}
                  onChange={(event) => setGroupId(event.target.value)}
                >
                  {groups.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="sales-batch-owner">{t('sales.transfer.newOwner')}</Label>
                <select
                  id="sales-batch-owner"
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={newOwnerId}
                  disabled={transfer.isPending || activeCheckpoint !== null || sellers.length === 0}
                  onChange={(event) => setNewOwnerId(event.target.value)}
                >
                  {sellers.map((member) => (
                    <option key={member.user_id} value={member.user_id}>
                      {member.name ?? member.user_id}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="sales-batch-reason">{t('sales.transfer.reason')}</Label>
                <Textarea
                  id="sales-batch-reason"
                  value={reason}
                  maxLength={500}
                  rows={3}
                  disabled={transfer.isPending || activeCheckpoint !== null}
                  onChange={(event) => setReason(event.target.value)}
                />
              </div>
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={transfer.isPending}>
              {t('common.cancel')}
            </Button>
            {result?.failed ? (
              <Button type="button" onClick={() => onTransferred(result)}>
                {t('sales.transfer.close')}
              </Button>
            ) : result ? null : (
              <Button
                type="submit"
                disabled={
                  transfer.isPending ||
                  (activeCheckpoint === null && (!newOwnerId || reason.trim() === ''))
                }
              >
                {transfer.isPending
                  ? t('common.loading')
                  : activeCheckpoint
                    ? t('sales.transfer.resume')
                    : t('sales.transfer.confirm')}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function StartSalesIntakeDialog({ contact, onClose }: { contact: Contact; onClose: () => void }) {
  const { t } = useI18n();
  const { slug, api } = useCrm();
  const { can } = usePermissions();
  const canManage = can('sales:manage');
  const canChooseOwner = canManage && contact.owner_id === null;
  const pipelines = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'pipelines'],
    queryFn: () => api.sales.pipelines.list(),
  });
  const settings = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'settings'],
    queryFn: () => api.sales.settings.get(),
    enabled: canChooseOwner,
  });
  const groups = useQuery({
    queryKey: [...crmKeys.root(slug), 'sales', 'groups'],
    queryFn: () => api.sales.groups.list(),
    enabled: canChooseOwner,
  });
  const [interest, setInterest] = useState('');
  const [pipelineId, setPipelineId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const mutation = useCrmMutation({
    mutationFn: (input: CreateSalesIntakeInput) => api.sales.intakes.create(input),
    success: (result) =>
      result.state === 'waiting'
        ? t('sales.intake.waiting')
        : result.existing
          ? t('sales.intake.existing')
          : t('sales.intake.created'),
    onSuccess: onClose,
  });
  const pipelineRows = pipelines.data?.data ?? [];
  const groupRows = groups.data?.data ?? [];
  const selectedPipeline = pipelineRows.find((pipeline) => pipeline.id === pipelineId);
  const selectedGroup = groupRows.find((group) => group.id === groupId);
  const groupMembers = selectedGroup?.members.filter((member) => member.active) ?? [];

  useEffect(() => {
    if (pipelineRows.length > 0 && !pipelineRows.some((pipeline) => pipeline.id === pipelineId)) {
      setPipelineId(
        pipelineRows.find((pipeline) => pipeline.is_default)?.id ?? pipelineRows[0]?.id ?? '',
      );
    }
  }, [pipelineId, pipelineRows]);
  useEffect(() => {
    if (groupId === '' && settings.data?.default_group_id) {
      setGroupId(settings.data.default_group_id);
    }
  }, [groupId, settings.data?.default_group_id]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (interest.trim() === '' || !selectedPipeline) return;
    const stage = selectedPipeline.stages.find(({ kind }) => kind === 'open');
    mutation.mutate({
      source_key: `manual:${contact.id}:${crypto.randomUUID()}`,
      source_type: 'manual',
      source_label: 'CRM',
      contact_id: contact.id,
      pipeline_id: selectedPipeline.id,
      ...(stage === undefined ? {} : { stage_id: stage.id }),
      interest_key: interest.trim().toLocaleLowerCase(),
      opportunity_title: interest.trim(),
      ...(canChooseOwner && groupId ? { group_id: groupId } : {}),
      ...(canChooseOwner && assigneeId ? { assignee_id: assigneeId } : {}),
    });
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('sales.intake.title')}</DialogTitle>
            <DialogDescription>{displayName(contact, t('crm.contacts.unnamed'))}</DialogDescription>
          </DialogHeader>
          {pipelines.isPending ? (
            <div className="h-9 animate-pulse rounded-md bg-muted/40" aria-busy="true" />
          ) : pipelines.isError ? (
            <ErrorNotice error={pipelines.error} />
          ) : pipelineRows.length === 0 ? (
            <p className="rounded-md border p-3 text-sm text-muted-foreground">
              {t('sales.intake.noPipeline')}
            </p>
          ) : (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="sales-intake-interest">{t('sales.intake.product')}</Label>
                <Input
                  id="sales-intake-interest"
                  value={interest}
                  onChange={(event) => setInterest(event.target.value)}
                  maxLength={128}
                  autoFocus
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="sales-intake-pipeline">{t('sales.intake.pipeline')}</Label>
                <select
                  id="sales-intake-pipeline"
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={pipelineId}
                  onChange={(event) => setPipelineId(event.target.value)}
                >
                  {pipelineRows.map((pipeline: Pipeline) => (
                    <option key={pipeline.id} value={pipeline.id}>
                      {pipeline.name}
                    </option>
                  ))}
                </select>
              </div>
              {canChooseOwner ? (
                <>
                  <div className="grid gap-1.5">
                    <Label htmlFor="sales-intake-group">{t('sales.intake.group')}</Label>
                    <select
                      id="sales-intake-group"
                      className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                      value={groupId}
                      onChange={(event) => {
                        setGroupId(event.target.value);
                        setAssigneeId('');
                      }}
                      disabled={groups.isPending || groups.isError}
                    >
                      <option value="">{t('sales.settings.defaultGroup')}</option>
                      {groupRows.map((group: SalesGroup) => (
                        <option key={group.id} value={group.id} disabled={!group.enabled}>
                          {group.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {groupMembers.length > 0 ? (
                    <div className="grid gap-1.5">
                      <Label htmlFor="sales-intake-assignee">{t('sales.intake.assignee')}</Label>
                      <select
                        id="sales-intake-assignee"
                        className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                        value={assigneeId}
                        onChange={(event) => setAssigneeId(event.target.value)}
                      >
                        <option value="">{t('sales.intake.roundRobin')}</option>
                        {groupMembers.map((member) => (
                          <option key={member.user_id} value={member.user_id}>
                            {member.name ?? member.user_id}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}
                </>
              ) : contact.owner_id ? (
                <Badge variant="secondary">{t('sales.contacts.assigned')}</Badge>
              ) : null}
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              disabled={
                mutation.isPending ||
                interest.trim() === '' ||
                !selectedPipeline ||
                (canChooseOwner && groups.isPending)
              }
            >
              {t('sales.intake.start')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
