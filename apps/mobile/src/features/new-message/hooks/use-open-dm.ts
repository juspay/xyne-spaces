import { useSelector } from '@xstate/react';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';

import { useAuth } from '@/src/contexts/AuthContext';
import { stateMachineActor } from '@/src/machines/appStateMachine';
import { ChannelService } from '@/src/services/ChannelService';
import { toast } from '@/src/ui/toast';
import { findOneToOneDmChannel } from '@/src/utils/channel-utils';
import { openBaseChatRoute } from '@/src/utils/openChatRoute';

import { useCloseFlow } from './use-close-flow';

function selectVisibleChannels(state: { context: { visibleChannels: unknown[] } }): unknown[] {
  return state.context.visibleChannels;
}

type OpenDm = {
  openDm: (personId: string) => void;
  /** Whose DM is being made on the server, while it is. */
  pendingId: string | null;
};

/**
 * Opens the DM with one person, in place of the flow.
 *
 * A DM already in the list opens at once. Otherwise the server makes it — or
 * finds it, if it was hidden — without a message, kept out of the list until
 * one is sent, so looking someone up and backing out leaves no empty chat.
 * One at a time: a second tap while the first is on its way does nothing.
 */
export function useOpenDm(): OpenDm {
  const router = useRouter();
  const closeFlow = useCloseFlow();
  const { user, token } = useAuth();
  const selfId = user?.user_id;
  const service = useMemo(() => new ChannelService(token), [token]);
  const visibleChannels = useSelector(stateMachineActor, selectVisibleChannels);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const open = (channelId: string): void => {
    closeFlow();
    openBaseChatRoute(router, channelId, { surface: 'dms' });
  };

  const openDm = (personId: string): void => {
    if (!selfId || pendingId !== null) return;

    const existing = findOneToOneDmChannel(visibleChannels as never, selfId, personId);
    if (existing?.id) {
      open(existing.id);
      return;
    }

    setPendingId(personId);
    service
      .createDm({ participantIds: [personId], silent: true })
      .then(dm => open(dm.id))
      .catch(() => {
        toast.error({
          id: 'new-message-open-failed',
          title: "Couldn't open the chat",
          description: 'Check your connection and try again.',
        });
      })
      .finally(() => setPendingId(null));
  };

  return { openDm, pendingId };
}
