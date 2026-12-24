import { describe, it, expect, vi } from 'vitest';
import { registryRequest } from '../../src/automation/javascript-policy/package-registry';

describe('registry for installation packages', () => {
  const registry = 'https://registry.npmjs.org';
  it('limits metadata and tarball reads to the canonical registry and strips caller headers', async () => {
    const upstream = vi.fn(async (request: Request) => {
      expect(request.url).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(request.headers.get('authorization')).toBeNull();
      expect(request.redirect).toBe('manual');
      return new Response('body', { headers: { 'set-cookie': 'private' } });
    });
    for (const path of ['/decimal.js', '/@test%2fmod', '/@test/mod/-/mod-1.0.0.tgz']) {
      const result = await registryRequest(
        new Request(registry + path, { headers: { authorization: 'Bearer test' } }),
        upstream,
      );
      expect(await result.text()).toBe('body');
      expect(result.headers.get('set-cookie')).toBeNull();
    }
    for (const path of [
      'http://registry.npmjs.org/test',
      registry + '/test?next=1',
      'https://outside.test/test',
      registry + '/-/user/org',
      registry + '/test/-/other-1.0.0.tgz',
    ]) {
      expect((await registryRequest(new Request(path), upstream)).status).toBe(403);
    }
    expect(upstream).toHaveBeenCalledTimes(3);
  });
  it('checks the gzip audit package list and rejects a large expanded body before forwarding it', async () => {
    const audit = registry + '/-/npm/v1/security/advisories/bulk';
    const gzip = async (value: string) =>
      new Response(
        new Blob([value]).stream().pipeThrough(new CompressionStream('gzip')),
      ).arrayBuffer();
    const req = async (value: string) =>
      new Request(audit, {
        method: 'POST',
        headers: { 'content-encoding': 'gzip' },
        body: await gzip(value),
      });
    const upstream = vi.fn(async (request: Request) => {
      expect(request.method).toBe('POST');
      expect(await request.json()).toEqual({ 'decimal.js': ['10.6.0'] });
      return Response.json({});
    });
    expect((await registryRequest(await req('{"decimal.js":["10.6.0"]}'), upstream)).status).toBe(
      200,
    );
    expect((await registryRequest(await req('x'.repeat(65537)), upstream)).status).toBe(413);
    expect((await registryRequest(await req('{"decimal.js":"x"}'), upstream)).status).toBe(400);
    expect(
      (await registryRequest(new Request(registry + '/x', { method: 'PUT' }), upstream)).status,
    ).toBe(403);
    expect(upstream).toHaveBeenCalledTimes(1);
  });
});
