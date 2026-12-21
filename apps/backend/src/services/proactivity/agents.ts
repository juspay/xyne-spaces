import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { listS2SClawAgents, type S2SClawAgent } from '@/services/clawAgentService';
import type { AgentCard } from './types';

/**
 * claw-auth's list of the agents added to a workspace (cached in listS2SClawAgents): it is read on
 * every episode that passes the gate. A failed fetch keeps the last good list, else none.
 */
async function allAgents(workspaceId: string): Promise<S2SClawAgent[]> {
  try {
    return await listS2SClawAgents(workspaceId, { lastGoodOnError: true });
  } catch (error) {
    logger.warn('[Proactivity] agent list unavailable', { workspaceId, error });
    return [];
  }
}

/** What routing reads: the owner's text or the generated card. */
export const routingTextOf = (agent: S2SClawAgent): string =>
  agent.proactivity?.description?.trim() ?? '';

const asCard = (agent: S2SClawAgent, name: string): AgentCard | null => {
  const description = routingTextOf(agent);
  if (!description || !agent.spacesAppUserId) return null;
  return { slug: agent.slug, userId: agent.spacesAppUserId, name, description };
};

/**
 * Agents in the channel that may answer without a mention: every agent whose bot is a
 * member, once it has a routing card. The channel's mode is the only switch.
 */
export async function proactiveAgentsIn(workspaceId: string, channelId: string): Promise<AgentCard[]> {
  const agents = (await allAgents(workspaceId)).filter((a) => routingTextOf(a) && a.spacesAppUserId);
  if (agents.length === 0) return [];
  const members = await db.channelParticipant.findMany({
    where: { channelId, userId: { in: agents.map((a) => a.spacesAppUserId!) } },
    select: { userId: true, user: { select: { name: true, displayName: true } } },
  });
  const names = new Map(members.map((m) => [m.userId, m.user?.displayName || m.user?.name]));
  return agents.flatMap((agent) => {
    const name = names.get(agent.spacesAppUserId!);
    if (name === undefined) return [];
    const card = asCard(agent, name || agent.name);
    return card ? [card] : [];
  });
}

/** The claw agent with this slug in the workspace, if any. */
export async function agentBySlug(workspaceId: string, slug: string): Promise<S2SClawAgent | null> {
  return (await allAgents(workspaceId)).find((a) => a.slug === slug) ?? null;
}

/** The claw agent behind a bot user in the workspace, if any; for follow-ups. */
export async function agentByUserId(workspaceId: string, userId: string): Promise<S2SClawAgent | null> {
  return (await allAgents(workspaceId)).find((a) => a.spacesAppUserId === userId) ?? null;
}

/** The bot users of the claw agents added to the workspace. */
export async function agentUserIds(workspaceId: string): Promise<Set<string>> {
  return new Set(
    (await allAgents(workspaceId)).flatMap((a) => (a.spacesAppUserId ? [a.spacesAppUserId] : []))
  );
}

/** Whether any of these users is a claw agent's bot: a message tagging one goes the normal way. */
export async function includesAgent(workspaceId: string, userIds: string[]): Promise<boolean> {
  if (userIds.length === 0) return false;
  const agentUsers = await agentUserIds(workspaceId);
  return userIds.some((id) => agentUsers.has(id));
}
