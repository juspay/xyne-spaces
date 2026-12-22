/**
 * Conversations. The owner is whoever wrote to the id first, or the run that minted it (the
 * Conversation row, which also keeps the conversation's kind); every later write must come from
 * that owner, or, for a Spaces thread, from a member Spaces says may access it. A claimed id's
 * kind is its row's; an unclaimed one's is read from the id's form (lib/conversation-kind.ts),
 * and only ids a client mints may be claimed by naming them:
 *
 *   direct      a chat (`chat-<uuid>`; a new one in any other form is refused): claimed by its first
 *               writer, then its owner's
 *   thread      a Spaces thread: a member Spaces says "ok" for (any of the person's ids), who
 *               claims it if nobody has. Denied for every id refuses, the owner too. While Spaces
 *               can't answer, only the thread's owner keeps reading and writing; nothing is claimed.
 *   a2a         a delegation's: claimed by the run that names it first
 *   scheduled   a job's run: claimed for the job's owner when the scheduler starts it
 *               (claimAtCreation); a person reads and writes it only as that owner
 *   app         an artifact app's: claimed for the person running the app when the run starts
 *               (claimAtCreation); its owner reads it, only the app's runs write it
 *   automation, agent
 *               runs' own conversations: no person reads or writes them
 *
 * A conversation an agent's own run holds (owner "agent") is that agent's: its row names the
 * agent, and only that agent's runs hold it.
 *   other       an id of no known kind and not a Spaces thread's: nobody claims, reads or writes it
 *
 * A run writes a thread as above, and any other conversation its person owns. read() is the
 * owner, or for a thread the same rule as write, and never claims. write() passes with the claim
 * to make (acl/guard.ts): the guard makes it once every check passed; a handler's own call makes
 * it with settle().
 *
 * Ids may carry a branch suffix (`<id>__branch__<msg>`); the base id is the conversation.
 */
import { prisma } from "../../db.js";
import { baseConversationId, checkConversationAccess } from "../../lib/conversation-access.js";
import { conversationKind, isNewChatId, type ConversationKind } from "../../lib/conversation-kind.js";
import type { Claim, Verdict } from "../guard.js";
import { isAgentRunUser } from "../../lib/agent-owned-run.js";
import { isPersonInOrg, type PersonInOrg, type Principal } from "../principal.js";

/** Runs' own conversations no person reads. */
const RUNS_READ: ReadonlySet<ConversationKind> = new Set(["automation", "agent", "a2a"]);
/** Runs' own conversations no person writes: those, and an app's (only its runs write it). */
const RUNS_WRITE: ReadonlySet<ConversationKind> = new Set([...RUNS_READ, "app"]);

/** Kinds an unclaimed id may have: the ones a client mints. Any other unclaimed id is "other". */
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

export function ownerOf(p: PersonInOrg): Owner {
  return { userId: p.userId, ids: p.ids, orgId: p.orgId, agentSlug: p.kind === "run" ? p.agentSlug : undefined };
}

function rowOf(id: string): Promise<Row | null> {
  return prisma.conversation.findUnique({ where: { id }, select: { orgId: true, ownerUserId: true, kind: true, agentSlug: true } });
}

function kindOf(id: string, row: Row | null): ConversationKind {
  if (row) return row.kind as ConversationKind;
  const kind = conversationKind(id);
  return CLIENT_MINTED.has(kind) ? kind : "other";
}

function held(row: Row | null, o: Owner): boolean {
  if (!row || row.orgId !== o.orgId || !o.ids.includes(row.ownerUserId)) return false;
  return !isAgentRunUser(row.ownerUserId) || (!!o.agentSlug && row.agentSlug === o.agentSlug);
}

/** Whether `o` holds the conversation. */
export async function ownedBy(o: Owner, id: string): Promise<boolean> {
  return held(await rowOf(id), o);
}

/**
 * Spaces keys thread membership by its own ids: any of the person's ids may be the member.
 * "member" when Spaces says ok for one, "denied" when it denies every one, else "unanswered".
 */
async function spacesVerdict(p: PersonInOrg, id: string): Promise<"member" | "denied" | "unanswered"> {
  const verdicts = await Promise.all(p.ids.map((userId) => checkConversationAccess(id, userId)));
  if (verdicts.includes("ok")) return "member";
  return verdicts.every((v) => v === "denied") ? "denied" : "unanswered";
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

/** A member's claim on an unclaimed thread: written if still nobody has; whoever holds it, the member may write. */
function memberClaim(p: PersonInOrg, id: string): Claim {
  return {
    possible: async () => true,
    make: async () => {
      await insert(ownerOf(p), id, "thread");
      return true;
    },
  };
}

/** Claim the id if nobody has, then be its owner (whoever lost the race isn't). */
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

export async function write(p: Principal, rawId: string): Promise<Verdict> {
  const id = baseConversationId(rawId);
  if (!id || !isPersonInOrg(p)) return false;
  const row = await rowOf(id);
  const kind = kindOf(id, row);
  if (kind === "other") return false;
  const owner = held(row, ownerOf(p));
  if (kind === "thread") {
    const verdict = await spacesVerdict(p, id);
    if (verdict === "member") return row ? true : { ok: true, claim: memberClaim(p, id) };
    return verdict === "unanswered" && owner;
  }
  if (p.kind === "user" && RUNS_WRITE.has(kind)) return false;
  if (owner) return true;
  // Someone else's. Unclaimed: a person claims their own chat; a run, a delegation's conversation.
  if (row || kind !== (p.kind === "user" ? "direct" : "a2a")) return false;
  if (kind === "direct" && !isNewChatId(id)) return false;
  return { ok: true, claim: ownerClaim(p, id, kind) };
}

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
 * A conversation a server-side minter starts (a scheduled job's run, an artifact app's run, a
 * minted chat id): claimed for its owner with its kind, which must be the id's form. False when
 * someone else holds it (checked against all of the owner's ids): nothing may run or be written
 * under it.
 */
export async function claimAtCreation(c: Owner & { id: string; kind: ConversationKind }): Promise<boolean> {
  if (conversationKind(c.id) !== c.kind) throw new Error(`not a ${c.kind} conversation: ${c.id}`);
  await insert(c, c.id, c.kind);
  return ownedBy(c, c.id);
}
