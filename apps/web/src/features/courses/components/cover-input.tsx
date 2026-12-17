import { useI18n } from '../../../i18n';
import { MediaInput } from '../../landing/components/media-library';
import { useCourses, useMediaBase } from '../api/hooks';
import { coverFileFromInput, coverInputValue } from '../lib/media';
import { FormField } from './common';

/**
 * Cover image from the media library (upload or pick). `text` is what the
 * field shows once touched (null = unchanged: the saved `file` is kept).
 */
export function CoverField({
  file,
  text,
  onTextChange,
  disabled,
}: {
  file: string | null;
  text: string | null;
  onTextChange: (text: string) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const { slug } = useCourses();
  const base = useMediaBase();
  const invalid = text !== null && !coverFileFromInput(text, slug).ok;
  return (
    <FormField
      label={t('courses.field.cover')}
      hint={t('courses.field.coverHint')}
      error={invalid ? t('courses.error.cover') : null}
    >
      {(id) => (
        <MediaInput
          id={id}
          value={text ?? coverInputValue(file, base)}
          disabled={disabled}
          onChange={onTextChange}
        />
      )}
    </FormField>
  );
}
