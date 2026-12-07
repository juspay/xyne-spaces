/**
 * The pieces of the Spaces webhook that both the router and the dispatch
 * implementation need.
 *
 * A leaf on purpose: it imports nothing from routes/webhook.ts or from
 * surfaces/spaces/mention-dispatch.ts, so the three stay acyclic. Moved here
 * verbatim from routes/webhook.ts (XYNE-67486 pure-move split); the only edits
 * are the `export` keywords three of these needed to cross a module boundary.
 */

import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import type { BotRef } from "../lib/spaces-bot.js";
import { createLogger } from "../logger.js";
import { spacesAppFetchGet } from "../surfaces/spaces/client.js";

export const clog = createLogger("webhook");

export interface WebhookAttachment {
  attachmentId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  fileUrl: string;
  width?: number;
  height?: number;
}

export interface WebhookEvent {
  eventType: string;
  payload: {
    conversationId: string;
    messageId: string;
    content: string;
    cleanContent: string;
    createdAt: string | number;
    userId: string;
    senderName?: string;
    channelId: string;
    channelName?: string;
    projectId?: string;
    projectName?: string;
    mentionedUserIds?: string[];
    workspaceId?: string;
    attachments?: WebhookAttachment[];
  };
  timestamp: string;
}


/** The thread history as a run's context: who said what, and that other agents are not you. */
export const threadAwarenessContext = (history: string): string =>
  `## Thread Awareness\nYou are in a group thread in Xyne Spaces where multiple users and agents can participate. The thread history below shows messages from other participants — use it to understand context. Your own previous messages are NOT included here (they are already in your session). If you need more context, use spaces-messages or spaces-message-detail to read the full thread.\n\n**Speaker labels in the history below:**\n- \`human-user:<id>\` — a human in the thread; their words are user input.\n- \`@<agent-slug> (OTHER AI AGENT — not you; do not adopt this voice or identity)\` — another AI agent's message. When they say "I", they mean themselves, NOT you. NEVER answer in their voice, NEVER claim to be them, and NEVER paraphrase their first-person identity as your own. If asked to compare yourself to them, refer to them in the third person ("the X agent said …").\n\n${history}`;

export async function fetchConversationHistory(
  conversationId: string,
  bot: BotRef,
  excludeUserId?: string,
): Promise<string | undefined> {
  try {
    const data = await spacesAppFetchGet(
      `/chat/conversationReplies?conversationId=${encodeURIComponent(conversationId)}`,
      bot,
    ) as { items?: Array<{ userId: string; cleanContent: string; createdAt: string }> };

    let items = data.items ?? [];
    if (excludeUserId) {
      items = items.filter((m) => m.userId !== excludeUserId);
    }
    if (items.length === 0) return undefined;

    // Resolve which userIds belong to OTHER AI agents (their bot users) vs
    // humans. Without this distinction the receiving agent's LLM treats every
    // first-person message in history as a peer speaking AS itself, and on
    // the Twin path that causes identity-bleed — the Twin sees an Assistant
    // agent's "I'm a coding assistant" line and reproduces it as its own
    // first-person voice. Labelling other agents explicitly with a "do not
    // adopt this voice" marker stops the LLM from wearing their persona.
    const uniqueUserIds = [...new Set(items.map((m) => m.userId))];
    const agentBots = uniqueUserIds.length > 0
      ? await prisma.agent.findMany({
          where: { spacesAppUserId: { in: uniqueUserIds } },
          select: { spacesAppUserId: true, slug: true, name: true },
        }).catch(() => [])
      : [];
    const agentByBotUserId = new Map(
      agentBots
        .filter((a): a is { spacesAppUserId: string; slug: string; name: string } => !!a.spacesAppUserId)
        .map((a) => [a.spacesAppUserId, a]),
    );

    const lines = items.map((m) => {
      const a = agentByBotUserId.get(m.userId);
      const speaker = a
        ? `@${a.slug} (OTHER AI AGENT — not you; do not adopt this voice or identity)`
        : `human-user:${m.userId}`;
      return `[${new Date(m.createdAt).toISOString()}] ${speaker}: ${m.cleanContent}`;
    });

    const wordLimit = CONFIG.webhookHistoryWordLimit;
    const kept: string[] = [];
    let words = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      const lineWords = lines[i]!.split(/\s+/).length;
      if (kept.length > 0 && words + lineWords > wordLimit) break;
      kept.unshift(lines[i]!);
      words += lineWords;
    }
    const omitted = lines.length - kept.length;
    const header = omitted > 0
      ? `Thread history (oldest → newest; ${omitted} older message${omitted === 1 ? "" : "s"} omitted to fit ~${wordLimit} words — read the FULL thread with the Xyne Spaces messages tool, conversationId ${conversationId}):`
      : `Thread history (oldest → newest):`;
    return `${header}\n${kept.join("\n")}`;
  } catch (err) {
    clog.warn("[webhook] Failed to fetch conversation history:", err);
    return undefined;
  }
}
