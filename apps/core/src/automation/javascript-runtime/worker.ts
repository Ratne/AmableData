import { WorkerEntrypoint } from 'cloudflare:workers';
import variant from '@jitl/quickjs-wasmfile-release-sync';
import compiled from '@jitl/quickjs-wasmfile-release-sync/wasm';
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSDeferredPromise,
} from 'quickjs-emscripten-core';
import { wallClock, formatDate } from '../time';
import { SCRIPT_LIMITS, ScriptError, checkBytes, type ScriptWireInput } from './contract';
import { INITIALISE_GUEST, SCRIPT_END, SCRIPT_START } from './guest';

type FetchCallback = (request: string) => Promise<string>;
interface PendingRequest {
  raw: string;
  deferred: QuickJSDeferredPromise;
}
type Frame = ReturnType<QuickJSContext['evalCode']>;

function guestError(vm: QuickJSContext, handle: QuickJSHandle, preview: boolean): ScriptError {
  try {
    if (preview) {
      // Only a bounded plain string goes back to the authenticated preview. Never dump a guest object.
      const detail = vm
        .getProp(handle, 'message')
        .consume((h) => (vm.typeof(h) === 'string' ? vm.getString(h).slice(0, 300) : ''));
      const stack = vm
        .getProp(handle, 'stack')
        .consume((h) => (vm.typeof(h) === 'string' ? vm.getString(h).slice(0, 1000) : ''));
      const match = /automation-script\.js:(\d+)(?::(\d+))?/.exec(stack);
      const line = match
        ? Math.max(1, Number(match[1]) - (SCRIPT_START.split('\n').length - 1))
        : 0;
      return new ScriptError(
        'js_execution_error',
        line ? `${detail} (line ${line})` : detail || undefined,
      );
    }
    return new ScriptError('js_execution_error');
  } finally {
    handle.dispose();
  }
}

function checked(vm: QuickJSContext, result: Frame, preview: boolean): QuickJSHandle {
  if (result.error) throw guestError(vm, result.error, preview);
  return result.value;
}

function setGlobal(vm: QuickJSContext, name: string, handle: QuickJSHandle): void {
  handle.consume((h) => vm.setProp(vm.global, name, h));
}

async function execute(input: ScriptWireInput, fetchRequest: FetchCallback) {
  // The Emscripten heap also holds buffers outside the interpreter's allocator.
  // Give each invocation its own 16 MiB Wasm memory with a hard maximum.
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 256 });
  const emscriptenModule = { wasmMemory: memory, print: () => {}, printErr: () => {} };
  const wasm = await newQuickJSWASMModuleFromVariant(
    newVariant(variant, {
      wasmModule: compiled,
      emscriptenModule,
    }),
  );
  const runtime = wasm.newRuntime();
  runtime.setMemoryLimit(16 * 1024 * 1024);
  runtime.setMaxStackSize(256 * 1024);
  let interrupted = false;
  let interrupts = 0;
  let jobsLeft = 2048;
  const deadline = Date.now() + SCRIPT_LIMITS.deadline;
  runtime.setInterruptHandler(() => {
    interrupted ||= ++interrupts > 600 || Date.now() >= deadline;
    return interrupted;
  });
  const vm = runtime.newContext();
  const logs: string[] = [];
  let logBytes = 0;
  const pending: PendingRequest[] = [];
  let fetchCount = 0;
  let terminal: ScriptError | undefined;
  let promise: QuickJSHandle | undefined;
  try {
    setGlobal(vm, '__inputJson', vm.newString(input.inputJson));
    setGlobal(vm, '__instant', vm.newNumber(input.now));
    vm.setProp(vm.global, '__preview', input.preview ? vm.true : vm.false);
    const clocks = new Map<string, string>();
    setGlobal(
      vm,
      '__clock',
      vm.newFunction('clock', (zone) => {
        if (!zone || vm.typeof(zone) !== 'string') throw new Error('Invalid timezone');
        const name = vm.getString(zone);
        if (name.length > 64) throw new Error('Invalid timezone');
        let value = clocks.get(name);
        if (value === undefined) {
          if (clocks.size >= 16) throw new Error('Timezone limit');
          // Use the canonical name in the shared formatter cache.
          const canonical = new Intl.DateTimeFormat('en', { timeZone: name }).resolvedOptions()
            .timeZone;
          const parts = wallClock(input.now, canonical);
          value = JSON.stringify({ ...parts, date: formatDate(parts) });
          clocks.set(name, value);
        }
        return vm.newString(value);
      }),
    );
    setGlobal(
      vm,
      '__log',
      vm.newFunction('log', (arg) => {
        if (
          !input.preview ||
          !arg ||
          vm.typeof(arg) !== 'string' ||
          logs.length >= 100 ||
          logBytes >= SCRIPT_LIMITS.logs
        )
          return;
        const line = vm.getString(arg);
        const bytes = new TextEncoder().encode(line);
        const remaining = SCRIPT_LIMITS.logs - logBytes;
        logs.push(
          bytes.byteLength <= remaining
            ? line
            : new TextDecoder().decode(bytes.subarray(0, remaining)).replace(/\uFFFD$/, ''),
        );
        logBytes += Math.min(bytes.byteLength, remaining);
      }),
    );
    setGlobal(
      vm,
      '__fetch',
      vm.newFunction('fetchRequest', (arg) => {
        if (++fetchCount > SCRIPT_LIMITS.requests) {
          terminal = new ScriptError('js_request_limit');
          throw terminal;
        }
        if (!arg || vm.typeof(arg) !== 'string') throw new ScriptError('js_request_invalid');
        const raw = vm.getString(arg);
        checkBytes(raw, SCRIPT_LIMITS.input, 'js_request_invalid');
        const deferred = vm.newPromise();
        pending.push({ raw, deferred });
        return deferred.handle.dup();
      }),
    );
    const register = checked(
      vm,
      vm.evalCode(INITIALISE_GUEST, 'runtime.js', { type: 'global' }),
      false,
    );
    try {
      for (const [name, text] of input.libraries) {
        const factory = checked(
          vm,
          vm.evalCode('(function(module,exports,require){\n' + text + '\n})', 'library.js', {
            type: 'global',
          }),
          input.preview,
        );
        try {
          vm.newString(name).consume((key) =>
            checked(
              vm,
              vm.callFunction(register, vm.undefined, key, factory),
              input.preview,
            ).dispose(),
          );
        } finally {
          factory.dispose();
        }
      }
    } finally {
      register.dispose();
    }
    promise = checked(
      vm,
      vm.evalCode(SCRIPT_START + input.code + SCRIPT_END, 'automation-script.js', {
        type: 'global',
      }),
      input.preview,
    );
    for (;;) {
      if (interrupted) throw new ScriptError('js_cpu_limit');
      if (terminal) throw terminal;
      if (Date.now() >= deadline) throw new ScriptError('js_timeout');
      if (runtime.hasPendingJob()) {
        if (jobsLeft <= 0) throw new ScriptError('js_promise_limit');
        const jobs = runtime.executePendingJobs(Math.min(jobsLeft, 32));
        if (jobs.error) throw guestError(vm, jobs.error, input.preview);
        jobsLeft -= jobs.value;
        continue;
      }
      const state = vm.getPromiseState(promise);
      if (state.type === 'rejected') throw guestError(vm, state.error, input.preview);
      if (state.type === 'fulfilled') {
        if (state.notAPromise) throw new ScriptError('js_output_invalid');
        const outputJson = state.value.consume((handle) => {
          if (vm.typeof(handle) !== 'string') throw new ScriptError('js_output_invalid');
          return vm.getString(handle);
        });
        if (pending.length) throw new ScriptError('js_pending_fetch');
        checkBytes(outputJson, SCRIPT_LIMITS.output, 'js_output_limit');
        try {
          JSON.parse(outputJson);
        } catch {
          throw new ScriptError('js_output_invalid');
        }
        return { ok: true, outputJson, logs };
      }
      const next = pending.shift();
      if (!next) throw new ScriptError('js_pending_promise');
      try {
        const response = await fetchRequest(next.raw);
        vm.newString(response).consume((handle) => next.deferred.resolve(handle));
      } finally {
        next.deferred.dispose();
      }
    }
  } catch (error) {
    if (interrupted) throw new ScriptError('js_cpu_limit');
    if (terminal) throw terminal;
    throw error;
  } finally {
    for (const op of pending) op.deferred.dispose();
    promise?.dispose();
    vm.dispose();
    runtime.dispose();
  }
}

export default class Sandbox extends WorkerEntrypoint {
  async run(wire: string, fetchRequest: FetchCallback): Promise<string> {
    try {
      const result = await execute(JSON.parse(wire) as ScriptWireInput, fetchRequest);
      return JSON.stringify(result);
    } catch (error) {
      const failure = error instanceof ScriptError ? error : new ScriptError('js_runtime_failure');
      return JSON.stringify({ ok: false, code: failure.code, detail: failure.previewDetail });
    }
  }
}
