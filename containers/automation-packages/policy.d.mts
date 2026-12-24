export const registry: string;
export function validPackage(name: unknown, version: unknown): boolean;
export function inspectLock(
  lock: unknown,
  name: string,
  version: string,
): {
  path: string;
  version: string;
  integrity: string;
  license: string;
}[];
