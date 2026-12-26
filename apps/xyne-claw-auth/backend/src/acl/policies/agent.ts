/**
 * Agents, by slug: who may see, run or change one. A route names the rule and the guard calls it:
 *
 *   guard({ who: ["user"], params: { slug: agentAcl.invoke } })
 *   → invoke(p, "my-agent")   may this person run this agent?
 *
 *   rule            who passes
 *   see, seen       anyone in the org for a global agent; its owner; anyone it's shared with; an agent
 *                   admin; a run of it
 *   invoke          a person: global, owned or shared, and let in by the agent's privacy list. Being an
 *                   agent admin isn't enough
 *   edit            its owner, an EDITOR or CONTRIBUTOR share, or an agent admin; a built-in agent: an
 *                   agent admin, its model only (lib/built-in-agents.ts)
 *   ownRun          a run of this same agent
 *   orgAgent        anyone in the agent's org (the route adds its own role check)
 *   callee          a run: its own agent, or one that agent may call for the run's person
 *   exportOf        see; edit when the export includes the agent's config
 *
 * Always the caller's own org: the same slug in another org is another agent. A person is matched by
 * all their ids (p.ids), since an old row may hold their Spaces id.
 */
import type { Agent, Prisma } from "@prisma/client";
import type { Request } from "express";
import { isAgentInvocableBy } from "xyne-claw-shared";
import { prisma } from "../../db.js";
import { isBuiltInAgent, mayChangeBuiltIn } from "../../lib/built-in-agents.js";
import { resolveCallableAgentSpecForOrchestratorCall } from "../../lib/callable-agent-resolver.js";
import { agentVisibleToUser } from "../../repositories/agentRepository.js";
import type { Verdict } from "../guard.js";
import { isPersonInOrg, type PersonInOrg, type Principal } from "../principal.js";
import { agentAdmin } from "./org.js";

/** The agent, if it is global, theirs or shared with them. Agent admins get no extra here. */
async function visibleAgent(p: Principal, slug: string): Promise<Agent | null> {
  if (!isPersonInOrg(p)) return null;
  return prisma.agent.findFirst({ where: { orgId: p.orgId, slug, ...agentVisibleToUser(p.ids) } });
}

/** Whether the caller's org has an agent with this slug. */
async function exists(p: Principal, slug: string): Promise<boolean> {
  return isPersonInOrg(p) && !!(await prisma.agent.findUnique({ where: { orgId_slug: { orgId: p.orgId, slug } }, select: { id: true } }));
}

/** The org's agent with this slug, with no check on who asks: only for callers already allowed. */
function orgAgentBySlug(p: PersonInOrg, slug: string): Promise<Agent | null> {
  return prisma.agent.findUnique({ where: { orgId_slug: { orgId: p.orgId, slug } } });
}

/**
 * A query for the agents a person may edit as owner or by an EDITOR or CONTRIBUTOR share. Doesn't
 * cover agent admins.
 */
export function editableWhere(p: PersonInOrg): Prisma.AgentWhereInput {
  const ids = [...p.ids];
  return { orgId: p.orgId, OR: [{ ownerUserId: { in: ids } }, { shares: { some: { userId: { in: ids }, role: { in: ["EDITOR", "CONTRIBUTOR"] } } } }] };
}

/** May `p` see this agent? */
export async function see(p: Principal, slug: string): Promise<boolean> {
  return !!(await seen(p, slug));
}

/** The same as see, and hands the handler the agent's row: checked(req, "slug"). */
export async function seen(p: Principal, slug: string): Promise<Verdict<Agent>> {
  if (!isPersonInOrg(p)) return false;
  // Global, owned or shared first. Otherwise a run of this agent or an agent admin gets it by slug.
  const visible = ownRun(p, slug) ? null : await visibleAgent(p, slug);
  const agent = visible ?? (ownRun(p, slug) || (await agentAdmin(p)) ? await orgAgentBySlug(p, slug) : null);
  return agent ? { ok: true, value: agent } : false;
}

/**
 * May `p` run this agent? For a person, the handler gets the row: checked(req, "slug"). A run passes
 * for its own agent or any it may see; the privacy list isn't checked for a run.
 */
export async function invoke(p: Principal, slug: string): Promise<Verdict<Agent>> {
  if (p.kind === "run") return p.agentSlug === slug || see(p, slug);
  const agent = await visibleAgent(p, slug);
  if (!agent || !isPersonInOrg(p)) return false;
  // They can see it; the agent's privacy list must also let them in.
  return p.ids.some((id) => isAgentInvocableBy(agent.config as Record<string, unknown> | null, id)) && { ok: true, value: agent };
}

/** May `p` change this agent? */
export async function edit(p: Principal, slug: string, req?: Request): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  // A built-in agent is nobody's: an agent admin may set its model, and nothing else about it changes.
  if (isBuiltInAgent(slug)) return mayChangeBuiltIn(req) && (await agentAdmin(p)) && exists(p, slug);
  if (await prisma.agent.findFirst({ where: { slug, ...editableWhere(p) }, select: { id: true } })) return true;
  // Not theirs to edit: an agent admin may edit any agent of the org.
  return (await agentAdmin(p)) && exists(p, slug);
}

/** Is `p` a run of this same agent? Its session token names the agent. */
export function ownRun(p: Principal, slug: string): boolean {
  return p.kind === "run" && p.agentSlug === slug;
}

/** Is this agent, by id, in the caller's org? */
export async function orgAgent(p: Principal, agentId: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.agent.findFirst({ where: { id: agentId, orgId: p.orgId }, select: { id: true } }));
}

/** May this run hand work to agent `slug`? The same decision the call-agent tool gets. */
export async function callee(p: Principal, slug: string): Promise<boolean> {
  if (p.kind !== "run" || !p.agentSlug) return false;
  if (p.agentSlug === slug) return true;
  const resolved = await resolveCallableAgentSpecForOrchestratorCall(prisma, { callerSlug: p.agentSlug, calleeSlug: slug, userId: p.userId });
  return !("error" in resolved);
}

/**
 * May `p` export a session with this agent? The "claude-project" format includes its prompt and
 * skills, so that one needs edit.
 */
export async function exportOf(p: Principal, slug: string, req: Request): Promise<boolean> {
  return req.query["format"] === "claude-project" ? edit(p, slug) : see(p, slug);
}
