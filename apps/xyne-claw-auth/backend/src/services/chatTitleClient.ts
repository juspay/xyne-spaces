import { CONFIG } from "../config.js";
import { isChatConversation } from "../lib/conversation-kind.js";
import { sealedTitleOf } from "../lib/data-plane.js";
import { errMsg } from "../lib/errors.js";
import { createLogger, createTraceId } from "../logger.js";
import {
  chatConversationMetaRepository,
  chatMessageRepository,
} from "../repositories/index.js";
import { usageHeaders, type UsageScope } from "../lib/http.js";
import { runtimeAuthHeaders, serviceCallsConfigured } from "../lib/internal-call.js";
import { internalFetch } from "../lib/safe-fetch.js";
import { isSealedText } from "../lib/transit.js";

const logger = createLogger("chat-title-client", createTraceId());

const CHAT_TITLE_TIMEOUT_MS = Number(process.env["CHAT_TITLE_TIMEOUT_MS"] ?? 45_000);

export const MANUAL_CHAT_TITLE_MAX_CHARS = 100;

export interface ChatTitleRequest {
  firstUserMessage: string;
  assistantReply?: string;
}

export async function generateChatTitleViaClaw(req: ChatTitleRequest, usage: UsageScope = {}): Promise<string | null> {
  if (!serviceCallsConfigured()) {
    logger.warn("[chat-title-client] CLAW_SERVICE_PRIVATE_KEY not set — refusing call");
    return null;
  }
  const url = `${CONFIG.xyneClawUrl.replace(/\/$/, "")}/internal/chat-title/generate`;
  try {
    const res = await internalFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...runtimeAuthHeaders("POST", url), ...usageHeaders(usage) },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(CHAT_TITLE_TIMEOUT_MS),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      logger.warn("[chat-title-client] non-OK from claw", {
        status: res.status,
        body: body.slice(0, 200),
      });
      return null;
    }
    const data = (await res.json()) as { success?: boolean; title?: unknown };
    if (!data.success || typeof data.title !== "string" || !data.title.trim()) return null;
    return data.title.trim();
  } catch (err) {
    logger.error("[chat-title-client] call failed", { err: errMsg(err) });
    return null;
  }
}

export async function maybeGenerateConversationTitle(args: {
  conversationId: string;
  agentSlug: string;
  userId: string;
  orgId: string;
  assistantReply?: string;
  /** The run was stopped or failed: the chat isn't named from its texts. */
  unfinished?: boolean;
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
  if (sealedTitle) {
    await chatConversationMetaRepository.fillTitleIfEmpty({ ...key, orgId: args.orgId, title: sealedTitle });
    return;
  }

  if (args.unfinished) return;
  const messages = await chatMessageRepository.forConversation(args.conversationId);
  const firstUserMessage =
    messages.find((m) => m.role === "user" && m.userId === args.userId)?.content ?? "";
  // A sealed question (its marker) is never sent to be named.
  if (!firstUserMessage.trim() || isSealedText(firstUserMessage)) return;

  // A transit run's reply is stored as markers (lib/transit.ts): name it from the question alone.
  const reply = args.assistantReply?.includes("⟦ref:") ? undefined : args.assistantReply;
  const title = await generateChatTitleViaClaw({
    firstUserMessage,
    ...(reply?.trim() ? { assistantReply: reply } : {}),
  }, key);
  if (!title) return;

  const named = await chatConversationMetaRepository.fillTitleIfEmpty({
    ...key,
    orgId: args.orgId,
    title,
  });
  if (!named) {
    logger.info("[chat-title-client] title already set, keeping it", {
      conversationId: args.conversationId,
    });
    return;
  }
  logger.info("[chat-title-client] named conversation", {
    conversationId: args.conversationId,
    title,
  });
}

/** Commands whose message says nothing to name a chat by. */
const UNNAMING_COMMANDS = new Set(["/stop", "/cancel", "/clear", "/compact"]);

/**
 * Whether a sealed turn is to name its chat: the caller (`userIds`, their ids) has no title yet for
 * their chat with `agentSlug`, of the kind that gets a generated one. Only the agent whose row keeps
 * the title (`metaAgentSlug`) makes one: a title opens only for the agent that made it. When the
 * lookup fails the answer is true: a title the chat doesn't need is dropped (`fillTitleIfEmpty`).
 */
export async function sealedTurnNamesChat(turn: { conversationId: string; agentSlug: string; userIds: string[]; command?: string | undefined }): Promise<boolean> {
  const { conversationId, userIds } = turn;
  if (!CONFIG.chatTitleGenerationEnabled || !isChatConversation(conversationId) || UNNAMING_COMMANDS.has(turn.command ?? "")) return false;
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
