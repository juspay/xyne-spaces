import type { DocFields, IndexJob } from '@xyne/orchestrator';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { computeCanvasPermissions, fetchDataBySchema, mapBySchema } from '@/zero/vespa-injection/core/mapper';
import type { VespaPayload } from '@/zero/vespa-injection/core/types';
import type { PlainRow } from './plainSchemas';

/*
 * Files (attachments, knowledge-base items, canvases, RCAs, transcripts), indexed by today's mapper for their sub-app.
 * With client encryption on, rows are read as stored and the mappers build their text behind the encryption service
 * (file and transcript extraction, RCA lines), so the indexer holds ciphertext only. No OCR.
 */

/** A canvas's access list alone, as the file worker refreshes it: no row read, content download, extraction or embedding. */
function isCanvasPermissionsUpdate(job: IndexJob): boolean {
  if (job.jobType !== 'update' || job.app !== SubApp.CANVAS) {
    return false;
  }
  return job.fields?.length === 1 && job.fields[0] === 'permissions';
}

export async function fetchFile(job: IndexJob): Promise<DocFields | null> {
  if (isCanvasPermissionsUpdate(job)) {
    return {};
  }
  const row = await fetchDataBySchema(fileSchema, job.docId, job.app as SubApp | undefined);
  if (!row) {
    return null;
  }
  return { row };
}

/**
 * A feed maps the whole document; an update with fields maps it the same way (metadata only when `nameOnly`) and the
 * pipeline keeps just those fields, as the file worker does.
 */
export async function shapeFile(fetched: DocFields, job: IndexJob): Promise<DocFields> {
  if (isCanvasPermissionsUpdate(job)) {
    const permissions = await computeCanvasPermissions(job.docId);
    return { permissions };
  }
  const row = (fetched as PlainRow<VespaPayload>).row;
  const app = job.app as SubApp | undefined;
  const workspaceId = job.workspaceId || undefined;
  const doc = await mapBySchema(fileSchema, row, 'feed', app, workspaceId, job.orgId, job.nameOnly);
  return { ...doc } as DocFields;
}
