/** Speed of the page load as the visitor lived it, in ms (`cls` is a score). Only what the browser measured. */
export type Vitals = { lcp?: number; inp?: number; cls?: number; ttfb?: number };

type Entry = PerformanceEntry & {
  value: number;
  hadRecentInput: boolean;
  interactionId: number;
  responseStart: number;
  activationStart?: number;
};

/**
 * Calls `done` once, when the page is first hidden or left: after that the
 * numbers are no longer those of the load. A page opened in the background is
 * not measured, as the visitor was not waiting for it. On a single page app the
 * whole visit counts for the address it started from.
 *
 * shortcut: INP is the slowest interaction; with more than 50 of them on one
 * page the standard skips the worst ones, to change if it is used on web apps.
 */
export function watchVitals(
  win: Window,
  listen: AddEventListenerOptions,
  done: (vitals: Vitals) => void,
): { disconnect(): void } | undefined {
  const PO = (win as unknown as { PerformanceObserver?: typeof PerformanceObserver })
    .PerformanceObserver;
  const supported = PO?.supportedEntryTypes ?? [];
  const doc = win.document;
  if (PO === undefined || doc.visibilityState === 'hidden') return undefined;
  const navigation = win.performance.getEntriesByType('navigation')[0] as Entry | undefined;
  // A prerendered page starts when it is shown.
  const start = navigation?.activationStart ?? 0;
  const vitals: Vitals = {};
  if (navigation !== undefined && navigation.responseStart > 0)
    vitals.ttfb = Math.max(0, navigation.responseStart - start);
  const watched: Array<[PerformanceObserver, (entries: Entry[]) => void]> = [];
  const watch = (type: string, read: (entries: Entry[]) => void): void => {
    if (!supported.includes(type)) return;
    const observer = new PO((list) => read(list.getEntries() as Entry[]));
    observer.observe({ type, buffered: true, durationThreshold: 40 } as PerformanceObserverInit);
    watched.push([observer, read]);
  };

  watch('largest-contentful-paint', (entries) => {
    const last = entries[entries.length - 1];
    if (last !== undefined) vitals.lcp = Math.max(0, last.startTime - start);
  });
  // Shifts less than a second apart are one, for five seconds at most; the worst one counts.
  if (supported.includes('layout-shift')) vitals.cls = 0;
  let sum = 0;
  let first = 0;
  let previous = 0;
  watch('layout-shift', (entries) => {
    for (const e of entries) {
      if (e.hadRecentInput) continue;
      const same = sum > 0 && e.startTime - previous < 1000 && e.startTime - first < 5000;
      if (!same) first = e.startTime;
      sum = same ? sum + e.value : e.value;
      previous = e.startTime;
      vitals.cls = Math.max(vitals.cls ?? 0, sum);
    }
  });
  const interactions = (entries: Entry[]): void => {
    for (const e of entries)
      if (e.interactionId > 0) vitals.inp = Math.max(vitals.inp ?? 0, e.duration);
  };
  watch('event', interactions);
  watch('first-input', interactions);

  let finished = false;
  const disconnect = (): void => {
    finished = true;
    for (const [observer] of watched) observer.disconnect();
  };
  const finish = (): void => {
    if (finished) return;
    for (const [observer, read] of watched) read(observer.takeRecords() as Entry[]);
    disconnect();
    if (Object.keys(vitals).length > 0) done(vitals);
  };
  doc.addEventListener(
    'visibilitychange',
    () => {
      if (doc.visibilityState === 'hidden') finish();
    },
    listen,
  );
  win.addEventListener('pagehide', finish, listen);
  return { disconnect };
}
