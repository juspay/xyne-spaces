// sessionId / conversationId / agentSlug all end up in filesystem paths
// (workspace dir, session dir, debug dumps) and in the claw-auth callback URL
// path. Restrict them to the same conservative charset claw-auth's
// isSafeConversationId uses — no separators, no dots, so no traversal.
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function isSafeId(id: string): boolean {
  return SAFE_ID_RE.test(id);
}

/**
 * Whether `session` is one of `conversation`'s own, as claw-auth names them: the conversation
 * itself, a chat's branch (routes/lib/branching.ts), a Brain build's (lib/brain-card.ts) or an
 * eval arm's (lib/eval-run.ts).
 */
export function isSessionOf(conversation: string | undefined, session: string): boolean {
  if (!conversation || !session.startsWith(conversation)) return false;
  return /^(?:|__(?:branch|build)__[A-Za-z0-9-]{1,64}|-eval-[A-Za-z0-9._-]{1,200})$/.test(session.slice(conversation.length));
}

/** An idempotency key, which names an object: some hold `:` (`slash:<team>:<channel>:<ts>`) or a provider's id with a `/` in it. */
export function isSafeObjectKey(key: string): boolean {
  return key.length <= 512 && !/[\\\u0000-\u001f\u007f]/.test(key) && key !== "" && !key.startsWith("/") && key.split("/").every((part) => part !== "." && part !== "..");
}
