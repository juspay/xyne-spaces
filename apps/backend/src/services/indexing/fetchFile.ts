import type { DocFields, IndexJob } from '@xyne/orchestrator';
import { SubApp, fileSchema, type VespaFileDocument } from '@/vespa/src/types';
import {
  computeCanvasPermissions,
  computeCollectionFileAccess,
  fetchDataBySchema,
  mapFilePartsBySubApp,
} from '@/zero/vespa-injection/core/mapper';
import { isAccessUpdate } from '@/zero/vespa-injection/core/accessUpdate';
import type { FileParts } from './fileContent';

/*
 * Files (attachments, knowledge-base items, canvases, RCAs, transcripts): the document's database part, mapped by
 * today's mapper for their sub-app (metadata only when `nameOnly`). Its content (storage, the encryption service) is
 * only named here and fetched when the document is built (documentBuild, fileContent), so with client encryption on the
 * indexer holds ciphertext only. No OCR.
 */

/** An update with fields is mapped as a feed would be; the pipeline keeps just those fields, as the file worker does. */
export async function fetchFile(job: IndexJob): Promise<DocFields | null> {
  // Who may find the file, alone, as the file worker refreshes it: no content download, extraction or embedding.
  if (job.app === SubApp.CANVAS && job.jobType === 'update' && job.fields?.length === 1 && job.fields[0] === 'permissions') {
    // The canvas row is read first: the access list is that of a canvas of the job's workspace.
    const canvas = await fetchDataBySchema(fileSchema, job.docId, SubApp.CANVAS);
    if (!canvas) {
      return null;
    }
    const permissions = await computeCanvasPermissions(job.docId);
    const parts: FileParts = { doc: { permissions } as unknown as VespaFileDocument };
    return parts as unknown as DocFields;
  }
  if (job.app === SubApp.COLLECTIONS && isAccessUpdate(job)) {
    // The file's row is read first: its access is that of its root collection, and the write goes to its workspace.
    const item = (await fetchDataBySchema(fileSchema, job.docId, SubApp.COLLECTIONS)) as { rootCollectionId: string; workspaceId?: string | null } | null;
    if (!item) {
      return null;
    }
    const access = await computeCollectionFileAccess(item);
    if (!access) {
      return null;
    }
    const doc = { ...access, ...(item.workspaceId ? { workspaceId: item.workspaceId } : {}) };
    const parts: FileParts = { doc: doc as unknown as VespaFileDocument };
    return parts as unknown as DocFields;
  }
  const row = await fetchDataBySchema(fileSchema, job.docId, job.app as SubApp | undefined);
  if (!row) {
    return null;
  }
  const app = job.app as SubApp;
  const workspaceId = job.workspaceId || undefined;
  const parts = await mapFilePartsBySubApp(app, row, workspaceId, job.orgId, job.nameOnly);
  return parts as unknown as DocFields;
}
