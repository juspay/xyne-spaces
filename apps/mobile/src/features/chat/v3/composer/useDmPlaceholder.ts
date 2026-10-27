import { useMemo } from 'react';
import { ChannelScopeType } from '@xyne/shared';
import type { VisibleChannel } from '@xyne/shared/hooks';

import { getChannelDisplayName } from '@/src/hooks/useChannels';
import { parseDMParticipantIds } from '@/src/utils/channel-utils';

import { useLocalUsers } from '../local/directory/useDirectory';

/** `Message <name>` for a DM (v2 `ChatChannelScreen`), named from stored users. */
export const useDmPlaceholder = (
  channel: VisibleChannel | undefined,
  selfId: string | undefined,
): string | undefined => {
  const isDm = channel?.scopeType === ChannelScopeType.DM;
  const ids = useMemo(
    () => (isDm && channel ? parseDMParticipantIds(channel) : []),
    [channel, isDm],
  );
  const users = useLocalUsers(ids);
  return useMemo(
    () =>
      isDm && channel
        ? `Message ${getChannelDisplayName(channel, selfId ?? '', [...users.values()])}`
        : undefined,
    [channel, isDm, selfId, users],
  );
};
