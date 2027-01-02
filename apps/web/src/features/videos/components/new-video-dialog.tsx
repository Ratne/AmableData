import type { Video } from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { toast } from '@amable/ui';
import { useState, type FormEvent } from 'react';
import { Choice, FormField } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import {
  fileErrorMessage,
  useVideoFolders,
  useVideoSettings,
  useVideos,
  useVideosMutation,
  useVideoTemplates,
} from '../api/hooks';
import { nameFromFile } from '../lib/definition';
import { useSendVideoFile, VideoFileField, type VideoFileChoice } from './video-file';

/** Last part of the address of an imported file, as its name. */
const nameFromUrl = (url: string): string => {
  const last = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  try {
    return nameFromFile(decodeURIComponent(last));
  } catch {
    return nameFromFile(last);
  }
};

/** Creates the video, then sends its file: the editor opens while it is uploaded. */
export function NewVideoDialog({
  folderId,
  onClose,
  onCreated,
}: {
  /** Folder open in the library. */
  folderId: string | null;
  onClose: () => void;
  onCreated: (video: Video) => void;
}) {
  const { t } = useI18n();
  const { api } = useVideos();
  const send = useSendVideoFile();
  const folders = useVideoFolders();
  const templates = useVideoTemplates();
  const settings = useVideoSettings();
  const [choice, setChoice] = useState<VideoFileChoice | null>(null);
  const [typedName, setTypedName] = useState<string | null>(null);
  const [folder, setFolder] = useState(folderId);
  const [template, setTemplate] = useState<string | null | undefined>(undefined);
  const suggested =
    choice === null
      ? ''
      : 'file' in choice
        ? nameFromFile(choice.file.name)
        : nameFromUrl(choice.url);
  const name = typedName ?? suggested;
  const templateId =
    template === undefined ? (settings.data?.default_template_id ?? null) : template;

  const create = useVideosMutation({
    mutationFn: async (picked: VideoFileChoice) => {
      const video = await api.videos.create({
        name: name.trim(),
        folder_id: folder,
        // Untouched: the server starts from the default template of the workspace.
        ...(template === undefined ? {} : { template_id: template }),
      });
      // The video exists even if its file does not start: it can be sent again from the editor.
      await send(video.id, picked).catch((error: unknown) =>
        toast.error(fileErrorMessage(t, error)),
      );
      return video;
    },
    onSuccess: onCreated,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (choice !== null && name.trim() !== '') create.mutate(choice);
  };
  return (
    <Dialog open onOpenChange={(open) => (open || create.isPending ? undefined : onClose())}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        aria-describedby={undefined}
      >
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{t('videos.new')}</DialogTitle>
          </DialogHeader>
          <VideoFileField onChange={setChoice} />
          <FormField label={t('videos.field.name')}>
            {(id) => (
              <Input
                id={id}
                value={name}
                maxLength={200}
                onChange={(event) => setTypedName(event.target.value)}
              />
            )}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('videos.field.template')}>
              {(id) => (
                <Choice
                  id={id}
                  value={templateId}
                  noneLabel={t('videos.template.builtIn')}
                  options={(templates.data ?? []).map((item) => ({
                    value: item.id,
                    label: item.name,
                  }))}
                  onChange={setTemplate}
                />
              )}
            </FormField>
            <FormField label={t('videos.field.folder')}>
              {(id) => (
                <Choice
                  id={id}
                  value={folder}
                  noneLabel={t('videos.folder.none')}
                  options={(folders.data ?? []).map((item) => ({
                    value: item.id,
                    label: item.name,
                  }))}
                  onChange={setFolder}
                />
              )}
            </FormField>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="cursor-pointer"
              disabled={create.isPending}
              onClick={onClose}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              className="cursor-pointer"
              disabled={choice === null || name.trim() === '' || create.isPending}
            >
              {t('videos.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
