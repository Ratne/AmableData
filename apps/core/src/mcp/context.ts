import type { AuthInfo } from '@modelcontextprotocol/server';
import type { AppEnv } from '../middleware';
import { edgeOrigin } from '../env';
import type { DispatchTarget } from './dispatch';
import { buildServer, registerTools } from './factory';
import type { McpTool, ToolContext } from './tools';

export type McpRequestContext = DispatchTarget &
  Record<string, unknown> & {
    env: AppEnv['Bindings'];
    caller: ToolContext['caller'];
    catalog: ToolContext['catalog'];
    tools: readonly McpTool[];
    requestedTool: unknown;
    unauthorizedCode?: string;
  };

export function buildRequestServer(context: McpRequestContext, legacyMethod?: string) {
  const server = buildServer(legacyMethod);
  registerTools(
    server,
    context.tools,
    {
      catalog: context.catalog,
      target: context,
      caller: context.caller,
      edgeOrigin: edgeOrigin(context.env),
    },
    context.requestedTool,
    (error) => {
      context.unauthorizedCode = error.code;
    },
  );
  return server;
}

export function sdkAuthInfo(context: McpRequestContext): AuthInfo {
  const auth = context.caller?.auth;
  return {
    token: auth === undefined ? '' : context.authorization.replace(/^Bearer\s+/i, ''),
    clientId: auth?.apiKey?.id ?? auth?.app?.installId ?? auth?.user.id ?? '',
    scopes: [...(context.caller?.tenant.permissions ?? [])],
    extra: context,
  };
}
