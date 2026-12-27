/**
 * Who may read or write a conversation. A route names the rule and the guard calls it:
 *
 *   guard({ who: ["user"], body: { conversationId: conversation.write } })
 *   → write(p, "chat-6f1c…")   may this person write in this chat?
 *
 * Each conversation has one owner, in its Conversation row: whoever wrote to the id first, or the
 * person or agent whose run the server started it for. The row also keeps the kind; an id with no
 * row yet has the kind its form says (lib/conversation-kind.ts).
 *
 *   kind          example          who may use it
 *   direct        chat-<uuid>      its owner. A new one belongs to its first writer
 *   thread        a Spaces id      whoever Spaces says is a member. While Spaces can't answer, only
 *                                  the owner; when it says no, not even the owner
 *   app           app_…            its owner reads it; only the app's runs write it
 *   scheduled     scheduled_…      the job's owner
 *   a2a           a2a_…            runs only: the run that names it first owns it
 *   automation    automation-…     no person
 *   agent         agent-…          no person
 *   other         anything else    nobody
 *
 * A run follows the thread rule for a thread, and otherwise needs the conversation to be its
 * person's. A conversation an agent's own run holds (owner "agent") is that one agent's: the row
 * names the agent, and no other agent's run holds it.
 *
 * write() may answer "allowed, and make them the owner" (a claim). It doesn't write the row itself:
 * the guard does, once every check on the request passed. Code calling write() without a guard must
 * wrap it in settle(), or the conversation is left with no owner. read() never claims.
 *
 * An id may end in `__branch__<msg>` (a branch of the chat); the part before it is the conversation.
 */
import { prisma } from "../../db.js";
import { baseConversationId, checkConversationAccess } from "../../lib/conversation-access.js";
import { conversationKind, isNewChatId, type ConversationKind } from "../../lib/conversation-kind.js";
import type { Request } from "express";
import type { Claim, Verdict } from "../guard.js";
import { AGENT_RUN_USER, isAgentRunUser } from "../../lib/agent-owned-run.js";
import { addGrant, isPersonInOrg, type PersonInOrg, type Principal } from "../principal.js";
import * as agentAcl from "./agent.js";

/** Kinds no person may read. */
const RUNS_READ: ReadonlySet<ConversationKind> = new Set(["automation", "agent", "a2a"]);
/** Kinds no person may write: the same, and an app's, which its owner may still read. */
const RUNS_WRITE: ReadonlySet<ConversationKind> = new Set([...RUNS_READ, "app"]);

/**
 * Kinds an id with no row may have: the ones whose first caller names the id. Any other id with no
 * row counts as "other" and is refused: a scheduled job's or an app's gets its row from the server,
 * before its run starts (claimAtCreation).
 */
const CLIENT_MINTED: ReadonlySet<ConversationKind> = new Set(["direct", "thread", "a2a"]);

interface Row {
  orgId: string;
  ownerUserId: string;
  kind: string;
  agentSlug: string | null;
}

/**
 * Who holds a conversation: a person by any of their ids, or an agent's own run ("agent") of one
 * agent, which the row names (Conversation.agentSlug): one agent's runs never hold another's.
 */
export interface Owner {
  userId: string;
  ids: readonly string[];
  orgId: string;
  agentSlug?: string | undefined;
}

/** The caller as an owner, to compare with a row or to write one. */
export function ownerOf(p: PersonInOrg): Owner {
  return { userId: p.userId, ids: p.ids, orgId: p.orgId, agentSlug: p.kind === "run" ? p.agentSlug : undefined };
}

/** The conversation's owner row, or null when nobody owns it yet. */
function rowOf(id: string): Promise<Row | null> {
  // Whoever holds it: the rules below decide from the owner, so this one row is opened, read only.
  addGrant("Conversation", { id }, { read: true });
  return prisma.conversation.findUnique({ where: { id }, select: { orgId: true, ownerUserId: true, kind: true, agentSlug: true } });
}

/** The kind: the row's, or for an id with no row, the one its form says. */
function kindOf(id: string, row: Row | null): ConversationKind {
  if (row) return row.kind as ConversationKind;
  const kind = conversationKind(id);
  return CLIENT_MINTED.has(kind) ? kind : "other";
}

/** Is this row `o`'s? Same org and one of their ids; an agent's own row also needs the same agent. */
function held(row: Row | null, o: Owner): boolean {
  if (!row || row.orgId !== o.orgId || !o.ids.includes(row.ownerUserId)) return false;
  return !isAgentRunUser(row.ownerUserId) || (!!o.agentSlug && row.agentSlug === o.agentSlug);
}

/** Whether `o` holds the conversation. */
export async function ownedBy(o: Owner, id: string): Promise<boolean> {
  return held(await rowOf(id), o);
}

/** Whether agent `agentSlug`'s own runs (owner "agent": automations, WhatsApp, agent to agent) hold it. */
export function agentOwned(orgId: string, agentSlug: string, id: string): Promise<boolean> {
  return ownedBy({ userId: AGENT_RUN_USER, ids: [AGENT_RUN_USER], orgId, agentSlug }, id);
}

/**
 * Spaces keys thread membership by its own ids: any of the person's ids may be the member.
 * "member" when Spaces says ok for one, else "denied" when it denies one, else "unanswered". One
 * denial is enough: Spaces never knows the person's Claw id, so it can't deny every id.
 */
async function spacesVerdict(p: PersonInOrg, id: string): Promise<"member" | "denied" | "unanswered"> {
  const verdicts = await Promise.all(p.ids.map((userId) => checkConversationAccess(id, userId)));
  if (verdicts.includes("ok")) return "member";
  return verdicts.includes("denied") ? "denied" : "unanswered";
}

/** Claim the id for `o` if nobody has (one atomic insert); an agent's run claims it for its agent. */
async function insert(o: Owner, id: string, kind: ConversationKind): Promise<void> {
  const agentOwned = isAgentRunUser(o.userId);
  if (agentOwned && !o.agentSlug) throw new Error(`an agent's conversation needs its agent: ${id}`);
  await prisma.conversation.createMany({
    data: [{ id, orgId: o.orgId, ownerUserId: o.userId, kind, agentSlug: agentOwned ? o.agentSlug! : null }],
    skipDuplicates: true,
  });
}

/** Record a member as the owner of a thread nobody owns. Losing the race is fine: they are still a member, so they may write. */
function memberClaim(p: PersonInOrg, id: string): Claim {
  return {
    possible: async () => true,
    make: async () => {
      await insert(ownerOf(p), id, "thread");
      return true;
    },
  };
}

/** Make the caller the owner of an id nobody owns. If someone else got there first, make() is false and the request is refused. */
function ownerClaim(p: PersonInOrg, id: string, kind: ConversationKind): Claim {
  const o = ownerOf(p);
  return {
    possible: async () => {
      const row = await rowOf(id);
      return !row || held(row, o);
    },
    make: async () => {
      await insert(o, id, kind);
      return ownedBy(o, id);
    },
  };
}

/**
 * May `p` write in this conversation? true, false, or "yes, and make them its owner" (a claim).
 * A new chat gets the claim; the owner's next message gets true; anyone else gets false.
 */
export async function write(p: Principal, rawId: string): Promise<Verdict> {
  const id = baseConversationId(rawId);
  if (!id || !isPersonInOrg(p)) return false;
  const row = await rowOf(id);
  const kind = kindOf(id, row);
  if (kind === "other") return false;
  const owner = held(row, ownerOf(p));
  // A Spaces thread: Spaces decides, by membership. The owner row counts only while it can't answer.
  if (kind === "thread") {
    const verdict = await spacesVerdict(p, id);
    if (verdict === "member") return row ? true : { ok: true, claim: memberClaim(p, id) };
    return verdict === "unanswered" && owner;
  }
  // A run's own conversation: no person writes in it.
  if (p.kind === "user" && RUNS_WRITE.has(kind)) return false;
  if (owner) return true;
  // A row here is someone else's. With no row, a person may only start a chat, and a run only an a2a.
  if (row || kind !== (p.kind === "user" ? "direct" : "a2a")) return false;
  // A new chat's id must be `chat-` and a real UUID, so nobody can take a guessable one (`chat-1`).
  if (kind === "direct" && !isNewChatId(id)) return false;
  // Nobody's yet: allowed, and the guard makes them the owner.
  return { ok: true, claim: ownerClaim(p, id, kind) };
}

/**
 * Could `p` write in this conversation? The same answer as write(), without making them the owner:
 * for a request that only prepares a turn. The turn's own request claims a new chat.
 */
export async function mayWrite(p: Principal, rawId: string): Promise<boolean> {
  return Boolean(await write(p, rawId));
}

/** May `p` read this conversation? The owner, or for a thread the same rule as write(). Never claims. */
export async function read(p: Principal, rawId: string): Promise<boolean> {
  const id = baseConversationId(rawId);
  if (!id || !isPersonInOrg(p)) return false;
  const row = await rowOf(id);
  const kind = kindOf(id, row);
  if (kind === "other") return false;
  if (p.kind === "user" && RUNS_READ.has(kind)) return false;
  const owner = held(row, ownerOf(p));
  if (kind !== "thread") return owner;
  const verdict = await spacesVerdict(p, id);
  return verdict === "member" || (verdict === "unanswered" && owner);
}

/**
 * May `p` open this conversation's history in their browser (routes/agent-chat.ts /open)? Whoever
 * may read it, or for a conversation the agent in the route owns (automations, WhatsApp, agent to
 * agent: owner "agent") an editor of that agent. The data plane then checks the editor and their device.
 * Also the person whose own run with this agent it was (a Slack thread's), for the texts of that
 * run's approval card (`card`), which is posted in Spaces: they are sealed for that person alone.
 */
export async function openHistory(p: Principal, rawId: string, req: Request): Promise<boolean> {
  if (await read(p, rawId)) return true;
  const id = baseConversationId(rawId);
  const slug = typeof req.params["slug"] === "string" ? req.params["slug"] : "";
  if (!id || !slug || !isPersonInOrg(p) || p.kind !== "user") return false;
  if ((req.body as { card?: unknown } | undefined)?.card === true && conversationKind(id) === "other") {
    return (await prisma.agentRun.findFirst({ where: { conversationId: id, agentSlug: slug, orgId: p.orgId, userId: { in: [...p.ids] } }, select: { id: true } })) !== null;
  }
  if (!(await agentOwned(p.orgId, slug, id))) return false;
  return agentAcl.edit(p, slug);
}

/**
 * For a conversation the server starts itself (a scheduled job's run, an app's run, a chat id it
 * made): writes the owner row before anything runs. The kind must match the id's form. False when
 * someone else already owns the id: then nothing may run or be written under it.
 */
export async function claimAtCreation(c: Owner & { id: string; kind: ConversationKind }): Promise<boolean> {
  if (conversationKind(c.id) !== c.kind) throw new Error(`not a ${c.kind} conversation: ${c.id}`);
  await insert(c, c.id, c.kind);
  return ownedBy(c, c.id);
}
