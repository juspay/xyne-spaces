import { spacesBot, type BotFacts } from "./client.js";
import type { BotRef } from "../../lib/spaces-bot.js";

export interface AgentPostMessageInput {
  channelId: string;
  conversationId?: string | null;
  markdownText: string;
  metadata?: Record<string, unknown>;
}

/** A markdown post as the agent's bot (the bot token names the user and workspace). */
export async function postAgentMessage(bot: BotRef, msg: AgentPostMessageInput): Promise<BotFacts> {
  return spacesBot(
    "chat/postMessage",
    { body: {
      channelId: msg.channelId,
      ...(msg.conversationId ? { conversationId: msg.conversationId } : {}),
      markdownText: msg.markdownText,
      ...(msg.metadata !== undefined ? { metadata: msg.metadata } : {}),
    } },
    bot,
  );
}
