import { MEDIA_FILE_MAX_BYTES, MEDIA_MAX_BYTES } from '@amable/api-types';
import {
  cn,
  DashboardButton,
  ListTable,
  PageBody,
  PageToolbar,
  toast,
  usePageChrome,
  type ListTableColumn,
  type ListTableRowAction,
} from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { Switch } from '@amable/ui/ui/switch';
import { useQueryClient } from '@tanstack/react-query';
import {
  Copy,
  ExternalLink,
  File as FileIcon,
  FileText,
  Film,
  FolderInput,
  FolderTree,
  ImageIcon,
  Music,
  Pencil,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ChoiceSelect, SearchInput, useDebounced } from '../../../components/feature-kit';
import { folderKeys, useFolderTree } from '../../folders/api';
import {
  DraggableItem,
  FolderBreadcrumb,
  useMoveToDialog,
} from '../../folders/components/folder-list';
import { FolderPanel } from '../../folders/components/folder-panel';
import { createTarget, draggedIds, folderQuery } from '../../folders/lib/tree';
import { useFolderSelection } from '../../folders/use-folder-selection';
import { useI18n } from '../../../i18n';
import { useCursorQuery } from '../../../lib/feature-hooks';
import { listTableLabels } from '../../../lib/labels';
import {
  errorMessage,
  landingKeys,
  useDates,
  useLanding,
  useLandingMutation,
  usePermissions,
} from '../api/hooks';
import type { MediaFile } from '../api/types';
import { ErrorNotice } from '../components/common';
import { formatSize } from '../components/media-library';
import { uploadFile } from '../lib/upload-file';

const TYPES = ['image', 'video', 'audio', 'document'] as const;
type FileKind = (typeof TYPES)[number];

const kindOf = (file: MediaFile): FileKind =>
  TYPES.find((kind) => file.content_type.startsWith(`${kind}/`)) ?? 'document';

const ICONS = { image: ImageIcon, video: Film, audio: Music, document: FileText } as const;

function Thumb({ file }: { file: MediaFile }) {
  const kind = kindOf(file);
  const Icon = file.content_type === 'application/octet-stream' ? FileIcon : ICONS[kind];
  return (
    <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded border bg-muted">
      {kind === 'image' && file.size <= MEDIA_MAX_BYTES && file.deleted_at === null ? (
        <img src={file.preview_url} alt="" loading="lazy" className="size-full object-cover" />
      ) : (
        <Icon aria-hidden className="size-5 text-muted-foreground" />
      )}
    </span>
  );
}

interface Transfer {
  readonly id: string;
  readonly name: string;
  readonly progress: number;
  readonly error: string | null;
  readonly cancel: () => void;
}

/** Files waiting or being sent, one at a time. They go on when the user leaves the page. */
function useTransfers() {
  const { t } = useI18n();
  const { slug, api } = useLanding();
  const queryClient = useQueryClient();
  const [transfers, setTransfers] = useState<readonly Transfer[]>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const patch = (id: string, next: Partial<Transfer> | null) =>
    setTransfers((all) =>
      next === null
        ? all.filter((item) => item.id !== id)
        : all.map((item) => (item.id === id ? { ...item, ...next } : item)),
    );

  const busy = transfers.some((item) => item.error === null);
  useEffect(() => {
    if (!busy) return undefined;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  /** `folderId`: the folder open when the files were picked (null: unfiled). */
  const add = (files: readonly File[], folderId: string | null) => {
    for (const file of files) {
      if (file.size === 0 || file.size > MEDIA_FILE_MAX_BYTES) {
        toast.error(
          t(file.size === 0 ? 'landing.files.emptyFile' : 'landing.files.tooLarge', {
            name: file.name,
          }),
        );
        continue;
      }
      const id = crypto.randomUUID();
      const abort = new AbortController();
      const cancel = () => {
        abort.abort();
        patch(id, null);
      };
      setTransfers((all) => [...all, { id, name: file.name, progress: 0, error: null, cancel }]);
      queue.current = queue.current.then(async () => {
        if (abort.signal.aborted) return;
        try {
          await uploadFile(api.media, file, {
            folderId,
            signal: abort.signal,
            onProgress: (progress) => patch(id, { progress }),
          });
          patch(id, null);
          toast.success(t('landing.files.uploaded', { name: file.name }));
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: landingKeys.media(slug) }),
            queryClient.invalidateQueries({ queryKey: folderKeys.tree(slug, 'media') }),
          ]);
        } catch (error) {
          if (!abort.signal.aborted) patch(id, { error: errorMessage(t, error) });
        }
      });
    }
  };
  return { transfers, add };
}

/** Files of the workspace: anything uploaded here gets a public link to use in pages and emails. */
export function FilesPage() {
  const { t } = useI18n();
  const { slug, api } = useLanding();
  const { can } = usePermissions();
  const { dateTime } = useDates();
  const queryClient = useQueryClient();
  usePageChrome({ title: t('nav.files') });
  const writable = can('pages:write');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 250);
  const [type, setType] = useState('');
  const [trash, setTrash] = useState(false);
  const [renaming, setRenaming] = useState<MediaFile | null>(null);
  const [dropping, setDropping] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { transfers, add } = useTransfers();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showFolders, setShowFolders] = useState(true);
  const folders = useFolderSelection();
  const { tree } = useFolderTree('media');
  const itemsKey = landingKeys.media(slug);
  const moveTo = useMoveToDialog('media', itemsKey, tree.data);
  const target = createTarget(folders.selection);

  const filters = {
    ...folderQuery(folders.selection, folders.includeSubfolders),
    ...(q === '' ? {} : { q }),
    ...(type === '' ? {} : { type: type as FileKind }),
    ...(trash ? { status: 'deleted' as const } : {}),
  };
  const files = useCursorQuery({
    queryKey: [...landingKeys.media(slug), filters],
    queryFn: ({ pageParam }) => api.media.list({ ...filters, cursor: pageParam }),
  });
  const rows = files.data?.pages.flatMap((page) => page.data) ?? [];
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: itemsKey }),
      queryClient.invalidateQueries({ queryKey: folderKeys.tree(slug, 'media') }),
    ]);
  const restore = useLandingMutation({
    mutationFn: (id: string) => api.media.restore(id),
    success: t('landing.files.restored'),
  });

  const copyLink = (file: MediaFile) =>
    void navigator.clipboard
      .writeText(file.url)
      .then(() => toast.success(t('landing.files.linkCopied')));
  const openFile = (file: MediaFile) => void window.open(file.url, '_blank', 'noopener,noreferrer');

  const columns: ListTableColumn<MediaFile>[] = [
    {
      id: 'name',
      header: t('landing.files.name'),
      cell: (file) => (
        <span className="flex min-w-0 items-center gap-3">
          <Thumb file={file} />
          <DraggableItem
            enabled={writable && !trash}
            ids={() => draggedIds(file.id, selectedIds)}
            className="min-w-0"
          >
            <span className="truncate font-medium">{file.filename}</span>
          </DraggableItem>
          {trash ? null : (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7 shrink-0"
              aria-label={t('landing.files.copyLink')}
              title={t('landing.files.copyLink')}
              onClick={(event) => {
                event.stopPropagation();
                copyLink(file);
              }}
            >
              <Copy className="size-3.5" aria-hidden />
            </Button>
          )}
        </span>
      ),
    },
    {
      id: 'type',
      header: t('landing.files.type'),
      cell: (file) => t(`landing.files.type.${kindOf(file)}`),
      hideBelow: 'md',
    },
    {
      id: 'size',
      header: t('landing.files.size'),
      cell: (file) => <span className="tabular-nums">{formatSize(file.size)}</span>,
      align: 'right',
      hideBelow: 'md',
    },
    {
      id: 'date',
      header: t(trash ? 'landing.files.deletedAt' : 'landing.files.date'),
      cell: (file) => dateTime(trash ? file.deleted_at : file.created_at),
      hideBelow: 'lg',
    },
  ];

  const rowActions = (file: MediaFile): ListTableRowAction<MediaFile>[] => {
    if (trash) {
      return writable
        ? [
            {
              id: 'restore',
              label: t('landing.files.restore'),
              icon: RotateCcw,
              onSelect: () => restore.mutate(file.id),
            },
          ]
        : [];
    }
    return [
      {
        id: 'copy',
        label: t('landing.files.copyLink'),
        icon: Copy,
        onSelect: () => copyLink(file),
      },
      {
        id: 'open',
        label: t('landing.files.open'),
        icon: ExternalLink,
        onSelect: () => openFile(file),
      },
      ...(writable
        ? [
            {
              id: 'rename',
              label: t('landing.files.rename'),
              icon: Pencil,
              onSelect: () => setRenaming(file),
            },
            {
              id: 'move',
              label: t('folders.moveTo'),
              icon: FolderInput,
              onSelect: () => moveTo.open([file], file.filename),
            },
          ]
        : []),
    ];
  };

  const droppable = writable && !trash;
  return (
    <div className="flex min-h-full">
      <FolderPanel
        kind="media"
        tree={tree.data}
        selection={folders.selection}
        onSelect={(selection) => {
          setSelectedIds([]);
          folders.select(selection);
        }}
        canWrite={writable}
        itemsKey={itemsKey}
        onDropItems={(ids, folderId) => {
          moveTo.move.mutate({ ids, folderId });
          setSelectedIds([]);
        }}
        className={cn(
          'sticky top-0 max-h-dvh w-60 shrink-0 self-start overflow-y-auto border-r p-3',
          showFolders ? 'hidden md:flex' : 'hidden',
        )}
      />
      <div
        className={cn('min-w-0 flex-1', dropping && 'ring-2 ring-primary ring-inset')}
        onDragOver={(event) => {
          if (!droppable || !event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          setDropping(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
        }}
        onDrop={(event) => {
          setDropping(false);
          if (!droppable || event.dataTransfer.files.length === 0) return;
          event.preventDefault();
          add([...event.dataTransfer.files], target);
        }}
      >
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
              <SearchInput
                value={search}
                onChange={setSearch}
                placeholder={t('landing.files.search')}
              />
              <ChoiceSelect
                value={type}
                onChange={setType}
                emptyLabel={t('landing.files.type.all')}
                ariaLabel={t('landing.files.type')}
                choices={TYPES.map((value) => ({ value, label: t(`landing.files.type.${value}`) }))}
              />
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={trash} onCheckedChange={setTrash} />
                {t('landing.files.trash')}
              </label>
            </>
          }
          actions={
            writable ? (
              <>
                <input
                  ref={input}
                  type="file"
                  multiple
                  className="hidden"
                  data-testid="files-input"
                  onChange={(event) => {
                    const picked = [...(event.target.files ?? [])];
                    event.target.value = '';
                    add(picked, target);
                  }}
                />
                <DashboardButton variant="primary" onClick={() => input.current?.click()}>
                  <Upload aria-hidden /> {t('landing.files.upload')}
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
        {transfers.length > 0 ? (
          <ul className="mx-4 mb-3 grid gap-2 rounded-lg border p-3" aria-live="polite">
            {transfers.map((item) => (
              <li key={item.id} className="flex items-center gap-3 text-sm">
                <span className="w-1/3 truncate">{item.name}</span>
                {item.error === null ? (
                  <progress
                    className="h-2 flex-1 accent-primary"
                    max={1}
                    value={item.progress}
                    aria-label={item.name}
                  />
                ) : (
                  <span className="flex-1 truncate text-destructive">{item.error}</span>
                )}
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-7"
                  aria-label={t(item.error === null ? 'common.cancel' : 'landing.files.dismiss')}
                  onClick={item.cancel}
                >
                  <X className="size-3.5" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {files.error ? (
          <PageBody>
            <ErrorNotice error={files.error} />
          </PageBody>
        ) : (
          <ListTable<MediaFile>
            className="px-4"
            rows={rows}
            getRowId={(file) => file.id}
            getRowLabel={(file) => file.filename}
            columns={columns}
            labels={listTableLabels(t)}
            selectable={writable && !trash}
            selectedIds={selectedIds}
            onSelectedIdsChange={setSelectedIds}
            {...(writable && !trash
              ? {
                  bulkActions: [
                    {
                      id: 'move',
                      label: t('folders.moveTo'),
                      icon: FolderInput,
                      onSelect: (selected: MediaFile[]) =>
                        moveTo.open(selected, selected[0]?.filename ?? null),
                    },
                  ],
                }
              : {})}
            loading={files.isPending}
            {...(trash ? {} : { onRowOpen: openFile })}
            rowActions={rowActions}
            {...(writable && !trash
              ? {
                  deletion: {
                    confirm: true,
                    onDelete: async (selected: MediaFile[]) => {
                      await Promise.all(selected.map((file) => api.media.remove(file.id)));
                      await refresh();
                    },
                    onUndo: async (selected: MediaFile[]) => {
                      await Promise.all(selected.map((file) => api.media.restore(file.id)));
                      await refresh();
                    },
                  },
                }
              : {})}
            emptyState={
              <p className="py-10 text-center text-sm text-muted-foreground">
                {t(
                  trash
                    ? 'landing.files.emptyTrash'
                    : q !== '' || type !== ''
                      ? 'landing.files.emptyFiltered'
                      : folders.selection !== 'all'
                        ? 'landing.files.emptyFolder'
                        : 'landing.files.empty',
                )}
              </p>
            }
            footer={
              files.hasNextPage ? (
                <div className="flex justify-center py-3">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={files.isFetchingNextPage}
                    onClick={() => void files.fetchNextPage()}
                  >
                    {t('landing.common.loadMore')}
                  </Button>
                </div>
              ) : undefined
            }
          />
        )}
        {renaming !== null ? (
          <RenameDialog file={renaming} onClose={() => setRenaming(null)} />
        ) : null}
      </div>
      {moveTo.dialog}
    </div>
  );
}

function RenameDialog({ file, onClose }: { file: MediaFile; onClose: () => void }) {
  const { t } = useI18n();
  const { api } = useLanding();
  const [name, setName] = useState(file.filename);
  const save = useLandingMutation({
    mutationFn: (filename: string) => api.media.rename(file.id, filename),
    success: t('landing.files.renamed'),
    onSuccess: onClose,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() !== '') save.mutate(name.trim());
  };
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('landing.files.rename')}</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            aria-label={t('landing.files.name')}
            value={name}
            maxLength={200}
            onChange={(event) => setName(event.target.value)}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={name.trim() === '' || save.isPending}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
