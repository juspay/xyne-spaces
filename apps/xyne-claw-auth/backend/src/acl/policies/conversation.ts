/**
 * Conversations. The owner is whoever wrote to the id first (the Conversation row); every later
 * write must come from that owner, or, for a Spaces thread, from a member Spaces says may access
 * it.
 *
 *   write   a Spaces thread: Spaces is asked first. "ok" for any of the person's ids lets them in
 *           (claiming the id if nobody has); "denied" for every id refuses, and nothing is
 *           claimed; "unknown" (Spaces doesn't know the id, or can't be reached) falls back to the
 *           owner row: claim it if nobody has, else be its owner. Any other kind: claim the id if
 *           nobody has (one atomic insert), else be its owner.
 *   read    any person in the org: what they read is only their own rows (the ChatMessage scope,
 *           acl/models.ts), so reading an id that isn't theirs shows nothing
 *
 * While Spaces is unreachable, a thread's owner keeps writing and its other members are refused
 * (404) until Spaces answers again: "unknown" is not a yes. A member's next try after the blip
 * goes through.
 *
 * Ids may carry a branch suffix (`<id>__branch__<msg>`); the base id is the conversation.
 */
import { prisma } from "../../db.js";
import { baseConversationId, checkConversationAccess, type ConversationAccessVerdict } from "../../lib/conversation-access.js";
import { isPerson, type PersonPrincipal, type Principal } from "../principal.js";

export type ConversationKind = "direct" | "app" | "a2a" | "scheduled" | "automation" | "agent" | "thread";

export function conversationKind(id: string): ConversationKind {
  if (id.startsWith("chat-")) return "direct";
  if (id.startsWith("app_")) return "app";
  if (id.startsWith("a2a_")) return "a2a";
  if (id.startsWith("scheduled_")) return "scheduled";
  if (id.startsWith("automation-")) return "automation";
  if (id.startsWith("agent-")) return "agent";
  return "thread";
}

/** Spaces keys thread membership by its own ids: any of the person's ids may be the member. */
async function spacesVerdict(p: PersonPrincipal, id: string): Promise<ConversationAccessVerdict> {
  let denied = 0;
  for (const userId of p.ids) {
    const verdict = await checkConversationAccess(id, userId);
    if (verdict === "ok") return "ok";
    if (verdict === "denied") denied += 1;
  }
  return denied > 0 && denied === p.ids.length ? "denied" : "unknown";
}

/** Claim the id for the person if nobody has (one atomic insert). */
async function claim(p: PersonPrincipal, orgId: string, id: string): Promise<void> {
  await prisma.conversation.createMany({
    data: [{ id, orgId, ownerUserId: p.userId, kind: conversationKind(id) }],
    skipDuplicates: true,
  });
}

export async function write(p: Principal, rawId: string): Promise<boolean> {
  const id = baseConversationId(rawId);
  if (!id || !isPerson(p) || !p.orgId) return false;
  if (conversationKind(id) === "thread") {
    const verdict = await spacesVerdict(p, id);
    if (verdict === "denied") return false;
    if (verdict === "ok") {
      await claim(p, p.orgId, id);
      return true;
    }
  }
  await claim(p, p.orgId, id);
  // Found only when it's this person's (the Conversation scope).
  return !!(await prisma.conversation.findUnique({ where: { id }, select: { id: true } }));
}

export function read(p: Principal, rawId: string): boolean {
  return isPerson(p) && !!p.orgId && !!baseConversationId(rawId);
}
