/**
 * Digital twins: a person's twin learns from them, so its memories and events are theirs alone.
 *
 *   guard({ who: ["user"], params: { id: twin.candidate } })
 *   → candidate(p, "memory-1")   is this memory about this person?
 *
 * An org admin may switch twins on and off for people in their org, and read reply metrics. They never
 * read anyone's memories.
 */
import { prisma } from "../../db.js";
import { resolveCanonicalUserIdOrSelf } from "../../lib/users-jit.js";
import { addGrant, isPersonInOrg, type Principal } from "../principal.js";
import * as org from "./org.js";

/** Is this suggested memory their own? */
export async function candidate(p: Principal, id: string): Promise<boolean> {
  return p.kind === "user" && !!(await prisma.userMemoryCandidate.findFirst({ where: { id, userId: { in: [...p.ids] } }, select: { id: true } }));
}

/** Is this event of the twin pipeline their own? */
export async function pipelineEvent(p: Principal, id: string): Promise<boolean> {
  return p.kind === "user" && !!(await prisma.digitalTwinPipelineEvent.findFirst({ where: { id, userId: { in: [...p.ids] } }, select: { id: true } }));
}

/**
 * For a memory file named by the caller. Any signed-in person in an org passes: the service looks the
 * name up among that person's own files only.
 */
export function ownFile(p: Principal): boolean {
  return p.kind === "user" && !!p.orgId;
}

/** Is this person, by Claw or Spaces id, in the caller's org? The route adds org.admin. */
export async function orgUser(p: Principal, userId: string): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId) return false;
  const id = await resolveCanonicalUserIdOrSelf(userId);
  return !!(await prisma.user.findFirst({ where: { id, orgId: p.orgId }, select: { id: true } }));
}

/** The tables the reply metrics are counted from. */
const REPLY_METRIC_MODELS = ["TwinResponseFeedback", "DigitalTwinPipelineEvent", "TwinBehaviorSignal"] as const;

/**
 * May `p` read the org's reply metrics? Org admins only. Opens those tables' rows for people of the
 * org, read only.
 */
export async function orgReplyMetrics(p: Principal): Promise<boolean> {
  if (!isPersonInOrg(p) || !(await org.admin(p))) return false;
  const people = await prisma.user.findMany({ where: { orgId: p.orgId }, select: { id: true } });
  const where = { userId: { in: people.map((u) => u.id) } };
  for (const model of REPLY_METRIC_MODELS) addGrant(model, where, { read: true });
  return true;
}
