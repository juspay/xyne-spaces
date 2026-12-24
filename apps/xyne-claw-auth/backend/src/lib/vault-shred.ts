/**
 * Deleting a conversation also deletes its keys at the vault (xyne-claw-encryption `POST
 * /v1/shred`, envelope version 2): one key per agent that answered in it, so its sealed
 * history, references and transcript never open again, wherever copies of the ciphertext are.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { agentRepository } from "../repositories/agentRepository.js";
import { userIdFilter } from "../repositories/userIdFilter.js";
import { runEncryptionScopeToken } from "./encryption-scope-token.js";
import { shredKey } from "./data-plane.js";

const log = createLogger("vault-shred");

/** The agents that answered in `conversationId` for these user ids: read before the rows go. */
export async function conversationAgents(userIds: string[], conversationId: string): Promise<string[]> {
  const rows = await prisma.chatMessage.findMany({ where: { ...userIdFilter(userIds), conversationId }, select: { agentSlug: true }, distinct: ["agentSlug"] });
  return rows.map((r) => r.agentSlug).filter((s): s is string => typeof s === "string" && s.length > 0);
}

/** Shred the conversation's key for each of `agentSlugs`, as `clawUserId` (its owner). */
export async function shredConversation(clawUserId: string, orgId: string | undefined, conversationId: string, agentSlugs: string[], deviceSignature: string): Promise<void> {
  for (const slug of agentSlugs) {
    if (!orgId) throw new Error("Conversation scope unavailable");
    const agent = await agentRepository.findBySlug(slug, orgId);
    if (!agent) {
      log.warn("Conversation agent missing", { orgId, slug, conversationId });
      continue;
    }
    const token = runEncryptionScopeToken({ sessionId: `shred-${randomUUID()}`, orgId, userId: clawUserId, agentId: agent.id, conversationId, ttlSeconds: 120 });
    if (!token) throw new Error("Conversation scope unavailable");
    await shredKey(token, deviceSignature);
  }
}
