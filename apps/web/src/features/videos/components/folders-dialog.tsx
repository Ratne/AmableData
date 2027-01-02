import type { VideoFolder } from '@amable/api-types';
import { DashboardConfirmDialog } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { Check, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useI18n } from '../../../i18n';
import { useVideos, useVideosMutation } from '../api/hooks';

/** Folders of the library: create, rename, delete (the videos stay). */
export function FoldersDialog({
  folders,
  onClose,
}: {
  folders: readonly VideoFolder[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { api } = useVideos();
  const [name, setName] = useState('');
  const [deleting, setDeleting] = useState<VideoFolder | null>(null);
  const create = useVideosMutation({
    mutationFn: () => api.folders.create(name.trim()),
    success: t('videos.folder.created'),
    onSuccess: () => setName(''),
  });
  const remove = useVideosMutation({
    mutationFn: (folder: VideoFolder) => api.folders.remove(folder.id),
    success: t('videos.folder.deleted'),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() !== '') create.mutate(undefined);
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('videos.folder.manage')}</DialogTitle>
          <DialogDescription>{t('videos.folder.manageBody')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex gap-2">
          <Input
            value={name}
            maxLength={200}
            className="h-9"
            placeholder={t('videos.folder.newName')}
            aria-label={t('videos.folder.newName')}
            onChange={(event) => setName(event.target.value)}
          />
          <Button
            type="submit"
            className="cursor-pointer"
            disabled={name.trim() === '' || create.isPending}
          >
            <Plus aria-hidden /> {t('videos.create')}
          </Button>
        </form>
        {folders.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">
            {t('videos.folder.empty')}
          </p>
        ) : (
          <ul className="grid gap-2">
            {folders.map((folder) => (
              <FolderRow
                key={`${folder.id}:${folder.name}`}
                folder={folder}
                onDelete={() => setDeleting(folder)}
              />
            ))}
          </ul>
        )}
        <DashboardConfirmDialog
          open={deleting !== null}
          onOpenChange={(open) => (open ? undefined : setDeleting(null))}
          tone="danger"
          title={t('videos.folder.deleteTitle', { name: deleting?.name ?? '' })}
          description={t('videos.folder.deleteBody')}
          confirmLabel={t('courses.action.delete')}
          cancelLabel={t('common.cancel')}
          onConfirm={() => {
            if (deleting !== null) remove.mutate(deleting);
            setDeleting(null);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function FolderRow({ folder, onDelete }: { folder: VideoFolder; onDelete: () => void }) {
  const { t } = useI18n();
  const { api } = useVideos();
  const [name, setName] = useState(folder.name);
  const rename = useVideosMutation({
    mutationFn: () => api.folders.update(folder.id, name.trim()),
    success: t('videos.saved'),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() !== '' && name.trim() !== folder.name) rename.mutate(undefined);
  };
  return (
    <li>
      <form onSubmit={submit} className="flex items-center gap-1.5 rounded-lg border p-2">
        <Input
          value={name}
          maxLength={200}
          className="h-8 min-w-0"
          aria-label={t('videos.folder.name')}
          onChange={(event) => setName(event.target.value)}
        />
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {t('videos.count', { count: folder.video_count })}
        </span>
        <Button
          type="submit"
          size="icon"
          variant="ghost"
          className="size-8 shrink-0 cursor-pointer"
          aria-label={t('common.save')}
          disabled={name.trim() === '' || name.trim() === folder.name || rename.isPending}
        >
          <Check aria-hidden />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8 shrink-0 cursor-pointer"
          aria-label={t('videos.folder.delete', { name: folder.name })}
          onClick={onDelete}
        >
          <Trash2 aria-hidden />
        </Button>
      </form>
    </li>
  );
}
