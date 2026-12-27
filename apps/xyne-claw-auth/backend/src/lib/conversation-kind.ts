import { baseConversationId } from "./conversation-access.js";

/**
 * A Spaces thread's id, as Spaces mints it (apps/backend prisma `Conversation.conversationId`):
 * a cuid (`@default(cuid())`) or, where Spaces supplies its own, a UUID (uuidv4/uuidv5/randomUUID).
 * The one definition of "a real Spaces thread": the conversation policy (acl/policies/conversation.ts)
 * and the chat list both use it.
 */
const CUID = /^c[a-z0-9]{24}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isSpacesThreadId(conversationId: string | null | undefined): boolean {
  const id = baseConversationId(conversationId);
  return !!id && (CUID.test(id) || UUID.test(id));
}

/**
 * A new chat's id: `chat-` and a UUID. The browser may name its new chat, because the device signs
 * the run with the conversation id before it is sent, so the form is checked when it is claimed: a
 * short or guessable id (`chat-1`) can't be taken.
 */
export function isNewChatId(id: string): boolean {
  return id.startsWith("chat-") && UUID.test(id.slice("chat-".length));
}

/**
 * The id of a delegation's own conversation: `a2a_` and a UUID, with nothing after it. When agent A
 * calls agent B, the runtime runs B (the "callee") in a new conversation with an id like this.
 */
export function isCalleeConversationId(id: string): boolean {
  return id.startsWith("a2a_") && UUID.test(id.slice("a2a_".length));
}

export type ConversationKind = "direct" | "app" | "a2a" | "scheduled" | "automation" | "agent" | "thread" | "other";

/**
 * The kind an id's form says (acl/policies/conversation.ts; the conversation_owner migrations use
 * the same rule): `chat-` direct, `app_` app, `a2a_` a2a, `scheduled_` scheduled, `automation-`
 * automation (`proactivity_` too: an agent's unprompted run), `agent-` agent, a Spaces thread's id thread, anything else other.
 */
export function conversationKind(id: string): ConversationKind {
  if (id.startsWith("chat-")) return "direct";
  if (id.startsWith("app_")) return "app";
  if (id.startsWith("a2a_")) return "a2a";
  if (id.startsWith("scheduled_")) return "scheduled";
  if (id.startsWith("automation-") || id.startsWith("proactivity_")) return "automation";
  if (id.startsWith("agent-")) return "agent";
  return isSpacesThreadId(id) ? "thread" : "other";
}

/**
 * The conversation of an agent's drafts for one episode (routes/agent-proactivity.ts). Spaces
 * computes the same id for its note for the run (apps/backend/src/claw/ownRunConversation.ts).
 */
export function proactivityConversationId(episodeId: string, agentSlug: string): string {
  return `proactivity_${episodeId}_${agentSlug}`;
}

/**
 * A conversation a person has as a chat: one minted by a chat surface (`chat-<uuid>`) or a Spaces
 * thread. Everything else (daily briefs, WhatsApp, Slack, evals, desk, awakening, apps, a2a,
 * scheduled, automation and agent runs, any id of no known kind) is a run's, so every surface that
 * lists, names or materializes "your chats" leaves it out.
 */
export function isChatConversation(conversationId: string | null | undefined): boolean {
  return isDirectChatConversation(conversationId) || isSpacesThreadId(conversationId);
}

/** A run as the Claw web UI lists it: whether its conversation opens in the chat page (isChatConversation). */
export function withChatLink<T extends { conversationId: string | null }>(run: T): T & { opensInChat: boolean } {
  return { ...run, opensInChat: isChatConversation(run.conversationId) };
}

/**
 * A conversation minted by a direct chat surface (claw v3 chat, Ask AI, the
 * sidebar) — `chat-<uuid>`. Only these can hold turns from several agents the
 * user switched between, so only these get the conversation-wide reads,
 * deletes and the one-title-per-conversation rule. Spaces thread ids are left
 * alone: a thread shares its id with a mentioned user's digital twin, whose
 * rows must stay out of the host agent's window.
 */
export function isDirectChatConversation(conversationId: string | null | undefined): boolean {
  return typeof conversationId === "string" && conversationId.startsWith("chat-");
}
