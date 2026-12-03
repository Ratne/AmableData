import {
  createMcpHandler,
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  isLegacyRequest,
  ProtocolErrorCode,
  readRequestBody,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import type { Context, Hono } from 'hono';
import { getAuth, getTenant, requireAuth, requireTenant, type AppEnv } from '../middleware';
import { catalog } from './catalog';
import type { Fetcher } from './dispatch';
import { buildTools } from './tools';
import { buildRequestServer, sdkAuthInfo, type McpRequestContext } from './context';
import { prepareToolSchemas } from './factory';
import { callRecorder } from './log';
import { riskOf } from './risk';
import { pageToolList } from './tool-pages';

/** Newest first; an unknown client version gets the newest one. */
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
const MODERN_PROTOCOL_VERSION = '2026-07-28';
const MAX_BATCH_MESSAGES = 20;
// Leaves room for page documents (32 builder nodes deep) and the enclosing RPC message.
const MAX_JSON_DEPTH = 128;
type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id?: JsonRpcId;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

/** Counts container nesting without calling recursively. The JSON is already parsed. */
function exceedsJsonDepth(text: string): boolean {
  let depth = 0;
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === '\\') index += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === '[' || char === '{') {
      depth += 1;
      if (depth > MAX_JSON_DEPTH) return true;
    } else if (char === ']' || char === '}') {
      depth -= 1;
    }
  }
  return false;
}

function hasRpcEnvelope(value: unknown): value is JsonRpcRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const params = v['params'];
  return (
    v['jsonrpc'] === '2.0' &&
    typeof v['method'] === 'string' &&
    (params === undefined ||
      (typeof params === 'object' && params !== null && !Array.isArray(params)))
  );
}

function unauthorized(c: Context<AppEnv>, code: string): Response {
  c.header('WWW-Authenticate', 'Bearer realm="amabledata", error="invalid_token"');
  return c.json({ error: code }, 401);
}

/** API key (or app token) + tenant, like every /t/:slug route; a Response when it fails. */
async function authenticate(c: Context<AppEnv>, rateLimitUnits: number): Promise<Response | null> {
  if (!/^Bearer\s+\S+$/i.test(c.req.header('authorization') ?? ''))
    return unauthorized(c, 'api_key_required');
  const noop = () => Promise.resolve();
  // The F11.9 release gate must pass before production accepts agent keys.
  const agentKeys = c.env.ENVIRONMENT === 'dev' || c.env.ENVIRONMENT === 'test';
  const failure = await requireAuth({
    apiKey: true,
    agentKeys,
    rateLimitUnits,
    recordAppMetrics: false,
    beforeBearerQuota: async (ctx, caller) => {
      ctx.set('auth', caller);
      const failure = await requireTenant()(ctx, noop);
      if (failure instanceof Response) return failure;
      if (getTenant(ctx).mcpDisabledAt === null) return null;
      return ctx.json(
        {
          error: 'mcp_disabled',
          message: 'MCP access is disabled for this workspace. Ask a workspace owner or admin to enable it.',
        },
        403,
      );
    },
  })(c, noop);
  if (!(failure instanceof Response)) return null;
  if (failure.status === 401)
    failure.headers.set('WWW-Authenticate', 'Bearer realm="amabledata", error="invalid_token"');
  return failure;
}

function chargesQuota(message: JsonRpcRequest): boolean {
  return message.method !== 'notifications/initialized' && message.method !== 'ping';
}

function executionCtx(c: Context<AppEnv>): Parameters<Hono<AppEnv>['fetch']>[2] {
  try {
    return c.executionCtx;
  } catch {
    return undefined;
  }
}

const modern = createMcpHandler(
  ({ authInfo }) => buildRequestServer(authInfo?.extra as McpRequestContext),
  { legacy: 'reject', responseMode: 'json', maxSubscriptions: 0 },
);

function requestedTool(message: JsonRpcRequest): unknown {
  return message.method === 'tools/call' ? message.params?.['name'] : undefined;
}

function legacyId(message: JsonRpcRequest): JsonRpcRequest {
  const { id } = message;
  if (id === null || (typeof id === 'number' && !Number.isSafeInteger(id))) {
    return { ...message, id: 0 };
  }
  return message;
}

function legacyPayload(message: JsonRpcRequest): JsonRpcRequest {
  const { params, ...envelope } = legacyId(message);
  if (envelope.method === 'initialize') {
    // The legacy endpoint only used protocolVersion during initialize.
    const version = SUPPORTED_PROTOCOL_VERSIONS.find((v) => v === params?.['protocolVersion']);
    return {
      ...envelope,
      params: {
        protocolVersion: version ?? SUPPORTED_PROTOCOL_VERSIONS[0],
        capabilities: {},
        clientInfo: { name: 'legacy client', version: '0' },
      },
    };
  }
  if (envelope.method === 'tools/call') {
    return {
      ...envelope,
      params: { name: params?.['name'], arguments: params?.['arguments'] ?? {} },
    };
  }
  if (envelope.method === 'resources/list' || envelope.method === 'resources/read') {
    return { ...envelope, params: params ?? {} };
  }
  return envelope;
}

async function serveLegacy(
  request: Request,
  message: JsonRpcRequest,
  context: McpRequestContext,
): Promise<Response> {
  context.requestedTool = requestedTool(message);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = buildRequestServer(context, message.method);
  try {
    await server.connect(transport);
    return await transport.handleRequest(request, {
      parsedBody: legacyPayload(message),
      authInfo: sdkAuthInfo(context),
    });
  } finally {
    try {
      await transport.close();
    } finally {
      await server.close();
    }
  }
}

function invalidRpc(c: Context<AppEnv>, code: number, message: string): Response {
  return c.json({ jsonrpc: '2.0', id: null, error: { code, message } }, 400);
}

/**
 * Remote MCP server (Streamable HTTP, stateless, JSON responses) at
 * `/api/mcp/t/:slug`. Every tool runs as the API key in the Authorization
 * header: same scopes, rate limit and audit trail as the REST API it calls.
 */
export function mountMcpServer(app: Hono<AppEnv>, fetcher: (c: Context<AppEnv>) => Fetcher): void {
  app.post('/mcp/t/:slug', async (c) => {
    let payload: unknown;
    try {
      const body = await readRequestBody(c.req.raw, DEFAULT_MAX_REQUEST_BODY_SIZE);
      if (body.tooLarge) {
        return c.json(
          {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32000, message: 'Request body must not exceed 4 MiB' },
          },
          413,
        );
      }
      payload = JSON.parse(body.text);
      if (exceedsJsonDepth(body.text)) {
        return invalidRpc(c, -32600, `JSON nesting must not exceed ${MAX_JSON_DEPTH} levels`);
      }
    } catch {
      return invalidRpc(c, -32700, 'Parse error');
    }
    const batch = Array.isArray(payload) ? payload : null;
    const messages: unknown[] = batch ?? [payload];
    if (messages.length > MAX_BATCH_MESSAGES) {
      return invalidRpc(c, -32600, `Batch must not exceed ${MAX_BATCH_MESSAGES} messages`);
    }
    if (messages.length === 0 || !messages.every(hasRpcEnvelope)) {
      return invalidRpc(c, -32600, 'Invalid JSON-RPC request');
    }

    const failure = await authenticate(c, messages.filter(chargesQuota).length);
    if (failure !== null) return failure;

    const caller = { auth: getAuth(c), tenant: getTenant(c) };
    const ops = catalog();
    const tools = buildTools(ops);
    prepareToolSchemas(tools);
    const requestId = crypto.randomUUID();
    const record =
      caller.auth.kind === 'api_key'
        ? callRecorder(c, caller.tenant.tenant.id, caller.auth.apiKey.id, requestId)
        : undefined;
    let recorded = false;
    const recordRejected = async (message: JsonRpcRequest, status: number, started: number) => {
      if (record === undefined || recorded || message.method !== 'tools/call' || status === 202)
        return;
      const tool = tools.find(({ definition }) => definition.name === requestedTool(message));
      const operation = tool?.operation?.id ?? null;
      await record(
        tool?.definition.name ?? 'unknown_tool',
        {
          operation,
          riskClass: operation === null ? 'read' : (riskOf(operation, ops)?.class ?? 'read'),
          status: status >= 400 ? status : 400,
          outcome: 'error',
        },
        Math.round(performance.now() - started),
      );
    };
    const context: McpRequestContext = {
      env: c.env,
      catalog: ops,
      tools,
      fetcher: fetcher(c),
      origin: new URL(c.req.url).origin,
      slug: caller.tenant.tenant.slug,
      authorization: c.req.header('authorization') ?? '',
      requestId,
      clientIp: c.req.header('cf-connecting-ip') ?? null,
      caller,
      recordCall:
        record === undefined
          ? undefined
          : (tool, details, durationMs) => {
              recorded = true;
              return record(tool, details, durationMs);
            },
      requestedTool: requestedTool(messages[0]!),
    };

    const request = c.req.raw;
    const headers = new Headers(request.headers);
    headers.set('accept', 'application/json, text/event-stream');
    headers.set('content-type', 'application/json');
    headers.delete('mcp-protocol-version');
    const legacy = new Request(request.url, { method: 'POST', headers, signal: request.signal });
    // Keep the 2026 envelope check and use the original request for every modern answer.
    const classifyBody = batch === null ? legacyId(messages[0]!) : messages.map(legacyId);
    const explicitModern = request.headers.get('mcp-protocol-version') === MODERN_PROTOCOL_VERSION;
    if (explicitModern || !(await isLegacyRequest(legacy, classifyBody))) {
      const started = performance.now();
      const response = await modern.fetch(request, {
        parsedBody: payload,
        authInfo: sdkAuthInfo(context),
      });
      if (batch === null) {
        const message = messages[0]!;
        await recordRejected(message, response.status, started);
        if (message.method === 'tools/list' && response.status === 200) {
          const body = await response.json<object>();
          const responseHeaders = new Headers(response.headers);
          responseHeaders.delete('content-length');
          return Response.json(await pageToolList(body, message.params?.['cursor']), {
            status: response.status,
            headers: responseHeaders,
          });
        }
      }
      return response;
    }

    const responses: unknown[] = [];
    // Keep REST dispatch ordered, with independent tool results for the batch.
    for (const message of messages) {
      recorded = false;
      const started = performance.now();
      const response = await serveLegacy(legacy, message, context);
      await recordRejected(message, response.status, started);
      if (response.status === 202) continue;
      const body = await response.json<{
        id: JsonRpcId;
        error?: { code: number; message: string };
      }>();
      if (message.id !== undefined) body.id = message.id;
      if (body.error?.code === ProtocolErrorCode.MethodNotFound) {
        body.error.message = `Method not found: ${message.method}`;
      }
      if (body.error?.code === ProtocolErrorCode.InvalidParams && message.method === 'tools/call') {
        const args = message.params?.['arguments'];
        if (
          args != null &&
          (typeof args !== 'object' || Array.isArray(args)) &&
          tools.some(({ definition }) => definition.name === requestedTool(message))
        ) {
          body.error.message = 'arguments must be an object';
        }
      }
      const result =
        message.method === 'tools/list'
          ? await pageToolList(body, message.params?.['cursor'])
          : body;
      if (batch === null) return Response.json(result, { status: response.status });
      responses.push(result);
    }
    if (responses.length === 0) return c.body(null, 202);
    return c.json(responses);
  });

  const notAllowed = (c: Context<AppEnv>) => {
    c.header('Allow', 'POST');
    return c.json(
      {
        error: 'method_not_allowed',
        hint: 'This MCP server is stateless: POST JSON-RPC messages.',
      },
      405,
    );
  };
  app.get('/mcp/t/:slug', notAllowed);
  app.delete('/mcp/t/:slug', notAllowed);
}

export function selfFetcher(app: Hono<AppEnv>): (c: Context<AppEnv>) => Fetcher {
  return (c) => (request) => Promise.resolve(app.fetch(request, c.env, executionCtx(c)));
}
