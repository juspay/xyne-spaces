import type Bull from 'bull';
import { db } from '@/database/client';
import { asService, asSystem } from './base';
import { forEachWorkspace } from './tenantUtils';

/**
 * Scopes for system sweeps (repeatable jobs that run in no workspace) to queue their per-row work
 * from. A job's scope token is signed for the workspace it is queued from, so a sweep opens the
 * workspace's scope (as a service actor: workspace filter only, no table's per-user ACL) around
 * each add. The work itself runs in the queued job, not in the sweep.
 */

/** A job to queue: Bull's `add(name, data, opts)`, as data. */
export type FanOutJob = { name?: string; data: unknown; opts?: Bull.JobOptions };

function addJob(queue: Bull.Queue, job: FanOutJob): Promise<Bull.Job> {
  const untyped = queue as Bull.Queue<unknown>;
  return job.name === undefined ? untyped.add(job.data, job.opts) : untyped.add(job.name, job.data, job.opts);
}

/**
 * Queues `job` on `queue` from `workspaceId`'s scope as `actorId`. Nothing but the add runs in the scope: the job's
 * parent row is checked against the workspace when it is queued, and the work runs in the job.
 */
export function addJobInWorkspace(queue: Bull.Queue, actorId: string, workspaceId: string, reason: string, job: FanOutJob): Promise<Bull.Job> {
  return asService([], `queue per-workspace work: ${reason}`, actorId, workspaceId, async () => await addJob(queue, job));
}

/**
 * Queues one job on `queue` per workspace, each from that workspace's scope as `actorId`: `jobFor(workspaceId)`
 * names it (null: none for that workspace). A workspace whose add fails is logged and skipped. Returns how many
 * jobs were queued.
 */
export async function addJobInEveryWorkspace(
  queue: Bull.Queue,
  actorId: string,
  reason: string,
  jobFor: (workspaceId: string) => FanOutJob | null,
): Promise<number> {
  const queued = await forEachWorkspace([], `queue per-workspace work: ${reason}`, actorId, async (workspaceId) => {
    const job = jobFor(workspaceId);
    if (!job) return false;
    await addJob(queue, job);
    return true;
  });
  return queued.filter(Boolean).length;
}

/**
 * The workspace of each of these users (users are per workspace), for a sweep that queues per-user work
 * from each user's workspace. Read as system, as the sweep runs in no workspace; only id and workspaceId
 * are read. A user with no row is left out.
 */
export async function findWorkspacesOfUsers(userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await asSystem(['User'], "job fan-out: which workspace each user is in, to queue their work from it (workspaceId only)", async () =>
    await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, workspaceId: true } }),
  );
  return new Map(rows.flatMap((row) => (row.workspaceId ? [[row.id, row.workspaceId] as [string, string]] : [])));
}
