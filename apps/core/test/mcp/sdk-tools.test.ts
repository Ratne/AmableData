import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { expect, it, vi } from 'vitest';
import { catalog } from '../../src/mcp/catalog';
import { buildServer, prepareToolSchemas, registerTools } from '../../src/mcp/factory';
import { buildTools, CURATED_TOOLS, type ToolContext } from '../../src/mcp/tools';

const ops = catalog();
const tools = buildTools(ops);
prepareToolSchemas(tools);

function context(fetcher: ToolContext['target']['fetcher']): ToolContext {
  return {
    catalog: ops,
    target: {
      fetcher,
      origin: 'https://mcp.example.test',
      slug: 'acme',
      authorization: '',
      requestId: null,
    },
    caller: null,
    edgeOrigin: 'https://edge.example.test',
  };
}

async function withClient(
  server: ReturnType<typeof buildServer>,
  check: (client: Client) => Promise<void>,
) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    await check(client);
  } finally {
    await client.close();
    await server.close();
  }
}

it('advertises all tool definitions in their registry order', async () => {
  const ctx = context(async () => Response.json({ ok: true }));
  const durations: number[] = [];
  for (let i = 0; i < 100; i += 1) {
    const start = performance.now();
    const server = buildServer();
    registerTools(server, tools, ctx);
    durations.push(performance.now() - start);
    await server.close();
  }
  durations.sort((a, b) => a - b);
  console.info(`MCP factory median with ${tools.length} tools: ${durations[50]!.toFixed(3)} ms`);

  const server = buildServer();
  registerTools(server, tools, ctx);
  await withClient(server, async (client) => {
    const listed = (await client.listTools()).tools;
    // Some MCP clients accept at most 128 tools per request (VS Code Copilot, OpenAI functions).
    expect(listed).toHaveLength(128);
    expect(listed).toEqual(tools.map((tool) => tool.definition));
  });
});

it('dispatches every curated tool through the SDK to its own REST v2 operation', async () => {
  const requests: Request[] = [];
  const ctx = context(async (request) => {
    requests.push(request);
    return Response.json({ ok: true });
  });
  const server = buildServer();
  registerTools(server, tools, ctx);
  await withClient(server, async (client) => {
    for (const spec of CURATED_TOOLS) {
      const op = tools.find((tool) => tool.definition.name === spec.name)?.operation;
      if (op == null) throw new Error(`Missing operation for ${spec.name}`);
      expect(`${op.method} ${op.path}`).toBe(spec.operation);
      const args: Record<string, unknown> = Object.fromEntries(
        op.pathParams.map((p) => [p.name, `v-${p.name}`]),
      );
      if (op.transport === 'raw_body') args['body_base64'] = btoa('file');
      expect(await client.callTool({ name: spec.name, arguments: args }), spec.name).toEqual({
        content: [{ type: 'text', text: '{"ok":true}' }],
        isError: false,
      });
      expect(requests, spec.name).toHaveLength(1);
      expect(requests[0]?.method).toBe(op.method);
      expect(new URL(requests[0]!.url).pathname).toBe(
        `/api/v2/t/acme${op.path.replace(/\{([^}]+)\}/g, (_, name: string) => `v-${name}`)}`,
      );
      requests.length = 0;
    }
  });
});

it('redacts unexpected dispatch exceptions from the SDK tool result and its log', async () => {
  const ctx = context(async () => {
    throw new Error('test internal detail');
  });
  const server = buildServer();
  registerTools(server, tools, ctx);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await withClient(server, async (client) => {
      expect(await client.callTool({ name: 'search_contacts' })).toEqual({
        content: [{ type: 'text', text: '{"error":"internal_error"}' }],
        isError: true,
      });
      expect(log.mock.calls).toEqual([['[mcp] tool failed', 'search_contacts']]);
    });
  } finally {
    log.mockRestore();
  }
});
