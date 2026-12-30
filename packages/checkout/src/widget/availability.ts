import { useEffect, useRef, useState } from 'preact/hooks';
import type { CheckoutAvailability, PublicCheckoutConfig } from '../public';
import type { CheckoutApi } from './api';
import { storedToken } from './nav';

const POLL_MS = 30_000;

/** Next reading: half a minute, or just after the next opening or closing time (spread over the visitors). */
function delay(config: PublicCheckoutConfig): number {
  const now = Date.now();
  const spread = Math.random() * 2000;
  const next = [config.sales, ...config.items.map((i) => i.sales)]
    .flatMap((w) => [w.opens_at, w.closes_at])
    .filter((at): at is number => at !== null && at > now)
    .map((at) => at - now + 250);
  return Math.min(POLL_MS, ...next) + spread;
}

/**
 * What is on sale and the seats left, kept up to date while the page is open
 * (`config.live`). Null: nothing limits this checkout, or no answer yet; the
 * server checks every purchase anyway.
 */
export function useAvailability(
  config: PublicCheckoutConfig,
  api: CheckoutApi,
  initial: CheckoutAvailability | null,
  enabled: boolean,
): { availability: CheckoutAvailability | null; refresh: () => void } {
  const [availability, setAvailability] = useState(initial);
  const timer = useRef<number | undefined>(undefined);
  const live = enabled && config.live;

  const schedule = () => {
    window.clearTimeout(timer.current);
    if (live)
      timer.current = window.setTimeout(
        () => (document.hidden ? schedule() : refresh()),
        delay(config),
      );
  };
  const refresh = () => {
    if (!live) return;
    window.clearTimeout(timer.current);
    void api.availability(config.id, storedToken(config.id)).then((result) => {
      if (result.ok) setAvailability(result.value);
      schedule();
    });
  };

  useEffect(() => {
    if (!live) return undefined;
    if (initial === null) refresh();
    else schedule();
    const onVisible = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [live]);

  // Not live: the builder preview passes the seats to show at every edit.
  return { availability: live ? availability : initial, refresh };
}
