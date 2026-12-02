/** Scan canonical img tags and quoted attributes emitted by the email sanitizer. */
export function emailImageSources(sanitizedHtml: string): string[] {
  const sources: string[] = [];
  for (const [image] of sanitizedHtml.matchAll(/<img(?: [^>]*)?>/g)) {
    const source = / src="([^"]+)"/.exec(image)?.[1];
    if (source !== undefined) sources.push(source);
  }
  return sources;
}
