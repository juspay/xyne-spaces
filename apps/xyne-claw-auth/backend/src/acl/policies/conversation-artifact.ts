/**
 * Conversation artifacts: things a run made or the person kept from a conversation. The creator
 * owns each one; the conversation's participants may read them.
 *
 *   participant   owns the conversation (its Conversation row), has written in it (writing took
 *                 conversation.write), or, for a Spaces thread, Spaces says one of the person's
 *                 ids may access it ("unknown" is not a yes)
 *   readIn        lists a conversation's artifacts: always the person's own, and every one in it
 *                 when they are a participant (a grant for this request)
 *   read          one artifact: the creator, or a participant of its conversation (a grant)
 *   write         one artifact: the creator only
 */
import { prisma } from "../../db.js";
import { baseConversationId, checkConversationAccess } from "../../lib/conversation-access.js";
import { addGrant, isPerson, type PersonPrincipal, type Principal } from "../principal.js";
import { conversationKind } from "./conversation.js";

export async function participant(p: Principal, rawId: string): Promise<boolean> {
  const id = baseConversationId(rawId);
  if (!id || !isPerson(p) || !p.orgId) return false;
  const ids = [...p.ids];
  if (await prisma.conversation.findFirst({ where: { id, orgId: p.orgId, ownerUserId: { in: ids } }, select: { id: true } })) return true;
  const written = { conversationId: { in: [id, rawId] }, orgId: p.orgId, userId: { in: ids } };
  if (await prisma.chatMessage.findFirst({ where: written, select: { id: true } })) return true;
  if (conversationKind(id) !== "thread") return false;
  // Spaces keys membership by its own id, which may be any of the person's ids.
  for (const userId of p.ids) {
    if ((await checkConversationAccess(id, userId)) === "ok") return true;
  }
  return false;
}

function openConversation(p: PersonPrincipal, conversationId: string): void {
  addGrant("ConversationArtifact", { conversationId, orgId: p.orgId }, { read: true });
}

export async function readIn(p: Principal, conversationId: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  if (await participant(p, conversationId)) openConversation(p, conversationId);
  return true;
}

/** The artifact's conversation, looked up in the person's org only. */
async function conversationOf(orgId: string, id: string): Promise<string | null> {
  const row = await prisma.conversationArtifact.findFirst({ where: { id, orgId }, select: { conversationId: true } });
  return row?.conversationId ?? null;
}

export async function read(p: Principal, id: string): Promise<boolean> {
  if (await write(p, id)) return true;
  if (!isPerson(p) || !p.orgId) return false;
  const conversationId = await conversationOf(p.orgId, id);
  if (!conversationId || !(await participant(p, conversationId))) return false;
  openConversation(p, conversationId);
  return true;
}

export async function write(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  return !!(await prisma.conversationArtifact.findFirst({ where: { id, orgId: p.orgId, createdByUserId: { in: [...p.ids] } }, select: { id: true } }));
}
