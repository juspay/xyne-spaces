/**
 * Building principals from what an auth gate verified (middleware/require-auth.ts,
 * lib/service-assertion.ts, middleware/require-session-token.ts) and for workers (`runAs`).
 */
import type { Agent } from "@prisma/client";
import { prisma } from "../db.js";
import { userIdAliasesFor } from "../lib/users-jit.js";
import { AGENT_RUN_USER } from "../lib/agent-owned-run.js";
import type { SessionTokenPayload } from "../lib/session-tokens.js";
import { runAs, type Principal, type ServicePrincipalName } from "./principal.js";

/** Every id the person's rows may carry: canonical, the Spaces id they signed in with, workspace aliases. */
async function idsOf(userId: string, extra: readonly (string | undefined)[] = []): Promise<string[]> {
  const ids = await userIdAliasesFor(userId);
  return [...new Set([...ids, ...extra.filter((v): v is string => !!v)])];
}

/**
 * The org a person acts in: theirs, while it is ACTIVE and they are a current member (an OrgMember
 * row with no `leftAt`). Otherwise none, so every policy refuses what it owns. A Claw user is one
 * person in one org (another org's member is another Claw user), so a run's person never moves to a
 * different org under it.
 */
export async function activeOrgOfUser(userId: string): Promise<string | undefined> {
  const user = await prisma.user.findUnique({
    where: { id: userId, org: { status: "ACTIVE", members: { some: { userId, leftAt: null } } } },
    select: { orgId: true },
  });
  return user?.orgId ?? undefined;
}

/** `orgId` while it is ACTIVE. */
async function activeOrg(orgId: string): Promise<string | undefined> {
  const org = await prisma.organization.findUnique({ where: { id: orgId, status: "ACTIVE" }, select: { id: true } });
  return org?.id;
}

/** A person, in the org they act in now (activeOrgOfUser). With `orgId`, only while it is that org: a job's stored org gives none once they left it. */
export async function userPrincipal(userId: string, orgId: string | undefined, extraIds: readonly (string | undefined)[] = []): Promise<Principal> {
  const [ids, org] = await Promise.all([idsOf(userId, extraIds), activeOrgOfUser(userId)]);
  return { kind: "user", userId, ids, orgId: runOrg({ org: orgId }, org) };
}

/**
 * The same without looking their org up: for a gate that read `orgId` with activeOrgOfUser for this
 * request, and for ending what a person left in `orgId` (a run, a deleted chat's key), member or not.
 */
export async function userPrincipalIn(userId: string, orgId: string, extraIds: readonly (string | undefined)[] = []): Promise<Extract<Principal, { kind: "user" }>> {
  return { kind: "user", userId, ids: await idsOf(userId, extraIds), orgId };
}

/** A run's org: `orgId`, its person's or agent's now, while that is the org its token names (one minted before tokens did names none). */
export const runOrg = (run: { org?: string | undefined }, orgId: string | undefined): string | undefined =>
  run.org && run.org !== orgId ? undefined : orgId;

/** A person's run: acts as that person in their org, with the workspace it started in. */
async function personRun(run: { org?: string | undefined; userId: string; sessionId: string; agentSlug: string | undefined; workspaceId: string | null | undefined }): Promise<Principal> {
  const [ids, orgId] = await Promise.all([idsOf(run.userId), activeOrgOfUser(run.userId)]);
  return { kind: "run", userId: run.userId, sessionId: run.sessionId, agentSlug: run.agentSlug, ids, orgId: runOrg(run, orgId), ...(run.workspaceId ? { workspaceId: run.workspaceId } : {}) };
}

/**
 * The agent of a Spaces app, for a gate that has checked the token naming the app (a run's token, an
 * event or card click Spaces signed) and has no principal yet: the person or run acts from there on.
 */
export function agentOfSpacesApp(spacesAppId: string): Promise<Agent | null> {
  return runAs(servicePrincipal("run-lookup"), () => prisma.agent.findUnique({ where: { spacesAppId } }));
}

/** The agent of `agentOfSpacesApp`, only while it is added to `workspaceId`. */
export async function agentOfAppIn(spacesAppId: string, workspaceId: string): Promise<Agent | null> {
  const agent = await agentOfSpacesApp(spacesAppId);
  if (!agent) return null;
  const install = await runAs(servicePrincipal("run-lookup"), () =>
    prisma.agentSpacesInstall.findUnique({ where: { agentId_workspaceId: { agentId: agent.id, workspaceId } }, select: { agentId: true } }));
  return install ? agent : null;
}

/** The workspace an agent's bot was added to, for a caller that has only the bot's Spaces id. */
export async function workspaceOfBot(botUserId: string): Promise<string | null> {
  const install = await runAs(servicePrincipal("run-lookup"), () =>
    prisma.agentSpacesInstall.findFirst({ where: { botUserId }, select: { workspaceId: true } }));
  return install?.workspaceId ?? null;
}

/**
 * A run, from its session token. A person's run acts as that person in their org; a run the agent
 * itself owns (user "agent", lib/agent-owned-run.ts) owns only its own agent's rows (the `agent`
 * field of acl/models.ts), in the agent's org. Its token must name the agent by both its Spaces app
 * and its slug, or it has no org (and so no rows).
 */
export async function runPrincipal(run: SessionTokenPayload): Promise<Principal> {
  if (run.uid !== AGENT_RUN_USER) return personRun({ userId: run.uid, sessionId: run.sid, agentSlug: run.aslug, workspaceId: run.ws, org: run.org });
  const agent = run.appid ? await agentOfSpacesApp(run.appid) : null;
  return {
    kind: "run",
    userId: run.uid,
    sessionId: run.sid,
    agentSlug: run.aslug,
    ...(run.ws ? { workspaceId: run.ws } : {}),
    ids: [AGENT_RUN_USER],
    orgId: runOrg(run, agent && agent.slug === run.aslug ? await activeOrg(agent.orgId) : undefined),
  };
}

/**
 * A run the agent itself owns in its org, for work with no person or token behind it (a roster
 * job): it owns only this agent's rows there, as runPrincipal's agent-owned run does.
 */
export function agentPrincipal(orgId: string, agentSlug: string, sessionId = `agent-${agentSlug}`, workspaceId?: string | null): Principal {
  return { kind: "run", userId: AGENT_RUN_USER, ids: [AGENT_RUN_USER], orgId, sessionId, agentSlug, ...(workspaceId ? { workspaceId } : {}) };
}

/** Whose run it is, by its row, for whoever it acts as now. */
export function storedRun(sessionId: string) {
  return runAs(servicePrincipal("run-lookup"), () =>
    prisma.agentRun.findUnique({ where: { sessionId }, select: { userId: true, orgId: true, agentSlug: true, workspaceId: true, status: true } }));
}

/**
 * A run by its session's AgentRun row, for code holding the run's ids but not its token (ids
 * claw-auth minted, or signed into a token of its own): a person's run as runPrincipal builds it,
 * an agent's own run as agentPrincipal in the row's org, each with the workspace its row recorded.
 * Undefined without a row, when the ids held (`held`) aren't the row's, or for an agent's own run
 * whose org isn't ACTIVE.
 */
export async function storedRunPrincipal(sessionId: string, held: { userId?: string | undefined; agentSlug?: string | undefined } = {}): Promise<Principal | undefined> {
  const row = await storedRun(sessionId);
  if (!row || (held.userId && held.userId !== row.userId) || (held.agentSlug && held.agentSlug !== row.agentSlug)) return undefined;
  if (row.userId !== AGENT_RUN_USER) return personRun({ userId: row.userId, sessionId, agentSlug: row.agentSlug, workspaceId: row.workspaceId, org: row.orgId });
  const orgId = await activeOrg(row.orgId);
  return orgId ? agentPrincipal(orgId, row.agentSlug, sessionId, row.workspaceId) : undefined;
}

export function servicePrincipal(name: ServicePrincipalName): Principal {
  return { kind: "service", name };
}
