import type { IndexJob } from '@xyne/orchestrator';
import { db } from '@/database/client';
import { mapApp, mapCall, mapEmail, mapProject } from '@/zero/vespa-injection/core/mapper';
import type { Prebuilt } from './documentBuild';

/*
 * Projects, apps, calls and emails index nothing that needs the plaintext, so there is nothing to keep from the indexer:
 * their fetchers read the row and run today's mappers on it, lookups included, as the Vespa worker does, and the
 * document goes on as it is. An email's one encrypted column, its attachments' originalFilename, is indexed as stored
 * (ciphertext under client encryption), which the Vespa gateway opens like a ticket's description.
 */

/** The job's workspace, or undefined when it names none, as the Vespa worker passes it to the mappers. */
function jobWorkspace(job: IndexJob): string | undefined {
  return job.workspaceId || undefined;
}

function prebuilt(doc: object): Prebuilt {
  return { doc: { ...doc } };
}

export async function fetchProject(job: IndexJob): Promise<Prebuilt | null> {
  const project = await db.project.findUnique({ where: { id: job.docId } });
  if (!project) {
    return null;
  }
  // The mapper takes Zero's row type; Prisma's Dates are read by toTimestamp alike.
  const row = project as unknown as Parameters<typeof mapProject>[0];
  return prebuilt(await mapProject(row, jobWorkspace(job), job.orgId));
}

export async function fetchApp(job: IndexJob): Promise<Prebuilt | null> {
  const app = await db.apps.findUnique({ where: { id: job.docId } });
  if (!app) {
    return null;
  }
  return prebuilt(await mapApp(app));
}

export async function fetchCall(job: IndexJob): Promise<Prebuilt | null> {
  const call = await db.call.findUnique({ where: { id: job.docId } });
  if (!call) {
    return null;
  }
  return prebuilt(await mapCall(call, jobWorkspace(job), job.orgId));
}

export async function fetchEmail(job: IndexJob): Promise<Prebuilt | null> {
  const email = await db.email.findUnique({ where: { id: job.docId } });
  if (!email) {
    return null;
  }
  return prebuilt(await mapEmail(email, jobWorkspace(job), job.orgId));
}
