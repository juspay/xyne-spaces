/**
 * Building principals from what an auth gate verified (middleware/require-auth.ts,
 * lib/service-assertion.ts, middleware/require-session-token.ts) and for workers (`runAs`).
 */
import { prisma } from "../db.js";
import { userIdAliasesFor } from "../lib/users-jit.js";
import { AGENT_RUN_USER } from "../lib/agent-owned-run.js";
import type { SessionTokenPayload } from "../lib/session-tokens.js";
import type { Principal, ServicePrincipalName } from "./principal.js";

/** Every id the person's rows may carry: canonical, the Spaces id they signed in with, workspace aliases. */
async function idsOf(userId: string, extra: readonly (string | undefined)[] = []): Promise<string[]> {
  const ids = await userIdAliasesFor(userId);
  return [...new Set([...ids, ...extra.filter((v): v is string => !!v)])];
}

async function orgOfUser(userId: string): Promise<string | undefined> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } });
  return user?.orgId ?? undefined;
}

/** A signed-in person. `orgId` is the org their session acts in (attachOrgContext). */
export async function userPrincipal(userId: string, orgId: string | undefined, extraIds: readonly (string | undefined)[] = []): Promise<Principal> {
  return { kind: "user", userId, ids: await idsOf(userId, extraIds), orgId: orgId ?? (await orgOfUser(userId)) };
}

/**
 * A run, from its session token. A person's run acts as that person in their org; a run the agent
 * itself owns (user "agent", lib/agent-owned-run.ts) owns only its own agent's rows (the `agent`
 * field of acl/models.ts), in the agent's org. Its token must name the agent by both its Spaces app
 * and its slug, or it has no org (and so no rows).
 */
export async function runPrincipal(run: SessionTokenPayload): Promise<Principal> {
  const base = { kind: "run" as const, userId: run.uid, sessionId: run.sid, agentSlug: run.aslug };
  if (run.uid === AGENT_RUN_USER) {
    const agent = run.appid ? await prisma.agent.findUnique({ where: { spacesAppId: run.appid }, select: { orgId: true, slug: true } }) : null;
    return { ...base, ids: [AGENT_RUN_USER], orgId: agent && agent.slug === run.aslug ? agent.orgId : undefined };
  }
  return { ...base, ids: await idsOf(run.uid), orgId: await orgOfUser(run.uid) };
}

/**
 * A run the agent itself owns in its org, for work with no person or token behind it (a roster
 * job): it owns only this agent's rows there, as runPrincipal's agent-owned run does.
 */
export function agentPrincipal(orgId: string, agentSlug: string, sessionId = `agent-${agentSlug}`): Principal {
  return { kind: "run", userId: AGENT_RUN_USER, ids: [AGENT_RUN_USER], orgId, sessionId, agentSlug };
}

export function servicePrincipal(name: ServicePrincipalName): Principal {
  return { kind: "service", name };
}
