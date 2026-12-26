import { CONFIG } from "../config.js";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { serviceAuthHeaders } from "./service-assertion.js";
import { internalFetch } from "./safe-fetch.js";

const log = createLogger("conversation-access");

const BRANCH_MARKER = "__branch__";

/** Recover the base conversationId from a (possibly branched) PI session id
 *  `${conversationId}__branch__${assistantMsgId}` — the branch suffix is not a
 *  real conversation row, so ownership is checked against the base. */
export function baseConversationId(id: string | undefined | null): string | undefined {
  if (!id) return undefined;
  const i = id.indexOf(BRANCH_MARKER);
  const base = i === -1 ? id : id.slice(0, i);
  const trimmed = base.trim();
  return trimmed || undefined;
}

export type ConversationAccessVerdict = "ok" | "denied" | "unknown";

/**
 * Ask Spaces (the ACL owner) whether `userId` may access `conversationId`: "ok", "denied", or
 * "unknown" for a conversation Spaces doesn't have (a new or non-Spaces id) and for any transport
 * failure. The conversation policy (acl/policies/conversation.ts) decides what "unknown" means.
 */
export async function checkConversationAccess(
  conversationId: string,
  userId: string,
): Promise<ConversationAccessVerdict> {
  if (!CONFIG.spacesInternalUrl) return "unknown";
  try {
    const url = `${CONFIG.spacesInternalUrl}/api/internal/conversation-access`;
    const requestBody = JSON.stringify({ conversationId, userId });
    const res = await internalFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...serviceAuthHeaders("xyne-spaces", "POST", url, requestBody),
      },
      body: requestBody,
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      log.warn(`[conversation-access] spaces returned ${res.status} convId=${conversationId}`);
      return "unknown";
    }
    const data = (await res.json()) as { exists?: boolean; canAccess?: boolean };
    if (!data.exists) return "unknown";
    return data.canAccess ? "ok" : "denied";
  } catch (err) {
    log.warn(`[conversation-access] spaces call failed convId=${conversationId} err=${errMsg(err)}`);
    return "unknown";
  }
}
