import { toast } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Spinner } from '@amable/ui/ui/spinner';
import { Camera } from 'lucide-react';
import { useContext } from 'react';
import { FormField, SectionCard } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { useLanding } from '../../landing/api/hooks';
import { MediaInput } from '../../landing/components/media-library';
import { useVideosMutation } from '../api/hooks';
import { PreviewContext } from '../lib/preview-controls';
import { formatTime } from '../lib/time';
import { useProblemText } from './common';
import type { DefinitionTabProps } from './definition-tab';
import { LookForm } from './player-settings';

/** Look and texts of the player, and the image shown before the video starts. */
export function LookTab({
  definition,
  edit,
  problems,
  disabled,
  canUpload,
}: DefinitionTabProps & { canUpload: boolean }) {
  const { t } = useI18n();
  const problem = useProblemText(problems);
  const setPoster = (poster_url: string) => edit((current) => ({ ...current, poster_url }));
  return (
    <LookForm
      value={definition}
      problems={problems}
      disabled={disabled}
      onChange={({ playback, controls, appearance, texts }) =>
        edit((current) => ({ ...current, playback, controls, appearance, texts }))
      }
    >
      <SectionCard title={t('videos.poster.title')}>
        <div className="grid gap-3">
          <FormField
            label={t('videos.poster.image')}
            hint={t('videos.poster.hint')}
            error={problem('poster_url')}
          >
            {(id) => (
              <MediaInput
                id={id}
                value={definition.poster_url}
                disabled={disabled}
                onChange={(url) => setPoster(url.trim())}
              />
            )}
          </FormField>
          {canUpload ? <FrameButton disabled={disabled} onUploaded={setPoster} /> : null}
        </div>
      </SectionCard>
    </LookForm>
  );
}

/** The frame on screen in the preview, as an image of the media library. */
function FrameButton({
  disabled,
  onUploaded,
}: {
  disabled: boolean;
  onUploaded: (url: string) => void;
}) {
  const { t } = useI18n();
  const { api } = useLanding();
  const preview = useContext(PreviewContext);
  const upload = useVideosMutation({
    mutationFn: async (media: HTMLVideoElement) =>
      api.media.upload(await frameOf(media, `frame-${formatTime(media.currentTime)}`), null),
    invalidate: [],
    success: t('videos.poster.taken'),
    onSuccess: (image) => onUploaded(image.url),
  });
  if (preview === null) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="w-fit cursor-pointer"
      disabled={disabled || upload.isPending}
      onClick={() => {
        const media = preview.media();
        // Nothing decoded yet: there is no frame to take.
        if (media === null || media.videoWidth === 0) toast.info(t('videos.poster.playFirst'));
        else upload.mutate(media);
      }}
    >
      {upload.isPending ? <Spinner /> : <Camera aria-hidden />} {t('videos.poster.useFrame')}
    </Button>
  );
}

async function frameOf(media: HTMLVideoElement, name: string): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = media.videoWidth;
  canvas.height = media.videoHeight;
  canvas.getContext('2d')?.drawImage(media, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.9),
  );
  if (blob === null) throw new Error('no frame');
  return new File([blob], `${name.replace(/[:.]/g, '-')}.jpg`, { type: 'image/jpeg' });
}
