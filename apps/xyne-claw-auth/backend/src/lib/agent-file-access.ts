import { prisma } from "../db.js";
import { isPersonInOrg, type Principal } from "../acl/principal.js";
import { read as readConversation } from "../acl/policies/conversation.js";
import { baseConversationId } from "./conversation-access.js";
import { conversationKind } from "./conversation-kind.js";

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
  if (!thread || conversationKind(thread) !== "thread") return null;
  return { thread, conversationIds: [...new Set([message.conversationId, thread])] };
}

export async function canReadAgentFile(file: AgentFile, p: Principal): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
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
  return readConversation(p, post.thread);
}
