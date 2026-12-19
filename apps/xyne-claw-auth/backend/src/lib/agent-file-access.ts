import type { Request } from "express";
import { prisma } from "../db.js";
import { getRequesterAliases, matchesAuthenticatedUserId, spacesUserIdOf } from "../middleware/pin-user-id-param.js";
import { baseConversationId } from "./conversation-access.js";
import { canReadConversation } from "./conversation-artifacts.js";
import { isChatConversation, isDirectChatConversation } from "./conversation-kind.js";

const PRIVATE_DRAFT_AGENT = "digital-twin";

export interface AgentFile {
  id: string;
  chatMessageId: string | null;
  uploaderUserId: string;
}

async function threadOfPublicPost(file: AgentFile): Promise<{ thread: string; conversationIds: string[] } | null> {
  if (!file.chatMessageId) return null;
  const message = await prisma.chatMessage.findUnique({
    where: { id: file.chatMessageId },
    select: { conversationId: true, agentSlug: true, role: true },
  });
  if (!message || message.role !== "assistant" || message.agentSlug === PRIVATE_DRAFT_AGENT) return null;
  const thread = baseConversationId(message.conversationId);
  if (!thread || !isChatConversation(thread) || isDirectChatConversation(thread)) return null;
  return { thread, conversationIds: [...new Set([message.conversationId, thread])] };
}

export async function canReadAgentFile(
  file: AgentFile,
  readerIds: readonly string[],
  spacesUserId?: string,
): Promise<boolean> {
  if (readerIds.length === 0) return false;
  const post = await threadOfPublicPost(file);
  if (!post) return false;
  const [item, automation] = await Promise.all([
    prisma.conversationArtifact.findFirst({
      where: {
        conversationId: { in: post.conversationIds },
        refService: "CLAW",
        status: { not: "DELETED" },
        createdByUserId: file.uploaderUserId,
        OR: [{ refId: file.id }, { latestVersionRef: file.id }],
      },
      select: { id: true },
    }),
    prisma.agentRun.findFirst({
      where: { chatMessageId: file.chatMessageId, triggerSource: "automation" },
      select: { id: true },
    }),
  ]);
  if (!item || automation) return false;
  return canReadConversation(post.thread, [...readerIds], spacesUserId);
}

export async function mayReadAttachment(req: Request, file: AgentFile): Promise<boolean> {
  if (matchesAuthenticatedUserId(req, file.uploaderUserId)) return true;
  return canReadAgentFile(file, getRequesterAliases(req), spacesUserIdOf(req));
}
