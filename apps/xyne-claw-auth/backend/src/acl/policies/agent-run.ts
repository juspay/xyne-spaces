/**
 * Agent runs (AgentRun rows), by session id: whose run is it, and who else may look.
 *
 *   guard({ who: ["user"], params: { sessionId: own } })
 *   → own(p, "session-1")   is this their own run?
 *
 * A person sees their own runs. The wider views below also call addGrant, which records the extra rows
 * this request may reach. The database rules read it (acl/backstop.ts), for the models that have one in
 * acl/models.ts.
 *
 *   rule           who passes                                    what it opens
 *   own            the run's person                              nothing more
 *   orgRun         an agent admin, signed in                     that one run
 *   orgView        an agent admin                                the org's runs, read only
 *   agentView      whoever may edit the agent                    that agent's runs
 *   threadRuns     whoever may write in the conversation         the agent's running runs in it
 *   sharedRuns     whoever may read the conversation             the agent's runs in it, read only, except
 *                                                                those that used someone's own credential
 *   openChildren   not a check: the caller has found the run     the runs it started, read only
 *   openSessions   not a check: the caller has already decided   the named sessions of one agent, read only
 *
 * The two thread views leave digital twins out: every person's twin has the same slug, but each is its own
 * agent with its own session, whose drafts only its person sees. People reach their own twin's runs as theirs.
 *
 * A person's run gets the views its person has. An agent's own run (its person is "agent") is nobody's
 * admin or editor, so it gets none.
 */
import { isDigitalTwinAgent } from "xyne-claw-shared";
import { prisma } from "../../db.js";
import { addGrant, isPersonInOrg, type Principal } from "../principal.js";
import { edit } from "./agent.js";
import { read as conversationRead, write as conversationWrite } from "./conversation.js";
import { agentAdmin } from "./org.js";

/** Is this their own run? */
export async function own(p: Principal, sessionId: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.agentRun.findFirst({ where: { sessionId, orgId: p.orgId, userId: { in: [...p.ids] } }, select: { id: true } }));
}

/** May `p` open this run of the org? Agent admins only, and not from inside a run. */
export async function orgRun(p: Principal, sessionId: string): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId || !(await agentAdmin(p))) return false;
  addGrant("AgentRun", { sessionId, orgId: p.orgId });
  return !!(await prisma.agentRun.findFirst({ where: { sessionId, orgId: p.orgId }, select: { id: true } }));
}

/** May `p` see every run of the org? Agent admins only. */
export async function orgView(p: Principal): Promise<boolean> {
  if (!isPersonInOrg(p) || !(await agentAdmin(p))) return false;
  addGrant("AgentRun", { orgId: p.orgId }, { read: true });
  return true;
}

/** May `p` see all runs of this agent? Whoever may edit the agent. */
export async function agentView(p: Principal, slug: string): Promise<boolean> {
  if (!isPersonInOrg(p) || !(await edit(p, slug))) return false;
  addGrant("AgentRun", { orgId: p.orgId, agentSlug: slug });
  return true;
}

/**
 * Open these sessions of `slug`. It checks nothing itself: call it only once the person is allowed to
 * see them.
 */
export function openSessions(p: Principal, slug: string, sessionIds: readonly string[]): void {
  if (isPersonInOrg(p)) addGrant("AgentRun", { orgId: p.orgId, agentSlug: slug, sessionId: { in: [...sessionIds] } }, { read: true });
}

/** Open the runs `sessionId` started. It checks nothing itself: call it only once the person may see that run. */
export function openChildren(p: Principal, sessionId: string): void {
  if (isPersonInOrg(p)) addGrant("AgentRun", { orgId: p.orgId, parentSessionId: sessionId }, { read: true });
}

/**
 * May `p` see what this agent did in the conversation, whoever asked? Whoever may read there. A run that
 * used its person's own credential stays theirs.
 */
export async function sharedRuns(p: Principal, conversationId: string, slug: string): Promise<boolean> {
  if (isDigitalTwinAgent(slug) || !isPersonInOrg(p) || !(await conversationRead(p, conversationId))) return false;
  addGrant("AgentRun", { orgId: p.orgId, conversationId, agentSlug: slug, usedUserToken: false }, { read: true });
  return true;
}

/** May `p` stop this agent in the conversation? Whoever may write there, whoever started the runs. */
export async function threadRuns(p: Principal, conversationId: string, slug: string): Promise<boolean> {
  // Only whether they may write matters: stopping a run claims no conversation.
  if (isDigitalTwinAgent(slug) || !isPersonInOrg(p) || (await conversationWrite(p, conversationId)) === false) return false;
  addGrant("AgentRun", { orgId: p.orgId, conversationId, agentSlug: slug, status: "running" });
  return true;
}
