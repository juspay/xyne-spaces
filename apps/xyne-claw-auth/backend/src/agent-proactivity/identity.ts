/**
 * The Spaces identity an unprompted run acts as.
 *
 * FAIL-CLOSED: a run nobody asked for must act as the agent's own app identity or
 * not at all. Falling back to a user token would mean a background run acting with
 * a human's credentials.
 */

import { getAgentBotAuth, type BotRef } from "../lib/spaces-bot.js";

/** Auth for reads/writes performed as the agent's Spaces bot (its principal in the workspace). */
export interface AgentSpacesIdentity {
  bot: BotRef;
  /** Agent token (the agent itself, 10 minutes) fetched when the run was requested. */
  agentToken: string;
  spacesAppId: string;
  spacesAppUserId: string;
  workspaceId: string;
}

export class AgentIdentityError extends Error {
  constructor(agentSlug: string, reason: string) {
    super(`Agent "${agentSlug}" cannot run unattended: ${reason}`);
    this.name = "AgentIdentityError";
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
  if (!auth) throw new AgentIdentityError(agent.slug, "the agent is not added to this Spaces workspace");
  return { bot, agentToken: auth.token, spacesAppId: agent.spacesAppId ?? "", spacesAppUserId: auth.botUserId, workspaceId };
}
