/**
 * Conversation artifacts: things a run made or the person kept from a conversation. The creator
 * owns each one; the conversation's participants may read them.
 *
 *   participant   for a Spaces thread, the same rule as conversation.read (Spaces denying every
 *                 id refuses, the owner and writers too; while Spaces can't answer, the owner
 *                 only); for any other conversation, its owner (its Conversation row) or someone
 *                 who has written in it (writing took conversation.write)
 *   readIn        lists a conversation's artifacts: always the person's own, and every one in it
 *                 when they are a participant (a grant for this request)
 *   read          one artifact: the creator, or a participant of its conversation (a grant)
 *   write         one artifact: the creator only
 */
import { prisma } from "../../db.js";
import { baseConversationId } from "../../lib/conversation-access.js";
import { conversationKind } from "../../lib/conversation-kind.js";
import type { Verdict } from "../guard.js";
import { addGrant, isPersonInOrg, type PersonInOrg, type Principal } from "../principal.js";
import { ownedBy, ownerOf, read as readConversation } from "./conversation.js";

export async function participant(p: Principal, rawId: string): Promise<boolean> {
  const id = baseConversationId(rawId);
  if (!id || !isPersonInOrg(p)) return false;
  if (conversationKind(id) === "thread") return readConversation(p, id);
  if (await ownedBy(ownerOf(p), id)) return true;
  const written = { conversationId: { in: [id, rawId] }, orgId: p.orgId, userId: { in: [...p.ids] } };
  return !!(await prisma.chatMessage.findFirst({ where: written, select: { id: true } }));
}

function openConversation(p: PersonInOrg, conversationId: string): void {
  addGrant("ConversationArtifact", { conversationId, orgId: p.orgId }, { read: true });
}

/** Passes for any person in an org, with whether they are a participant (the list's scope). */
export async function readIn(p: Principal, conversationId: string): Promise<Verdict<boolean>> {
  if (!isPersonInOrg(p)) return false;
  const isParticipant = await participant(p, conversationId);
  if (isParticipant) openConversation(p, conversationId);
  return { ok: true, value: isParticipant };
}

/** The artifact's conversation, looked up in the person's org only. */
async function conversationOf(orgId: string, id: string): Promise<string | null> {
  const row = await prisma.conversationArtifact.findFirst({ where: { id, orgId }, select: { conversationId: true } });
  return row?.conversationId ?? null;
}

export async function read(p: Principal, id: string): Promise<boolean> {
  if (await write(p, id)) return true;
  if (!isPersonInOrg(p)) return false;
  const conversationId = await conversationOf(p.orgId, id);
  if (!conversationId || !(await participant(p, conversationId))) return false;
  openConversation(p, conversationId);
  return true;
}

export async function write(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.conversationArtifact.findFirst({ where: { id, orgId: p.orgId, createdByUserId: { in: [...p.ids] } }, select: { id: true } }));
}
