import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));

// The container port supplies a deterministic build response. Storage, alarms, R2 checksum /
// If-None-Match semantics, Engine RPC, the Worker Loader and the QuickJS acceptance run are real.
test('DO SQLite e R2 conservano la coda e verificano gli artefatti immutabili', async () => {
  const compiled = 'module.exports = (a,b) => a+b;';
  const program = `import {DurableObject} from 'cloudflare:workers';
    import {AutomationPackageBuilder} from './apps/core/src/automation/javascript-policy/package-builder.ts';
    import {runAutomationJavaScript} from './apps/core/src/automation/javascript-runtime/index.ts';
    import {sha256Hex} from '@amable/auth';
    const name='probe-library', code=${JSON.stringify(compiled)};
    export class Builder extends AutomationPackageBuilder {
      constructor(ctx,env) {
        const container={
          running:false, start(){this.running=true}, async destroy(){this.running=false},
          async interceptOutboundHttps(){}, async setInactivityTimeout(){},
          getTcpPort(){return {async fetch(url,options){
            if(url.endsWith('/health')) return Response.json({ok:true});
            const {name,version,lockfile}=JSON.parse(options.body);
            const integrity='sha512-'+'A'.repeat(86)+'==';
            if(url.endsWith('/resolve')){
              const count=await ctx.storage.get('resolved') ?? 0;
              await ctx.storage.put('resolved',count+1);
              const childVersion=count===0?'1.0.0':'1.1.0';
              const entry=(n,v)=>({version:v,resolved:'https://registry.npmjs.org/'+n+'/-/'+n+'-'+v+'.tgz',integrity,license:'MIT'});
              const lock={name:'automation-build',version:'1.0.0',lockfileVersion:3,packages:{
                '':{name:'automation-build',version:'1.0.0',dependencies:{[name]:version}},
                ['node_modules/'+name]:{...entry(name,version),dependencies:{child:'^1.0.0'}},
                'node_modules/child':entry('child',childVersion)
              }};
              return Response.json({lockfile:JSON.stringify(lock)});
            }
            const packages=JSON.parse(lockfile).packages;
            const manifest=Object.entries(packages).filter(([p])=>p!=='').map(([path,{version,license,integrity}])=>({path,version,license,integrity}));
            return Response.json({code,license:'MIT',manifest});
          }}}
        };
        super(ctx,env);
        Object.defineProperties(ctx,{container:{value:container},exports:{value:{AutomationPackageRegistry:()=>({})}}});
      }
    }
    export class Observer extends DurableObject {
      async runtimeBuildResult(tenant,r){await this.ctx.storage.put('receipt:'+r.jobId,r)}
      async all(){return [...(await this.ctx.storage.list({prefix:'receipt:'})).values()]}
    }
    export default {async fetch(req,env){
      const tenant='probe', builder=env.AUTOMATION_PACKAGES.getByName(tenant);
      const key='automation-js/probe/libraries/'+await sha256Hex(code)+'.js';
      if(new URL(req.url).pathname==='/start') {
        await Promise.all(['1','2','2'].map(n=>builder.schedule(tenant,{name,version:'1.0.'+n,jobId:'job-'+n})));
        return new Response('accepted',{status:202});
      }
      if(new URL(req.url).pathname==='/rebuild') {
        await builder.schedule(tenant,{name,version:'1.0.1',jobId:'job-3'});
      }
      if(new URL(req.url).pathname==='/conflict') {
        await env.FILES.put(key,'existing immutable object');
        await builder.schedule(tenant,{name,version:'1.0.3',jobId:'job-4'});
      }
      const receipts=await env.ENGINE.getByName(tenant).all();
      const contents=await env.FILES.get(key);
      const files=(await env.FILES.list()).objects.map(o=>o.key);
      const keyManifest=files.find(k=>k.endsWith('/probe-library@1.0.1.json'));
      const manifest=keyManifest ? await (await env.FILES.get(keyManifest)).json() : null;
      const lockfile=manifest ? await (await env.FILES.get(manifest.lockfile_key)).text() : null;
      const source=contents ? await contents.text() : null;
      const run=source===code ? await runAutomationJavaScript(env.AUTOMATION_JS,tenant,{
        inputData:{},now:0,code:"return require('probe-library')(40,2)",libraries:{[name]:source},
      }) : null;
      return Response.json({receipts,contents:source,output:run?.output,files,manifest,lockfile});
    }};`;
  const worker = await build({
    stdin: { contents: program, loader: 'ts', resolveDir: root },
    bundle: true,
    minify: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd'],
    external: ['cloudflare:workers'],
    nodePaths: [fileURLToPath(new URL('../../apps/core/node_modules', import.meta.url))],
    plugins: [
      {
        name: 'wasm',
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
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      modulesRoot: here,
      modules: [
        { type: 'ESModule', path: here + 'parent.js', contents: worker.outputFiles[0].text },
        { type: 'CompiledWasm', path: here + 'engine.wasm', contents: wasm },
      ],
      compatibilityDate: '2026-10-01',
      workerLoaders: { AUTOMATION_JS: {} },
      r2Buckets: ['FILES'],
      durableObjects: {
        AUTOMATION_PACKAGES: { className: 'Builder', useSQLite: true },
        ENGINE: { className: 'Observer', useSQLite: true },
      },
    }),
  );
  async function until(count) {
    for (let i = 0; i < 100; i++) {
      const res = await mf.dispatchFetch('https://probe.test/status');
      const data = await res.json();
      if (data.receipts.length === count) return data;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail('Builder did not deliver ' + count + ' receipts');
  }
  try {
    const started = await mf.dispatchFetch('https://probe.test/start');
    assert.equal(started.status, 202, await started.text());
    const ok = await until(2);
    assert.deepEqual(
      ok.receipts.map((x) => [x.jobId, x.error]),
      [
        ['job-1', null],
        ['job-2', null],
      ],
    );
    assert.equal(ok.contents, compiled);
    assert.equal(ok.output, 42);
    assert.equal(ok.files.filter((k) => k.includes('/locks/pins/')).length, 2);
    assert.equal(ok.files.filter((k) => !k.includes('/locks/') && k.endsWith('.json')).length, 2);
    await mf.dispatchFetch('https://probe.test/rebuild');
    const again = await until(3);
    assert.equal(again.receipts[2].error, null);
    assert.equal(again.lockfile, ok.lockfile);
    assert.equal(again.manifest.lockfile_sha256, ok.manifest.lockfile_sha256);
    assert.equal(JSON.parse(again.lockfile).packages['node_modules/child'].version, '1.0.0');
    assert.deepEqual(again.files, ok.files);
    await mf.dispatchFetch('https://probe.test/conflict');
    const bad = await until(4);
    assert.equal(bad.receipts[3].error, 'package_artifact_conflict');
    assert.equal(bad.contents, 'existing immutable object');
  } finally {
    await mf.dispose();
  }
});
