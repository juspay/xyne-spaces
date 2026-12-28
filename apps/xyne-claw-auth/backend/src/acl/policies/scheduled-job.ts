/**
 * Scheduled jobs, by id. A job runs as the person who owns it.
 *
 *   guard({ who: ["user", "run"], params: { id: job.control } })
 *   → control(p, "job-1")   may this person pause or cancel this job?
 *
 *   rule        what for                    who passes
 *   own         changing what it does       its owner; a run, for its own person's job of its own agent
 *   control     pausing or cancelling       own, or an agent admin
 *   view        looking at it               control, or whoever owns or edits its agent
 *   agentJobs   listing an agent's jobs     whoever may edit the agent
 *   userJobs    listing a person's jobs     that person, or an agent admin of their org
 *   agent       creating a job              a person who may run the agent; a run, for its own agent
 *
 * A job an agent's own run set up has no person yet: whoever approves it on its card takes it over
 * (`takeOver`, once routes/flow-action.ts has checked they may).
 *
 * Only the owner changes what a job does: it runs as them, so anyone else could act in their name.
 * Rules that let someone reach another person's job also call addGrant, which opens those rows to this
 * request.
 */
import { prisma } from "../../db.js";
import { findUserByAnyId, userIdAliasesFor } from "../../lib/users-jit.js";
import { addGrant, isPersonInOrg, type PersonInOrg, type Principal } from "../principal.js";
import { edit, editableWhere, invoke, ownRun } from "./agent.js";
import { agentAdmin } from "./org.js";

/** The job's row, or null when `p` can't reach it. Not remembered: a rule below may open the row after an earlier one missed it. */
export function jobOf(id: string) {
  return prisma.scheduledJob.findUnique({ where: { id }, select: { orgId: true, userId: true, agentSlug: true } });
}

type JobRow = NonNullable<Awaited<ReturnType<typeof jobOf>>>;

/** The job, if it's in this org and `match` accepts it; else null. */
async function find(id: string, orgId: string, match: (job: JobRow) => boolean = () => true): Promise<JobRow | null> {
  const job = await jobOf(id);
  return job && job.orgId === orgId && match(job) ? job : null;
}

/** The slugs of the agents they own or may edit. */
async function editableSlugs(p: PersonInOrg): Promise<string[]> {
  return (await prisma.agent.findMany({ where: editableWhere(p), select: { slug: true } })).map((r) => r.slug);
}

/** Is this their own job? A run also has to be of the job's agent. */
export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  const job = await find(id, p.orgId, (j) => p.ids.includes(j.userId));
  return !!job && (p.kind !== "run" || job.agentSlug === p.agentSlug);
}

/** May `p` pause or cancel this job? */
export async function control(p: Principal, id: string): Promise<boolean> {
  if (await own(p, id)) return true;
  // Not theirs: only a signed-in agent admin, never a run.
  if (p.kind !== "user" || !p.orgId || !(await agentAdmin(p))) return false;
  addGrant("ScheduledJob", { id, orgId: p.orgId });
  return !!(await find(id, p.orgId));
}

/** Opens a job to the person approving or declining it on its card, which claw-auth sealed for this job. */
export function takeOver(p: PersonInOrg, id: string): void {
  addGrant("ScheduledJob", { id, orgId: p.orgId });
}

/** May `p` look at this job? */
export async function view(p: Principal, id: string): Promise<boolean> {
  if (await control(p, id)) return true;
  if (p.kind !== "user" || !isPersonInOrg(p)) return false;
  // Not theirs to control: they may still look if the job's agent is one they own or edit.
  const slugs = await editableSlugs(p);
  if (slugs.length === 0) return false;
  addGrant("ScheduledJob", { id, orgId: p.orgId, agentSlug: { in: slugs } }, { read: true });
  return !!(await find(id, p.orgId, (j) => slugs.includes(j.agentSlug)));
}

/** May `p` list every job of this agent? Read only. */
export async function agentJobs(p: Principal, slug: string): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId || !(await edit(p, slug))) return false;
  addGrant("ScheduledJob", { orgId: p.orgId, agentSlug: slug }, { read: true });
  return true;
}

/** May `p` list this person's jobs? For someone else's, read only. */
export async function userJobs(p: Principal, userId: string): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId) return false;
  if (p.ids.includes(userId)) return true;
  if (!(await agentAdmin(p)) || (await findUserByAnyId(userId))?.orgId !== p.orgId) return false;
  addGrant("ScheduledJob", { orgId: p.orgId, userId: { in: await userIdAliasesFor(userId) } }, { read: true });
  return true;
}

/** May `p` create a job for this agent? */
export async function agent(p: Principal, slug: string): Promise<boolean> {
  return p.kind === "run" ? ownRun(p, slug) : !!(await invoke(p, slug));
}
