/**
 * Which memory bank serves an agent or a user. Bank ids are built in
 * xyne-claw-shared; this adds the two lookups that need claw-auth's database:
 * a user's org (their personal bank lives there) and an agent's id from its
 * slug (agent banks are keyed by id, so a rename never orphans one).
 *
 * Both are read on every call (unique-index reads), so claw-auth and the
 * runtime always resolve the same bank.
 */

import { agentBankId, isDigitalTwinAgent, userBankId, type MemoryScope } from "xyne-claw-shared";
import { prisma } from "../db.js";

/** An agent as the slug, or as the row when the caller already has its id. */
export type AgentRef = string | { slug: string; id: string };

/** The org a claw user belongs to (User.orgId). */
async function orgIdForUser(userId: string): Promise<string> {
  const row = await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } });
  if (!row) throw new Error(`user ${userId} not found`);
  return row.orgId;
}

/** An agent's immutable id from its org-scoped slug. */
async function agentIdForSlug(orgId: string, slug: string): Promise<string> {
  const row = await prisma.agent.findUnique({
    where: { orgId_slug: { orgId, slug } },
    select: { id: true },
  });
  if (!row) throw new Error(`agent ${slug} not found in org ${orgId}`);
  return row.id;
}

function requireOrg(orgId: string | null | undefined): string {
  if (!orgId) throw new Error("orgId is required for an agent's memory bank");
  return orgId;
}

/** One user's personal (Digital Twin) bank, in the user's own org. */
export async function userMemoryBankId(userId: string): Promise<string> {
  return userBankId(await orgIdForUser(userId), userId);
}

/**
 * An agent's bank. The twin has no shared bank: it resolves to `userId`'s
 * personal bank, so a user is required for it.
 */
export async function agentMemoryBankId(
  orgId: string | null | undefined,
  agent: AgentRef,
  userId?: string | null,
): Promise<string> {
  const slug = typeof agent === "string" ? agent : agent.slug;
  if (isDigitalTwinAgent(slug)) {
    if (!userId) throw new Error("a user id is required for the digital twin bank");
    return userMemoryBankId(userId);
  }
  const org = requireOrg(orgId);
  return agentBankId(org, typeof agent === "string" ? await agentIdForSlug(org, slug) : agent.id);
}

/** The ids claw's curator needs to read the same agent bank claw-auth writes. */
export async function memoryScopeFor(orgId: string | null | undefined, agent: AgentRef): Promise<MemoryScope> {
  const org = requireOrg(orgId);
  const agentId = typeof agent === "string" ? await agentIdForSlug(org, agent) : agent.id;
  return { orgId: org, agentId };
}
