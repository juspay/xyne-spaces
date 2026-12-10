import { ChannelScopeType } from '@xyne/shared';
import { inWorkspace } from '../base';
import { currentWorkspaceScope } from '@/database/tenant/context';
import type { Db, DbChannel } from '@/database/db';

/**
 * Relocated from ChannelRepository.getScopeType. Read under workspace scope so a legitimate
 * non-member caller can still classify the channel: a large group call sits in the organizer's
 * self-DM, which no other participant belongs to, so the per-user channel ACL would hide it.
 */
export async function getChannelScopeTypeInWorkspace(db: Db, channelId: string): Promise<DbChannel['scopeType'] | null> {
  return inWorkspace(
    ['Channel'],
    'channel scope lookup must see channels the caller is not a member of (e.g. organizer self-DM of a group call)',
    currentWorkspaceScope(),
    async () => {
      const channel = await db.channel.findUnique({
        where: { id: channelId },
        select: { scopeType: true },
      });
      return channel?.scopeType ?? null;
    },
  );
}

/**
 * Relocated from ChannelRepository.getDMChannel. The existence probe drops the per-user channel
 * ACL so a non-participant caller (e.g. an automation submitter probing an admin's bot DM) sees
 * the existing PRIVATE DM instead of minting a duplicate. orderBy asc pins the oldest as canonical.
 */
export async function findDmChannelInWorkspace(db: Db, userId1: string, userId2: string): Promise<DbChannel | null> {
  return inWorkspace(
    ['Channel'],
    'DM existence probe must not be filtered by caller participation, or duplicates get minted',
    currentWorkspaceScope(),
    async () => {
      // Self-DM: channel name is stored as single userId, scopeType DM
      if (userId1 === userId2) {
        return await db.channel.findFirst({
          where: { name: userId1, scopeType: ChannelScopeType.DM },
          orderBy: { createdAt: 'asc' },
        });
      }
      // For 1:1 DM channels, name is sorted user IDs joined by comma
      const name = [userId1, userId2].sort().join(",");
      return await db.channel.findFirst({
        where: { name },
        orderBy: { createdAt: 'asc' },
      });
    },
  );
}

/**
 * Relocated from ChannelRepository.getGroupChannelByMembers. Same rationale as
 * findDmChannelInWorkspace: the existence probe must not be filtered by the caller's
 * participation, and must resolve to a single canonical (oldest) row.
 */
export async function findGroupDmChannelByNameInWorkspace(db: Db, name: string): Promise<DbChannel | null> {
  return inWorkspace(
    ['Channel'],
    'group DM existence probe must not be filtered by caller participation, or duplicates get minted',
    currentWorkspaceScope(),
    async () =>
      db.channel.findFirst({
        where: {
          scopeType: ChannelScopeType.GROUP_DM,
          name: name,
        },
        orderBy: { createdAt: 'asc' },
      }),
  );
}

/**
 * Relocated from ChannelUserStatusRepository.reopenForAllParticipants. Keyed on the channel:
 * every participant's row is reopened, not just the sender's.
 */
export async function reopenClosedStatusesForChannel(db: Db, channelId: string): Promise<void> {
  await inWorkspace(
    ['ChannelUserStatus'],
    'reopening a DM updates every participant\'s status row, not just the sender\'s',
    currentWorkspaceScope(),
    async () =>
      db.channelUserStatus.updateMany({
        where: {
          channelId,
          isClosed: true,
        },
        data: {
          isClosed: false,
          updatedAt: new Date(),
        },
      }),
  );
}

/**
 * Relocated from EmailRepository.findExistingExternalMessageIds. Ingestion dedupe: keyed on the
 * target channel, not on the triggering user.
 */
export async function findEmailExternalIdsInChannel(
  db: Db,
  externalMessageIds: string[],
  channelId: string,
): Promise<Array<{ externalMessageId: string }>> {
  return inWorkspace(
    ['Email'],
    'email ingestion dedupe is keyed on the target channel, not on the triggering user',
    currentWorkspaceScope(),
    async () =>
      db.email.findMany({
        where: {
          externalMessageId: { in: externalMessageIds },
          channelId,
        },
        select: { externalMessageId: true },
      }),
  );
}
