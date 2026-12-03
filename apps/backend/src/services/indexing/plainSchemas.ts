import type { DocFields, IndexJob } from '@xyne/orchestrator';
import { db } from '@/database/client';
import { mapApp, mapCall, mapEmail, mapProject } from '@/zero/vespa-injection/core/mapper';

/*
 * Projects, apps, calls and emails index nothing that needs the plaintext, so there is nothing to keep from the indexer:
 * their fetchers read the row as the Vespa worker does, and their shapers run today's mappers on it, lookups included.
 * An email's one encrypted column, its attachments' originalFilename, is indexed as stored (ciphertext under client
 * encryption), which the Vespa gateway opens like a ticket's description.
 */

/** The row as the Vespa worker reads it, wrapped so the pipeline can tell a missing row (null) from a found one. */
export type PlainRow<T> = { row: T };

/** A found row wrapped for the pipeline; null when there is none. */
function wrapRow<T>(row: T | null): PlainRow<T> | null {
  if (!row) {
    return null;
  }
  return { row };
}

export async function fetchProject(job: IndexJob) {
  const project = await db.project.findUnique({ where: { id: job.docId } });
  return wrapRow(project);
}

export async function fetchApp(job: IndexJob) {
  const app = await db.apps.findUnique({ where: { id: job.docId } });
  return wrapRow(app);
}

export async function fetchCall(job: IndexJob) {
  const call = await db.call.findUnique({ where: { id: job.docId } });
  return wrapRow(call);
}

export async function fetchEmail(job: IndexJob) {
  const email = await db.email.findUnique({ where: { id: job.docId } });
  return wrapRow(email);
}

type MapperRow<F extends (...args: never[]) => unknown> = Parameters<F>[0];

/** The job's workspace, or undefined when it names none, as the Vespa worker passes it to the mappers. */
function jobWorkspace(job: IndexJob): string | undefined {
  return job.workspaceId || undefined;
}

export async function shapeProject(fetched: DocFields, job: IndexJob): Promise<DocFields> {
  const project = (fetched as PlainRow<MapperRow<typeof mapProject>>).row;
  const doc = await mapProject(project, jobWorkspace(job), job.orgId);
  return { ...doc } as DocFields;
}

export async function shapeApp(fetched: DocFields): Promise<DocFields> {
  const app = (fetched as PlainRow<MapperRow<typeof mapApp>>).row;
  const doc = await mapApp(app);
  return { ...doc } as DocFields;
}

export async function shapeCall(fetched: DocFields, job: IndexJob): Promise<DocFields> {
  const call = (fetched as PlainRow<MapperRow<typeof mapCall>>).row;
  const doc = await mapCall(call, jobWorkspace(job), job.orgId);
  return { ...doc } as DocFields;
}

export async function shapeEmail(fetched: DocFields, job: IndexJob): Promise<DocFields> {
  const email = (fetched as PlainRow<MapperRow<typeof mapEmail>>).row;
  const doc = await mapEmail(email, jobWorkspace(job), job.orgId);
  return { ...doc } as DocFields;
}
