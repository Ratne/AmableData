import type { Order, OrderItem, Product } from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { useState } from 'react';
import { useI18n } from '../../../i18n';
import { useCommerce, useCommerceMutation } from '../api/hooks';
import { FormField } from './common';

/** Lines of a placed order that hold seats of a product with a capacity. */
export function seatLines(order: Order, products: ReadonlyMap<string, Product>): OrderItem[] {
  if (!['paid', 'partially_paid', 'unpaid'].includes(order.status)) return [];
  return order.items.filter(
    (item) =>
      item.product_id !== null &&
      item.plan_id === null &&
      (products.get(item.product_id)?.capacity ?? null) !== null,
  );
}

interface SeatGroup {
  readonly key: string;
  readonly name: string;
  readonly lines: readonly OrderItem[];
}

/** Tiered prices split an option over several lines: its seats are freed together. */
export function seatGroups(lines: readonly OrderItem[]): SeatGroup[] {
  const groups = new Map<string, OrderItem[]>();
  for (const line of lines) {
    const key = `${line.product_id ?? ''}:${line.name}`;
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  return [...groups].map(([key, own]) => ({ key, name: own[0]?.name ?? '', lines: own }));
}

/** Seats freed of a group, spread over its lines from the first one. */
export function spreadSeats(
  group: SeatGroup,
  released: number,
): Array<{ item_id: string; released: number }> {
  let rest = released;
  return group.lines.map((line) => {
    const own = Math.min(line.quantity, rest);
    rest -= own;
    return { item_id: line.id, released: own };
  });
}

const total = (group: SeatGroup, key: 'quantity' | 'seats_released') =>
  group.lines.reduce((sum, line) => sum + line[key], 0);

/** Gives seats of an order back for sale (e.g. after a partial refund). */
export function ReleaseSeatsDialog({
  order,
  lines,
  onClose,
}: {
  order: Order;
  lines: readonly OrderItem[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { api } = useCommerce();
  const groups = seatGroups(lines);
  const [released, setReleased] = useState<Record<string, number>>(() =>
    Object.fromEntries(groups.map((group) => [group.key, total(group, 'seats_released')])),
  );
  const save = useCommerceMutation({
    mutationFn: () =>
      api.orders.releaseSeats(order.id, {
        items: groups.flatMap((group) => spreadSeats(group, released[group.key] ?? 0)),
      }),
    success: t('commerce.seats.released'),
    onSuccess: onClose,
  });
  const changed = groups.some((group) => released[group.key] !== total(group, 'seats_released'));
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('commerce.seats.release')}</DialogTitle>
          <DialogDescription>{t('commerce.seats.releaseBody')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {groups.map((group) => (
            <FormField
              key={group.key}
              label={group.name}
              hint={t('commerce.seats.ofBought', { n: total(group, 'quantity') })}
            >
              {(id) => (
                <Input
                  id={id}
                  type="number"
                  min={0}
                  max={total(group, 'quantity')}
                  value={released[group.key] ?? 0}
                  onChange={(e) =>
                    setReleased({
                      ...released,
                      [group.key]: Math.min(
                        total(group, 'quantity'),
                        Math.max(0, Math.trunc(Number(e.target.value)) || 0),
                      ),
                    })
                  }
                />
              )}
            </FormField>
          ))}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            disabled={!changed || save.isPending}
            onClick={() => save.mutate(undefined)}
          >
            {t('commerce.seats.release')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
