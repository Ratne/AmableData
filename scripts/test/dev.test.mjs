import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEV_EDGE_HEADER as CORE_HEADER } from '../../apps/core/src/public/dev-edge.ts';
import path from 'node:path';
import { DEV_EDGE_HEADER, devCoreConfig, devEdgeConfig, parseJsonc, TRANSCODER_DOCKERFILE } from '../dev.mjs';

const config = (app) => parseJsonc(readFileSync(new URL(`../../apps/${app}/wrangler.jsonc`, import.meta.url), 'utf8'));
const origins = { core: 'http://127.0.0.1:9000', edge: 'http://127.0.0.1:9001' };

describe('scripts/dev.mjs', () => {
  it('parses JSONC with comments, trailing commas and slashes inside strings', () => {
    expect(parseJsonc('{\n  // c\n  "a": "http://x/*y*/", /* b */\n  "b": [1, 2,],\n}')).toEqual({
      a: 'http://x/*y*/',
      b: [1, 2],
    });
  });

  it('binds the edge fetch into the core dev config and sets both local origins', () => {
    const core = devCoreConfig(config('core'), origins);
    expect(core.services).toContainEqual({ binding: 'EDGE_DEV', service: 'amable-edge' });
    expect(core.vars.EDGE_ORIGIN).toBe(origins.edge);
    expect(core.vars.ENVIRONMENT).toBe('dev');
    expect(core.durable_objects.bindings).toContainEqual(
      expect.objectContaining({ name: 'ANALYTICS', class_name: 'AnalyticsDO', script_name: 'amable-edge' }),
    );
    expect(devCoreConfig(core, origins).services.filter((s) => s.binding === 'EDGE_DEV')).toHaveLength(1);
    const edge = devEdgeConfig(config('edge'), origins);
    expect(edge.name).toBe('amable-edge');
    expect(edge.vars.CORE_ORIGIN).toBe(origins.core);
  });

  it('keeps containers off unless --containers, then builds the transcoder from the local Dockerfile', () => {
    const base = config('core');
    expect(base.containers).toContainEqual(
      expect.objectContaining({ class_name: 'VideoTranscoder', instance_type: 'standard-4', max_instances: 3 }),
    );
    const off = devCoreConfig(base, origins);
    expect(off.dev.enable_containers).toBe(false);
    expect(off.dev.port).toBe(base.dev.port);
    // Left out: wrangler dev would resolve the registry image against a Cloudflare account.
    expect(off.containers).toBeUndefined();
    expect(off.durable_objects.bindings).toContainEqual({ name: 'VIDEO_TRANSCODER', class_name: 'VideoTranscoder' });
    expect(off.worker_loaders).toContainEqual({ binding: 'AUTOMATION_JS' });
    expect(off.durable_objects.bindings.some((b) => b.name === 'AUTOMATION_PACKAGES')).toBe(false);
    const on = devCoreConfig(base, origins, { containers: true });
    expect(on.durable_objects.bindings).toContainEqual({
      name: 'AUTOMATION_PACKAGES',
      class_name: 'AutomationPackageBuilder',
    });
    expect(on.containers.find((c) => c.class_name === 'AutomationPackageBuilder').image).toBe(
      '../../containers/automation-packages/Dockerfile',
    );
    expect(on.dev.enable_containers).toBe(true);
    const transcoder = on.containers.find((c) => c.class_name === 'VideoTranscoder');
    // Relative to apps/core, where the generated wrangler.dev.jsonc is written.
    expect(transcoder.image).toBe('../../containers/video-transcoder/Dockerfile');
    const coreDir = new URL('../../apps/core/', import.meta.url).pathname;
    expect(path.resolve(coreDir, transcoder.image)).toBe(TRANSCODER_DOCKERFILE);
    expect(transcoder.max_instances).toBe(3);
    expect(base.containers.find((c) => c.class_name === 'VideoTranscoder').image).toMatch(/^docker\.io\//);
  });

  it('uses the same proxy header as the core worker', () => {
    expect(DEV_EDGE_HEADER).toBe(CORE_HEADER);
  });
});
