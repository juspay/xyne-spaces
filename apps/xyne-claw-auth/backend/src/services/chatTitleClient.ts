import { CONFIG } from "../config.js";
import { isChatConversation } from "../lib/conversation-kind.js";
import { sealedTitleOf } from "../lib/data-plane.js";
import { errMsg } from "../lib/errors.js";
import { createLogger, createTraceId } from "../logger.js";
import { chatConversationMetaRepository } from "../repositories/index.js";
import { isTurnControlCommand } from "xyne-claw-shared/task-command-names";

const logger = createLogger("chat-title-client", createTraceId());

export const MANUAL_CHAT_TITLE_MAX_CHARS = 100;

export async function maybeGenerateConversationTitle(args: {
  conversationId: string;
  agentSlug: string;
  userId: string;
  orgId: string;
  /** The run that ended: the title the data plane made for it, if any, is the chat's, however it ended. */
  sessionId?: string;
  generateTitle?: boolean;
}): Promise<void> {
  if (!CONFIG.chatTitleGenerationEnabled) return;
  if (args.generateTitle === false) return;
  if (!isChatConversation(args.conversationId)) return;

  const key = {
    conversationId: args.conversationId,
    userId: args.userId,
    agentSlug: await chatConversationMetaRepository.metaAgentSlug(args.conversationId, args.agentSlug),
  };
  const existing = await chatConversationMetaRepository.find(key);
  if (existing?.title) return;

  const sealedTitle = args.sessionId ? await sealedTitleOf(args.sessionId) : undefined;
  if (sealedTitle) await chatConversationMetaRepository.fillTitleIfEmpty({ ...key, orgId: args.orgId, title: sealedTitle });
}

/**
 * Whether a sealed turn is to name its chat: the caller (`userIds`, their ids) has no title yet for
 * their chat with `agentSlug`. Only the agent whose row keeps the title (`metaAgentSlug`) makes one:
 * a title opens only for the agent that made it. When the lookup fails the answer is true: a title
 * the chat doesn't need is dropped (`fillTitleIfEmpty`).
 */
export async function sealedTurnNamesChat(turn: { conversationId: string; agentSlug: string; userIds: string[]; command?: string | undefined }): Promise<boolean> {
  const { conversationId, userIds, command = "" } = turn;
  if (!CONFIG.chatTitleGenerationEnabled || !isChatConversation(conversationId)) return false;
  // These say nothing to name a chat by.
  if (isTurnControlCommand(command) || command === "/compact") return false;
  try {
    const agentSlug = await chatConversationMetaRepository.metaAgentSlug(conversationId, turn.agentSlug);
    if (agentSlug !== turn.agentSlug) return false;
    const rows = await chatConversationMetaRepository.forConversationsAnyAgent([conversationId], userIds);
    return !rows.some((row) => row.agentSlug === agentSlug && row.title);
  } catch (err) {
    logger.warn("[chat-title-client] title lookup failed", { err: errMsg(err) });
    return true;
  }
}
