/**
 * Skills, by slug: instructions an agent can load. A personal skill is one person's; a global one is the
 * whole org's.
 *
 *   guard({ who: ["user"], params: { slug: skillAcl.read } })
 *   → read(p, "my-skill")   may this person read this skill?
 *
 * A skill they may not read looks the same as one that doesn't exist.
 */
import { prisma } from "../../db.js";
import { isPersonInOrg, isSelf, type Principal } from "../principal.js";
import { agentAdmin } from "./org.js";

/** The skill, if it's in the caller's org; else null. */
async function skillOf(p: Principal, slug: string) {
  if (!isPersonInOrg(p)) return null;
  return prisma.skill.findUnique({ where: { orgId_slug: { orgId: p.orgId, slug } }, select: { orgId: true, scope: true, ownerUserId: true } });
}

/** May `p` read this skill, whose row is already loaded? */
export async function canRead(p: Principal, skill: { orgId: string; scope: string; ownerUserId: string | null }): Promise<boolean> {
  if (!isPersonInOrg(p) || skill.orgId !== p.orgId) return false;
  return skill.scope === "global" || isSelf(p, skill.ownerUserId) || agentAdmin(p);
}

/** May `p` read it? Anyone in the org for a global one; else its owner or an agent admin. */
export async function read(p: Principal, slug: string): Promise<boolean> {
  const skill = await skillOf(p, slug);
  return !!skill && canRead(p, skill);
}

/** May `p` change it? An agent admin, or its owner while it is personal: the owner of a global one proposes changes. */
export async function edit(p: Principal, slug: string): Promise<boolean> {
  const skill = await skillOf(p, slug);
  return !!skill && ((skill.scope !== "global" && isSelf(p, skill.ownerUserId)) || agentAdmin(p));
}

/** Is it their own skill? Agent admins don't pass. */
export async function own(p: Principal, slug: string): Promise<boolean> {
  const skill = await skillOf(p, slug);
  return !!skill && isSelf(p, skill.ownerUserId);
}

/** May `p` make it global or personal? Agent admins only. */
export async function administer(p: Principal, slug: string): Promise<boolean> {
  return !!(await skillOf(p, slug)) && agentAdmin(p);
}

/**
 * Is this skill update request in the caller's org? Who may approve it is decided later, against the
 * skill as it is then (resolveSkillUpdateRequest).
 */
export async function updateRequest(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.agentRequest.findFirst({ where: { id, orgId: p.orgId, requestType: "skill_update" }, select: { id: true } }));
}
