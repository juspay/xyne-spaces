/**
 * The dispatches for the tools the MCP service runs in its own process for the data plane: the
 * knowledge base and webfetch. claw-auth decides the call and names what it governs (the agent's
 * KB scope, its workspace, the agent's Spaces token); the data plane puts the model's arguments in,
 * and the result is sealed there. claw-auth never gets the arguments or the result.
 */
import { kbScopeEnv, type KbScope } from "xyne-claw-shared/mcp/spaces-tools/knowledge-base/tools";
import { KNOWLEDGE_BASE_SERVER_TYPE } from "xyne-claw-shared/mcp/spaces-tools/knowledge-base/launch";
import { WEBFETCH_SERVER_TYPE } from "xyne-claw-shared/mcp/webfetch-tools";
import type { DispatchRequest } from "xyne-claw-shared/mcp/protocol";
import { limitKnowledgeScope, type RunToolLimit } from "xyne-claw-shared";
import { prisma } from "../db.js";
import { storedRun } from "../acl/identity.js";
import { currentPrincipal } from "../acl/principal.js";
import { isAgentRunUser } from "../lib/agent-owned-run.js";
import { runClawUserToken } from "../lib/spaces-request-auth.js";
import { spacesUserIdForClawUser } from "../lib/users-jit.js";
import { resolveAgentSpacesAuth } from "../surfaces/spaces/user-auth.js";

/** The KB call of run `runId`'s agent, or why it can't run (the tool's error text). */
export async function knowledgeBaseDispatch(
  userId: string,
  agentSlug: string,
  tool: string,
  runId: string,
  /** The run's tool limit (lib/run-tool-limit-note.ts): only the knowledge it lists. */
  limit?: RunToolLimit,
  /** The org of the run's agent. */
  orgId?: string,
): Promise<DispatchRequest | { error: string }> {
  if (!orgId) return { error: `No org for this run: ${runId}` };
  const agent = await prisma.agent.findUnique({
    where: { orgId_slug: { orgId, slug: agentSlug } },
    select: { id: true, kbScope: true, collections: { select: { collectionId: true, fileId: true } } },
  });
  if (!agent) return { error: `Agent not found: ${agentSlug}` };
  // USER mode keeps the stored grants (flipping back restores the picker's selection); the
  // handlers don't use them there: what the caller can read in Spaces is the only gate.
  const scope: KbScope = limitKnowledgeScope(
    { kbScope: agent.kbScope === "USER" ? "USER" : "COLLECTIONS", grants: agent.collections },
    limit,
  ) as KbScope;
  if (limit && scope.kbScope === "COLLECTIONS" && scope.grants.length === 0) {
    return { error: "This run may not search the knowledge base." };
  }
  // The agent as its bot in Spaces, as claw-auth's own KB tools read before (surfaces/spaces/user-auth.ts).
  // An agent's own run has no person to find the workspace by: it is the one it was started in.
  const run = currentPrincipal();
  // A called agent's token names none, and shares its caller's row.
  const workspaceId = isAgentRunUser(userId) && run?.kind === "run"
    ? run.workspaceId ?? (await storedRun(runId))?.workspaceId
    : undefined;
  const auth = await resolveAgentSpacesAuth({ clawAgentId: agent.id, userId, workspaceId, caller: "agent-chat" });
  if (!auth) return { error: "Spaces session unavailable — cannot verify Knowledge Base access." };
  // USER mode reads as the run's person, as the other Spaces tools do. Granted collections are the
  // agent's, whoever asks, so they are read as its bot; so is a run with no person behind it.
  const clawUserToken = scope.kbScope === "USER" && !isAgentRunUser(userId)
    ? await runClawUserToken(runId, await spacesUserIdForClawUser(userId, auth.workspaceId).catch(() => userId), auth.workspaceId)
    : undefined;
  const inline = { workspaceId: auth.workspaceId, agentToken: auth.agentToken, kbScope: kbScopeEnv(scope), ...(clawUserToken ? { clawUserToken } : {}) };
  return inProcessDispatch(KNOWLEDGE_BASE_SERVER_TYPE, `${userId}:${KNOWLEDGE_BASE_SERVER_TYPE}:${agent.id}`, { inline }, tool);
}

/** A webfetch call: no credentials, nothing claw-auth names. */
export function webfetchDispatch(tool: string): DispatchRequest {
  return inProcessDispatch(WEBFETCH_SERVER_TYPE, WEBFETCH_SERVER_TYPE, {}, tool);
}

/** The dispatch for one in-process tool call; the data plane puts the arguments in. */
function inProcessDispatch(serverType: string, key: string, credentials: DispatchRequest["connector"]["credentials"], tool: string): DispatchRequest {
  return { session: { key, serverType, fingerprint: "" }, connector: { serverType, credentials }, tool, arguments: {}, flags: {} };
}
