// These validation requests use POST for structured input and do not mutate a workspace.
export function isReadOnlyPreviewPost(method: string, path: string): boolean {
  return (
    method === 'POST' &&
    /^\/api\/v2\/t\/[^/]+\/(?:automations\/(?:[^/]+\/)?validate|pages\/validate)\/?$/.test(path)
  );
}
