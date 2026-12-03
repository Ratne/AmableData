import { mediaUrl } from './css';

// The builder compiles without DOM types and runs where the standard URL API is available.
declare const URL: new (
  input: string,
  base?: string,
) => { origin: string; pathname: string; protocol: string };

export function workspacePreviewMedia(mediaBaseUrl: string): (value: unknown) => string {
  const base = new URL(mediaBaseUrl);
  return (value) => {
    const raw = mediaUrl(value);
    if (!raw) return '';
    try {
      const url = new URL(raw, base.origin);
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return '';
      const file = url.pathname.slice(base.pathname.length);
      return /^[a-z0-9_-]+\.[a-z0-9]+$/i.test(file) ? base.origin + url.pathname : '';
    } catch {
      return '';
    }
  };
}

export function previewAssetCsp(mediaBaseUrl: string, editable: boolean): string {
  const media = new URL(mediaBaseUrl);
  const asset = media.protocol === 'https:' || media.protocol === 'http:' ? media.origin + media.pathname : "'none'";
  return [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    editable ? "script-src 'unsafe-inline'" : "script-src 'none'",
    "style-src 'unsafe-inline'",
    `img-src ${asset}`,
    `media-src ${asset}`,
  ].join('; ');
}
