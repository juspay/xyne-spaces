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

import type { Response } from "express";

export type ChatTreeMessage = {
  id: string;
  role: string;
  parentId: string | null;
  createdAt: Date;
};

/** PI session JSONL id for the branch that hangs off `assistantMessageId`. */
export function branchPiConversationId(conversationId: string, assistantMessageId: string): string {
  return `${conversationId}__branch__${assistantMessageId}`;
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
 * End a turn whose branch wasn't copied for want of the person's approval, before its stream was
 * opened: with the same frame as a run refused for it, so the browser offers the same approval.
 */
export function endRefusedTurn(res: Response, event: "done" | "error", data: Record<string, unknown>): void {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
}
