/**
 * Subagents, by name in the principal's own org. Custom subagents are visible to everyone in their
 * org; built-ins (xyne-claw-shared SUBAGENT_DEFINITIONS) to everyone. Changing one, or reading its
 * review samples, is for its editors.
 *
 *   see      a built-in, or a custom subagent of the person's org
 *   edit     a custom subagent the person created, holds an EDITOR share on, or an agent admin of
 *            the org (built-ins can't be edited)
 *   review   a fast-subagent review sample of the org whose subagent the person may edit, or any
 *            sample of the org for an agent admin
 */
import { SUBAGENT_DEFINITIONS } from "xyne-claw-shared";
import { prisma } from "../../db.js";
import { isAgentAdmin } from "../../middleware/agent-acl.js";
import { isPerson, type Principal } from "../principal.js";

export function isBuiltin(name: string): boolean {
  return SUBAGENT_DEFINITIONS.some((d) => d.name === name);
}

async function agentAdmin(p: Principal): Promise<boolean> {
  return isPerson(p) && !!p.orgId && isAgentAdmin(p.userId, p.orgId);
}

export async function see(p: Principal, name: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  if (isBuiltin(name)) return true;
  return !!(await prisma.subagentDefinition.findUnique({ where: { orgId_name: { orgId: p.orgId, name } }, select: { id: true } }));
}

export async function edit(p: Principal, name: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId || isBuiltin(name)) return false;
  const ids = [...p.ids];
  const row = await prisma.subagentDefinition.findUnique({
    where: { orgId_name: { orgId: p.orgId, name } },
    select: { createdByUserId: true, shares: { where: { userId: { in: ids }, role: "EDITOR" }, select: { userId: true } } },
  });
  if (!row) return false;
  if ((row.createdByUserId && ids.includes(row.createdByUserId)) || row.shares.length > 0) return true;
  return agentAdmin(p);
}

/** Read or judge the review samples of subagent `name` (an agent admin: of any subagent). */
export async function reviewSubagent(p: Principal, name: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  if (await agentAdmin(p)) return true;
  return edit(p, name);
}

export async function review(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  const sample = await prisma.xorReviewSample.findFirst({ where: { id, orgId: p.orgId }, select: { subagentName: true } });
  return !!sample && reviewSubagent(p, sample.subagentName);
}

/** The fast-subagent review queue with no subagent named: agent admins only. */
export async function reviewAll(p: Principal): Promise<boolean> {
  return agentAdmin(p);
}

/** A fast-subagent alert of the person's org. */
export async function alert(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  return !!(await prisma.fastSubagentAlert.findFirst({ where: { id, orgId: p.orgId }, select: { id: true } }));
}
