import {
  DashboardButton,
  DashboardFilterMenu,
  ListTable,
  PageBody,
  PageToolbar,
  toast,
  usePageChrome,
  type ListTableColumn,
  type ListTableRowAction,
} from '@amable/ui';
import { folderSite, pathInFolder } from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { useQueryClient } from '@tanstack/react-query';
import { cn } from '@amable/ui';
import { useNavigate } from '@tanstack/react-router';
import {
  Copy,
  Download,
  ExternalLink,
  FolderInput,
  FolderTree,
  Link2,
  PenTool,
  Plus,
  Settings,
  Upload,
} from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../../i18n';
import { listTableLabels } from '../../../lib/labels';
import { folderKeys, useFolderPath, useFolderTree } from '../../folders/api';
import {
  DraggableItem,
  FolderBreadcrumb,
  useMoveToDialog,
} from '../../folders/components/folder-list';
import { FolderPanel } from '../../folders/components/folder-panel';
import { addressText } from '../../folders/lib/address';
import { codeChanges, createTarget, draggedIds, folderQuery, indexFolders } from '../../folders/lib/tree';
import { useFolderSelection } from '../../folders/use-folder-selection';
import {
  errorMessage,
  fieldError,
  landingKeys,
  useDates,
  useLanding,
  useLandingMutation,
  usePageHosts,
  usePermissions,
} from '../api/hooks';
import type { ImportPageResponse, LandingPage, PageImportWarnings, PageStatus } from '../api/types';
import {
  Choice,
  ErrorNotice,
  FormField,
  normalizePath,
  PageAddress,
  Pill,
  slugifyTitle,
} from '../components/common';
import { pageAddress } from '../lib/address';
import { useDebounced } from '../../../components/feature-kit';
import { useCursorQuery } from '../../../lib/feature-hooks';

type StatusFilter = 'all' | PageStatus;
type KindFilter = 'page' | 'template';

export function PagesListPage() {
  const { t } = useI18n();
  const { slug, api } = useLanding();
  const { can } = usePermissions();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { dateTime } = useDates();
  usePageChrome({ title: t('nav.landingPages') });
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [kind, setKind] = useState<KindFilter>('page');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 250);
  const [creating, setCreating] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showFolders, setShowFolders] = useState(true);
  const writable = can('pages:write');
  const folders = useFolderSelection();
  const { tree } = useFolderTree('page');
  const itemsKey = landingKeys.root(slug);
  const moveTo = useMoveToDialog('page', itemsKey, tree.data);
  const folderFilter = folderQuery(folders.selection, folders.includeSubfolders);

  const pages = useCursorQuery({
    queryKey: [...landingKeys.list(slug, filter, q), kind, folderFilter],
    queryFn: ({ pageParam }) =>
      api.pages.list({
        kind,
        ...(filter === 'all' ? {} : { status: filter }),
        ...(q ? { q } : {}),
        ...folderFilter,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
  });
  const rows = pages.data?.pages.flatMap((p) => p.data) ?? [];
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: landingKeys.root(slug) }),
      queryClient.invalidateQueries({ queryKey: folderKeys.tree(slug, 'page') }),
    ]);
  const openEditor = (page: LandingPage) =>
    void navigate({
      to: '/t/$tenant/landing-pages/$pageId/edit',
      params: { tenant: slug, pageId: page.id },
    });
  const openSettings = (page: LandingPage) =>
    void navigate({
      to: '/t/$tenant/landing-pages/$pageId/settings',
      params: { tenant: slug, pageId: page.id },
    });

  const duplicate = useLandingMutation({
    mutationFn: (id: string) => api.pages.duplicate(id),
    success: t('landing.list.duplicated'),
  });
  const exportZip = useLandingMutation({
    mutationFn: (id: string) => api.pages.exportZip(id),
    invalidate: [],
  });
  const importInput = useRef<HTMLInputElement>(null);
  const [importReport, setImportReport] = useState<ImportPageResponse | null>(null);
  const importZip = useLandingMutation({
    mutationFn: (file: File) => api.pages.importZip(file),
    success: t('landing.transfer.imported'),
    onSuccess: (result) => {
      if (hasImportWarnings(result.warnings)) setImportReport(result);
      else openEditor(result.page);
    },
  });

  const columns: ListTableColumn<LandingPage>[] = [
    {
      id: 'title',
      header: t('landing.field.title'),
      cell: (p) => (
        <>
          <DraggableItem enabled={writable} ids={() => draggedIds(p.id, selectedIds)}>
            <span className="flex min-w-0 flex-wrap gap-x-2">
              <span className="max-w-full truncate font-medium" title={p.title}>
                {p.title || t('landing.untitled')}
              </span>
              {p.kind === 'template' ? (
                <span title={t('landing.templates.hint')}>
                  <Pill tone="info">{t('landing.templates.kind')}</Pill>
                </span>
              ) : null}
              {p.editor_kind === 'html' ? (
                <span title={t('landing.kind.htmlHint')}>
                  <Pill tone="neutral">{t('landing.kind.html')}</Pill>
                </span>
              ) : null}
            </span>
          </DraggableItem>
          {p.kind === 'template' ? null : (
            <PageAddress text={pageAddress(p)} path={p.path} className={cn('@md/table:hidden', writable && 'pl-3.5')} />
          )}
        </>
      ),
      sortable: true,
      sortValue: (p) => p.title.toLowerCase(),
      // Title and address share the room the other columns leave, instead of widening the list.
      className: 'w-full max-w-0 @md/table:w-2/5',
    },
    {
      id: 'address',
      header: t('landing.field.address'),
      cell: (p) => (p.kind === 'template' ? '—' : <PageAddress text={pageAddress(p)} path={p.path} />),
      sortable: true,
      sortValue: (p) => (p.kind === 'template' ? '' : pageAddress(p)),
      hideBelow: 'md',
      className: 'w-3/5 max-w-0',
    },
    {
      id: 'status',
      header: t('landing.field.status'),
      cell: (p) => (
        <Pill tone={p.status === 'published' ? 'success' : 'neutral'}>
          {t(`landing.status.${p.status}`)}
        </Pill>
      ),
      sortable: true,
      sortValue: (p) => p.status,
    },
    {
      id: 'published',
      header: t('landing.field.published'),
      cell: (p) => (p.published_at ? dateTime(p.published_at) : '—'),
      sortable: true,
      sortValue: (p) => p.published_at ?? '',
      hideBelow: '2xl',
      className: 'min-w-36',
    },
    {
      id: 'updated',
      header: t('landing.field.updated'),
      cell: (p) => dateTime(p.updated_at),
      sortable: true,
      sortValue: (p) => p.updated_at,
      hideBelow: 'xl',
      className: 'min-w-36',
    },
  ];

  const rowActions = (page: LandingPage): ListTableRowAction<LandingPage>[] => {
    const actions: ListTableRowAction<LandingPage>[] = [
      {
        id: 'edit',
        label: t('landing.action.edit'),
        icon: PenTool,
        onSelect: () => openEditor(page),
      },
    ];
    // A template has no address, SEO or export of its own: pages carry it.
    if (page.kind === 'template') {
      if (writable) {
        actions.push(
          { id: 'duplicate', label: t('landing.action.duplicate'), icon: Copy, separatorBefore: true, onSelect: () => duplicate.mutate(page.id) },
          { id: 'move', label: t('folders.moveTo'), icon: FolderInput, onSelect: () => moveTo.open([page], page.title) },
        );
      }
      return actions;
    }
    actions.push(
      {
        id: 'settings',
        label: t('landing.action.settings'),
        icon: Settings,
        onSelect: () => openSettings(page),
      },
      {
        id: 'export',
        label: exportZip.isPending ? t('landing.transfer.exporting') : t('landing.transfer.export'),
        icon: Download,
        onSelect: () => exportZip.mutate(page.id),
      },
    );
    if (page.status === 'published' && page.public_url) {
      const url = page.public_url;
      actions.push({
        id: 'live',
        label: t('landing.action.viewLive'),
        icon: ExternalLink,
        onSelect: () => void window.open(url, '_blank', 'noopener,noreferrer'),
      });
      actions.push({
        id: 'copy-link',
        label: t('landing.files.copyLink'),
        icon: Link2,
        onSelect: () =>
          void navigator.clipboard
            .writeText(url)
            .then(() => toast.success(t('landing.files.linkCopied'))),
      });
    }
    if (writable) {
      actions.push({
        id: 'duplicate',
        label: t('landing.action.duplicate'),
        icon: Copy,
        separatorBefore: true,
        onSelect: () => duplicate.mutate(page.id),
      });
      actions.push({
        id: 'move',
        label: t('folders.moveTo'),
        icon: FolderInput,
        onSelect: () => moveTo.open([page], page.title || page.path),
      });
    }
    return actions;
  };

  return (
    <div className="flex min-h-full">
      <FolderPanel
        kind="page"
        tree={tree.data}
        selection={folders.selection}
        onSelect={(selection) => {
          setSelectedIds([]);
          folders.select(selection);
        }}
        canWrite={writable}
        canEditCode={can('pages:publish')}
        itemsKey={itemsKey}
        onDropItems={(ids, folderId) => {
          const moved = rows.filter((p) => ids.includes(p.id));
          const index = indexFolders(tree.data?.data ?? []);
          // Different CSS and scripts: confirm in the dialog, which says so.
          if (moved.some((p) => codeChanges(index, p.folder_id, folderId)))
            moveTo.open(moved, moved[0] ? moved[0].title || moved[0].path : null, folderId);
          else moveTo.move.mutate({ ids, folderId });
          setSelectedIds([]);
        }}
        className={cn(
          'sticky top-0 max-h-dvh w-60 shrink-0 self-start overflow-y-auto border-r p-3',
          showFolders ? 'hidden md:flex' : 'hidden',
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <PageToolbar
          filters={
            <>
              <DashboardButton
                onClick={() => setShowFolders((v) => !v)}
                aria-pressed={showFolders}
                aria-label={t('folders.toggle')}
                title={t('folders.toggle')}
                className="hidden md:inline-flex"
              >
                <FolderTree className="size-4" aria-hidden />
              </DashboardButton>
              <Input
                type="search"
                aria-label={t('landing.list.search')}
                placeholder={t('landing.list.search')}
                value={search}
                className="h-8 w-56"
                onChange={(e) => setSearch(e.target.value)}
              />
              <DashboardFilterMenu
                label={t('landing.templates.kindFilter')}
                value={kind}
                onValueChange={(value) => {
                  setSelectedIds([]);
                  setKind(value as KindFilter);
                }}
                options={[
                  { value: 'page', label: t('landing.templates.filterPages') },
                  { value: 'template', label: t('landing.templates.filterTemplates') },
                ]}
              />
              <DashboardFilterMenu
                label={t('landing.field.status')}
                value={filter}
                onValueChange={(value) => setFilter(value as StatusFilter)}
                options={(['all', 'draft', 'published'] as const).map((value) => ({
                  value,
                  label: value === 'all' ? t('landing.filter.all') : t(`landing.status.${value}`),
                }))}
              />
            </>
          }
          actions={
            writable ? (
              <>
                <input
                  ref={importInput}
                  type="file"
                  accept=".zip,application/zip"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) importZip.mutate(file);
                  }}
                />
                <DashboardButton
                  onClick={() => importInput.current?.click()}
                  disabled={importZip.isPending}
                  title={t('landing.transfer.importHint')}
                >
                  <Upload aria-hidden />{' '}
                  {importZip.isPending ? t('landing.transfer.importing') : t('landing.transfer.import')}
                </DashboardButton>
                <DashboardButton variant="primary" onClick={() => setCreating(true)}>
                  <Plus aria-hidden /> {t(kind === 'template' ? 'landing.templates.new' : 'landing.list.new')}
                </DashboardButton>
              </>
            ) : null
          }
        />
        <FolderBreadcrumb
          tree={tree.data}
          selection={folders.selection}
          onSelect={folders.select}
          includeSubfolders={folders.includeSubfolders}
          onIncludeSubfoldersChange={folders.setIncludeSubfolders}
        />
        {pages.error ? (
          <PageBody>
            <ErrorNotice error={pages.error} />
          </PageBody>
        ) : (
          <ListTable<LandingPage>
            className="px-4"
            rows={rows}
            getRowId={(p) => p.id}
            getRowLabel={(p) => p.title || p.path}
            columns={columns}
            labels={listTableLabels(t)}
            defaultSort={{ columnId: 'updated', direction: 'desc' }}
            selectable={writable}
            selectedIds={selectedIds}
            onSelectedIdsChange={setSelectedIds}
            bulkActions={
              writable
                ? [
                    {
                      id: 'move',
                      label: t('folders.moveTo'),
                      icon: FolderInput,
                      onSelect: (selected: LandingPage[]) =>
                        moveTo.open(
                          selected,
                          selected[0] ? selected[0].title || selected[0].path : null,
                        ),
                    },
                  ]
                : undefined
            }
            loading={pages.isPending}
            onRowOpen={openEditor}
            rowActions={rowActions}
            deletion={
              writable
                ? {
                    onDelete: async (selected) => {
                      const results = await Promise.allSettled(selected.map((p) => api.pages.remove(p.id)));
                      await refresh();
                      const failed = results.find((r) => r.status === 'rejected');
                      if (failed) {
                        // E.g. a template still used by pages: say why, not only that it failed.
                        toast.error(errorMessage(t, failed.reason));
                        throw failed.reason;
                      }
                    },
                    onUndo: async (selected) => {
                      await Promise.all(selected.map((p) => api.pages.restore(p.id)));
                      await refresh();
                    },
                    confirm: true,
                  }
                : undefined
            }
            emptyState={
              <p className="py-10 text-center text-sm text-muted-foreground">
                {t(kind === 'template' ? 'landing.templates.empty' : 'landing.list.empty')}
              </p>
            }
            footer={
              pages.hasNextPage ? (
                <div className="flex justify-center py-3">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pages.isFetchingNextPage}
                    onClick={() => void pages.fetchNextPage()}
                  >
                    {t('landing.common.loadMore')}
                  </Button>
                </div>
              ) : undefined
            }
          />
        )}
      </div>
      {moveTo.dialog}
      {importReport ? (
        <ImportReportDialog
          report={importReport}
          onClose={() => setImportReport(null)}
          onOpen={() => {
            const page = importReport.page;
            setImportReport(null);
            openEditor(page);
          }}
        />
      ) : null}
      {creating ? (
        <CreatePageDialog
          template={kind === 'template'}
          folderId={createTarget(folders.selection)}
          onClose={() => setCreating(false)}
          onCreated={(page) => {
            setCreating(false);
            openEditor(page);
          }}
        />
      ) : null}
    </div>
  );
}

function hasImportWarnings(w: PageImportWarnings): boolean {
  return (
    w.relink.forms + w.relink.bookings + w.relink.checkouts + w.relink.videos > 0 ||
    w.media_missing.length > 0 ||
    w.media_skipped.length > 0 ||
    w.path_renamed !== null ||
    w.analytics_disconnected
  );
}

function ImportReportDialog({
  report,
  onClose,
  onOpen,
}: {
  report: ImportPageResponse;
  onClose: () => void;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const w = report.warnings;
  const items: string[] = [];
  if (w.relink.forms > 0) items.push(t('landing.transfer.relinkForms', { count: w.relink.forms }));
  if (w.relink.bookings > 0) items.push(t('landing.transfer.relinkBookings', { count: w.relink.bookings }));
  if (w.relink.checkouts > 0) items.push(t('landing.transfer.relinkCheckouts', { count: w.relink.checkouts }));
  if (w.relink.videos > 0) items.push(t('landing.transfer.relinkVideos', { count: w.relink.videos }));
  if (w.media_missing.length > 0) items.push(t('landing.transfer.mediaMissing', { files: w.media_missing.join(', ') }));
  if (w.media_skipped.length > 0) items.push(t('landing.transfer.mediaSkipped', { files: w.media_skipped.join(', ') }));
  if (w.path_renamed !== null) items.push(t('landing.transfer.pathRenamed', { path: w.path_renamed }));
  if (w.analytics_disconnected) items.push(t('landing.transfer.analytics'));
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('landing.transfer.reportTitle')}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {t('landing.transfer.reportMedia', { imported: report.media_imported, reused: report.media_reused })}
        </p>
        <ul className="grid list-disc gap-2 pl-5 text-sm">
          {items.map((item) => (
            <li key={item} className="break-words">
              {item}
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('landing.transfer.close')}
          </Button>
          <Button type="button" onClick={onOpen}>
            {t('landing.transfer.openEditor')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CreatePageDialog({
  template,
  folderId,
  onClose,
  onCreated,
}: {
  /** A synced template: a name is enough, it has no address. */
  template: boolean;
  folderId: string | null;
  onClose: () => void;
  onCreated: (page: LandingPage) => void;
}) {
  const { t } = useI18n();
  const { api } = useLanding();
  const [title, setTitle] = useState('');
  const [path, setPath] = useState('');
  const [pathTouched, setPathTouched] = useState(false);
  const [folder, setFolder] = useState(folderId);
  const { tree } = useFolderTree('page');
  const folderPath = useFolderPath('page');
  const folders = tree.data?.data ?? [];
  const hosts = usePageHosts();
  const effectivePath = pathTouched ? normalizePath(path) : slugifyTitle(title);
  const site = folderSite(indexFolders(folders).byId, folder);
  const finalPath = pathInFolder(site?.prefix ?? '', effectivePath);
  const create = useLandingMutation({
    mutationFn: () =>
      template
        ? api.templates.create({ title: title.trim(), folder_id: folder })
        : api.pages.create({ title: title.trim(), path: effectivePath, folder_id: folder }),
    success: t(template ? 'landing.templates.createdEmpty' : 'landing.list.created'),
    onSuccess: (page) => onCreated(page),
    onError: (error) => fieldError(t, error, 'path') !== null,
  });
  const pathError = fieldError(t, create.error, 'path');
  const valid = title.trim() !== '' && (template || effectivePath.length > 0);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid) create.mutate(undefined);
  };
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t(template ? 'landing.templates.new' : 'landing.list.new')}</DialogTitle>
          </DialogHeader>
          <FormField
            label={t(template ? 'landing.templates.name' : 'landing.field.title')}
            hint={t(template ? 'landing.templates.hint' : 'landing.list.titleHint')}
          >
            {(id) => (
              <Input
                id={id}
                autoFocus
                value={title}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
              />
            )}
          </FormField>
          {folders.length === 0 ? null : (
            <FormField label={t('landing.field.folder')}>
              {(id) => (
                <Choice
                  id={id}
                  value={folder}
                  noneLabel={t('folders.unfiled')}
                  options={folders.map((f) => ({ value: f.id, label: folderPath(f.id) }))}
                  onChange={(next) => {
                    if (create.isError) create.reset();
                    setFolder(next);
                  }}
                />
              )}
            </FormField>
          )}
          {template ? null : (
            <FormField
              label={t('landing.field.path')}
              hint={
                <PageAddress
                  wrap
                  text={addressText(
                    { host: site?.host ?? null, path: finalPath },
                    hosts.data?.default_base_url ?? '',
                  )}
                  path={finalPath}
                />
              }
              error={pathError}
            >
              {(id) => (
                <Input
                  id={id}
                  value={pathTouched ? path : effectivePath}
                  maxLength={300}
                  className="font-mono"
                  aria-invalid={pathError !== null}
                  onChange={(e) => {
                    if (create.isError) create.reset();
                    setPathTouched(true);
                    setPath(e.target.value);
                  }}
                />
              )}
            </FormField>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!valid || create.isPending}>
              {t('landing.list.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
