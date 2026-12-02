export function isAutomationPreviewRequest(method: string, path: string): boolean {
  return (
    method === 'POST' && /^\/api\/v2\/t\/[^/]+\/automations\/(?:[^/]+\/)?validate\/?$/.test(path)
  );
}
