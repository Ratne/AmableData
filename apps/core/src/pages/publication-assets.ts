import { renderBuilderPage, workspacePreviewMedia, type PageDocument } from '@amable/builder';

export function publicationNeedsOutbound(
  document: PageDocument,
  mediaBaseUrl: string,
  media: readonly (string | null)[],
): boolean {
  const localMedia = workspacePreviewMedia(mediaBaseUrl);
  const external = (url: string) => url !== '' && !localMedia(url);
  if (media.some((url) => url !== null && external(url))) return true;

  const page = renderBuilderPage(document, { mediaBaseUrl });
  // Arbitrary authored HTML and native embeds can initiate browser requests.
  if (page.hasRawHtml || page.embeds.length > 0) return true;

  // Without raw HTML, the renderer and the rich-text sanitizer emit quoted
  // attributes. Resources outside the asset route require outbound.
  if (/<link\b/i.test(page.html)) return true;
  for (const [, url] of page.html.matchAll(/\b(?:src|srcset|poster)="([^"]*)"/gi)) {
    if (url !== undefined && external(url)) return true;
  }

  for (const [, stylesheet, inline] of page.html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>| style="([^"]*)"/gi)) {
    const css = (stylesheet ?? inline ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
    // CSS can express remote references without a plain url() token.
    if (/\\|@(?:import|font-face|namespace)\b|\b(?:image(?:-set)?|src|attr)\s*\(/i.test(css)) return true;
    const withoutUrls = css.replace(/\burl\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)/gi, (token, double, single, bare) =>
      external(double ?? single ?? bare ?? '') ? token : '',
    );
    if (/\burl\s*\(/i.test(withoutUrls)) return true;
  }
  return false;
}
