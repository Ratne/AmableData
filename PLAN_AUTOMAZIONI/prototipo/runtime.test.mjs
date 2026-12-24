import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const entry = 'apps/core/src/automation/javascript-runtime/index.ts';
let runtime;
let decimal;

before(async () => {
  const parent = await build({
    stdin: {
      contents: `import { runAutomationJavaScript } from './${entry}';
        export default { async fetch(req, env) {
          const {input, deny} = await req.json();
          const called = [];
          let active = 0, peak = 0;
          try {
            const result = await runAutomationJavaScript(env.LOADER, 'test', input, async (request, index, signal) => {
              peak = Math.max(peak,++active);
              called.push({ request, index });
              if (deny === 'timeout') await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')), {once:true}));
              if (deny === 'slow') await new Promise(resolve=>setTimeout(resolve,30));
              active--;
              if (deny === true) throw new Error('test_gateway_failure');
              return {status:200, body:JSON.stringify({number: index, tenant:input.inputData.tenant}), headers:{'content-type':'application/json'}};
            });
            return Response.json({result, called, peak});
          } catch (error) {return Response.json({error: error.message, detail:error.previewDetail, called, peak});}
        } }`,
      loader: 'ts',
      resolveDir: root,
    },
    bundle: true,
    minify: true,
    platform: 'browser',
    format: 'esm',
    conditions: ['workerd'],
    write: false,
    plugins: [
      {
        name: 'precompiled-wasm',
        setup(b) {
          b.onResolve({ filter: /emscripten-module\.wasm$/ }, () => ({
            path: './engine.wasm',
            external: true,
          }));
        },
      },
    ],
  });
  const wasm = await readFile(
    fileURLToPath(import.meta.resolve('@jitl/quickjs-wasmfile-release-sync/wasm')),
  );
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      modulesRoot: here,
      modules: [
        { type: 'ESModule', path: here + 'parent.js', contents: parent.outputFiles[0].text },
        { type: 'CompiledWasm', path: here + 'engine.wasm', contents: wasm },
      ],
      compatibilityDate: '2026-10-01',
      workerLoaders: { LOADER: {} },
    }),
  );
  decimal = (
    await build({
      stdin: { contents: "module.exports=require('decimal.js')", resolveDir: here },
      bundle: true,
      platform: 'browser',
      format: 'cjs',
      minify: true,
      write: false,
    })
  ).outputFiles[0].text;
});

after(async () => {
  await runtime?.dispose();
});

async function run(code, fields = {}, deny = false) {
  const input = {
    code,
    inputData: {},
    now: Date.parse('2026-03-29T01:00:00Z'),
    ...fields,
  };
  const response = await runtime.dispatchFetch('https://probe.test/', {
    method: 'POST',
    body: JSON.stringify({ input, deny }),
  });
  return response.json();
}

test('return e output conservano tipi, liste e clock di Roma', async () => {
  const code = `const d = time.now("Europe/Rome"); console.log(d.hour);
    output = { data: d.date, ora:d.hour, ieri: inputData.ieri, now:Date.now(), z:[1,true,null] };`;
  const res = await run(code, { inputData: { ieri: false }, preview: true });
  assert.deepEqual(res.result, {
    output: {
      data: '2026-03-29',
      ora: 3,
      ieri: false,
      now: Date.parse('2026-03-29T01:00:00Z'),
      z: [1, true, null],
    },
    logs: ['3'],
    requests: 0,
  });
});

test('carica il vero bundle decimale autorizzato nel guest', async () => {
  const res = await run(
    'const D=require("decimal.js"); return new D("0.1").plus("0.2").toFixed(2)',
    { libraries: { 'decimal.js': decimal } },
  );
  assert.equal(res.result?.output, '0.30', res.error);
});

test('fetch passa al solo gateway di questa invocazione e mantiene la sequenza', async () => {
  const code = `const a=await fetch('https://example.test/one');
    const r=await fetch('https://example.test/two',{method:'POST',body:await a.text()});
    return [await r.json(), r.headers.get('content-type'), r.ok]`;
  const res = await run(code, { inputData: { tenant: 'A' } });
  assert.deepEqual(
    res.result?.output,
    [{ number: 2, tenant: 'A' }, 'application/json', true],
    res.error,
  );
  assert.deepEqual(
    res.called.map((x) => x.index),
    [1, 2],
  );
  assert.equal(res.called[1].request.body, '{"number":1,"tenant":"A"}');
});

test('le variabili globali private non attraversano invocazioni simultanee o consecutive', async () => {
  const code = `const old=globalThis.saved ?? null; globalThis.saved=inputData.tenant;
    const r=await fetch('https://example.test/');
    return [globalThis.saved,(await r.json()).tenant,old, typeof env, typeof process]`;
  const results = await Promise.all(
    ['A', 'B'].map((tenant) => run(code, { inputData: { tenant } })),
  );
  assert.deepEqual(
    results.map((x) => x.result?.output),
    [
      ['A', 'A', null, 'undefined', 'undefined'],
      ['B', 'B', null, 'undefined', 'undefined'],
    ],
  );
  assert.equal((await run('return globalThis.saved ?? null')).result.output, null);
});

test('un errore del gateway resta visibile al chiamante anche con catch nel guest', async () => {
  const res = await run(
    "try { await fetch('https://example.test/',{method:'POST'}); } catch {} return true",
    {},
    true,
  );
  assert.equal(res.error, 'test_gateway_failure');
  assert.equal(res.called.length, 1);
});

test('console ed errori live non espongono i dati dello script', async () => {
  const ok = await run('console.log(inputData.value); return 42', {
    inputData: { value: 'dato privato' },
  });
  assert.deepEqual(ok.result?.logs, []);
  const failed = await run('throw new Error(inputData.value)', {
    inputData: { value: 'dato privato' },
  });
  assert.ok(failed.error && !failed.error.includes('dato privato'));
});

test('interrompe codice sincrono, catene di Promise perpetue e attese pendenti', async () => {
  for (const code of [
    'for (;;) {}',
    'return new Promise(()=>{})',
    'const again=()=>Promise.resolve().then(again); return again()',
    'const chunks=[]; for(let i=0;i<256;i++) chunks.push(new Uint8Array(1024*1024)); return true',
  ]) {
    const res = await run(code);
    assert.ok(res.error, code);
  }
  assert.equal((await run('return 42')).result?.output, 42);
});

test('blocca chiamate oltre il budget, risultati e input fuori misura', async () => {
  assert.ok(
    (await run("for(let i=0;i<6;i++) await fetch('https://example.test/'); return true")).error,
  );
  assert.ok((await run("return 'x'.repeat(65537)")).error);
  assert.ok((await run('return 1', { inputData: { x: 'a'.repeat(140000) } })).error);
});

test('uno script deve attendere tutte le richieste che avvia', async () => {
  const res = await run("fetch('https://example.test/',{method:'POST'}); return true");
  assert.ok(res.error);
  assert.deepEqual(res.called, []);
});

test('Promise.all ordina anche le scritture e una scrittura incerta ferma la richiesta successiva', async () => {
  const code =
    "return await Promise.all(['POST','GET'].map(async method=>(await (await fetch('https://example.test/',{method})).json()).number))";
  const ok = await run(code, {}, 'slow');
  assert.deepEqual(ok.result?.output, [1, 2], ok.error);
  assert.equal(ok.peak, 1);
  const timeout = await run(code, {}, 'timeout');
  assert.equal(timeout.error, 'js_gateway_uncertain');
  assert.deepEqual(
    timeout.called.map((c) => c.request.method),
    ['POST'],
  );
});

test('la preview contiene solo il dettaglio limitato e la riga del codice', async () => {
  const failed = await run("const x=1;\nthrow new Error('prova')", { preview: true });
  assert.equal(failed.error, 'js_execution_error');
  assert.equal(failed.detail, 'prova (line 2)');
});

test('Date mantiene lo stesso istante anche attraverso il costruttore della data', async () => {
  const now = Date.parse('2026-03-29T01:00:00Z');
  const res = await run('return [new Date().getTime(), Date.now(), new Date().constructor.now()]', {
    now,
  });
  assert.deepEqual(res.result?.output, [now, now, now]);
});
