import { route } from '../../../core/api-route.js';
import { unreadableString, type UnreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';
import { claw } from './claw/index.js';
import { items } from './items/index.js';

// ── Knowledge-base collections (/collections): listing, search, uploads, Drive imports ──
// Files and folders by id are under ./items. Every handler checks the caller's role on the
// root collection itself.

const dateish = z.union([z.date(), z.string()]);
const collectionId = z.object({ collectionId: z.string() });

const accessibleItem = z.object({
  id: z.string(),
  name: z.string(),
  itemType: z.literal('file'),
  fileId: z.string(),
  ingestionStatus: z.string(),
  createdAt: dateish,
  updatedAt: dateish,
});

export type AccessibleNode = {
  id: string;
  name: string;
  description: UnreadableString | null;
  isPrivate: boolean;
  ownerId: string;
  scopeType: string;
  scopeId: string;
  parentId: string | null;
  rootCollectionId: string | null;
  effectiveRole: string;
  channelName?: string;
  projectId?: string;
  projectName?: string;
  children?: AccessibleNode[];
  items?: z.infer<typeof accessibleItem>[];
};

/**
 * A root collection (or, with includeItems, a sub-folder) the caller can access. A plain object,
 * not z.lazy, so the response boundary finds the sealed `description` (it does not look into
 * z.lazy); only `children` recurse.
 */
const accessibleNode: z.ZodType<AccessibleNode, unknown> = z.object({
  id: z.string(),
  name: z.string(),
  description: unreadableString().nullable(),
  isPrivate: z.boolean(),
  ownerId: z.string(),
  scopeType: z.string(),
  scopeId: z.string(),
  parentId: z.string().nullable(),
  rootCollectionId: z.string().nullable(),
  effectiveRole: z.string(),
  channelName: z.string().optional(),
  projectId: z.string().optional(),
  projectName: z.string().optional(),
  children: z.array(z.lazy(() => accessibleNode)).optional(),
  items: z.array(accessibleItem).optional(),
});

const searchItem = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: dateish,
  updatedAt: dateish,
  ingestionStatus: z.string(),
  collectionId: z.string(),
  itemType: z.enum(['folder', 'file']),
  fileSize: z.string().nullable(),
  mimeType: z.string().nullable(),
});

const uploadResult = z.union([
  z.object({ fileName: z.string(), status: z.literal('skipped'), reason: z.string() }),
  z.object({ fileName: z.string(), itemId: z.string(), status: z.string(), size: z.number(), mimeType: z.string() }),
]);

// Multipart / JSON fields: the handler validates them itself (uploadFilesSchema) and answers its own 400.
const uploadFields = {
  duplicateStrategy: z.unknown().optional(),
  parentId: z.unknown().optional(),
  sessionId: z.unknown().optional(),
};

/** `/collections`: knowledge-base collections. Key order is the mount order (literal segments before `/:collectionId`). */
export const collections = route('/collections', {
  /** Claw's reads (`/claw/...`), before anything a `:param` path could capture. */
  claw,
  /** Root collections the caller can access; `includeItems=1|true` adds the folder/file trees. */
  accessible: {
    method: 'GET',
    path: '/accessible',
    query: z.object({
      includeItems: z.unknown().optional(),
      scopeType: z.unknown().optional(),
      scopeId: z.unknown().optional(),
    }),
    response: z.object({ success: z.literal(true), collections: z.array(accessibleNode) }),
  },
  items,
  /** Files in the collection whose name contains `query` (the handler requires it). */
  search: {
    method: 'GET',
    path: '/:collectionId/search',
    params: collectionId,
    query: z.object({ query: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), items: z.array(searchItem), query: z.string() }),
  },
  /**
   * Uploads files (multipart `files`, up to 50; ZIPs are extracted). `paths` is a JSON array of
   * each file's folder path. Answers 500 with this same shape when every file failed.
   */
  upload: {
    method: 'POST',
    path: '/:collectionId/upload',
    params: collectionId,
    body: z.object({ ...uploadFields, paths: z.unknown().optional() }),
    response: z.object({
      success: z.boolean(),
      uploaded: z.number(),
      failed: z.number(),
      results: z.array(uploadResult),
      errors: z.array(z.object({ fileName: z.string(), error: z.string() })).optional(),
    }),
  },
  /** Starts a background Google Drive import (202 with a sessionId; 200 with a null one when there is nothing to import). */
  uploadDriveLink: {
    method: 'POST',
    path: '/:collectionId/upload-drive-link',
    params: collectionId,
    body: z.object({ ...uploadFields, driveUrl: z.unknown().optional() }),
    response: z.object({
      sessionId: z.string().nullable(),
      total: z.number(),
      files: z.array(z.object({ name: z.string() })),
    }),
  },
  /** A Drive import's progress (the importing user only). */
  driveImportStatus: {
    method: 'GET',
    path: '/:collectionId/drive-import/:sessionId',
    params: z.object({ collectionId: z.string(), sessionId: z.string() }),
    response: z.object({
      collectionId: z.string(),
      userId: z.string(),
      total: z.number(),
      processed: z.number(),
      done: z.boolean(),
      needsDriveAuth: z.boolean().optional(),
      files: z.array(
        z.object({
          name: z.string(),
          status: z.enum(['pending', 'uploaded', 'skipped', 'failed']),
          error: z.string().optional(),
        }),
      ),
    }),
  },
});
