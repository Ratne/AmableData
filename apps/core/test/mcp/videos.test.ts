import { generateApiKey } from '@amable/auth';
import type { Permission } from '@amable/core';
import { expect, it, vi } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { catalog, searchOperations } from '../../src/mcp/catalog';
import { riskOf } from '../../src/mcp/risk';
import { fakeTenantDbNamespace } from '../crm/helpers';
import { addMember, createHarness, login, seedTenant, seedUser } from '../helpers/harness';
import { fakeR2 } from '../pages/helpers';
import { mcpClient } from './helpers';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const uri = 'amable://reference/videos';

/** Every operation of the module: nothing else has `videos:*` permissions. */
const videoOperations = () =>
  catalog().operations.filter(({ permission }) => permission?.startsWith('videos:') === true);

it('finds every video operation with the words an agent would use', () => {
  const firstThree = (query: string) =>
    searchOperations(catalog().operations, query)
      .slice(0, 3)
      .map(({ id }) => id);
  const cases: Record<string, string> = {
    'list videos': 'publishing.get_videos',
    'list VSL': 'publishing.get_videos',
    'create video': 'publishing.post_videos',
    'create sales video': 'publishing.post_videos',
    'create VSL': 'publishing.post_videos',
    'get video': 'publishing.get_videos_id',
    'update video': 'publishing.patch_videos_id',
    'video CTA': 'publishing.patch_videos_id',
    'update video calls to action': 'publishing.patch_videos_id',
    'update VSL': 'publishing.patch_videos_id',
    'embed VSL': 'publishing.get_videos_id_embed',
    'add button to video': 'publishing.patch_videos_id',
    'video countdown': 'publishing.patch_videos_id',
    'video autoplay': 'publishing.patch_videos_id',
    'video thumbnail': 'publishing.patch_videos_id',
    'video expiry': 'publishing.patch_videos_id',
    'video allowed domains': 'publishing.patch_videos_id',
    'video chapters update': 'publishing.patch_videos_id',
    'delete video': 'publishing.delete_videos_id',
    'restore video': 'publishing.post_videos_id_restore',
    'video embed code': 'publishing.get_videos_id_embed',
    'embed video iframe': 'publishing.get_videos_id_embed',
    'video statistics': 'publishing.get_videos_id_stats',
    'video analytics': 'publishing.get_videos_id_stats',
    'video retention': 'publishing.get_videos_id_stats',
    'video views': 'publishing.get_videos_id_stats',
    'VSL stats': 'publishing.get_videos_id_stats',
    'import video from URL': 'publishing.post_videos_id_import',
    'upload local video': 'publishing.post_videos_id_upload_url',
    'replace video file': 'publishing.post_videos_id_upload_url',
    'retry video processing': 'publishing.post_videos_id_retry',
    'cancel video upload': 'publishing.delete_videos_id_uploads',
    'add video captions': 'publishing.put_videos_id_captions_locale',
    'video subtitles SRT': 'publishing.put_videos_id_captions_locale',
    'delete video captions': 'publishing.delete_videos_id_captions_locale',
    'apply video template': 'publishing.post_videos_id_apply_template',
    'list video templates': 'publishing.get_video_templates',
    'create video folder': 'publishing.post_video_folders',
    'create video gallery': 'publishing.post_video_galleries',
    'video gallery embed code': 'publishing.get_video_galleries_id',
    'video settings': 'publishing.get_video_settings',
  };
  for (const [query, id] of Object.entries(cases)) expect(firstThree(query), query).toContain(id);
  // And none is lost: the plain word lists them all.
  const found = new Set(searchOperations(catalog().operations, 'video').map(({ id }) => id));
  expect(videoOperations().length).toBeGreaterThan(30);
  for (const { id } of videoOperations()) expect(found.has(id), id).toBe(true);
});

it('asks for the right confirmation of every video write', () => {
  const classes = {
    post_videos: 'write',
    post_video_galleries: 'write',
    patch_videos_id: 'publish',
    delete_videos_id: 'publish',
    post_videos_id_restore: 'publish',
    post_videos_id_apply_template: 'publish',
    post_videos_id_upload_url: 'publish',
    post_videos_id_uploads_complete: 'publish',
    post_videos_id_retry: 'publish',
    put_videos_id_captions_locale: 'publish',
    delete_videos_id_captions_locale: 'publish',
    patch_video_galleries_id: 'publish',
    delete_video_galleries_id: 'irreversible',
    delete_videos_id_uploads: 'irreversible',
    patch_video_settings: 'admin',
  };
  for (const [id, expected] of Object.entries(classes))
    expect(riskOf(`publishing.${id}`)?.class, id).toBe(expected);
  expect(riskOf('publishing.post_videos_id_import')).toMatchObject({
    class: 'publish',
    external: true,
  });
  for (const op of videoOperations()) {
    if (op.method !== 'GET')
      expect(riskOf(op.id)?.class, op.id).toMatch(/^(?:write|publish|irreversible|admin)$/);
  }
});

it('creates a video, adds a call to action, reads its embed code and statistics through call_operation', async () => {
  const h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  h.env.FILES = fakeR2();
  const tenant = await seedTenant(h, 'acme');
  const user = await seedUser(h, { email: 'videos-mcp@acme.test' });
  await addMember(h, user.id, tenant.id, 'owner');
  await login(h, user.email);
  const keyFor = async (scopes: Permission[], policy: string) => {
    const { key, hash, prefix } = await generateApiKey('agent');
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      name: 'Videos fixture',
      prefix,
      hash,
      scopes,
      createdBy: user.id,
      now: h.clock.now,
      kind: 'agent',
      policy,
    });
    return key;
  };
  const agent = mcpClient(
    h,
    await keyFor(['videos:read', 'videos:write'], '{"publish":"allow"}'),
    '2026',
  );
  const stranger = mcpClient(h, await keyFor(['contacts:read'], '{}'), '2026');
  const run = async (name: string, args: Record<string, unknown>) => {
    const result = await agent.client.callTool({ name, arguments: args });
    const [content] = result.content;
    if (content?.type !== 'text') throw new Error(`Missing output of ${name}`);
    return { isError: result.isError, data: JSON.parse(content.text) as Record<string, any> };
  };
  /** Looks an operation up as an agent does, then runs the one expected. */
  const find = async (query: string, id: string) => {
    const { data } = await run('search_operations', { query });
    expect(
      data['operations'].slice(0, 3).map((op: { id: string }) => op.id),
      query,
    ).toContain(id);
    return async (args: Record<string, unknown> = {}) => {
      const result = await run('call_operation', { id, ...args });
      expect(result.isError, `${id}: ${JSON.stringify(result.data)}`).toBe(false);
      return result.data;
    };
  };
  try {
    await agent.connect();
    await stranger.connect();
    expect(
      (await stranger.client.listResources().catch(() => ({ resources: [] }))).resources,
    ).toEqual([]);
    expect((await agent.client.listResources()).resources).toMatchObject([
      { uri, name: 'videos', mimeType: 'application/json' },
    ]);
    const { contents } = await agent.client.readResource({ uri });
    const referenceText = 'text' in contents[0]! ? contents[0].text : '{}';
    const reference = JSON.parse(referenceText);
    // The reference only points agents to operations that exist, and names all but the binary ones.
    const mentioned = new Set(referenceText.match(/\bpublishing\.[a-z_]+/g));
    for (const id of mentioned) expect(catalog().byId.has(id), id).toBe(true);
    expect(
      videoOperations()
        .map(({ id }) => id)
        .filter((id) => !mentioned.has(id))
        .sort(),
    ).toEqual([
      'publishing.get_video_versions_id_hls_file',
      'publishing.get_video_versions_id_source',
      'publishing.post_videos_id_uploads',
      'publishing.post_videos_id_uploads_complete',
      'publishing.put_videos_id_uploads_parts_part',
    ]);

    const create = await find('create video', 'publishing.post_videos');
    const video = await create({
      body: {
        name: 'Launch',
        definition: {
          moments: [{ name: 'Offer', at_s: 880 }],
          ctas: [
            {
              label: 'Site',
              type: 'button',
              start_s: 60,
              end_s: 880,
              button: { text: 'Visit the site', url: 'https://www.example.com' },
            },
          ],
        },
      },
    });
    expect(video).toMatchObject({ name: 'Launch', status: 'empty' });
    const path_params = { id: video['id'] as string };

    // The list is sent whole: what was there as it is, the new one of the reference's example.
    const [existing] = video['definition'].ctas;
    const example = reference.workflows.add_a_button.at(-1).body.definition.ctas.at(-1);
    const update = await find('update video calls to action', 'publishing.patch_videos_id');
    const updated = await update({
      path_params,
      body: { definition: { ctas: [existing, example] } },
    });
    expect(updated['definition'].ctas).toMatchObject([
      { id: existing.id, label: 'Site' },
      { id: expect.any(String), ...example },
    ]);
    expect(updated['definition'].moments).toEqual(video['definition'].moments);

    const html = await run('call_operation', {
      id: 'publishing.patch_videos_id',
      path_params,
      body: {
        definition: {
          ctas: [{ label: 'Code', type: 'html', start_s: 1, html: { content: '<b>Hi</b>' } }],
        },
      },
    });
    expect(html.isError).toBe(true);
    expect(JSON.stringify(html.data)).toContain('videos:html');

    const embed = await (
      await find('video embed code', 'publishing.get_videos_id_embed')
    )({
      path_params,
    });
    expect(embed['html']).toContain(`data-amable-video="${String(video['embed_id'])}"`);

    const stats = await (
      await find('video statistics', 'publishing.get_videos_id_stats')
    )({
      path_params,
      query: { days: 7 },
    });
    expect(stats).toMatchObject({ days: 7, totals: { loads: 0, plays: 0 } });
    expect(stats['ctas']).toMatchObject([{ label: 'Site' }, { label: example.label }]);

    const link = await (
      await find('upload local video', 'publishing.post_videos_id_upload_url')
    )({
      path_params,
      body: reference.workflows.upload_local_file[0].body,
    });
    expect(link).toMatchObject({
      upload_url_template: expect.stringContaining('{part}'),
      complete_url: expect.any(String),
      curl: expect.stringContaining('launch.mp4'),
    });
  } finally {
    await agent.client.close();
    await stranger.client.close();
  }
});
