import type { Product } from '@amable/api-types';
import { useI18n } from '../../../i18n';

/** Seats of a product with a capacity: sold, being paid, free. */
export function SeatsBar({
  product,
}: {
  product: Pick<Product, 'capacity' | 'seats_sold' | 'seats_held'>;
}) {
  const { t } = useI18n();
  const capacity = product.capacity ?? 0;
  const sold = product.seats_sold ?? 0;
  const held = product.seats_held ?? 0;
  const free = Math.max(0, capacity - sold - held);
  const width = (n: number) =>
    `${String(capacity === 0 ? 0 : Math.min(100, (n / capacity) * 100))}%`;
  return (
    <div className="grid gap-1.5 text-xs text-muted-foreground">
      <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
        <span className="bg-primary" style={{ width: width(sold) }} />
        <span className="bg-amber-400" style={{ width: width(held) }} />
      </div>
      <p className="flex flex-wrap gap-x-3">
        <span>{t('commerce.seats.sold', { n: sold })}</span>
        <span>{t('commerce.seats.held', { n: held })}</span>
        <span className="font-medium text-foreground">{t('commerce.seats.free', { n: free })}</span>
      </p>
    </div>
  );
}
