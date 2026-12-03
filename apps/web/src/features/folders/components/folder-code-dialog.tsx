import type { Folder, PageFolderCode } from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Spinner } from '@amable/ui/ui/spinner';
import { Textarea } from '@amable/ui/ui/textarea';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useI18n } from '../../../i18n';
import { errorMessage } from '../../crm/api/hooks';
import { folderKeys, useFolderMutation, useFolderTree } from '../api';

export type CodeValues = Pick<PageFolderCode, 'css' | 'head' | 'footer'>;

/** CSS, head and footer editors, shared by folders and single pages. */
export function CodeFields({
  value,
  onChange,
  disabled,
}: {
  value: CodeValues;
  onChange: (patch: Partial<CodeValues>) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <>
      {(['css', 'head', 'footer'] as const).map((field) => (
        <label key={field} className="grid gap-1 text-sm">
          <span className="font-medium">{t(`folders.code.${field}`)}</span>
          <Textarea
            className="max-h-72 min-h-28 resize-y font-mono text-xs"
            spellCheck={false}
            maxLength={100_000}
            placeholder={field === 'css' ? '.class { }' : '<script>…</script>'}
            value={value[field]}
            disabled={disabled}
            onChange={(e) => onChange({ [field]: e.target.value })}
            data-testid={`code-${field}`}
          />
        </label>
      ))}
    </>
  );
}

/** CSS and scripts shared by the landing pages of a folder and its subfolders. */
export function FolderCodeDialog({ folder, onClose }: { folder: Folder; onClose: () => void }) {
  const { t } = useI18n();
  const { slug, api } = useFolderTree('page');
  const code = useQuery({
    queryKey: folderKeys.code(slug, folder.id),
    queryFn: () => api.getCode(folder.id),
    // The fields below are edited from this copy: never start from an old one.
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('folders.code.title', { name: folder.name })}</DialogTitle>
          <DialogDescription>{t('folders.code.description')}</DialogDescription>
        </DialogHeader>
        {code.data && code.isFetchedAfterMount ? (
          <FolderCodeForm code={code.data} onClose={onClose} />
        ) : code.error ? (
          <p className="py-6 text-center text-sm text-destructive">{errorMessage(t, code.error)}</p>
        ) : (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function FolderCodeForm({ code, onClose }: { code: PageFolderCode; onClose: () => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState<CodeValues>({
    css: code.css,
    head: code.head,
    footer: code.footer,
  });
  const { slug } = useFolderTree('page');
  const save = useFolderMutation(
    'page',
    folderKeys.tree(slug, 'page'),
    (api, input: CodeValues) => api.setCode(code.folder_id, input),
    () => t('folders.code.saved'),
  );
  const dirty = value.css !== code.css || value.head !== code.head || value.footer !== code.footer;
  return (
    <div className="grid gap-4">
      {code.inherited.length > 0 ? (
        <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {t('folders.code.inherited', { names: code.inherited.map((f) => f.name).join(' › ') })}
        </p>
      ) : null}
      <CodeFields value={value} onChange={(patch) => setValue((v) => ({ ...v, ...patch }))} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {t('folders.cancel')}
        </Button>
        <Button
          type="button"
          disabled={!dirty || save.isPending}
          onClick={() => save.mutate(value, { onSuccess: onClose })}
          data-testid="folder-code-save"
        >
          {t('folders.save')}
        </Button>
      </DialogFooter>
    </div>
  );
}
