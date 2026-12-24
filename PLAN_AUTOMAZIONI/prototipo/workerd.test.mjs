import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

const here = dirname(fileURLToPath(import.meta.url));
test('workerd esegue WebAssembly in un Dynamic Worker senza rete', async () => {
  const built = await build({
    entryPoints: [join(here, 'worker-probe.mjs')],
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd'],
    write: false,
    external: ['@jitl/quickjs-wasmfile-release-sync/wasm'],
  });
  const wasm = await readFile(
    fileURLToPath(import.meta.resolve('@jitl/quickjs-wasmfile-release-sync/wasm')),
  );
  const runner = built.outputFiles[0].text.replace(
    '@jitl/quickjs-wasmfile-release-sync/wasm',
    './engine.wasm',
  );
  const script = `import wasm from './engine.wasm';
    export default { async fetch(request, env) {
      const stub = env.LOADER.get('probe-v1', () => ({
        compatibilityDate: '2026-10-01', globalOutbound: null,
        mainModule: 'worker.js', modules: {'worker.js': ${JSON.stringify(runner)}, 'engine.wasm': wasm}
      }));
      return stub.getEntrypoint().fetch(request);
    }}`;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      modules: [
        { type: 'ESModule', path: join(here, 'parent.mjs'), contents: script },
        { type: 'CompiledWasm', path: join(here, 'engine.wasm'), contents: wasm },
      ],
      modulesRoot: here,
      compatibilityDate: '2026-10-01',
      workerLoaders: { LOADER: {} },
    }),
  );
  try {
    const response = await mf.dispatchFetch('https://probe.test/');
    assert.equal(await response.text(), '42');
    assert.equal(response.status, 200);
  } finally {
    await mf.dispose();
  }
});

test('la rete del figlio è bloccata; il controllo positivo del parent raggiunge il servizio solo locale', async () => {
  // The fake outbound service never contacts the network.
  const calls = [];
  const script = `export default { async fetch(req,env) {
    if(new URL(req.url).pathname==='/parent') return fetch('https://egress.test/parent');
    const stub=env.LOADER.get('egress-test',()=>({compatibilityDate:'2026-10-01',globalOutbound:null,
      mainModule:'child.js',modules:{'child.js':"export default {async fetch(){try{return await fetch('https://egress.test/child')}catch{return new Response('denied',{status:403})}}}"}}));
    return stub.getEntrypoint().fetch(req);
  }}`;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      modules: true,
      script,
      compatibilityDate: '2026-10-01',
      workerLoaders: { LOADER: {} },
      outboundService: async (req) => {
        calls.push(req.url);
        return new Response('local fixture');
      },
    }),
  );
  try {
    assert.equal(
      await (await mf.dispatchFetch('https://probe.test/parent')).text(),
      'local fixture',
    );
    const child = await mf.dispatchFetch('https://probe.test/child');
    assert.equal(child.status, 403);
    assert.deepEqual(calls, ['https://egress.test/parent']);
  } finally {
    await mf.dispose();
  }
});
