/**
 * Artifacts of a conversation: things a run made, or the person kept, in a chat.
 *
 *   guard({ who: ["user"], params: { id: artifactAcl.read } })
 *   → read(p, "artifact-1")   may this person open this artifact?
 *
 * Its creator owns it. Others may read it if they take part in the conversation it came from
 * (participant); only the creator changes it. Reading someone else's also calls addGrant, which opens
 * that conversation's artifacts to this request, read only.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../db.js";
import { baseConversationId } from "../../lib/conversation-access.js";
import { conversationKind } from "../../lib/conversation-kind.js";
import type { Verdict } from "../guard.js";
import { addGrant, isPersonInOrg, type PersonInOrg, type Principal } from "../principal.js";
import { ownedBy, ownerOf, read as readConversation } from "./conversation.js";

/**
 * Does `p` take part in this conversation? In a Spaces thread: whoever conversation.read lets in. In
 * any other: its owner, or someone who has already written in it (which took conversation.write).
 */
export async function participant(p: Principal, rawId: string): Promise<boolean> {
  const id = baseConversationId(rawId);
  if (!id || !isPersonInOrg(p)) return false;
  if (conversationKind(id) === "thread") return readConversation(p, id);
  // Not a thread: its owner, or else anyone with a message of their own in it.
  if (await ownedBy(ownerOf(p), id)) return true;
  const written = { conversationId: { in: [id, rawId] }, orgId: p.orgId, userId: { in: [...p.ids] } };
  return !!(await prisma.chatMessage.findFirst({ where: written, select: { id: true } }));
}

/** Let this request read every artifact of the conversation, not only the person's own. */
function openConversation(p: PersonInOrg, conversationId: string): void {
  addGrant("ConversationArtifact", { conversationId, orgId: p.orgId }, { read: true });
}

/**
 * For listing a conversation's artifacts. Anyone in an org passes: the value says whether they take
 * part. If they do, the list has everyone's artifacts; if not, only their own.
 */
export async function readIn(p: Principal, conversationId: string): Promise<Verdict<boolean>> {
  if (!isPersonInOrg(p)) return false;
  const isParticipant = await participant(p, conversationId);
  if (isParticipant) openConversation(p, conversationId);
  return { ok: true, value: isParticipant };
}

/**
 * The conversation an artifact belongs to, if it's in this org; else null. Raw SQL: the database rule
 * hides another creator's row until this decides whether to open it.
 */
async function conversationOf(orgId: string, id: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ conversationId: string }>>(Prisma.sql`
    SELECT "conversationId" FROM "conversation_artifacts" WHERE "id" = ${id} AND "orgId" = ${orgId} LIMIT 1`);
  return rows[0]?.conversationId ?? null;
}

/** May `p` open this artifact? Its creator, or someone who takes part in its conversation. */
export async function read(p: Principal, id: string): Promise<boolean> {
  if (await write(p, id)) return true;
  if (!isPersonInOrg(p)) return false;
  const conversationId = await conversationOf(p.orgId, id);
  if (!conversationId || !(await participant(p, conversationId))) return false;
  openConversation(p, conversationId);
  return true;
}

/** May `p` change this artifact? Its creator only. */
export async function write(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.conversationArtifact.findFirst({ where: { id, orgId: p.orgId, createdByUserId: { in: [...p.ids] } }, select: { id: true } }));
}
