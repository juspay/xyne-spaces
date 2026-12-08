import { useRouter } from 'expo-router';
import { useMemo, useRef, useState } from 'react';

import { useAuth } from '@/src/contexts/AuthContext';
import { ChannelService } from '@/src/services/ChannelService';
import { toast } from '@/src/ui/toast';
import { openBaseChatRoute } from '@/src/utils/openChatRoute';
import { plainTextToHtml } from '@/src/utils/plainTextToHtml';
import { rawHtmlTransformer } from '@/src/utils/rawHtmlTransformer';

import {
  GROUP_MIN_PEOPLE,
  groupMessage$,
  groupPeople,
  warnTooFewForGroup,
} from '../state/group-draft';
import { useCloseFlow } from './use-close-flow';

type CreateGroup = { create: () => void; isCreating: boolean };

/**
 * Makes the group from the draft, then opens it in place of the flow.
 *
 * The server hands back the group these people already share, if there is
 * one, with the message sent into it; so the conversation that opens may be
 * an old one, and the flow says nothing about having made it.
 */
export function useCreateGroup(): CreateGroup {
  const router = useRouter();
  const closeFlow = useCloseFlow();
  const { token } = useAuth();
  const service = useMemo(() => new ChannelService(token), [token]);
  const [isCreating, setIsCreating] = useState(false);
  // The guard is a ref, not the state: two taps in one frame both read the
  // state from the same render, and would both send the first message.
  const isCreatingRef = useRef(false);

  const create = async (): Promise<void> => {
    if (isCreatingRef.current) return;
    const participantIds = groupPeople.state$.order.peek();
    if (participantIds.length < GROUP_MIN_PEOPLE) {
      warnTooFewForGroup();
      return;
    }

    const text = groupMessage$.peek().trim();
    isCreatingRef.current = true;
    setIsCreating(true);
    const channelId = await submitGroup(service, participantIds, text);
    isCreatingRef.current = false;
    setIsCreating(false);

    if (channelId === null) {
      toast.error({
        id: 'new-group-failed',
        title: "Couldn't create the group",
        description: 'Check your connection and try again.',
      });
      return;
    }
    closeFlow();
    openBaseChatRoute(router, channelId, { surface: 'dms' });
  };

  return { create: () => void create(), isCreating };
}

/** The group's id, or `null` if the server could not be reached or said no. */
async function submitGroup(
  service: ChannelService,
  participantIds: string[],
  text: string,
): Promise<string | null> {
  try {
    const response = await service.createDm({
      participantIds,
      ...(text.length > 0 ? { message: rawHtmlTransformer(plainTextToHtml(text)) } : {}),
    });
    return response.id;
  } catch (error) {
    console.error('Failed to create group:', error);
    return null;
  }
}
