import { route } from '../../../../../core/api-route.js';
import { z } from 'zod';
// import { unreadableFile } from '../../../../../core/unreadable-file.js'; (the versions upload is commented out)

// ── A collection file's version history (/collections/items/:itemId/versions) ──

const itemId = z.object({ itemId: z.string() });
const itemAndVersion = z.object({ itemId: z.string(), versionId: z.string() });
const versionNumber = z.object({ success: z.literal(true), versionNumber: z.number() });

const version = z.object({
  id: z.string(),
  fileId: z.string(),
  versionNumber: z.number(),
  mimeType: z.string().nullable(),
  fileSize: z.string().nullable(),
  uploadedById: z.string().nullable(),
  createdAt: z.string(),
  isCurrent: z.boolean(),
});

/** `/collections/items/:itemId/versions`: upload (multipart `file`), list, restore and download versions. Key order is the mount order. */
export const versions = route('/:itemId/versions', {
  // /** Uploads a new version (multipart, one `file`; no text fields). Editors and owners only. */
  // upload: {
    // method: 'POST',
    // path: '',
    // params: itemId,
    // body: z.object({ file: unreadableFile() }),
    // response: versionNumber,
  // },
  list: {
    method: 'GET',
    path: '',
    params: itemId,
    response: z.object({ success: z.literal(true), versions: z.array(version) }),
  },
  /** Makes an older version the latest again. Editors and owners only. */
  restore: {
    method: 'POST',
    path: '/:versionId/restore',
    params: itemAndVersion,
    response: versionNumber,
  },
  /** The version's bytes, as an attachment. */
  download: {
    method: 'GET',
    path: '/:versionId/download',
    params: itemAndVersion,
    response: z.never(),
    file: true,
  },
});
