/**
 * Ids that come from a running agent or a card click.
 *
 *   guard({ who: ["run"], body: { subagentId: ownSubagent } })
 *   → ownSubagent(p, "subagent-1", req)   may this run use this subagent?
 */
import type { Request } from "express";
import { buildSandboxStoreKey, resolveAgentToolsConfig } from "xyne-claw-shared";
import { prisma } from "../../db.js";
import { getQuestion } from "../../lib/pending-questions.js";
import { isCanvasRun } from "../../lib/callback-binding.js";
import { isAgentRunUser } from "../../lib/agent-owned-run.js";
import { agentPrincipal, storedRunPrincipal } from "../identity.js";
import { isPerson, isSelf, runAs, type Principal } from "../principal.js";
import type { Verdict } from "../guard.js";
import { write as writeConversation } from "./conversation.js";

/** Is this one of the caller's own ids (Claw, Spaces or workspace)? */
export function self(p: Principal, userId: string): boolean {
  return isSelf(p, userId);
}

const AGENT_SELECT = { orgId: true, slug: true, config: true, delegationTier: true } as const;

/** The agent this run belongs to: by the Spaces app in its token, or else by slug in the run's org. */
async function runAgent(p: Principal, req: Request) {
  if (p.kind !== "run") return null;
  const appId = req.session?.spacesAppId;
  if (appId) return prisma.agent.findUnique({ where: { spacesAppId: appId }, select: AGENT_SELECT });
  if (!p.agentSlug || !p.orgId) return null;
  return prisma.agent.findUnique({ where: { orgId_slug: { orgId: p.orgId, slug: p.agentSlug } }, select: AGENT_SELECT });
}

/**
 * May this run use this subagent? It must be switched on, in the agent's org, and picked in the
 * agent's tool settings.
 */
export async function ownSubagent(p: Principal, subagentId: string, req: Request): Promise<boolean> {
  const agent = await runAgent(p, req);
  if (!agent || (p.kind === "run" && p.agentSlug && p.agentSlug !== agent.slug)) return false;
  // The subagents picked for the agent. No selection at all means any of its org's; an empty one, none.
  const selection = resolveAgentToolsConfig(agent.config as Record<string, unknown> | null, agent.delegationTier);
  const names = selection ? (selection.subagents ?? []).filter((n): n is string => typeof n === "string" && !!n) : undefined;
  if (names?.length === 0) return false;
  const subagent = await prisma.subagentDefinition.findFirst({
    where: { id: subagentId, orgId: agent.orgId, enabled: true, ...(names ? { name: { in: names } } : {}) },
    select: { id: true },
  });
  return !!subagent;
}

/** Was this question asked to the caller (for a run, to the run's person)? */
export async function ownQuestion(p: Principal, questionId: string): Promise<boolean> {
  if (!isPerson(p)) return false;
  const question = await getQuestion(questionId);
  return !!question && isSelf(p, question.userId);
}

/** Is this the run that is generating this canvas? */
export async function canvasRun(p: Principal, canvasId: string): Promise<boolean> {
  return p.kind === "run" && isCanvasRun(p.sessionId, canvasId);
}

/**
 * The id of a delegation's own conversation: `a2a_` and a UUID, with nothing after it.
 * When agent A calls agent B, B (the "callee") runs in a new conversation with an id like this.
 */
const CALLEE_CONVERSATION = /^a2a_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * May this callee write in `conversationId`?
 *
 *   a person's run        → checked as that person
 *   an agent's own run    → checked as the callee agent, in the org the run was started in
 */
async function calleeMayWrite(p: Extract<Principal, { kind: "run" }>, conversationId: string): Promise<Verdict> {
  // The usual case: we already know the org, or a person is behind the run. The normal rule decides.
  // What is left below is an agent's own run (an automation, say) with no org: its org is found
  // through the agent's Spaces app, and this callee has no app.
  if (p.orgId || !isAgentRunUser(p.userId) || !p.agentSlug) return writeConversation(p, conversationId);

  // Find the org in the run's database row instead. claw-auth wrote that row when it started the run,
  // and `sessionId` comes from the signed token, so the caller can't choose the org. `userId` must
  // match the row's, or we get nothing back.
  const started = await storedRunPrincipal(p.sessionId, { userId: p.userId });

  // No row, or its org is no longer active: refuse.
  if (started?.kind !== "run" || !started.orgId) return false;

  // The identity to check with: the callee agent (from the token), in the org we just found. The row
  // itself names the caller agent, so its slug is not the one to use.
  const callee = agentPrincipal(started.orgId, p.agentSlug, p.sessionId, started.workspaceId);

  // Ask the normal rule as the callee. runAs matters because the database only returns rows the
  // acting identity may see, and `p` has no org, so as `p` every query would come back empty.
  const verdict = await runAs(callee, () => writeConversation(callee, conversationId));

  // A plain yes or no (or a yes with nothing left to do) is the final answer.
  if (typeof verdict === "boolean" || !verdict.claim) return verdict;

  // Otherwise it is "yes, and make them the owner": nobody owns this conversation yet. The guard
  // records the owner later, after this function has returned and we are back to being `p`. So wrap
  // both steps to run as the callee too, or the database would refuse the insert.
  const { possible, make } = verdict.claim;
  return { ok: true, claim: { possible: () => runAs(callee, possible), make: () => runAs(callee, make) } };
}

/**
 * Is `key` the session this run keeps its transcript in? Used by the lock routes, so that a run can
 * lock only its own session.
 *
 * A session key is the conversation id plus the agent, e.g. `chat-123_helper`. We never trust the key
 * in the URL: we rebuild the run's own key from its signed token and compare the two.
 */
export async function ownSession(p: Principal, key: string, req: Request): Promise<Verdict> {
  // Only a run has a session. People and services are refused.
  if (p.kind !== "run") return false;

  // Builds this run's key for a conversation, with the same function the runtime uses, so both sides
  // always agree: ("chat-123") → "chat-123_helper".
  const keyOf = (conversationId: string) => buildSandboxStoreKey(p.userId, conversationId, p.agentSlug) ?? conversationId;

  // Case 1, a normal run: its token says which conversation it is for. claw-auth signed the token, so
  // the runtime can't change it. The key must be exactly that conversation's.
  const signed = req.session?.sessionConversationId;
  if (signed) return keyOf(signed) === key;

  // Case 2, a callee: the runtime makes up its conversation id during the caller's run, after the token
  // was signed, so the token can't name it. We check the key's shape, then who owns the conversation.
  if (key.startsWith("a2a_")) {
    // Without an agent in the token we can't tell which agent's key this should be.
    if (!p.agentSlug) return false;

    // Find what this agent adds after a conversation id, by building a key for a dummy one, "c", and
    // dropping the "c": `_helper`, or `-<person>_digital-twin` for the twin (one session per person).
    const suffix = keyOf("c").slice(1);

    // Cut that ending off the key. What is left should be the conversation id.
    const conversationId = key.slice(0, key.length - suffix.length);

    // All three must hold:
    //   1. the key ends with this agent's own suffix;
    //   2. the rest is exactly `a2a_<uuid>`. Without this, agent `bar` would pass for
    //      `a2a_<uuid>_foo_bar`, which is agent `foo_bar`'s: it ends in `_bar` too;
    //   3. this callee may write in that conversation: it is its own, or nobody's yet.
    return key.endsWith(suffix) && CALLEE_CONVERSATION.test(conversationId) && calleeMayWrite(p, conversationId);
  }

  // Case 3, an older token, from before tokens named the conversation (a run already queued when this
  // was deployed): look the conversation up in the run's database row.
  const run = await prisma.agentRun.findUnique({ where: { sessionId: p.sessionId }, select: { conversationId: true, agentSlug: true } });

  // The row must have a conversation, the key must be that conversation's, and the row must be for this
  // same agent. The agent check matters because a callee's token carries its caller's session id:
  // without it, a callee would be checked against its caller's row.
  return !!run?.conversationId && run.agentSlug === p.agentSlug && keyOf(run.conversationId) === key;
}
