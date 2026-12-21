import { CONFIG } from "../config.js";
import { isChatConversation } from "../lib/conversation-kind.js";
import { errMsg } from "../lib/errors.js";
import { createLogger, createTraceId } from "../logger.js";
import {
  chatConversationMetaRepository,
  chatMessageRepository,
} from "../repositories/index.js";
import { usageHeaders, type UsageScope } from "../lib/http.js";
import { runtimeAuthHeaders, serviceCallsConfigured } from "../lib/internal-call.js";
import { internalFetch } from "../lib/safe-fetch.js";
import { MARKER_START } from "../lib/transit.js";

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

/** A private reference's marker: the only kind a chat title is kept as. */
const PRIVATE_MARKER = /^⟦ref:r_[89a-f][0-9a-f]{23}⟧$/;

/**
 * Keep the reference the data plane seals a chat's title at (runs/start `title`), as the
 * conversation's title, unless it already has one: a rename or an earlier title stays. The
 * browser opens the marker; nothing here reads the title. Returns whether it was stored.
 */
export async function storeChatTitleMarker(args: {
  conversationId: string;
  agentSlug: string;
  userId: string;
  orgId: string;
  marker: string;
}): Promise<boolean> {
  if (!isChatConversation(args.conversationId)) return false;
  if (!PRIVATE_MARKER.test(args.marker)) {
    logger.warn("[chat-title-client] title reference is not a private one; not stored", { conversationId: args.conversationId });
    return false;
  }
  return chatConversationMetaRepository.fillTitleIfEmpty({
    conversationId: args.conversationId,
    userId: args.userId,
    agentSlug: await chatConversationMetaRepository.metaAgentSlug(args.conversationId, args.agentSlug),
    orgId: args.orgId,
    title: args.marker,
  });
}

export async function maybeGenerateConversationTitle(args: {
  conversationId: string;
  agentSlug: string;
  userId: string;
  orgId: string;
  assistantReply?: string;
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

  const messages = await chatMessageRepository.findByConversation(args.conversationId);
  const firstUserMessage =
    messages.find((m) => m.role === "user" && m.userId === args.userId)?.content ?? "";
  // Nothing to name it from here: the message isn't written yet, or its text is kept at the
  // data plane (a marker), which makes that chat's title itself (storeChatTitleMarker).
  if (!firstUserMessage.trim() || firstUserMessage.includes(MARKER_START)) return;

  // A transit run's reply is stored as markers (lib/transit.ts): name it from the question alone.
  const reply = args.assistantReply?.includes(MARKER_START) ? undefined : args.assistantReply;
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
