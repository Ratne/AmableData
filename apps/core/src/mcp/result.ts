const HIDDEN = '[hidden: read it in the web app]';
export const isMaskedCredentialValue = (value: string): boolean => value.includes(HIDDEN);
const CREDENTIAL =
  /(?:amb_(?:live|agent|app|apr|code|ak|sk)_[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)?|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|whsec_[A-Za-z0-9+/_=-]{10,})/g;

const cacheMasks = new WeakMap<Request, readonly string[]>();

export function registerMcpCacheMask(request: Request, fields: readonly string[]): void {
  cacheMasks.set(request, fields);
}

export function mcpCacheMask(request: Request): readonly string[] | undefined {
  return cacheMasks.get(request);
}

export function maskCachedMcpResponse(request: Request, body: string): string {
  const fields = mcpCacheMask(request);
  cacheMasks.delete(request);
  return maskResponseForCache(body, fields);
}

export function maskResponseForCache(body: string, fields: readonly string[] | undefined): string {
  if (fields === undefined) return body;
  if (fields.length === 0) return maskCredentialText(body);
  try {
    return maskCredentialText(JSON.stringify(maskSecretOutput(JSON.parse(body), fields)));
  } catch {
    return JSON.stringify(HIDDEN);
  }
}

/** Strip recognizable credentials before any tool result or truncated preview is serialized. */
export function maskCredentialText(value: string): string {
  return value.replace(CREDENTIAL, HIDDEN);
}

function hasSecretField(value: unknown, [field, ...rest]: string[]): boolean {
  if (field === undefined) return true;
  if (value === null || typeof value !== 'object') return false;
  if (field === '*') return Object.values(value).some((item) => hasSecretField(item, rest));
  if (!Object.hasOwn(value, field)) return false;
  return hasSecretField((value as Record<string, unknown>)[field], rest);
}

export function secretInputField(value: unknown, fields: readonly string[]): string | undefined {
  return fields.find((field) => hasSecretField(value, field.split('.')));
}

function maskFields(value: unknown, paths: readonly string[][]): unknown {
  if (value === null || typeof value !== 'object' || paths.length === 0) return value;
  if (Array.isArray(value)) {
    const children = paths.filter(([first]) => first === '*').map((path) => path.slice(1));
    if (children.some((path) => path.length === 0)) return value.map(() => HIDDEN);
    return value.map((child: unknown) => maskFields(child, children));
  }
  return Object.fromEntries(
    Object.entries(value).map(([field, item]) => {
      const children = paths
        .filter(([first]) => first === field || first === '*')
        .map((path) => path.slice(1));
      if (children.some((path) => path.length === 0)) {
        return [field, field.endsWith('_hint') ? Boolean(item) : item === null ? null : HIDDEN];
      }
      return [field, maskFields(item, children)];
    }),
  );
}

/** Mask operation-specific JSON fields and leave unrelated response data intact. */
export function maskSecretOutput(value: unknown, fields: readonly string[]): unknown {
  return maskFields(
    value,
    fields.map((field) => field.split('.')),
  );
}
