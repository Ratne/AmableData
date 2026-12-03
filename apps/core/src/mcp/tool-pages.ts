import { sha256Hex } from '@amable/auth';
import { ProtocolErrorCode } from '@modelcontextprotocol/server';

const MAX_LIST_BYTES = 110_000;
const encoder = new TextEncoder();

interface ToolListResult {
  readonly tools: readonly { readonly name: string }[];
  readonly nextCursor?: string;
}

export async function pageToolList(envelope: object, cursor: unknown): Promise<object> {
  const { result, ...header } = envelope as {
    jsonrpc: '2.0';
    id: string | number | null;
    result?: ToolListResult;
  };
  if (result === undefined) return envelope;

  const invalid = (message: string) => ({
    ...header,
    error: { code: ProtocolErrorCode.InvalidParams, message },
  });
  const fits = (value: object) =>
    encoder.encode(JSON.stringify(value)).byteLength <= MAX_LIST_BYTES;
  if (cursor === undefined && fits(envelope)) return envelope;

  const { tools } = result;
  // A continuation is valid for this ordered, permission-filtered catalog.
  const signature = await sha256Hex(JSON.stringify(tools.map(({ name }) => name)));
  const match = typeof cursor === 'string' && /^([1-9]\d{0,8})\.([0-9a-f]{64})$/.exec(cursor);
  const start = match ? Number(match[1]) : 0;
  if (cursor !== undefined && (!match || match[2] !== signature || start >= tools.length)) {
    return invalid('Invalid tools/list cursor');
  }

  const page = (end: number) => ({
    ...header,
    result: {
      ...result,
      tools: tools.slice(start, end),
      ...(end < tools.length && { nextCursor: `${end}.${signature}` }),
    },
  });
  const last = page(tools.length);
  if (fits(last)) return last;

  // With the final page excluded, adding a tool always increases the payload.
  let low = start;
  let high = tools.length - 1;
  while (low < high) {
    const end = Math.ceil((low + high) / 2);
    if (fits(page(end))) low = end;
    else high = end - 1;
  }
  return low === start ? invalid('tools/list response exceeds the page budget') : page(low);
}
