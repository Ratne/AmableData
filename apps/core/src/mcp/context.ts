import type { AuthInfo } from '@modelcontextprotocol/server';
import type { AppEnv } from '../middleware';
import { edgeOrigin } from '../env';
import type { DispatchTarget } from './dispatch';
import { buildServer, registerTools } from './factory';
import type { RecordMcpCall } from './log';
import type { VerifiedCaller } from './preauth';
import type { McpTool, ToolContext } from './tools';

export type McpRequestContext = DispatchTarget &
  Record<string, unknown> & {
    env: AppEnv['Bindings'];
    caller: VerifiedCaller;
    catalog: ToolContext['catalog'];
    tools: readonly McpTool[];
    recordCall: RecordMcpCall | undefined;
    requestedTool: unknown;
  };

export function buildRequestServer(context: McpRequestContext, legacyMethod?: string) {
  const server = buildServer(legacyMethod, context.caller.tenant.permissions);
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
    context.recordCall,
  );
  return server;
}

export function sdkAuthInfo(context: McpRequestContext): AuthInfo {
  const { auth, tenant } = context.caller;
  return {
    token: context.authorization.replace(/^Bearer\s+/i, ''),
    clientId: auth.apiKey?.id ?? auth.app?.installId ?? auth.user.id,
    scopes: [...tenant.permissions],
    extra: context,
  };
}
