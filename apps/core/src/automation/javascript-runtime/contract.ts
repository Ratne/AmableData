export const SCRIPT_LIMITS = {
  source: 64 * 1024,
  input: 128 * 1024,
  output: 64 * 1024,
  logs: 16 * 1024,
  response: 256 * 1024,
  libraries: 2 * 1024 * 1024,
  requests: 5,
  deadline: 15_000,
  cpu: 250,
} as const;

export interface ScriptInput {
  code: string;
  inputData: Record<string, unknown>;
  now: number;
  /** Self-contained CommonJS bundles loaded from approved immutable artifacts. */
  libraries?: Record<string, string>;
  preview?: boolean;
}

export interface ScriptRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export interface ScriptResponse {
  status: number;
  headers?: Record<string, string>;
  body: string;
}

export type ScriptGateway = (
  request: ScriptRequest,
  /** Starts at 1, scoped to this execution. */
  ordinal: number,
  signal: AbortSignal,
) => Promise<ScriptResponse>;

export interface ScriptResult {
  output: unknown;
  logs: string[];
  requests: number;
}

export interface ScriptWireInput {
  code: string;
  inputJson: string;
  now: number;
  libraries: [string, string][];
  preview: boolean;
}

export const SCRIPT_ERRORS = [
  'js_invalid_input',
  'js_source_limit',
  'js_input_limit',
  'js_library_limit',
  'js_execution_error',
  'js_cpu_limit',
  'js_promise_limit',
  'js_pending_promise',
  'js_pending_fetch',
  'js_request_limit',
  'js_request_invalid',
  'js_response_limit',
  'js_output_invalid',
  'js_output_limit',
  'js_gateway_denied',
  'js_runtime_failure',
  'js_timeout',
  'js_gateway_uncertain',
] as const;
export type ScriptErrorCode = (typeof SCRIPT_ERRORS)[number];

export class ScriptError extends Error {
  constructor(
    readonly code: ScriptErrorCode,
    readonly previewDetail?: string,
  ) {
    super(code);
    this.name = 'ScriptError';
  }
}

const utf8 = new TextEncoder();
export function checkBytes(
  text: unknown,
  limit: number,
  error: ScriptErrorCode,
): asserts text is string {
  if (typeof text !== 'string' || text.length > limit || utf8.encode(text).byteLength > limit) {
    throw new ScriptError(error);
  }
}

/** An untrusted guest sends only a bounded string over its request capability. */
export function parseScriptRequest(text: string): ScriptRequest {
  checkBytes(text, SCRIPT_LIMITS.input, 'js_request_invalid');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ScriptError('js_request_invalid');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ScriptError('js_request_invalid');
  const obj = value as Record<string, unknown>;
  if (
    typeof obj.url !== 'string' ||
    obj.url.length > 2048 ||
    typeof obj.method !== 'string' ||
    !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(obj.method) ||
    (obj.body !== undefined && typeof obj.body !== 'string') ||
    !obj.headers ||
    typeof obj.headers !== 'object' ||
    Array.isArray(obj.headers)
  ) {
    throw new ScriptError('js_request_invalid');
  }
  const headers: Record<string, string> = Object.create(null) as Record<string, string>;
  const entries = Object.entries(obj.headers);
  if (entries.length > 32) throw new ScriptError('js_request_invalid');
  for (const [k, v] of entries) {
    if (
      !/^[a-zA-Z0-9-]{1,64}$/.test(k) ||
      typeof v !== 'string' ||
      v.length > 4096 ||
      /[\r\n]/.test(v)
    ) {
      throw new ScriptError('js_request_invalid');
    }
    headers[k.toLowerCase()] = v;
  }
  return {
    url: obj.url,
    method: obj.method,
    headers,
    ...(obj.body === undefined ? {} : { body: obj.body }),
  };
}
