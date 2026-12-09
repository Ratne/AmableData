import type {
  CreateFolderInput,
  MoveFolderItemsInput,
  UpdateFolderInput,
} from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import * as clipboard from './clipboard';
import * as folderCode from './folder-code';
import * as library from './library';
import * as pages from './pages';

/**
 * Landing page operations of the TenantDb (merged into `crmOps`). Synchronous,
 * one transaction per call: R2 writes, the edit lock DO and rendering run in
 * the worker around them (see api.ts, gateway.ts).
 */
export const pagesOps = {
  'pages.list': pages.listPages,
  'pages.get': pages.getPage,
  'pages.getView': pages.getPageView,
  'pages.validate': pages.validatePage,
  'pages.create': pages.createPage,
  'pages.update': pages.updatePage,
  'pages.delete': pages.deletePage,
  'pages.restore': pages.restorePage,
  'pages.duplicate': pages.duplicatePage,
  'pages.import': pages.importPage,
  'pages.saveDraft': pages.saveDraft,
  'pages.applyDraftOps': pages.applyDraftOps,
  'pages.publish': pages.publishPage,
  'pages.unpublish': pages.unpublishPage,
  'pages.versions': pages.listVersions,
  'pages.restoreVersion': pages.restoreVersion,
  'pages.resolve': pages.resolvePage,
  'pages.sitemap': pages.sitemapPages,
  // synced templates
  'pages.createTemplate': pages.createTemplate,
  'pages.templateUsage': pages.templateUsage,
  'pages.templateContents': pages.templateContents,
  'pages.setTemplateSync': pages.setTemplateSync,
  // saved sections
  'pages.listSavedSections': library.listSavedSections,
  'pages.createSavedSection': library.createSavedSection,
  'pages.updateSavedSection': library.updateSavedSection,
  'pages.deleteSavedSection': library.deleteSavedSection,
  // personal clipboard
  'pages.clipboard.list': clipboard.listClipboard,
  'pages.clipboard.create': clipboard.createClipboardItem,
  'pages.clipboard.delete': clipboard.deleteClipboardItem,
  'pages.clipboard.clear': clipboard.clearClipboard,
  // media
  'pages.listMedia': library.listMedia,
  'pages.createMedia': library.createMedia,
  'pages.getMedia': library.getMedia,
  'pages.mediaByFile': library.mediaByFile,
  'pages.mediaByFiles': library.mediaByFiles,
  'pages.setMediaSize': library.setMediaSize,
  'pages.mediaBySha': library.mediaBySha,
  'pages.deleteMedia': library.deleteMedia,
  'pages.renameMedia': library.renameMedia,
  'pages.getDeletedMedia': library.getDeletedMedia,
  'pages.restoreMedia': library.restoreMedia,
  // folders
  'pages.folders.list': (ctx: CrmContext, _input: Record<string, never>) => pages.pageFolders(ctx).tree(),
  'pages.folders.get': (ctx: CrmContext, input: { id: string }) => pages.pageFolders(ctx).get(input),
  'pages.folders.create': (ctx: CrmContext, input: CreateFolderInput) => pages.pageFolders(ctx).create(input),
  'pages.folders.effectiveCode': (ctx: CrmContext, input: { id: string | null }) =>
    folderCode.effectiveFolderCode(ctx, input.id),
  'pages.folders.getCode': folderCode.getFolderCode,
  'pages.folders.setCode': folderCode.setFolderCode,
  'pages.folders.update': (ctx: CrmContext, input: { id: string; data: UpdateFolderInput }) =>
    pages.pageFolders(ctx).update(input),
  'pages.folders.delete': (ctx: CrmContext, input: { id: string; mode: 'empty' | 'move_to_parent' }) =>
    pages.pageFolders(ctx).delete(input),
  'pages.folders.moveItems': (ctx: CrmContext, input: MoveFolderItemsInput) =>
    pages.pageFolders(ctx).moveItems(input),
  // Folders of the Files section.
  'pages.mediaFolders.list': (ctx: CrmContext, _input: Record<string, never>) => library.mediaFolders(ctx).tree(),
  'pages.mediaFolders.get': (ctx: CrmContext, input: { id: string }) => library.mediaFolders(ctx).get(input),
  'pages.mediaFolders.create': (ctx: CrmContext, input: CreateFolderInput) => library.mediaFolders(ctx).create(input),
  'pages.mediaFolders.update': (ctx: CrmContext, input: { id: string; data: UpdateFolderInput }) =>
    library.mediaFolders(ctx).update(input),
  'pages.mediaFolders.delete': (ctx: CrmContext, input: { id: string; mode: 'empty' | 'move_to_parent' }) =>
    library.mediaFolders(ctx).delete(input),
  'pages.mediaFolders.moveItems': (ctx: CrmContext, input: MoveFolderItemsInput) =>
    library.mediaFolders(ctx).moveItems(input),
} satisfies Record<string, (ctx: CrmContext, input: never) => unknown>;
