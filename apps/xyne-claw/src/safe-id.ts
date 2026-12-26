// sessionId / conversationId / agentSlug all end up in filesystem paths
// (workspace dir, session dir, debug dumps) and in the claw-auth callback URL
// path. Restrict them to the same conservative charset claw-auth's
// isSafeConversationId uses — no separators, no dots, so no traversal.
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function isSafeId(id: string): boolean {
  return SAFE_ID_RE.test(id);
}

/** An idempotency key, which names an object: some hold `:` (`slash:<team>:<channel>:<ts>`) or a provider's id with a `/` in it. */
export function isSafeObjectKey(key: string): boolean {
  return key.length <= 512 && !/[\\\u0000-\u001f\u007f]/.test(key) && key !== "" && !key.startsWith("/") && key.split("/").every((part) => part !== "." && part !== "..");
}
