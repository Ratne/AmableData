/** Evaluated exclusively within a fresh QuickJS context. Each host callback accepts text only. */
export const INITIALISE_GUEST = String.raw`
((inputJson, instant, clock, fetchText, log, preview) => {
  delete globalThis.__inputJson;
  delete globalThis.__instant;
  delete globalThis.__clock;
  delete globalThis.__fetch;
  delete globalThis.__log;
  delete globalThis.__preview;
  const parse = JSON.parse, stringify = JSON.stringify;
  globalThis.inputData = parse(inputJson);

  const RealDate = Date;
  function ScriptDate(...args) {
    if (!new.target) return new RealDate(instant).toString();
    return Reflect.construct(RealDate, args.length ? args : [instant], new.target);
  }
  ScriptDate.prototype = RealDate.prototype;
  Object.defineProperty(ScriptDate.prototype, 'constructor', {value:ScriptDate,writable:true,configurable:true});
  ScriptDate.now = () => instant;
  ScriptDate.parse = RealDate.parse;
  ScriptDate.UTC = RealDate.UTC;
  globalThis.Date = ScriptDate;
  globalThis.time = Object.freeze({ now(zone = 'UTC') { return parse(clock(zone)); } });

  const print = preview ? (...args) => log(args.map(x => {
    if (typeof x === 'string') return x;
    try { return stringify(x) ?? String(x); } catch { return '[value]'; }
  }).join(' ').slice(0,16384)) : () => {};
  globalThis.console = Object.freeze({log:print, warn:print, error:print, info:print, debug:print});

  globalThis.fetch = async (url, init = {}) => {
    const method = String(init.method ?? 'GET').toUpperCase();
    const text = await fetchText(stringify({url, method, headers:init.headers ?? {}, body:init.body}));
    const {status, headers, body} = parse(text);
    return Object.freeze({status, ok:status >= 200 && status < 300,
      headers:Object.freeze({get(name){return headers[String(name).toLowerCase()] ?? null;}}),
      async text(){return body;}, async json(){return parse(body);}
    });
  };

  const factories = new Map(), exports = new Map();
  globalThis.require = name => {
    if (exports.has(name)) return exports.get(name);
    if (!factories.has(name)) throw new Error('library unavailable');
    const module = {exports:{}};
    exports.set(name,module.exports);
    factories.get(name)(module,module.exports,globalThis.require);
    exports.set(name,module.exports);
    return module.exports;
  };
  return (name, factory) => factories.set(name,factory);
})(__inputJson, __instant, __clock, __fetch, __log, __preview)`;

export const SCRIPT_START = `(async function() {
"use strict";
const stringify = JSON.stringify;
const encode = value => stringify(value, (k,v) => {
  if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint'
    || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) throw new Error('Output must contain JSON values.');
  return v;
});
let output;
const result = await (async () => {
`;
export const SCRIPT_END = `
})();
return encode(result === undefined ? output : result);
})()`;
