/**
 * The agent's Spaces bot identity, and the fail-closed error when it has none.
 *
 * All that remains of the awakening feature's dispatch: the unattended
 * heartbeat/reflex runs were retired (their workers, queue and routes are gone,
 * and the refactor plan marks both endpoints `prune`). These two exports survive
 * because agent-proactivity — which IS live — resolves the same bot identity
 * before dispatching a draft, and wants the same fail-closed behaviour.
 *
 * Pre-flight is FAIL-CLOSED on identity: an unattended run must act as the
 * agent's own app identity or not at all. Falling back to a user token would
 * mean a background loop acting with a human's credentials.
 */

import type { AgentSpacesIdentity } from "./types.js";
import { getAgentBotAuth, type BotRef } from "../lib/spaces-bot.js";

export class AwakeningIdentityError extends Error {
  constructor(agentSlug: string, reason: string) {
    super(`Agent "${agentSlug}" cannot run unattended: ${reason}`);
    this.name = "AwakeningIdentityError";
  }
}

interface AgentIdentityRow {
  id: string;
  slug: string;
  orgId: string;
  config: unknown;
  spacesAppId: string | null;
}

/**
 * The agent's Spaces bot identity in `workspaceId` (its principal there).
 * Throws rather than degrading — see the fail-closed note above.
 */
export async function resolveAgentIdentity(agent: AgentIdentityRow, workspaceId: string): Promise<AgentSpacesIdentity> {
  const bot: BotRef = { clawAgentId: agent.id, workspaceId };
  const auth = await getAgentBotAuth(bot.clawAgentId, bot.workspaceId);
  if (!auth) throw new AwakeningIdentityError(agent.slug, "the agent is not added to this Spaces workspace");
  return { bot, agentToken: auth.token, spacesAppId: agent.spacesAppId ?? "", spacesAppUserId: auth.botUserId, workspaceId };
}
