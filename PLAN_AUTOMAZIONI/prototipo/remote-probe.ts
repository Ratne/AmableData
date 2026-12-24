import {
  SCRIPT_LIMITS,
  runAutomationJavaScript,
} from '../../apps/core/src/automation/javascript-runtime';

// Fixed workload for an authenticated Wrangler remote preview with a local-only listener.
export default {
  async fetch(request: Request, env: { LOADER: WorkerLoader }): Promise<Response> {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/probe')
      return new Response(null, { status: 404 });
    const result = await runAutomationJavaScript(
      env.LOADER,
      'probe',
      {
        code: `const r=await fetch('https://probe.invalid/fixture'); return {answer:(await r.json()).value, ora:time.now('Europe/Rome').hour}`,
        inputData: {},
        now: Date.parse('2026-03-29T01:00:00Z'),
      },
      async () => ({ status: 200, body: '{"value":42}' }),
    );
    return Response.json({ result, cpuLimitMs: SCRIPT_LIMITS.cpu });
  },
};
