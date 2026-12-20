import type { TransferSalesBatchInput, TransferSalesBatchResult } from '@amable/api-types';

export type SalesTransferCheckpoint = {
  version: 1;
  input: TransferSalesBatchInput;
  next_offset: number;
  data: TransferSalesBatchResult['data'];
};

function remove(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Storage may be disabled by the browser.
  }
}

export function readSalesTransferCheckpoint(key: string): SalesTransferCheckpoint | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw === null) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      remove(key);
      return null;
    }
    const candidate = value as Record<string, unknown>;
    const input = candidate['input'];
    if (
      candidate['version'] !== 1 ||
      typeof candidate['next_offset'] !== 'number' ||
      !Number.isInteger(candidate['next_offset']) ||
      !Array.isArray(candidate['data']) ||
      typeof input !== 'object' ||
      input === null ||
      Array.isArray(input)
    ) {
      remove(key);
      return null;
    }
    const batch = input as Record<string, unknown>;
    const rows = batch['rows'];
    if (
      !Array.isArray(rows) ||
      rows.length === 0 ||
      rows.length > 20_000 ||
      !rows.every(
        (row) =>
          typeof row === 'object' &&
          row !== null &&
          !Array.isArray(row) &&
          typeof (row as Record<string, unknown>)['contact_id'] === 'string' &&
          ((row as Record<string, unknown>)['expected_owner_id'] === null ||
            typeof (row as Record<string, unknown>)['expected_owner_id'] === 'string') &&
          typeof (row as Record<string, unknown>)['reason'] === 'string',
      )
    ) {
      remove(key);
      return null;
    }
    const data = candidate['data'];
    if (
      typeof batch['batch_key'] !== 'string' ||
      typeof batch['group_id'] !== 'string' ||
      typeof batch['new_owner_id'] !== 'string' ||
      candidate['next_offset'] < 0 ||
      candidate['next_offset'] > rows.length ||
      (candidate['next_offset'] % 100 !== 0 && candidate['next_offset'] !== rows.length) ||
      data.length !== candidate['next_offset'] ||
      !data.every((row, index) => {
        if (typeof row !== 'object' || row === null || Array.isArray(row)) return false;
        const result = row as Record<string, unknown>;
        const source = rows[index] as Record<string, unknown>;
        return (
          result['contact_id'] === source['contact_id'] &&
          (result['transfer_id'] === null || typeof result['transfer_id'] === 'string') &&
          (result['status'] === 'transferred' || result['status'] === 'failed') &&
          (result['code'] === null || typeof result['code'] === 'string') &&
          (result['message'] === null || typeof result['message'] === 'string') &&
          typeof result['replayed'] === 'boolean'
        );
      })
    ) {
      remove(key);
      return null;
    }
    return value as SalesTransferCheckpoint;
  } catch {
    remove(key);
    return null;
  }
}

export function writeSalesTransferCheckpoint(key: string, value: SalesTransferCheckpoint): void {
  sessionStorage.setItem(key, JSON.stringify(value));
}

export function clearSalesTransferCheckpoint(key: string): void {
  remove(key);
}
