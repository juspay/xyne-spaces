/**
 * Skills, by slug in the principal's own org. A personal skill is its owner's; a global one is
 * the org's. A skill the person may not read is not found, the same as one that doesn't exist.
 *
 *   read           global, the person owns it, or an agent admin of the org
 *   edit           the person owns it, or an agent admin of the org
 *   own            the person owns it
 *   updateRequest  a skill_update request of the org (who may decide it is checked against the
 *                  live skill by resolveSkillUpdateRequest)
 */
import { prisma } from "../../db.js";
import { isAgentAdmin } from "../../middleware/agent-acl.js";
import { isPerson, type Principal } from "../principal.js";

async function skillOf(p: Principal, slug: string) {
  if (!isPerson(p) || !p.orgId) return null;
  return prisma.skill.findUnique({ where: { orgId_slug: { orgId: p.orgId, slug } }, select: { scope: true, ownerUserId: true } });
}

async function agentAdmin(p: Principal): Promise<boolean> {
  return isPerson(p) && !!p.orgId && isAgentAdmin(p.userId, p.orgId);
}

function owns(p: Principal, ownerUserId: string | null): boolean {
  return isPerson(p) && !!ownerUserId && p.ids.includes(ownerUserId);
}

/** Whether a loaded skill row is readable by `p` (for code that already holds the row). */
export async function canRead(p: Principal, skill: { scope: string; ownerUserId: string | null }): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  return skill.scope === "global" || owns(p, skill.ownerUserId) || agentAdmin(p);
}

export async function read(p: Principal, slug: string): Promise<boolean> {
  const skill = await skillOf(p, slug);
  return !!skill && canRead(p, skill);
}

export async function edit(p: Principal, slug: string): Promise<boolean> {
  const skill = await skillOf(p, slug);
  return !!skill && (owns(p, skill.ownerUserId) || agentAdmin(p));
}

export async function own(p: Principal, slug: string): Promise<boolean> {
  const skill = await skillOf(p, slug);
  return !!skill && owns(p, skill.ownerUserId);
}

/** An admin-only route on a skill of the org (promote, demote). */
export async function administer(p: Principal, slug: string): Promise<boolean> {
  return !!(await skillOf(p, slug)) && agentAdmin(p);
}

export async function updateRequest(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  return !!(await prisma.agentRequest.findFirst({ where: { id, orgId: p.orgId, requestType: "skill_update" }, select: { id: true } }));
}
