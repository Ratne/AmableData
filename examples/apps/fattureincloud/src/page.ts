export function settingsPage(host: string) {
  return new Response(
    `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>fattureincloud</title><link rel="stylesheet" href="../settings.css"></head><body><main></main><p id="status" role="status"></p><script type="module" src="../screen.js"></script></body></html>`,
    {
      headers: {
        'content-type': 'text/html;charset=UTF-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'content-security-policy': `frame-ancestors ${host}; default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'`,
      },
    },
  );
}
