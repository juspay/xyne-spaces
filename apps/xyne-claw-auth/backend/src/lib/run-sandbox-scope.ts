/**
 * Which org and workspace a run's sandbox profiles come from, from claw-auth's own records for the
 * run's token, never from a request body: built-ins as the run's org has them, plus the workspace
 * recorded when the run started (the one start-run set as agentConfig.workspaceId).
 */
import { prisma } from "../db.js";
import { storedRunPrincipal } from "../acl/identity.js";
import { currentPrincipal } from "../acl/principal.js";

export interface RunSandboxScope {
  workspaceId: string | null;
  /** The run's org, whose sandbox profiles apply; null = the code's built-ins only. */
  orgId: string | null;
}

export interface RunSandboxSession {
  userId: string;
  sessionId?: string | undefined;
  agentSlug?: string | undefined;
  spacesAppId?: string | undefined;
}

/** The run's org, and the workspace recorded when it started. */
export async function resolveRunSandboxScope(session: RunSandboxSession): Promise<RunSandboxScope> {
  return { workspaceId: await runWorkspaceId(session), orgId: await runOrgId(session) };
}

/** From the run's token, else (an agent the run called) from the run's row; null = built-ins only. */
async function runWorkspaceId(session: RunSandboxSession): Promise<string | null> {
  const p = currentPrincipal();
  if (p?.kind === "run" && p.workspaceId) return p.workspaceId;
  const started = session.sessionId ? await storedRunPrincipal(session.sessionId, { userId: session.userId }) : undefined;
  return (started?.kind === "run" && started.workspaceId) || null;
}

/**
 * The run's org: the org its run row was started in (the agent's), else the Spaces app agent's org,
 * else the session user's org, the order routes/mcp.ts resolves a session's agent org in.
 */
async function runOrgId(session: RunSandboxSession): Promise<string | null> {
  if (session.sessionId) {
    const run = await prisma.agentRun.findUnique({ where: { sessionId: session.sessionId }, select: { orgId: true } });
    if (run) return run.orgId;
  }
  if (session.spacesAppId) {
    const agent = await prisma.agent.findUnique({ where: { spacesAppId: session.spacesAppId }, select: { orgId: true } });
    return agent?.orgId ?? null;
  }
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { orgId: true } });
  return user?.orgId ?? null;
}
