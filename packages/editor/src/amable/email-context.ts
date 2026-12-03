import { DEFAULT_EMAIL_THEME, type EmailTheme } from '@amable/email-render';
import { createContext } from 'react';

export interface PickedImage {
  /** Public, absolute URL: mail clients load it from outside the app. */
  readonly url: string;
  readonly alt?: string;
  /** Natural width in pixels, when known. */
  readonly width?: number;
}

/** Lets the author choose an image (media library, upload); null when they cancel. */
export type PickImage = () => Promise<PickedImage | null>;

export interface EmailContextValue {
  /** Defaults, workspace brand and document style, merged. */
  readonly theme: EmailTheme;
  readonly pickImage: PickImage | null;
}

/** What the email blocks and their settings need from the editor around them. */
export const EmailContext = createContext<EmailContextValue>({
  theme: DEFAULT_EMAIL_THEME,
  pickImage: null,
});
