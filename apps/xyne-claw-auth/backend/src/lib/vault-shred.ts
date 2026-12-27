/**
 * Deleting a conversation also deletes its keys at the vault (xyne-claw-encryption `POST
 * /v1/shred`, envelope version 2): one key per agent that answered in it, so its sealed
 * history, references and transcript never open again, wherever copies of the ciphertext are.
 * Best effort: a key the vault can't delete now stays, and the rows are gone either way.
 */
import { internalFetch } from "./safe-fetch.js";
import { randomUUID } from "node:crypto";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { agentRepository } from "../repositories/agentRepository.js";
import { userIdFilter } from "../repositories/userIdFilter.js";
import { ENCRYPTION_SCOPE_TOKEN_HEADER, runEncryptionScopeToken } from "./encryption-scope-token.js";
import { serviceAuthHeaders } from "./service-assertion.js";

const log = createLogger("vault-shred");
const PATH = "/v1/shred";

/** The agents that answered in `conversationId` for these user ids: read before the rows go. */
export async function conversationAgents(userIds: string[], conversationId: string): Promise<string[]> {
  const rows = await prisma.chatMessage.findMany({ where: { ...userIdFilter(userIds), conversationId }, select: { agentSlug: true }, distinct: ["agentSlug"] });
  return rows.map((r) => r.agentSlug).filter((s): s is string => typeof s === "string" && s.length > 0);
}

/** Shred the conversation's key for each of `agentSlugs`, as `clawUserId` (its owner). */
export async function shredConversation(clawUserId: string, orgId: string | undefined, conversationId: string, agentSlugs: string[]): Promise<void> {
  if (!CONFIG.clawEncryptionUrl) return;
  for (const slug of agentSlugs) {
    try {
      const agent = await agentRepository.findBySlugVisibleTo(slug, orgId, clawUserId);
      if (!agent?.orgId) continue;
      const token = runEncryptionScopeToken({ sessionId: `shred-${randomUUID()}`, orgId: agent.orgId, userId: clawUserId, agentId: agent.id, conversationId, ttlSeconds: 120 });
      if (!token) continue;
      const requestBody = "{}";
      const res = await internalFetch(`${CONFIG.clawEncryptionUrl}${PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", [ENCRYPTION_SCOPE_TOKEN_HEADER]: token, ...serviceAuthHeaders("xyne-claw-encryption", "POST", PATH, requestBody) },
        body: requestBody,
      }, { timeoutMs: 10_000 });
      if (!res.ok) log.warn(`[vault-shred] ${conversationId} agent=${slug}: HTTP ${res.status}`);
    } catch (err) {
      log.warn(`[vault-shred] ${conversationId} agent=${slug}: ${errMsg(err)}`);
    }
  }
}
