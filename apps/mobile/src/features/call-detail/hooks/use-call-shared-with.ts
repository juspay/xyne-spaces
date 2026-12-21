import { useMemo } from 'react';
import { ChannelVisibility } from '@xyne/shared';

import type { ShareAccessEntry } from '@/src/components/recordings/ShareRecordingSheet';
import { useAllChannels } from '@/src/hooks/useChannels';
import { useUserGroups } from '@/src/hooks/useUserGroups';
import { useUsers } from '@/src/hooks/useUsers';

import type { CallDetailData } from './use-call-detail-data';

/** The EntityAccess rows `queries.callById` relates as `shares` (revoked ones are filtered out). */
interface CallShareRow {
  id: string;
  userId?: string | null;
  channelId?: string | null;
  userGroupId?: string | null;
  metadata?: unknown;
}

function getSharePost(metadata: unknown): { channelId: string; conversationId: string } | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const { channelId, conversationId } = metadata as Record<string, unknown>;
  return typeof channelId === 'string' && typeof conversationId === 'string'
    ? { channelId, conversationId }
    : null;
}

/**
 * Who a call is shared with, for the Post to channel sheet: its owner first,
 * then each person, channel and group it was shared to, without the ones
 * `revokedShareIds` has just taken away.
 */
export function useCallSharedWith(
  call: CallDetailData['call'],
  revokedShareIds: ReadonlySet<string>,
): ShareAccessEntry[] {
  const allUsers = useUsers();
  const allChannels = useAllChannels();
  const userGroups = useUserGroups();

  return useMemo<ShareAccessEntry[]>(() => {
    if (!call) return [];
    const userName = (id: string): string => allUsers.find(u => u.id === id)?.name ?? id;
    const shares = ((call as { shares?: CallShareRow[] }).shares ?? []).filter(
      share => !revokedShareIds.has(share.id),
    );
    const entries: ShareAccessEntry[] = shares.map(share => {
      const post = getSharePost(share.metadata);
      if (share.userGroupId) {
        return {
          key: share.id,
          kind: 'user_group',
          targetId: share.userGroupId,
          label: userGroups.find(g => g.id === share.userGroupId)?.name ?? share.userGroupId,
          post,
        };
      }
      if (share.channelId) {
        const channel = allChannels.find(c => c.id === share.channelId);
        return {
          key: share.id,
          kind: 'channel',
          targetId: share.channelId,
          label: channel?.name ?? 'Private channel',
          isPrivate: channel?.visibility === ChannelVisibility.PRIVATE,
          post,
        };
      }
      return {
        key: share.id,
        kind: 'user',
        targetId: share.userId ?? '',
        label: userName(share.userId ?? ''),
        post,
      };
    });
    const ownerId = call.createdByUserId;
    return ownerId
      ? [
          { key: `owner-${ownerId}`, kind: 'owner', targetId: ownerId, label: userName(ownerId) },
          ...entries,
        ]
      : entries;
  }, [call, allUsers, allChannels, userGroups, revokedShareIds]);
}
