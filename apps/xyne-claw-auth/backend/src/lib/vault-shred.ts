/**
 * Deleting a conversation also deletes its keys at the vault (xyne-claw-encryption `POST
 * /v1/shred`, envelope version 2): one key per agent that answered in it, so its sealed
 * history, references and transcript never open again, wherever copies of the ciphertext are.
 * What has to go is noted (ConversationKeyDeletion) before the chat's rows go, and tried until the
 * vault has deleted it: at once, then by a timer (queue/key-deletion-sweeper.ts).
 */
import { internalFetch } from "./safe-fetch.js";
import { randomUUID } from "node:crypto";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import type { ConversationKeyDeletion } from "@prisma/client";
import { agentRepository } from "../repositories/agentRepository.js";
import { userIdFilter } from "../repositories/userIdFilter.js";
import { userIdAliasesFor } from "./users-jit.js";
import { ENCRYPTION_SCOPE_TOKEN_HEADER, runEncryptionScopeToken } from "./encryption-scope-token.js";
import { serviceAuthHeaders } from "./service-assertion.js";

const log = createLogger("vault-shred");
const PATH = "/v1/shred";
export const FIRST_RETRY_MS = 60_000;
const LAST_RETRY_MS = 60 * 60_000;

/** The agents that answered in `conversationId` for these user ids: read before the rows go. */
export async function conversationAgents(userIds: string[], conversationId: string): Promise<string[]> {
  const rows = await prisma.chatMessage.findMany({ where: { ...userIdFilter(userIds), conversationId }, select: { agentSlug: true }, distinct: ["agentSlug"] });
  return rows.map((r) => r.agentSlug).filter((s): s is string => typeof s === "string" && s.length > 0);
}

/** Note the conversation's key for each of `agentSlugs`, for `clawUserId` (its owner). Call it before the rows go. */
export async function noteKeyDeletions(clawUserId: string, orgId: string | undefined, conversationId: string, agentSlugs: string[]): Promise<ConversationKeyDeletion[]> {
  const notes: ConversationKeyDeletion[] = [];
  for (const agentSlug of agentSlugs) {
    // The person's own messages name it, so one that isn't shared with them any more counts too.
    const agent = await agentRepository.findBySlug(agentSlug, orgId);
    if (!agent?.orgId) {
      log.warn(`[vault-shred] ${conversationId}: agent=${agentSlug} doesn't exist any more, its key can't be named`);
      continue;
    }
    const key = { orgId: agent.orgId, userId: clawUserId, agentId: agent.id, conversationId };
    // The timer leaves it to the request that deletes the chat for a minute.
    const nextTryAt = new Date(Date.now() + FIRST_RETRY_MS);
    notes.push(await prisma.conversationKeyDeletion.upsert({
      where: { orgId_userId_agentId_conversationId: key },
      create: { ...key, agentSlug, nextTryAt },
      update: { nextTryAt },
    }));
  }
  return notes;
}

/** Delete a noted key, then its note. A key that can't go now is tried again later, for as long as it takes. */
export async function deleteNotedKey(note: ConversationKeyDeletion): Promise<void> {
  const { id, orgId, userId, agentId, agentSlug, conversationId } = note;
  try {
    if (!CONFIG.clawEncryptionUrl) throw new Error("no vault address");
    // The person's own messages are still there: the delete is under way or failed, or they wrote again. The key stays as long.
    if (await prisma.chatMessage.findFirst({ where: { ...userIdFilter(await userIdAliasesFor(userId)), agentSlug, conversationId }, select: { id: true } })) throw new Error("the chat is still there");
    const token = runEncryptionScopeToken({ sessionId: `shred-${randomUUID()}`, orgId, userId, agentId, conversationId, ttlSeconds: 120 });
    if (!token) throw new Error("no scope token");
    const res = await internalFetch(`${CONFIG.clawEncryptionUrl}${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [ENCRYPTION_SCOPE_TOKEN_HEADER]: token, ...serviceAuthHeaders("xyne-claw-encryption", "POST", PATH) },
      body: "{}",
    }, { timeoutMs: 10_000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await prisma.conversationKeyDeletion.deleteMany({ where: { id } });
  } catch (err) {
    log.warn(`[vault-shred] ${conversationId} agent=${agentSlug} attempt=${note.attempts + 1}: ${errMsg(err)}`);
    const wait = Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.min(note.attempts, 10));
    await prisma.conversationKeyDeletion
      .updateMany({ where: { id }, data: { attempts: { increment: 1 }, nextTryAt: new Date(Date.now() + wait) } })
      .catch((e: unknown) => log.warn(`[vault-shred] ${conversationId}: not put back: ${errMsg(e)}`));
  }
}
