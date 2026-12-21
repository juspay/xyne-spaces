/**
 * Branching helpers shared by /agent-chat/:slug/chat and /run/stream.
 *
 * A conversation is a tree. Each ChatMessage has an optional parentId; the UI
 * projects ONE selected path through the tree. The DB stays append-only — we
 * never rewrite history, we add sibling nodes. The PI session JSONL is forked
 * to match: a branch lives at `${conversationId}__branch__${assistantMsgId}`
 * so the LLM context follows the selected branch and doesn't leak across
 * siblings. `resolvePiConversationIdForPath` walks the selected path and
 * returns the right branch id for a given leaf.
 */

import { cloneSession, type CloneSessionArgs } from "../../lib/run-control.js";

export type ChatTreeMessage = {
  id: string;
  role: string;
  parentId: string | null;
  createdAt: Date;
};

/** "full" clones the whole session (no branch point) — used to fork a finished
 *  run into a per-user thread that must keep the run's final reply in context. */
export type BranchMode = "lastUser" | "beforeLastUser" | "full";

/** PI session JSONL id for the branch that hangs off `assistantMessageId`. */
export function branchPiConversationId(conversationId: string, assistantMessageId: string): string {
  return `${conversationId}__branch__${assistantMessageId}`;
}

/** Storage key claw uses for the session dir under data/sessions. */
export function piSessionStoreKey(piConversationId: string, agentSlug: string): string {
  return `${piConversationId}_${agentSlug}`;
}

/**
 * Walk the chat tree from root to the given leaf; return the PI session id
 * that should back the leaf. If the path stays on the "first-child" rail at
 * every fork the original conversation id wins; otherwise the deepest
 * assistant on a non-first branch contributes the branch suffix.
 *
 * Used both to decide which session to clone FROM (regenerate / edit-user)
 * and which session to run on FOR a normal send under a branch the user has
 * paged into.
 */
export function resolvePiConversationIdForPath(
  messages: ChatTreeMessage[],
  leafMessageId: string | null | undefined,
  conversationId: string,
): string {
  if (!leafMessageId) return conversationId;
  const byId = new Map(messages.map((msg) => [msg.id, msg]));
  const childrenByParent = new Map<string, ChatTreeMessage[]>();
  for (const msg of messages) {
    const key = msg.parentId ?? "__root__";
    const list = childrenByParent.get(key) ?? [];
    list.push(msg);
    childrenByParent.set(key, list);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  const path: ChatTreeMessage[] = [];
  let cursor = byId.get(leafMessageId);
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor.id)) {
    path.push(cursor);
    seen.add(cursor.id);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  path.reverse();

  let pendingUserBranch = false;
  for (const msg of path) {
    const siblings = childrenByParent.get(msg.parentId ?? "__root__") ?? [];
    if (msg.role !== "assistant") {
      if (siblings.length > 1 && siblings[0]?.id !== msg.id) pendingUserBranch = true;
      continue;
    }
    if (pendingUserBranch) return branchPiConversationId(conversationId, msg.id);
    if (siblings.length > 1 && siblings[0]?.id !== msg.id) return branchPiConversationId(conversationId, msg.id);
  }
  return conversationId;
}

/**
 * How a turn that never ran is sent again. A sealed turn the data plane did not take (or that
 * needs its text in plain) leaves a user message with no content and a failed reply under it; the
 * browser sends it again as a regenerate of that message. No session holds the turn, so the
 * regenerate's own clone (everything before the session's last user entry) would cut the turn
 * BEFORE it instead. The failed replies are dropped (`staleReplyIds`), so the new reply takes
 * their place in the tree and the turn runs where its first send would have:
 *   - a normal send: on the session of the path to its parent, with no clone;
 *   - an edit (the message has an earlier sibling that ran): on a branch cloned from that
 *     sibling's session before its last user entry, as the edit itself asked for.
 */
export function unrunTurnReplay(
  messages: Array<ChatTreeMessage & { content: string; status?: string | null }>,
  userMessageId: string,
  conversationId: string,
): { staleReplyIds: string[]; piConversationId: string; cloneFrom: { piConversationId: string; messageId: string } | null } {
  const row = messages.find((m) => m.id === userMessageId);
  const staleReplyIds = messages.filter((m) => m.parentId === userMessageId && m.role === "assistant" && m.status === "failed").map((m) => m.id);
  const stale = new Set(staleReplyIds);
  const tree = messages.filter((m) => !stale.has(m.id));
  const edited = row
    ? tree
        .filter((m) => m.role === "user" && m.id !== row.id && m.parentId === row.parentId && m.content !== "" && m.createdAt.getTime() <= row.createdAt.getTime())
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]
    : undefined;
  return {
    staleReplyIds,
    piConversationId: resolvePiConversationIdForPath(tree, row?.parentId ?? null, conversationId),
    cloneFrom: edited ? { piConversationId: resolvePiConversationIdForPath(tree, edited.id, conversationId), messageId: edited.id } : null,
  };
}

/**
 * Copy the runtime session for a new branch. Returns success; callers are
 * expected to mark the pre-created assistant placeholder as "failed" and
 * short-circuit the run dispatch on failure.
 */
export function cloneBranchSession(args: CloneSessionArgs): Promise<{ success: boolean; error?: string; targetExisted?: boolean }> {
  return cloneSession(args);
}
