export function buildBundle(entry?: 'main' | 'live'): Promise<string>;
export function renderModule(bundle: string, live: string): string;
