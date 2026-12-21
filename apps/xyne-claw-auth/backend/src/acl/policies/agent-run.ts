/**
 * Agent runs (AgentRun rows), by session id. A run's text is its person's; an org view (an agent
 * admin, or an editor of one agent) sees the org's runs as metadata. A view beyond the person's
 * own runs opens them for the request (addGrant). A person's run has the views its person has (an
 * admin's ops agent reads the fleet); an agent-owned run's person is "agent", which is no one's
 * admin or editor.
 *
 *   own          the person's own run (any of their ids), in their org
 *   orgRun       a run in the org, for an agent admin of it
 *   orgView      an agent admin: the org's runs
 *   agentView    the owner, an editor or an agent admin of the agent: that agent's runs in the org
 *   openSessions after the caller's own decision on the agent (a memory batch it may review):
 *                those sessions of that agent in the org
 */
import { prisma } from "../../db.js";
import { addGrant, isPersonInOrg, type Principal } from "../principal.js";
import { edit } from "./agent.js";
import { agentAdmin } from "./org.js";

export async function own(p: Principal, sessionId: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.agentRun.findFirst({ where: { sessionId, orgId: p.orgId, userId: { in: [...p.ids] } }, select: { id: true } }));
}

export async function orgRun(p: Principal, sessionId: string): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId || !(await agentAdmin(p))) return false;
  addGrant("AgentRun", { sessionId, orgId: p.orgId });
  return !!(await prisma.agentRun.findFirst({ where: { sessionId, orgId: p.orgId }, select: { id: true } }));
}

export async function orgView(p: Principal): Promise<boolean> {
  if (!isPersonInOrg(p) || !(await agentAdmin(p))) return false;
  addGrant("AgentRun", { orgId: p.orgId }, { read: true });
  return true;
}

export async function agentView(p: Principal, slug: string): Promise<boolean> {
  if (!isPersonInOrg(p) || !(await edit(p, slug))) return false;
  addGrant("AgentRun", { orgId: p.orgId, agentSlug: slug });
  return true;
}

/** Open these sessions of `slug` in the person's org; the caller has decided they may see them. */
export function openSessions(p: Principal, slug: string, sessionIds: readonly string[]): void {
  if (isPersonInOrg(p)) addGrant("AgentRun", { orgId: p.orgId, agentSlug: slug, sessionId: { in: [...sessionIds] } });
}
