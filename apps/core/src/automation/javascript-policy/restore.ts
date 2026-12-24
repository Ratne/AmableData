import { sha256Hex } from '@amable/auth';
import { AutomationPolicyHold } from './errors';
import { CrmError } from '../../crm/errors';

// Tenant DOs and D1 rewind on point-in-time recovery. This marker lives in the installation's private R2.
const key = (tenant: string) => 'automation-js/' + tenant + '/restore.json';
export async function beginHttpRestore(bucket: R2Bucket, tenant: string): Promise<string> {
  const marker = await bucket.put(
    key(tenant),
    JSON.stringify({ state: 'restoring', nonce: crypto.randomUUID() }),
    { customMetadata: { state: 'restoring' } },
  );
  return marker.etag;
}
export async function endHttpRestore(bucket: R2Bucket, tenant: string, tag: string) {
  const done = await bucket.put(
    key(tenant),
    JSON.stringify({ state: 'review', nonce: crypto.randomUUID() }),
    { onlyIf: { etagMatches: tag }, customMetadata: { state: 'review' } },
  );
  if (!done) throw new CrmError('conflict', 'Restore superseded.');
}
export async function checkHttpRestore(bucket: R2Bucket, tenant: string) {
  const marker = await bucket.head(key(tenant));
  if (marker && marker.customMetadata?.state !== 'approved')
    throw new AutomationPolicyHold('policy');
  return marker !== null;
}
export async function pendingHttpRestore(bucket: R2Bucket, tenant: string) {
  const marker = await bucket.head(key(tenant));
  return marker?.customMetadata?.state === 'review' ? marker.etag : null;
}
export async function approveHttpRestore(bucket: R2Bucket, tenant: string, tag: string) {
  if ((await pendingHttpRestore(bucket, tenant)) !== tag)
    throw new CrmError('conflict', 'Restore review changed.');
  const result = await bucket.put(key(tenant), '{"state":"approved"}', {
    onlyIf: { etagMatches: tag },
    customMetadata: { state: 'approved' },
  });
  if (!result) throw new CrmError('conflict', 'Restore review changed.');
}

// A pre-send marker outside the Engine survives SQL rollback. Its key and value contain no payload or contact ID.
export async function writeFenceKey(tenant: string, execution: string, ordinal: number) {
  return (
    'automation-js/' + tenant + '/writes/' + (await sha256Hex(JSON.stringify([execution, ordinal])))
  );
}
export async function reserveWriteFence(
  bucket: R2Bucket,
  key: string,
  expected: string | null,
  claim: string,
) {
  const marker = await bucket.put(key, claim, {
    onlyIf: expected === null ? { etagDoesNotMatch: '*' } : { etagMatches: expected },
  });
  return marker?.etag ?? null;
}
