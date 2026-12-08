import { useNavigation, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert, Keyboard } from 'react-native';

import type { ChannelService } from '@/src/services/ChannelService';
import { escapeToastMarkup, toast } from '@/src/ui/toast';
import { haptics } from '@/src/utils/haptics';
import { openBaseChatRoute } from '@/src/utils/openChatRoute';

import { effectiveVisibility, isUsableHandle } from '../model/channel-fields';
import { channelPeople, createChannelDraft$ } from '../state/draft-store';
import { rememberChannelProject } from './use-channel-project';
import type { HandleStatus } from './use-handle-check';

type CreateChannelOptions = {
  service: ChannelService;
  handle: string;
  handleStatus: HandleStatus;
  projectId: string | undefined;
  /** The name can't be used: too short, or taken. */
  onRejectName: () => void;
  /** No project to put it in yet. */
  onNeedProject: () => void;
};

type SubmitResult = { kind: 'created'; channelId: string } | { kind: 'taken' } | { kind: 'failed' };

/** The flow's own screens sit in a stack inside the app's; closing the flow is going back in that one. */
type FlowNavigation = { getParent: () => { goBack: () => void } | undefined };

/**
 * Creating the channel from the draft, then leaving the flow for it.
 *
 * The new channel replaces the flow rather than being pushed over it, so
 * going back from it lands where the flow was started, not on a filled-in
 * form for a channel that already exists.
 */
export function useCreateChannel({
  service,
  handle,
  handleStatus,
  projectId,
  onRejectName,
  onNeedProject,
}: CreateChannelOptions): { create: () => void; isCreating: boolean } {
  const router = useRouter();
  const navigation = useNavigation<FlowNavigation>();
  const [isCreating, setIsCreating] = useState(false);
  // The guard is a ref, not the state: two taps in one frame both read the
  // state from the same render, both saw `false`, and made two channels.
  const isCreatingRef = useRef(false);

  const create = async (): Promise<void> => {
    if (isCreatingRef.current) return;
    if (!isUsableHandle(handle) || handleStatus === 'taken') {
      onRejectName();
      return;
    }
    if (projectId === undefined) {
      onNeedProject();
      return;
    }

    isCreatingRef.current = true;
    setIsCreating(true);
    const result = await submitChannel(service, handle, projectId, handleStatus === 'available');
    isCreatingRef.current = false;
    setIsCreating(false);

    if (result.kind === 'taken') {
      onRejectName();
      return;
    }
    if (result.kind === 'failed') {
      void haptics.error();
      Alert.alert("Couldn't create the channel", 'Check your connection and try again.');
      return;
    }

    rememberChannelProject(projectId);
    Keyboard.dismiss();
    navigation.getParent()?.goBack();
    openBaseChatRoute(router, result.channelId, { surface: 'channels' });
    // Over the new channel as it opens; the success tone brings the haptic.
    toast.success({
      title: 'Channel created',
      description: `**#${escapeToastMarkup(handle)}** is ready for messages.`,
    });
  };

  return { create: () => void create(), isCreating };
}

/**
 * Asks the server. The name is checked again first unless the last check
 * already cleared exactly this handle in this project, since a check still
 * in flight, or one that failed, has not.
 */
async function submitChannel(
  service: ChannelService,
  handle: string,
  projectId: string,
  isKnownFree: boolean,
): Promise<SubmitResult> {
  const draft = createChannelDraft$.peek();
  const participants = channelPeople.state$.order.peek();
  try {
    if (!isKnownFree) {
      const check = await service.checkDuplicateChannel(handle, projectId);
      if (check.isDuplicate) return { kind: 'taken' };
    }
    const response = await service.createChannel({
      name: handle,
      description: draft.description.trim(),
      visibility: effectiveVisibility(draft.visibility, participants.length),
      projectId,
      topicTags: draft.tags,
      participants,
    });
    return { kind: 'created', channelId: response.id };
  } catch (error) {
    console.error('Failed to create channel:', error);
    return { kind: 'failed' };
  }
}
