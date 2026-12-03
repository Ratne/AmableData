import type { Booking } from '@amable/api-types';
import type { SqlDb } from '../crm/db/sql';
import type { BookingCalendarVersion } from './calendar-core';

export const BOOKING_RESTORE_EPOCH = 'booking.effects-restore-epoch';

export function bookingEpoch(db: SqlDb): number {
  const row = db.all<{ value: string }>(
    'SELECT value FROM tenant_meta WHERE key = ?',
    BOOKING_RESTORE_EPOCH,
  )[0];
  return row === undefined ? 0 : Number(row.value);
}

export function bookingVersion(
  db: SqlDb,
  booking: Pick<Booking, 'reschedule_count' | 'status'>,
): BookingCalendarVersion {
  return {
    epoch: bookingEpoch(db),
    revision: booking.reschedule_count * 2 + Number(booking.status === 'cancelled'),
  };
}

export function bookingDeliveryId(id: string, epoch: number): string {
  return epoch === 0 ? id : `${id}:r${epoch}`;
}
