/**
 * Digital twin: a person's twin rows (UserMemoryCandidate, DigitalTwinPipelineEvent, Twin*) are
 * theirs alone (acl/models/memory.ts). An org admin turns twins on and off for people in their own
 * org and reads the org's reply metrics, never anyone's memories.
 *
 *   candidate, pipelineEvent   the person's own row (the backstop finds no one else's)
 *   ownFile                    a memory-file name: the service keys it on the person, so any person
 *   orgUser                    a person in the admin's own org (canonical or Spaces id)
 *   orgReplyMetrics            an org admin; opens the reply, gate and behaviour rows of their org's people
 */
import { prisma } from "../../db.js";
import { resolveCanonicalUserIdOrSelf } from "../../lib/users-jit.js";
import { addGrant, isPerson, type Principal } from "../principal.js";
import * as org from "./org.js";

export async function candidate(p: Principal, id: string): Promise<boolean> {
  return p.kind === "user" && !!(await prisma.userMemoryCandidate.findUnique({ where: { id }, select: { id: true } }));
}

export async function pipelineEvent(p: Principal, id: string): Promise<boolean> {
  return p.kind === "user" && !!(await prisma.digitalTwinPipelineEvent.findUnique({ where: { id }, select: { id: true } }));
}

export function ownFile(p: Principal): boolean {
  return p.kind === "user" && !!p.orgId;
}

export async function orgUser(p: Principal, userId: string): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId) return false;
  const id = await resolveCanonicalUserIdOrSelf(userId);
  return !!(await prisma.user.findFirst({ where: { id, orgId: p.orgId }, select: { id: true } }));
}

const REPLY_METRIC_MODELS = ["TwinResponseFeedback", "DigitalTwinPipelineEvent", "TwinBehaviorSignal"] as const;

export async function orgReplyMetrics(p: Principal): Promise<boolean> {
  if (!isPerson(p) || !p.orgId || !(await org.admin(p))) return false;
  const people = await prisma.user.findMany({ where: { orgId: p.orgId }, select: { id: true } });
  const where = { userId: { in: people.map((u) => u.id) } };
  for (const model of REPLY_METRIC_MODELS) addGrant(model, where, { read: true });
  return true;
}
