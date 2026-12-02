const IMAGE_TAG_RE = /<img(?: [^>]*)?>/g;
const IMAGE_CSS_PROPERTIES = new Set(['background', 'list-style', 'list-style-type']);
const INERT_CSS_FUNCTIONS = new Set([
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
  'color',
  'color-mix',
  'calc',
  'min',
  'max',
  'clamp',
  'linear-gradient',
  'radial-gradient',
  'conic-gradient',
  'repeating-linear-gradient',
  'repeating-radial-gradient',
  'repeating-conic-gradient',
]);

function imageSource(image: string): string | undefined {
  return / src="([^"]+)"/.exec(image)?.[1];
}

/** Scan canonical img tags and quoted attributes emitted by the email sanitizer. */
export function emailImageSources(sanitizedHtml: string): string[] {
  const sources: string[] = [];
  for (const [image] of sanitizedHtml.matchAll(IMAGE_TAG_RE)) {
    const source = imageSource(image);
    if (source !== undefined) sources.push(source);
  }
  return sources;
}

function restrictStyle(style: string): string {
  // The sanitizer escapes quote characters in canonical style attributes. Keep
  // their entities intact when splitting the declarations on semicolons.
  const declarations = style.match(/(?:&quot;|&#39;|[^;])+/g) ?? [];
  return declarations
    .map((declaration) => declaration.trim())
    .filter((declaration) => {
      const property = declaration.slice(0, declaration.indexOf(':'));
      if (!IMAGE_CSS_PROPERTIES.has(property)) return true;
      return [...declaration.matchAll(/([\w-]+)\s*\(/g)].every(([, name]) =>
        INERT_CSS_FUNCTIONS.has(name!.toLowerCase()),
      );
    })
    .join('; ');
}

/** Strip automatic network loads from HTML already canonicalized by sanitizeEmailHtml. */
export function stripExternalEmailResources(
  sanitizedHtml: string,
  isWorkspaceAsset: (url: string) => boolean,
): string {
  return sanitizedHtml
    .replace(IMAGE_TAG_RE, (image) => {
      const source = imageSource(image);
      return source === undefined || source.startsWith('data:') || isWorkspaceAsset(source)
        ? image
        : '';
    })
    .replace(/<meta(?: [^>]*)?>/g, (meta) => {
      const directive = / http-equiv="([^"]*)"/.exec(meta)?.[1];
      return directive === undefined || directive.toLowerCase() === 'content-type' ? meta : '';
    })
    .replace(/ style="([^"]*)"/g, (_attribute, style: string) => {
      const restricted = restrictStyle(style);
      return restricted === '' ? '' : ` style="${restricted}"`;
    });
}
