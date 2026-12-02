import {
  Client,
  InMemoryTransport,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { createMcpHandler, fromJsonSchema } from '@modelcontextprotocol/server';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { buildServer } from '../../src/mcp/factory';

const lengthSchema = fromJsonSchema<{ text: string }>(
  { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  {
    getValidator<T>() {
      return (input) =>
        typeof input === 'object' &&
        input !== null &&
        'text' in input &&
        typeof input.text === 'string'
          ? { valid: true, data: input as T, errorMessage: undefined }
          : { valid: false, data: undefined, errorMessage: 'Expected text' };
    },
  },
);

function createServer() {
  const server = buildServer();
  server.registerTool('echo', { inputSchema: z.object({ text: z.string() }) }, ({ text }) => ({
    content: [{ type: 'text', text }],
  }));
  server.registerTool('count', { inputSchema: lengthSchema }, ({ text }) => ({
    content: [{ type: 'text', text: String(text.length) }],
  }));
  return server;
}

async function assertTools(client: Client) {
  expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(['echo', 'count']);
  expect(await client.callTool({ name: 'echo', arguments: { text: 'Ada' } })).toMatchObject({
    content: [{ type: 'text', text: 'Ada' }],
  });
  expect(await client.callTool({ name: 'count', arguments: { text: 'Ada' } })).toMatchObject({
    content: [{ type: 'text', text: '3' }],
  });
  expect(await client.callTool({ name: 'count', arguments: { text: 3 } })).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: expect.stringContaining('Expected text') }],
  });
}

it('runs Zod and raw JSON Schema tools over in-memory transport', async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer();
  const client = new Client({ name: 'test', version: '1' });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    await assertTools(client);
  } finally {
    await client.close();
    await server.close();
  }
});

it('runs the same tools with the official HTTP client in process', async () => {
  const handler = createMcpHandler(createServer, { legacy: 'reject' });
  const transport = new StreamableHTTPClientTransport(new URL('https://mcp.example.test'), {
    fetch: (url, init) => handler.fetch(new Request(url, init)),
  });
  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode: 'auto' } },
  );
  try {
    await client.connect(transport);
    await assertTools(client);
  } finally {
    await client.close();
    await handler.close();
  }
});
