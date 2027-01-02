import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  applyVideoTemplateSchema,
  createVideoGallerySchema,
  createVideoSchema,
  createVideoTemplateSchema,
  deletedResponseSchema,
  idParamSchema,
  putVideoCaptionSchema,
  updateVideoGallerySchema,
  updateVideoSchema,
  updateVideoSettingsSchema,
  updateVideoTemplateSchema,
  videoCaptionParamSchema,
  videoEmbedSchema,
  videoFolderInputSchema,
  videoFolderListSchema,
  videoFolderSchema,
  videoGalleryListSchema,
  videoGallerySchema,
  videoListQuerySchema,
  videoListSchema,
  videoSchema,
  videoSettingsSchema,
  videoStatsQuerySchema,
  videoStatsSchema,
  videoTemplateListSchema,
  videoTemplateSchema,
} from '@amable/api-types';
import type { Context } from 'hono';
import { cancelVideoJob } from '../courses/transcode/dispatch';
import { kick } from '../courses/videos-api';
import { callCrm, crmRoute, json, jsonBody } from '../crm/api/core';
import { edgeOrigin } from '../env';
import { audit, getTenant, type AppEnv } from '../middleware';
import { galleryEmbed, videoEmbed } from './embed';
import { registerVideoUploadRoutes, videoOut } from './uploads-api';

type Ctx = Context<AppEnv>;

const videosTag = ['Videos'];
const foldersTag = ['Video folders'];
const templatesTag = ['Video templates'];
const galleriesTag = ['Video galleries'];
/** Code of the customers run by their visitors: writing it needs its own permission. */
const allowHtml = (c: Ctx): boolean => getTenant(c).can('videos:html');

/** Videos REST v2 routes (relative to `/api/v2/t/{slug}`). */
export function registerVideosRoutes(router: OpenAPIHono<AppEnv>): void {
  // ------------------------------------------------------- workspace settings
  router.openapi(
    crmRoute('videos:read', {
      method: 'get',
      path: '/videoSettings',
      tags: videosTag,
      summary: 'Video settings of the workspace: default player template, trust in the email of the page address',
      responses: { 200: json(videoSettingsSchema, 'Settings') },
    }),
    async (c) => c.json(await callCrm(c, 'videos.settings.get', {}), 200),
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'patch',
      path: '/videoSettings',
      tags: videosTag,
      summary: 'Change the video settings: default player template, trust in the email of the page address',
      description:
        'With `trust_email_param` the `em` or `email` parameter of a page proves who is watching and starts automations: anyone can type an address there, so it is off by default.',
      request: { body: jsonBody(updateVideoSettingsSchema) },
      responses: { 200: json(videoSettingsSchema, 'Settings') },
    }),
    async (c) => {
      const body = c.req.valid('json');
      const settings = await callCrm(c, 'videos.settings.update', body);
      await audit(c, 'videos.settings_updated', { details: { ...body } });
      return c.json(settings, 200);
    },
  );

  // ------------------------------------------------------------------ folders
  router.openapi(
    crmRoute('videos:read', {
      method: 'get',
      path: '/videoFolders',
      tags: foldersTag,
      summary: 'List the video folders, with the number of items',
      responses: { 200: json(videoFolderListSchema, 'Folders') },
    }),
    async (c) => c.json(await callCrm(c, 'videos.folders.list', {}), 200),
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'post',
      path: '/videoFolders',
      tags: foldersTag,
      summary: 'Create a video folder',
      request: { body: jsonBody(videoFolderInputSchema) },
      responses: { 201: json(videoFolderSchema, 'The folder') },
    }),
    async (c) => {
      const folder = await callCrm(c, 'videos.folders.create', c.req.valid('json'));
      await audit(c, 'videos.folder_created', { target: folder.id, details: { name: folder.name } });
      return c.json(folder, 201);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'patch',
      path: '/videoFolders/{id}',
      tags: foldersTag,
      summary: 'Rename a video folder',
      request: { params: idParamSchema, body: jsonBody(videoFolderInputSchema) },
      responses: { 200: json(videoFolderSchema, 'The folder') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const folder = await callCrm(c, 'videos.folders.update', { id, ...c.req.valid('json') });
      await audit(c, 'videos.folder_updated', { target: id, details: { name: folder.name } });
      return c.json(folder, 200);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'delete',
      path: '/videoFolders/{id}',
      tags: foldersTag,
      summary: 'Delete a folder (its videos stay, without folder)',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await callCrm(c, 'videos.folders.delete', { id });
      await audit(c, 'videos.folder_deleted', { target: id });
      return c.json(result, 200);
    },
  );

  // ---------------------------------------------------------------- templates
  router.openapi(
    crmRoute('videos:read', {
      method: 'get',
      path: '/videoTemplates',
      tags: templatesTag,
      summary: 'List the player templates of the videos (playback, controls, look and texts)',
      responses: { 200: json(videoTemplateListSchema, 'Templates') },
    }),
    async (c) => c.json(await callCrm(c, 'videos.templates.list', {}), 200),
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'post',
      path: '/videoTemplates',
      tags: templatesTag,
      summary: 'Create a player template, from the settings of a video or from the built-in ones',
      request: { body: jsonBody(createVideoTemplateSchema) },
      responses: { 201: json(videoTemplateSchema, 'The template') },
    }),
    async (c) => {
      const template = await callCrm(c, 'videos.templates.create', c.req.valid('json'));
      await audit(c, 'videos.template_created', {
        target: template.id,
        details: { name: template.name },
      });
      return c.json(template, 201);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'patch',
      path: '/videoTemplates/{id}',
      tags: templatesTag,
      summary: 'Change a player template of the videos',
      description: 'Videos that already use it keep their settings: apply it again to bring the changes there.',
      request: { params: idParamSchema, body: jsonBody(updateVideoTemplateSchema) },
      responses: { 200: json(videoTemplateSchema, 'The template') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const data = c.req.valid('json');
      const template = await callCrm(c, 'videos.templates.update', { id, data });
      await audit(c, 'videos.template_updated', {
        target: id,
        details: { fields: Object.keys(data).join(',') },
      });
      return c.json(template, 200);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'delete',
      path: '/videoTemplates/{id}',
      tags: templatesTag,
      summary: 'Delete a player template (the videos keep their settings)',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await callCrm(c, 'videos.templates.delete', { id });
      await audit(c, 'videos.template_deleted', { target: id });
      return c.json(result, 200);
    },
  );

  // ---------------------------------------------------------------- galleries
  router.openapi(
    crmRoute('videos:read', {
      method: 'get',
      path: '/videoGalleries',
      tags: galleriesTag,
      summary: 'List the video galleries',
      responses: { 200: json(videoGalleryListSchema, 'Galleries') },
    }),
    async (c) => c.json(await callCrm(c, 'videos.galleries.list', {}), 200),
  );
  router.openapi(
    crmRoute('videos:read', {
      method: 'get',
      path: '/videoGalleries/{id}',
      tags: galleriesTag,
      summary: 'Get a video gallery, with its embed code to paste in a page',
      request: { params: idParamSchema },
      responses: {
        200: json(videoGallerySchema.extend({ html: z.string() }), 'The gallery'),
      },
    }),
    async (c) => {
      const gallery = await callCrm(c, 'videos.galleries.get', c.req.valid('param'));
      const html = galleryEmbed(edgeOrigin(c.env), getTenant(c).tenant.slug, gallery.embed_id);
      return c.json({ ...gallery, html }, 200);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'post',
      path: '/videoGalleries',
      tags: galleriesTag,
      summary: 'Create a video gallery (grid or playlist), embedded with one code',
      request: { body: jsonBody(createVideoGallerySchema) },
      responses: { 201: json(videoGallerySchema, 'The gallery') },
    }),
    async (c) => {
      const gallery = await callCrm(c, 'videos.galleries.create', c.req.valid('json'));
      await audit(c, 'videos.gallery_created', {
        target: gallery.id,
        details: { name: gallery.name, videos: gallery.items.length },
      });
      return c.json(gallery, 201);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'patch',
      path: '/videoGalleries/{id}',
      tags: galleriesTag,
      summary: 'Change a video gallery (`items` is replaced whole)',
      request: { params: idParamSchema, body: jsonBody(updateVideoGallerySchema) },
      responses: { 200: json(videoGallerySchema, 'The gallery') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const data = c.req.valid('json');
      const gallery = await callCrm(c, 'videos.galleries.update', { id, data });
      await audit(c, 'videos.gallery_updated', {
        target: id,
        details: { fields: Object.keys(data).join(','), videos: gallery.items.length },
      });
      return c.json(gallery, 200);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'delete',
      path: '/videoGalleries/{id}',
      tags: galleriesTag,
      summary: 'Delete a video gallery (the videos stay)',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await callCrm(c, 'videos.galleries.delete', { id });
      await audit(c, 'videos.gallery_deleted', { target: id });
      return c.json({ id, deleted: true as const }, 200);
    },
  );

  // ------------------------------------------------------------------- videos
  router.openapi(
    crmRoute('videos:read', {
      method: 'get',
      path: '/videos',
      tags: videosTag,
      summary: 'List videos (newest first, numbered pages with the real total)',
      description:
        'The hosted videos of the workspace, sales videos (VSL) included. Search by name with `q`; filter by folder, status (`empty`, `processing`, `ready`, `failed`) or trash. `plays` are those of the last 30 days.',
      request: { query: videoListQuerySchema },
      responses: { 200: json(videoListSchema, 'Videos') },
    }),
    async (c) => c.json(await callCrm(c, 'videos.list', c.req.valid('query')), 200),
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'post',
      path: '/videos',
      tags: videosTag,
      summary: 'Create a video: its settings and embed code, before its file',
      description:
        'For a sales video (VSL) or any other to show on a website. Then send the file: `/videos/{id}/import` from a URL, `/videos/{id}/upload-url` for a local file, `/videos/{id}/uploads` in parts. The embed code works from now on: pages show the video as soon as it is ready. `definition` takes what `PATCH /videos/{id}` takes (player, calls to action, moments, chapters, expiry, domains); what is left out gets its default. Calls to action of type `html` need the `videos:html` permission.',
      request: { body: jsonBody(createVideoSchema) },
      responses: { 201: json(videoSchema, 'The video') },
    }),
    async (c) => {
      const video = await callCrm(c, 'videos.create', {
        ...c.req.valid('json'),
        allow_html: allowHtml(c),
      });
      await audit(c, 'videos.created', { target: video.id, details: { name: video.name } });
      return c.json(videoOut(c, video), 201);
    },
  );
  router.openapi(
    crmRoute('videos:read', {
      method: 'get',
      path: '/videos/{id}',
      tags: videosTag,
      summary: 'Get a video: settings, version online, version being processed, captions',
      description:
        '`source` is the version visitors watch, `pending` the one being uploaded, imported or processed (`progress` 0..1) or the one that failed (`error`). The calls to action, moments and chapters, with their ids, are in `definition`; `warnings` lists those after the end of the video.',
      request: { params: idParamSchema },
      responses: { 200: json(videoSchema, 'The video') },
    }),
    async (c) => c.json(videoOut(c, await callCrm(c, 'videos.get', c.req.valid('param'))), 200),
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'patch',
      path: '/videos/{id}',
      tags: videosTag,
      summary: 'Change a video: name, folder, player, calls to action (CTA), moments, chapters, expiry, domains',
      description:
        'Each section of `definition` that is sent is merged into the stored one; lists (`ctas`, `moments`, `chapters.items`, `allowed_domains`) are replaced whole: read the video first and keep the `id` of calls to action and moments, their statistics and automations follow it. A call to action (the buy button of a VSL, for example) is a `button`, a `form`, a `product` (checkout) or `html` shown from `start_s` to `end_s` (null: until the end) `below` the video, `overlay_bottom` or `overlay_center`, with an optional `countdown`; two in the same place cannot overlap. Here too: autoplay, controls, colors, texts, poster (thumbnail). Pages show the change within a minute. Custom HTML needs `videos:html`. The file is replaced with a new upload or import, the embed code stays.',
      request: { params: idParamSchema, body: jsonBody(updateVideoSchema) },
      responses: { 200: json(videoSchema, 'The video') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const data = c.req.valid('json');
      const video = await callCrm(c, 'videos.update', { id, data, allow_html: allowHtml(c) });
      const html = data.definition?.ctas?.filter((cta) => cta.type === 'html').length ?? 0;
      await audit(c, 'videos.updated', {
        target: id,
        details: {
          fields: [
            ...Object.keys(data).filter((key) => key !== 'definition'),
            ...Object.keys(data.definition ?? {}),
          ].join(','),
          ...(html > 0 ? { custom_html: html } : {}),
        },
      });
      return c.json(videoOut(c, video), 200);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'post',
      path: '/videos/{id}/apply-template',
      tags: videosTag,
      summary: 'Apply a player template to a video: playback, controls, look and texts are overwritten',
      description: 'Calls to action, chapters, moments, expiry and domains stay as they are.',
      request: { params: idParamSchema, body: jsonBody(applyVideoTemplateSchema) },
      responses: { 200: json(videoSchema, 'The video') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const { template_id } = c.req.valid('json');
      const video = await callCrm(c, 'videos.applyTemplate', { id, template_id });
      await audit(c, 'videos.template_applied', { target: id, details: { template_id } });
      return c.json(videoOut(c, video), 200);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'delete',
      path: '/videos/{id}',
      tags: videosTag,
      summary: 'Move a video to the trash: pages stop showing it, files are removed after 30 days',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const { stopped } = await callCrm(c, 'videos.delete', { id });
      if (stopped !== null) {
        await cancelVideoJob(c.env, stopped.id);
        // A slot may be free now.
        kick(c);
      }
      await audit(c, 'videos.deleted', { target: id });
      return c.json({ id, deleted: true as const }, 200);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'post',
      path: '/videos/{id}/restore',
      tags: videosTag,
      summary: 'Take a video out of the trash: its embed code works again',
      request: { params: idParamSchema },
      responses: { 200: json(videoSchema, 'The video') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const video = await callCrm(c, 'videos.restore', { id });
      await audit(c, 'videos.restored', { target: id });
      return c.json(videoOut(c, video), 200);
    },
  );
  router.openapi(
    crmRoute('videos:read', {
      method: 'get',
      path: '/videos/{id}/embed',
      tags: videosTag,
      summary: 'Embed codes of a video to paste in a page: player, iframe, revealed content, page script',
      description:
        '`html` goes in any page or website builder, such as the sales page of a VSL; `iframe` only where scripts are not accepted. `reveal` is an example of page content shown at a second of the video, `script` of page code run at that second. The codes never change: a new file or new settings need no change on the pages.',
      request: { params: idParamSchema },
      responses: { 200: json(videoEmbedSchema, 'The codes') },
    }),
    async (c) => {
      const video = await callCrm(c, 'videos.get', c.req.valid('param'));
      return c.json(videoEmbed(edgeOrigin(c.env), getTenant(c).tenant.slug, video), 200);
    },
  );
  router.openapi(
    crmRoute('videos:read', {
      method: 'get',
      path: '/videos/{id}/stats',
      tags: videosTag,
      summary: 'Statistics of a video: views, plays, watch time, retention, calls to action, moments, websites',
      description:
        'Analytics of a sales video (VSL) or any other over the last `days` (1 to 90, UTC). `loads` are the players shown; silent automatic starts are `previews`, never `plays`; `viewers` adds up the different viewers of each day; rates go from 0 to 1. `retention` is about the version online now. `ctas` has views, clicks and the average second of the click.',
      request: { params: idParamSchema, query: videoStatsQuerySchema },
      responses: { 200: json(videoStatsSchema, 'Statistics') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'videos.stats', { ...c.req.valid('param'), ...c.req.valid('query') }),
        200,
      ),
  );

  // ----------------------------------------------------------------- captions
  router.openapi(
    crmRoute('videos:read', {
      method: 'get',
      path: '/videos/{id}/captions/{locale}',
      tags: videosTag,
      summary: 'Captions (subtitles) of a video in a language, as WebVTT text',
      request: {
        params: videoCaptionParamSchema,
        // `vtt`: the bare file, as the player reads it (preview of the editor).
        query: z.object({ format: z.enum(['json', 'vtt']).default('json') }),
      },
      responses: {
        200: json(z.object({ locale: z.string(), content: z.string() }), 'The captions'),
      },
    }),
    async (c) => {
      const { id, locale } = c.req.valid('param');
      const { vtt } = await callCrm(c, 'videos.captions.get', { id, locale });
      if (c.req.valid('query').format === 'vtt') {
        return c.body(vtt, 200, { 'content-type': 'text/vtt; charset=utf-8' }) as never;
      }
      return c.json({ locale, content: vtt }, 200);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'put',
      path: '/videos/{id}/captions/{locale}',
      tags: videosTag,
      summary: 'Add or replace the captions (subtitles) of a video in a language (WebVTT or SRT text)',
      request: { params: videoCaptionParamSchema, body: jsonBody(putVideoCaptionSchema) },
      responses: { 200: json(videoSchema, 'The video') },
    }),
    async (c) => {
      const { id, locale } = c.req.valid('param');
      const video = await callCrm(c, 'videos.captions.put', { id, locale, data: c.req.valid('json') });
      await audit(c, 'videos.captions_saved', { target: id, details: { locale } });
      return c.json(videoOut(c, video), 200);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'delete',
      path: '/videos/{id}/captions/{locale}',
      tags: videosTag,
      summary: 'Remove the captions (subtitles) of a video in a language',
      request: { params: videoCaptionParamSchema },
      responses: { 200: json(videoSchema, 'The video') },
    }),
    async (c) => {
      const { id, locale } = c.req.valid('param');
      const video = await callCrm(c, 'videos.captions.delete', { id, locale });
      await audit(c, 'videos.captions_deleted', { target: id, details: { locale } });
      return c.json(videoOut(c, video), 200);
    },
  );

  registerVideoUploadRoutes(router);
}
