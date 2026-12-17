import type { CrmActor } from '../../src/crm/context';
import { runCrmOp } from '../../src/crm/ops';
import type { TranscodeJobBody } from '../../src/courses/transcode/dispatch';
import {
  handleTranscodeRequest,
  type TranscodeGatewayEnv,
  type TranscodeGatewayProps,
} from '../../src/courses/transcode/gateway';
import type { Env } from '../../src/env';
import { createTestTenant, type TestTenant } from '../crm/helpers';

/** First bytes of the supported containers (enough for the detection). */
const enc = (text: string) => new TextEncoder().encode(text);
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
export const SOURCES = {
  mp4: () => join(new Uint8Array([0, 0, 0, 0x18]), enc('ftypisom'), new Uint8Array(500).fill(7)),
  mov: () => join(new Uint8Array([0, 0, 0, 0x14]), enc('ftypqt  '), new Uint8Array(500).fill(7)),
  movLegacy: () => join(new Uint8Array([0, 0, 0, 0x08]), enc('wide'), new Uint8Array(500).fill(7)),
  webm: () =>
    join(
      new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84]),
      enc('webm'),
      new Uint8Array(500),
    ),
  mkv: () =>
    join(
      new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0xa3, 0x42, 0x82, 0x88]),
      enc('matroska'),
      new Uint8Array(500),
    ),
  avif: () => join(new Uint8Array([0, 0, 0, 0x1c]), enc('ftypavif'), new Uint8Array(500)),
  text: () => enc('this is not a video at all, only some text'.repeat(20)),
};

/**
 * TENANT_DB stand-in over real migrated SQLite tenants, with the tenants
 * reachable from the test (`tenant(id)`) for direct checks.
 */
export function videoTenants(now?: () => number) {
  const tenants = new Map<string, TestTenant>();
  const tenant = (id: string): TestTenant => {
    let t = tenants.get(id);
    if (t === undefined) {
      t = createTestTenant();
      tenants.set(id, t);
    }
    return t;
  };
  const namespace = {
    idFromName: (name: string) => name,
    get: (id: string) => ({
      crm: (op: string, actor: CrmActor, input: unknown) => {
        const t = tenant(id);
        return Promise.resolve(
          structuredClone(
            runCrmOp(
              { db: t.db, searchMode: t.mode, now: now ?? (() => (t.clock.now += 1)) },
              actor,
              op,
              structuredClone(input),
            ),
          ),
        );
      },
    }),
  } as unknown as Env['TENANT_DB'];
  return { namespace, tenant };
}

/**
 * VIDEO_TRANSCODER stand-in: records the RPCs; the test plays the container.
 * A job in `stopped` is one its Durable Object let go (`touch` answers false).
 */
export function fakeTranscoder() {
  const started: Array<{ tenantId: string; body: TranscodeJobBody }> = [];
  const cancelled: string[] = [];
  const touched: string[] = [];
  const stopped = new Set<string>();
  let failStart: Error | null = null;
  const namespace = {
    idFromName: (name: string) => name,
    get: (_videoId: string) => ({
      startJob: (tenantId: string, body: TranscodeJobBody) => {
        if (failStart !== null) return Promise.reject(failStart);
        started.push({ tenantId, body: structuredClone(body) });
        return Promise.resolve();
      },
      touch: (jobId: string) => {
        touched.push(jobId);
        return Promise.resolve(!stopped.has(jobId));
      },
      cancel: (jobId: string) => {
        cancelled.push(jobId);
        return Promise.resolve();
      },
    }),
  } as unknown as NonNullable<Env['VIDEO_TRANSCODER']>;
  return {
    namespace,
    started,
    cancelled,
    touched,
    stopped,
    failNextStarts(error: Error | null) {
      failStart = error;
    },
  };
}

/** The container side of one job: its HTTP calls to `transcode.internal`. */
export function containerOf(env: TranscodeGatewayEnv, props: TranscodeGatewayProps) {
  const pending: Promise<unknown>[] = [];
  const call = (
    method: string,
    path: string,
    init: { body?: BodyInit | null; headers?: Record<string, string> } = {},
  ) =>
    handleTranscodeRequest(
      env,
      props,
      new Request(`http://transcode.internal${path}`, { method, ...init }),
      (promise) => pending.push(promise),
    );
  const put = (name: string, bytes: Uint8Array | string, headers: Record<string, string> = {}) => {
    const body = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
    return call('PUT', `/files/${name}`, {
      body: body as BodyInit,
      headers: { 'content-length': String(body.byteLength), ...headers },
    });
  };
  // With its Content-Length, as the container sends it (`containers/video-transcoder/gateway.mjs`).
  const post = (path: string, body: unknown) => {
    const text = JSON.stringify(body);
    return call('POST', path, {
      body: text,
      headers: {
        'content-type': 'application/json',
        'content-length': String(new TextEncoder().encode(text).byteLength),
      },
    });
  };
  return {
    call,
    put,
    post,
    /** Waits for the background work of the gateway (dispatch after a job). */
    settle: async () => {
      while (pending.length > 0) await pending.shift();
    },
    /** A whole successful job: playlists, two segments, poster, complete. */
    async transcode(): Promise<Response> {
      const master =
        '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720\n720p.m3u8\n';
      const media =
        '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\n720p_00000.ts\n#EXTINF:4.0,\n720p_00001.ts\n#EXT-X-ENDLIST\n';
      for (const [name, bytes] of [
        ['720p_00000.ts', new Uint8Array(40).fill(1)],
        ['720p_00001.ts', new Uint8Array(30).fill(2)],
        ['720p.m3u8', media],
        ['master.m3u8', master],
        ['poster.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0])],
      ] as const) {
        const res = await put(name, bytes);
        if (res.status !== 201)
          throw new Error(`PUT ${name}: ${String(res.status)} ${await res.text()}`);
      }
      return post('/complete', {
        duration_s: 10,
        width: 1280,
        height: 720,
        renditions: [
          { name: '720p', width: 1280, height: 720, bandwidth: 3_000_000, playlist: '720p.m3u8' },
        ],
      });
    },
  };
}
