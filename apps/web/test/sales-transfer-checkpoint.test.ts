// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearSalesTransferCheckpoint,
  readSalesTransferCheckpoint,
  writeSalesTransferCheckpoint,
  type SalesTransferCheckpoint,
} from '../src/features/crm/sales-transfer-checkpoint';

const key = 'sales-transfer:demo:user-1';

function checkpoint(): SalesTransferCheckpoint {
  return {
    version: 1,
    input: {
      batch_key: 'batch-1',
      new_owner_id: 'seller-b',
      group_id: 'group-1',
      rows: Array.from({ length: 101 }, (_, index) => ({
        contact_id: `contact-${index + 1}`,
        expected_owner_id: 'seller-a',
        reason: 'Team reallocation',
      })),
    },
    next_offset: 100,
    data: Array.from({ length: 100 }, (_, index) => ({
      contact_id: `contact-${index + 1}`,
      transfer_id: `transfer-${index + 1}`,
      status: 'transferred',
      code: null,
      message: null,
      replayed: false,
    })),
  };
}

afterEach(() => sessionStorage.clear());

describe('sales transfer checkpoint', () => {
  it('restores a completed chunk and its stable input after the page reloads', () => {
    const saved = checkpoint();
    writeSalesTransferCheckpoint(key, saved);

    expect(readSalesTransferCheckpoint(key)).toEqual(saved);
    expect(readSalesTransferCheckpoint(key)?.next_offset).toBe(100);
    expect(readSalesTransferCheckpoint(key)?.input.rows).toHaveLength(101);
  });

  it('clears malformed checkpoint data instead of starting from untrusted state', () => {
    sessionStorage.setItem(key, '{invalid');

    expect(readSalesTransferCheckpoint(key)).toBeNull();
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it('rejects a progress offset that exceeds the stored batch rows', () => {
    const saved = checkpoint();
    writeSalesTransferCheckpoint(key, { ...saved, next_offset: saved.input.rows.length + 1 });

    expect(readSalesTransferCheckpoint(key)).toBeNull();
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it('removes a completed checkpoint', () => {
    writeSalesTransferCheckpoint(key, checkpoint());
    clearSalesTransferCheckpoint(key);

    expect(readSalesTransferCheckpoint(key)).toBeNull();
  });
});
