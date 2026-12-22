import type { DocFields, IndexJob } from '@xyne/orchestrator';
import { SubApp, fileSchema, type VespaFileDocument } from '@/vespa/src/types';
import { computeCanvasPermissions, fetchDataBySchema, mapFilePartsBySubApp } from '@/zero/vespa-injection/core/mapper';
import type { FileParts } from './fileContent';

/*
 * Files (attachments, knowledge-base items, canvases, RCAs, transcripts): the document's database part, mapped by
 * today's mapper for their sub-app (metadata only when `nameOnly`). Its content (storage, the encryption service) is
 * only named here and fetched when the document is built (documentBuild, fileContent), so with client encryption on the
 * indexer holds ciphertext only. No OCR.
 */

/** A canvas's access list alone, as the file worker refreshes it: no content download, extraction or embedding. */
function isCanvasPermissionsUpdate(job: IndexJob): boolean {
  if (job.jobType !== 'update' || job.app !== SubApp.CANVAS) {
    return false;
  }
  return job.fields?.length === 1 && job.fields[0] === 'permissions';
}

/** An update with fields is mapped as a feed would be; the pipeline keeps just those fields, as the file worker does. */
export async function fetchFile(job: IndexJob): Promise<DocFields | null> {
  if (isCanvasPermissionsUpdate(job)) {
    // The canvas row is read first: the access list is that of a canvas of the job's workspace.
    const canvas = await fetchDataBySchema(fileSchema, job.docId, SubApp.CANVAS);
    if (!canvas) {
      return null;
    }
    const permissions = await computeCanvasPermissions(job.docId);
    const parts: FileParts = { doc: { permissions } as unknown as VespaFileDocument };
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
