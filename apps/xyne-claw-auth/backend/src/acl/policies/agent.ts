/**
 * Agents: who may see, call, edit or administer one, by slug in the principal's own org. Every
 * route that names an agent checks one of these (acl/guard.ts), with all of the person's ids
 * (canonical, Spaces, workspace aliases), not one.
 *
 *   see       it's org-global, the person owns it or it's shared with them, they're an agent
 *             admin of the org, or the principal is a run of it (an agent-owned run, whose person
 *             is "agent", so sees the org's global agents and itself); `seen` passes with its row
 *   invoke    see, and the agent's privacy whitelist admits them; a person passes with the agent's row
 *   edit      the owner, an EDITOR or CONTRIBUTOR share, or an agent admin of the org
 *   ownRun    a run acting for this same agent
 *   orgAgent  an agent of the person's org, by its id
 *   callee    a delegation's callee: the run's own agent, or one it may call for the run's person
 *   exportOf  a session export: the agent's config (prompt, skills) goes only to those who may edit it
 */
import type { Agent, Prisma } from "@prisma/client";
import type { Request } from "express";
import { isAgentInvocableBy } from "xyne-claw-shared";
import { prisma } from "../../db.js";
import { resolveCallableAgentSpecForOrchestratorCall } from "../../lib/callable-agent-resolver.js";
import { agentVisibleToUser } from "../../repositories/agentRepository.js";
import type { Verdict } from "../guard.js";
import { isPersonInOrg, type PersonInOrg, type Principal } from "../principal.js";
import { agentAdmin } from "./org.js";

async function visibleAgent(p: Principal, slug: string): Promise<Agent | null> {
  if (!isPersonInOrg(p)) return null;
  return prisma.agent.findFirst({ where: { orgId: p.orgId, slug, ...agentVisibleToUser(p.ids) } });
}

async function exists(p: Principal, slug: string): Promise<boolean> {
  return isPersonInOrg(p) && !!(await prisma.agent.findUnique({ where: { orgId_slug: { orgId: p.orgId, slug } }, select: { id: true } }));
}

function orgAgentBySlug(p: PersonInOrg, slug: string): Promise<Agent | null> {
  return prisma.agent.findUnique({ where: { orgId_slug: { orgId: p.orgId, slug } } });
}

/** The agents of the person's org they own or hold an EDITOR or CONTRIBUTOR share on. */
export function editableWhere(p: PersonInOrg): Prisma.AgentWhereInput {
  const ids = [...p.ids];
  return { orgId: p.orgId, OR: [{ ownerUserId: { in: ids } }, { shares: { some: { userId: { in: ids }, role: { in: ["EDITOR", "CONTRIBUTOR"] } } } }] };
}

export async function see(p: Principal, slug: string): Promise<boolean> {
  return !!(await seen(p, slug));
}

/** see, passing with the agent's row (for a handler that runs it: checked()). */
export async function seen(p: Principal, slug: string): Promise<Verdict<Agent>> {
  if (!isPersonInOrg(p)) return false;
  const visible = ownRun(p, slug) ? null : await visibleAgent(p, slug);
  const agent = visible ?? (ownRun(p, slug) || (await agentAdmin(p)) ? await orgAgentBySlug(p, slug) : null);
  return agent ? { ok: true, value: agent } : false;
}

export async function invoke(p: Principal, slug: string): Promise<Verdict<Agent>> {
  if (p.kind === "run") return p.agentSlug === slug || see(p, slug);
  const agent = await visibleAgent(p, slug);
  if (!agent || !isPersonInOrg(p)) return false;
  return p.ids.some((id) => isAgentInvocableBy(agent.config as Record<string, unknown> | null, id)) && { ok: true, value: agent };
}

export async function edit(p: Principal, slug: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  if (await prisma.agent.findFirst({ where: { slug, ...editableWhere(p) }, select: { id: true } })) return true;
  return (await agentAdmin(p)) && exists(p, slug);
}

/** A run of this same agent (its session token names the agent). */
export function ownRun(p: Principal, slug: string): boolean {
  return p.kind === "run" && p.agentSlug === slug;
}

export async function orgAgent(p: Principal, agentId: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.agent.findFirst({ where: { id: agentId, orgId: p.orgId }, select: { id: true } }));
}

/** The resolution callable-agent-spec makes for a call-agent tool call. */
export async function callee(p: Principal, slug: string): Promise<boolean> {
  if (p.kind !== "run" || !p.agentSlug) return false;
  if (p.agentSlug === slug) return true;
  const resolved = await resolveCallableAgentSpecForOrchestratorCall(prisma, { callerSlug: p.agentSlug, calleeSlug: slug, userId: p.userId });
  return !("error" in resolved);
}

export async function exportOf(p: Principal, slug: string, req: Request): Promise<boolean> {
  return req.query["format"] === "claude-project" ? edit(p, slug) : see(p, slug);
}
