import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { accessibleAnswer, accessibleQuery } from './accessible.js';
import { claw } from './claw/index.js';
import { items } from './items/index.js';

export type { AccessibleNode } from './accessible.js';

// ── Knowledge-base collections (/collections): listing, search, uploads, Drive imports ──
// Files and folders by id are under ./items. Every handler checks the caller's role on the
// root collection itself. Claw's routes are `claw` (/collections/claw/...).

const dateish = z.union([z.date(), z.string()]);
const collectionId = z.object({ collectionId: z.string() });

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

const uploadAnswer = z.object({
  success: z.boolean(),
  uploaded: z.number(),
  failed: z.number(),
  results: z.array(uploadResult),
  errors: z.array(z.object({ fileName: z.string(), error: z.string() })).optional(),
});

// Multipart / JSON fields: the handler validates them itself (uploadFilesSchema) and answers its own 400.
const uploadFields = {
  duplicateStrategy: z.unknown().optional(),
  parentId: z.unknown().optional(),
  sessionId: z.unknown().optional(),
};

/** `/collections`: knowledge-base collections. Key order is the mount order (literal segments before `/:collectionId`). */
export const collections = route('/collections', {
  /** Root collections the caller can access; `includeItems=1|true` adds the folder/file trees. */
  accessible: {
    method: 'GET',
    path: '/accessible',
    query: accessibleQuery,
    response: accessibleAnswer,
  },
  claw,
  items,
  /** Files in the collection whose name contains `query` (the handler requires it). */
  search: {
    method: 'GET',
    path: '/:collectionId/search',
    params: collectionId,
    query: z.object({ query: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), items: z.array(searchItem), query: z.string() }),
  },
  /** `search` with `query` in the body, so the words never land in a URL. */
  searchByBody: {
    method: 'POST',
    path: '/:collectionId/search',
    params: collectionId,
    body: z.object({ query: z.unknown().optional() }),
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
    response: uploadAnswer,
  },
  /**
   * Uploads .txt and .md files (at most 1 MB each) into the caller's own Brain, under sources/uploads; anything else is refused and
   * named in `errors`. A route of its own because the browser encrypts its files (`upload` is one of PLAINTEXT_FILE_ROUTES).
   */
  uploadToBrain: {
    method: 'POST',
    path: '/:collectionId/brain-upload',
    params: collectionId,
    body: z.object({ ...uploadFields, paths: z.unknown().optional() }),
    response: uploadAnswer,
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
