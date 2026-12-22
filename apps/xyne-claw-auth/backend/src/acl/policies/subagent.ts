/**
 * Subagents, by name: helpers an agent can hand part of its work to. Some are built in; an org adds its
 * own (custom).
 *
 *   guard({ who: ["user"], params: { name: subagent.edit } })
 *   → edit(p, "researcher")   may this person change this subagent?
 */
import { SUBAGENT_DEFINITIONS } from "xyne-claw-shared";
import { prisma } from "../../db.js";
import { isPersonInOrg, type Principal } from "../principal.js";
import { agentAdmin } from "./org.js";

/** Is it one that ships with Claw? */
function isBuiltin(name: string): boolean {
  return SUBAGENT_DEFINITIONS.some((d) => d.name === name);
}

/** May `p` see it? Anyone in an org for a built-in; anyone in its org for a custom one. */
export async function see(p: Principal, name: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  if (isBuiltin(name)) return true;
  return !!(await prisma.subagentDefinition.findUnique({ where: { orgId_name: { orgId: p.orgId, name } }, select: { id: true } }));
}

/** May `p` change it? Its creator, an EDITOR share, or an agent admin. Nobody can change a built-in. */
export async function edit(p: Principal, name: string): Promise<boolean> {
  if (!isPersonInOrg(p) || isBuiltin(name)) return false;
  const ids = [...p.ids];
  const row = await prisma.subagentDefinition.findUnique({
    where: { orgId_name: { orgId: p.orgId, name } },
    select: { createdByUserId: true, shares: { where: { userId: { in: ids }, role: "EDITOR" }, select: { userId: true } } },
  });
  if (!row) return false;
  // `shares` holds only this person's EDITOR share, so having any row means they have one.
  if ((row.createdByUserId && ids.includes(row.createdByUserId)) || row.shares.length > 0) return true;
  return agentAdmin(p);
}

/**
 * May `p` review this subagent's work? Whoever may edit it. An agent admin may review any, built-ins
 * too.
 */
export async function reviewSubagent(p: Principal, name: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  if (await agentAdmin(p)) return true;
  return edit(p, name);
}

/** May `p` handle this review sample? Finds its subagent in the caller's org, then asks reviewSubagent. */
export async function review(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  const sample = await prisma.xorReviewSample.findFirst({ where: { id, orgId: p.orgId }, select: { subagentName: true } });
  return !!sample && reviewSubagent(p, sample.subagentName);
}

/** May `p` see the review queue of every subagent? Agent admins only. */
export async function reviewAll(p: Principal): Promise<boolean> {
  return agentAdmin(p);
}

/** Is this alert in the caller's org? Anyone in the org passes. */
export async function alert(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.fastSubagentAlert.findFirst({ where: { id, orgId: p.orgId }, select: { id: true } }));
}
