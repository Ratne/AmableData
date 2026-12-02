import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { app } from '../../src/app';
import { ORIGIN, type Harness } from '../helpers/harness';

export function mcpClient(h: Harness, key: string, generation: '2025' | '2026') {
  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode: generation === '2025' ? 'legacy' : { pin: '2026-07-28' } } },
  );
  const responses: Array<{ status: number; media: string | null; challenge: string | null }> = [];
  const transport = new StreamableHTTPClientTransport(new URL('/api/mcp/t/acme', ORIGIN), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: async (url, init) => {
      const response = await app.request(new Request(url, init), undefined, h.env);
      responses.push({
        status: response.status,
        media: response.headers.get('content-type'),
        challenge: response.headers.get('www-authenticate'),
      });
      return response;
    },
  });
  return { client, connect: () => client.connect(transport), responses };
}
