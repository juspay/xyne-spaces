import type { IndexJob } from '@xyne/orchestrator';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { resolveOrgAndWorkspace } from '@/zero/vespa-injection/core/mapper';
import { channelDisplayName } from './fetchMessage';

/** Everything a channel's Vespa document is built from, read as mapChannel reads it. No column it indexes is encrypted. */
export function fetchChannel(job: IndexJob) {
  return readChannel(job.docId, job.orgId);
}

/** The row fetchChannel reads for an existing channel. */
export type ChannelRow = Exclude<Awaited<ReturnType<typeof readChannel>>, null>;

export async function readChannel(channelId: string, orgId?: string) {
  const channel = await db.channel.findUnique({ where: { id: channelId } });
  if (!channel) {
    return null;
  }

  const [participants, owner, channelName, stats] = await Promise.all([
    // The same query as mapChannel, so the permissions come back in the same order.
    db.channelParticipant.findMany({ where: { channelId } }),
    resolveOrgAndWorkspace(channel.workspaceId, undefined, orgId),
    channelDisplayName(channel.name, channel.scopeType),
    db.channelStats.findUnique({ where: { channelId }, select: { lastActivityAt: true } }),
  ]);
  if (!owner.workspaceId) {
    logger.warn(`[fetchChannel] workspaceId not found for channel ${channelId}`);
  }

  return {
    channel,
    participants: participants.map(participant => participant.userId),
    channelName,
    lastActivityAt: stats?.lastActivityAt ?? channel.createdAt,
    workspaceId: owner.workspaceId,
    orgId: owner.orgId,
  };
}
