import type { PickedImage, PickImage } from '@amable/editor';
import { brandTheme, type EmailTheme } from '@amable/email-render';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useCallback, useMemo, useState, type ReactNode } from 'react';
import type { MediaFile } from '../landing/api/types';
import { emailKeys, useEmailApi, usePermissions } from './api';

const MediaLibraryDialog = lazy(() =>
  import('../landing/components/media-library').then((m) => ({ default: m.MediaLibraryDialog })),
);

/** Theme of the workspace brand, as the sending worker applies it. */
export function useBrandTheme(): Partial<EmailTheme> {
  const { slug, api } = useEmailApi();
  const settings = useQuery({
    queryKey: emailKeys.settings(slug),
    queryFn: api.settings.get,
    staleTime: 30_000,
  });
  const brand = settings.data?.brand ?? null;
  return useMemo(() => brandTheme(brand), [brand]);
}

/** Natural width of the file, so a small image is not stretched; undefined when it cannot be read. */
function naturalWidth(url: string): Promise<number | undefined> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image.naturalWidth || undefined);
    image.onerror = () => resolve(undefined);
    image.src = url;
  });
}

/** Image picker of the email editors: the media library of the pages. Render `imagePicker` next to the editor. */
export function useImagePicker(): { pickImage: PickImage | null; imagePicker: ReactNode } {
  const { can } = usePermissions();
  const [pending, setPending] = useState<{ resolve: (image: PickedImage | null) => void } | null>(
    null,
  );
  const pickImage = useCallback<PickImage>(
    () => new Promise((resolve) => setPending({ resolve })),
    [],
  );
  const close = (image: PickedImage | null) => {
    pending?.resolve(image);
    setPending(null);
  };
  const select = async (file: MediaFile) => {
    const width = await naturalWidth(file.preview_url ?? file.url);
    close({ url: file.url, ...(width === undefined ? {} : { width }) });
  };
  return {
    pickImage: can('pages:read') ? pickImage : null,
    imagePicker:
      pending === null ? null : (
        <Suspense fallback={null}>
          <MediaLibraryDialog
            kind="image"
            forEmail
            onClose={() => close(null)}
            onSelect={(file) => void select(file)}
          />
        </Suspense>
      ),
  };
}
