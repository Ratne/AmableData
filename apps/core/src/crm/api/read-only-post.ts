// These validation and preview requests use POST for structured input and do not mutate a workspace.
export function isReadOnlyPreviewPost(method: string, path: string): boolean {
  return (
    method === 'POST' &&
    /^\/api\/v2\/t\/[^/]+\/(?:automationRuntime\/preview|automations\/(?:validate|[^/]+\/(?:validate|simulate))|(?:pages|forms)\/validate|(?:email|liquid)\/preview|courses\/[^/]+\/preview-as)\/?$/.test(path)
  );
}
