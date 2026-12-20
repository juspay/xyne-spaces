/**
 * Scheduled jobs. A job runs as its owner (ScheduledJob.userId), so only the owner changes what it
 * does. The ScheduledJob scope (acl/models/agent-views.ts) already limits a person to their own
 * jobs; a view beyond them is opened per request (addGrant), never by the scope.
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
import { addGrant, isPerson, type PersonPrincipal, type Principal } from "../principal.js";
import { edit, invoke, ownRun } from "./agent.js";
import { agentAdmin } from "./org.js";

function find(id: string) {
  return prisma.scheduledJob.findUnique({ where: { id }, select: { agentSlug: true } });
}

/** The slugs of the person's org's agents they own or edit. */
async function editableSlugs(p: PersonPrincipal, orgId: string): Promise<string[]> {
  const ids = [...p.ids];
  const shares = await prisma.agentShare.findMany({ where: { userId: { in: ids }, role: { in: ["EDITOR", "CONTRIBUTOR"] } }, select: { agentId: true } });
  const rows = await prisma.agent.findMany({
    where: { orgId, OR: [{ ownerUserId: { in: ids } }, { id: { in: shares.map((s) => s.agentId) } }] },
    select: { slug: true },
  });
  return rows.map((r) => r.slug);
}

export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  const job = await find(id);
  return !!job && (p.kind !== "run" || job.agentSlug === p.agentSlug);
}

export async function control(p: Principal, id: string): Promise<boolean> {
  if (await own(p, id)) return true;
  if (p.kind !== "user" || !p.orgId || !(await agentAdmin(p))) return false;
  addGrant("ScheduledJob", { id, orgId: p.orgId });
  return !!(await find(id));
}

export async function view(p: Principal, id: string): Promise<boolean> {
  if (await control(p, id)) return true;
  if (p.kind !== "user" || !p.orgId) return false;
  const slugs = await editableSlugs(p, p.orgId);
  if (slugs.length === 0) return false;
  addGrant("ScheduledJob", { id, orgId: p.orgId, agentSlug: { in: slugs } }, { read: true });
  return !!(await find(id));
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
  return p.kind === "run" ? ownRun(p, slug) : invoke(p, slug);
}
