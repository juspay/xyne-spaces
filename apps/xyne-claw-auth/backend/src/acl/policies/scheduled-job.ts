/**
 * Scheduled jobs. A job runs as its owner (ScheduledJob.userId), so only the owner changes what it
 * does. A view beyond the person's own jobs is opened per request (addGrant).
 *
 *   own            the person's job; a run: its own user's job of its own agent
 *   control        own, or an agent admin of the job's org (pause, cancel)
 *   view           control, or the owner or an editor of the job's agent (read only)
 *   agentJobs      every job of one agent, for its owner, an editor or an agent admin (read only)
 *   userJobs       another person's jobs, for an agent admin of their org (read only)
 *   agent          the agent a new job runs: one the person may invoke; a run: its own agent
 */
import { prisma } from "../../db.js";
import { findUserByAnyId, userIdAliasesFor } from "../../lib/users-jit.js";
import { addGrant, isPersonInOrg, memoized, type PersonInOrg, type Principal } from "../principal.js";
import { edit, editableWhere, invoke, ownRun } from "./agent.js";
import { agentAdmin } from "./org.js";

/** The job's row, read once per request (its policies and the delivery target's both need it). */
export function jobOf(id: string) {
  return memoized(`scheduledJob:${id}`, () => prisma.scheduledJob.findUnique({ where: { id }, select: { orgId: true, userId: true, agentSlug: true } }));
}

type JobRow = NonNullable<Awaited<ReturnType<typeof jobOf>>>;

/** The job, in the person's org; `match` narrows it to the ones this decision covers. */
async function find(id: string, orgId: string, match: (job: JobRow) => boolean = () => true): Promise<JobRow | null> {
  const job = await jobOf(id);
  return job && job.orgId === orgId && match(job) ? job : null;
}

/** The slugs of the person's org's agents they own or edit. */
async function editableSlugs(p: PersonInOrg): Promise<string[]> {
  return (await prisma.agent.findMany({ where: editableWhere(p), select: { slug: true } })).map((r) => r.slug);
}

export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  const job = await find(id, p.orgId, (j) => p.ids.includes(j.userId));
  return !!job && (p.kind !== "run" || job.agentSlug === p.agentSlug);
}

export async function control(p: Principal, id: string): Promise<boolean> {
  if (await own(p, id)) return true;
  if (p.kind !== "user" || !p.orgId || !(await agentAdmin(p))) return false;
  addGrant("ScheduledJob", { id, orgId: p.orgId });
  return !!(await find(id, p.orgId));
}

export async function view(p: Principal, id: string): Promise<boolean> {
  if (await control(p, id)) return true;
  if (p.kind !== "user" || !isPersonInOrg(p)) return false;
  const slugs = await editableSlugs(p);
  if (slugs.length === 0) return false;
  addGrant("ScheduledJob", { id, orgId: p.orgId, agentSlug: { in: slugs } }, { read: true });
  return !!(await find(id, p.orgId, (j) => slugs.includes(j.agentSlug)));
}

export async function agentJobs(p: Principal, slug: string): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId || !(await edit(p, slug))) return false;
  addGrant("ScheduledJob", { orgId: p.orgId, agentSlug: slug }, { read: true });
  return true;
}

export async function userJobs(p: Principal, userId: string): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId) return false;
  if (p.ids.includes(userId)) return true;
  if (!(await agentAdmin(p)) || (await findUserByAnyId(userId))?.orgId !== p.orgId) return false;
  addGrant("ScheduledJob", { orgId: p.orgId, userId: { in: await userIdAliasesFor(userId) } }, { read: true });
  return true;
}

export async function agent(p: Principal, slug: string): Promise<boolean> {
  return p.kind === "run" ? ownRun(p, slug) : !!(await invoke(p, slug));
}
