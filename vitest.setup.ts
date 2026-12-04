/** Pages ask Google for their fonts while they render: tests never do, unless they stub `fetch` themselves. */
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) =>
  /^https:\/\/fonts\.(?:googleapis|gstatic)\.com\//.test(
    input instanceof Request ? input.url : String(input),
  )
    ? Promise.reject(new TypeError('No fonts from the network in tests'))
    : realFetch(input, init);
