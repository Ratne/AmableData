import {
  checkBytes,
  parseScriptRequest,
  SCRIPT_ERRORS,
  SCRIPT_LIMITS,
  ScriptError,
  type ScriptErrorCode,
  type ScriptGateway,
  type ScriptInput,
  type ScriptResponse,
  type ScriptResult,
  type ScriptWireInput,
} from './contract';
import { WORKER_SOURCE, WORKER_ID } from './generated';

export { ScriptError, SCRIPT_LIMITS };
export type { ScriptGateway, ScriptInput, ScriptResponse, ScriptResult };
export type { ScriptRequest } from './contract';
type Callback = (request: string) => Promise<string>;
interface Runner {
  run(input: string, fetchRequest: Callback): Promise<string>;
}

function wireInput(input: ScriptInput): ScriptWireInput {
  checkBytes(input.code, SCRIPT_LIMITS.source, 'js_source_limit');
  if (
    !Number.isSafeInteger(input.now) ||
    !Number.isFinite(new Date(input.now).getTime()) ||
    !input.inputData ||
    typeof input.inputData !== 'object' ||
    Array.isArray(input.inputData)
  ) {
    throw new ScriptError('js_invalid_input');
  }
  let inputJson: string;
  try {
    inputJson = JSON.stringify(input.inputData);
  } catch {
    throw new ScriptError('js_invalid_input');
  }
  checkBytes(inputJson, SCRIPT_LIMITS.input, 'js_input_limit');
  const libraries = Object.entries(input.libraries ?? {});
  let remaining: number = SCRIPT_LIMITS.libraries;
  if (libraries.length > 32) throw new ScriptError('js_library_limit');
  for (const [name, bundle] of libraries) {
    if (name.length > 214 || !/^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) {
      throw new ScriptError('js_library_limit');
    }
    checkBytes(bundle, remaining, 'js_library_limit');
    remaining -= new TextEncoder().encode(bundle).length;
  }
  return {
    code: input.code,
    inputJson,
    libraries,
    now: input.now,
    preview: input.preview === true,
  };
}

function wireResponse(response: ScriptResponse): string {
  checkBytes(response.body, SCRIPT_LIMITS.response, 'js_response_limit');
  if (!Number.isInteger(response.status) || response.status < 100 || response.status > 599) {
    throw new ScriptError('js_request_invalid');
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(response.headers ?? {})) {
    const key = name.toLowerCase();
    if (['content-type', 'content-language', 'retry-after'].includes(key) && value.length < 4096)
      headers[key] = value;
  }
  return JSON.stringify({ status: response.status, headers, body: response.body });
}

function unpack(text: string, preview: boolean, requests: number): ScriptResult {
  checkBytes(text, 8 * (SCRIPT_LIMITS.output + SCRIPT_LIMITS.logs), 'js_runtime_failure');
  const reply = JSON.parse(text) as {
    ok?: boolean;
    outputJson?: unknown;
    logs?: unknown;
    code?: unknown;
    detail?: unknown;
  };
  if (reply.ok !== true) {
    const code = SCRIPT_ERRORS.find((item) => item === reply.code) ?? 'js_runtime_failure';
    throw new ScriptError(
      code,
      preview && typeof reply.detail === 'string' ? reply.detail.slice(0, 512) : undefined,
    );
  }
  checkBytes(reply.outputJson, SCRIPT_LIMITS.output, 'js_output_limit');
  const logs =
    preview && Array.isArray(reply.logs)
      ? reply.logs.filter((s): s is string => typeof s === 'string')
      : [];
  return { output: JSON.parse(reply.outputJson) as unknown, logs, requests };
}

/** The Core passes one short-lived callback with a closed-over tenant and operation journal.
 * The Dynamic Worker has no env bindings or network. Its cached ID only names trusted code.
 * https://developers.cloudflare.com/dynamic-workers/api-reference/ */
export async function runAutomationJavaScript(
  loader: WorkerLoader,
  tenantId: string,
  input: ScriptInput,
  gateway?: ScriptGateway,
): Promise<ScriptResult> {
  const wire = JSON.stringify(wireInput(input));
  const worker = loader.get(`automation-js:${tenantId}:${WORKER_ID}`, async () => {
    // Wrangler's CompiledWasm rule matches the import spelling. The package's /wasm export has no extension.
    const { default: wasm } =
      await import('../../../node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm');
    return {
      compatibilityDate: '2026-10-01',
      mainModule: 'runner.js',
      modules: { 'runner.js': WORKER_SOURCE, 'engine.wasm': wasm },
      globalOutbound: null,
      limits: { cpuMs: SCRIPT_LIMITS.cpu, subRequests: SCRIPT_LIMITS.requests + 2 },
    };
  });
  const runner = worker.getEntrypoint() as unknown as Runner;
  let requests = 0;
  let failed = false;
  let gatewayError: unknown;
  let pendingWrites = 0;
  let timedOut = false;
  let uncertainAtDeadline = false;
  const controller = new AbortController();
  const fetchRequest: Callback = async (text) => {
    if (failed || controller.signal.aborted) throw new ScriptError('js_gateway_denied');
    try {
      if (!gateway) throw new ScriptError('js_gateway_denied');
      if (++requests > SCRIPT_LIMITS.requests) throw new ScriptError('js_request_limit');
      const request = parseScriptRequest(text);
      const write = !['GET', 'HEAD'].includes(request.method);
      if (write) pendingWrites++;
      const response = await gateway(request, requests, controller.signal);
      if (write) pendingWrites--;
      return wireResponse(response);
    } catch (error) {
      // Preserve engine hold / uncertain write errors in Core, even if a script catches a rejected fetch.
      failed = true;
      gatewayError = error;
      throw new ScriptError('js_gateway_denied');
    }
  };
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      uncertainAtDeadline = pendingWrites > 0;
      controller.abort();
      reject(new ScriptError('js_timeout'));
    }, SCRIPT_LIMITS.deadline);
  });
  try {
    const text = await Promise.race([runner.run(wire, fetchRequest), timeout]);
    if (failed) throw gatewayError;
    return unpack(text, input.preview === true, requests);
  } catch (error) {
    if (timedOut)
      throw new ScriptError(uncertainAtDeadline ? 'js_gateway_uncertain' : 'js_timeout');
    if (failed) throw gatewayError;
    if (pendingWrites > 0) throw new ScriptError('js_gateway_uncertain');
    if (error instanceof ScriptError) throw error;
    throw new ScriptError('js_runtime_failure');
  } finally {
    clearTimeout(timer!);
    controller.abort();
  }
}
