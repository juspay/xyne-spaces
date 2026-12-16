import { currentCallConversation } from '@/src/utils/currentCallConversation';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { useSelector } from '@xstate/react';
import {
  CallOrigin,
  ChannelAddUserPolicy,
  ChannelRole,
  ChannelScopeType,
  ChannelVisibility,
} from '@xyne/shared';

import { useAuthContextValues } from '@/src/contexts/AuthContext';
import { isChatV3Enabled } from '@/src/features/chat/v3/flag';
import { currentChatDb } from '@/src/features/chat/v3/local/chatDb';
import { toggleStarLocal } from '@/src/features/chat/v3/local/ops/enqueue';
import { useLocalHeaderSources } from '@/src/features/chat/v3/local/directory/useDirectory';
import { resolveChannelMemberCount } from '@/src/features/chat/channel-members/channel-member-actions';
import { canPromoteConversationToChannel } from '@/src/features/chat/promoteToChannelPolicy';
import { useChannelDisplayName, useVisibleChannel } from '@/src/hooks/useChannels';
import { useUserPresence } from '@/src/hooks/usePresence';
import { useRoomSelector, useIsInCall } from '@/src/hooks/useRoomMachine';
import { useSelf, useUser } from '@/src/hooks/useUsers';
import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { roomActor } from '@/src/machines/roomMachine';
import { getRecordingState } from '@/src/stores/recordingStore';
import { stateMachineActor } from '@/src/machines/appStateMachine';
import { reportNotificationHeaderResolve } from '@/src/observability/logging/notification/reportNotificationHeaderResolve';
import {
  getNotificationHeaderResolveChannelId,
  subscribeNotificationHeaderResolveSnapshot,
} from '@/src/observability/logging/notification/notificationHeaderResolve';
import {
  getNotificationOpenJourneyId,
  subscribeNotificationOpenJourney,
} from '@/src/observability/logging/notification/notificationOpen';
import { useStartupPhase } from '@/src/providers/StartupPhaseProvider';
import { classifyConversationHeaderTitle, getChannelNameUsersMap } from '@/src/utils/channel-utils';
import { getActiveUserStatusContent, getActiveUserStatusEmoji } from '@/src/utils/statusUtils';
import { startAudioCall } from '@/src/utils/startAudioCall';
import { openBaseConversationListRoute } from '@/src/utils/openChatRoute';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

const getOtherUserIdFromDM = (
  channel: { name: string; scopeType?: string } | undefined,
  currentUserId: string,
): string | null => {
  if (!channel || channel.scopeType !== ChannelScopeType.DM) return null;
  const ids = channel.name
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  return ids.find(id => id !== currentUserId) ?? null;
};

/** Chat V3 reads what its header shows from its SQLite store. */
const useV3HeaderSources = (channelId: string, currentUserId: string, enabled: boolean) => {
  const local = useLocalHeaderSources(channelId, currentUserId, enabled);
  const otherUserId = getOtherUserIdFromDM(local.channel, currentUserId);
  return {
    channel: local.channel,
    displayName: local.displayName,
    usersById: local.usersById,
    visibleChannelsReady: local.channelsLive,
    usersReady: local.usersLive,
    otherUser: local.usersById.get(otherUserId ?? ''),
    selfUser: local.usersById.get(currentUserId),
    participants: local.participants,
    channelStatus: local.status,
  };
};

/** Chat V2 reads the app store and Zero. */
const useStoreHeaderSources = (channelId: string, currentUserId: string, enabled: boolean) => {
  const { isVisibleChannelsReady, isUserDirectoryReady } = useStartupPhase();
  const channel = useVisibleChannel(channelId);
  const displayName = useChannelDisplayName(channel, currentUserId);
  const users = useSelector(stateMachineActor, state => state.context.users);
  const userChannelStatuses = useSelector(
    stateMachineActor,
    state => state.context.userChannelStatuses,
  );
  const otherUser = useUser(getOtherUserIdFromDM(channel, currentUserId) ?? '');
  const selfUser = useSelf();
  const [participants] = useQuery(queries.channelParticipants({ channelId }), { enabled });
  return {
    channel,
    displayName,
    usersById: getChannelNameUsersMap(users),
    visibleChannelsReady: isVisibleChannelsReady,
    usersReady: isUserDirectoryReady,
    otherUser,
    selfUser,
    participants,
    channelStatus: userChannelStatuses.find(status => status.channelId === channelId),
  };
};

export type UseConversationHeaderDataOptions = {
  /** Gate the participants query (mirrors chat-header-v3's postPaintReady deferral). Defaults to true. */
  enabled?: boolean;
};

/**
 * Shared derived state + actions for a conversation's header/info surfaces
 * (collapsed pill in ChatHeaderV3 and the full-page conversation info screen).
 * Kept in one place so the two can't drift apart on gating rules.
 */
export const useConversationHeaderData = (
  channelId: string,
  options: UseConversationHeaderDataOptions = {},
) => {
  const { enabled = true } = options;
  const router = useRouter();
  const { userID: currentUserId } = useAuthContextValues();
  const isInCall = useIsInCall();
  const currentCallChannelId = useRoomSelector(state => state.channelId);
  const currentConversationId = useRoomSelector(currentCallConversation);

  // The source is fixed for the mount, so V2 never subscribes to the SQLite store.
  const [v3] = useState(isChatV3Enabled);
  const useSources = v3 ? useV3HeaderSources : useStoreHeaderSources;
  const {
    channel,
    displayName,
    usersById,
    visibleChannelsReady,
    usersReady,
    otherUser,
    selfUser,
    participants,
    channelStatus,
  } = useSources(channelId, currentUserId, enabled);
  const notificationHeaderChannelId = useSyncExternalStore(
    subscribeNotificationHeaderResolveSnapshot,
    getNotificationHeaderResolveChannelId,
    getNotificationHeaderResolveChannelId,
  );
  const titleStatus = classifyConversationHeaderTitle({
    channel,
    currentUserId,
    usersById,
    visibleChannelsReady,
    usersReady,
    holdAbsentChannel: notificationHeaderChannelId === channelId && channel == null,
  });
  const isTitlePending = titleStatus === 'pending';
  const channelPresentInVisibleChannels = channel != null;
  const headerScopeType = channel?.scopeType ?? null;
  const notificationOpenJourneyId = useSyncExternalStore(
    subscribeNotificationOpenJourney,
    getNotificationOpenJourneyId,
    getNotificationOpenJourneyId,
  );

  useEffect(() => {
    if (!channelId) return;
    reportNotificationHeaderResolve({
      channelId,
      headerStatus: titleStatus,
      channelPresentInVisibleChannels,
      visibleChannelListPublished: visibleChannelsReady,
      userDirectoryPublished: usersReady,
      scopeType: headerScopeType,
    });
  }, [
    channelId,
    channelPresentInVisibleChannels,
    headerScopeType,
    notificationOpenJourneyId,
    titleStatus,
    usersReady,
    visibleChannelsReady,
  ]);

  const otherUserId = getOtherUserIdFromDM(channel, currentUserId);

  const isSelfDm =
    channel?.scopeType === ChannelScopeType.DM &&
    channel?.name
      .split(',')
      .map(s => s.trim())
      .filter(Boolean).length === 1 &&
    channel?.name.includes(currentUserId);

  const isChannel =
    channel?.scopeType === ChannelScopeType.DEFAULT ||
    channel?.scopeType === ChannelScopeType.GROUP_DM;
  const isDM = channel?.scopeType === ChannelScopeType.DM;
  const isPrivateChannel = channel?.visibility === ChannelVisibility.PRIVATE;

  const dmProfileUserId = isSelfDm ? currentUserId : otherUserId;
  const dmAvatarUser = isDM ? (isSelfDm ? selfUser : otherUser) : undefined;
  const dmStatusEmoji = getActiveUserStatusEmoji(dmAvatarUser);
  const dmStatusContent = getActiveUserStatusContent(dmAvatarUser);
  const { isOnline } = useUserPresence(isDM && dmProfileUserId ? dmProfileUserId : '');

  const isStarred = channelStatus?.isStarred ?? false;

  const memberCount = resolveChannelMemberCount({
    liveParticipantCount: participants?.length ?? 0,
    statsParticipantCount: channel?.channelStats?.participantCount,
  });
  const memberLabel = memberCount === 1 ? 'member' : 'members';

  const currentUserParticipant = participants?.find(p => p.userId === currentUserId);
  const isParticipant = !!currentUserParticipant;
  const addUserPolicy = channel?.channelStats?.addUserPolicy ?? ChannelAddUserPolicy.EVERYONE;
  const canAddPeople =
    isParticipant &&
    !isDM &&
    (channel?.scopeType === ChannelScopeType.GROUP_DM ||
      currentUserParticipant?.role === ChannelRole.ADMIN ||
      addUserPolicy === ChannelAddUserPolicy.EVERYONE);

  const canPromoteToChannel = canPromoteConversationToChannel({
    scopeType: channel?.scopeType,
    isParticipant,
  });

  const isMember = Boolean(channelStatus);
  const canUseMemberActions = isDM || isMember;
  const canLeaveChannel = channel?.scopeType === ChannelScopeType.DEFAULT && isMember;

  const zero = useZero();

  const handleStarToggle = useCallback(() => {
    if (!canUseMemberActions) return;
    // Chat V3: a queued op, shown at once and sent when connected (as on the channel list).
    const db = v3 ? currentChatDb() : null;
    if (db) return toggleStarLocal(db, channelId, isStarred);
    zero.mutate(mutators.channel.toggleStarred({ channelId, updatedAt: Date.now() }));
  }, [canUseMemberActions, zero, channelId, v3, isStarred]);

  const callPromptOpen = useRef(false);
  const [isCallConfirmationOpen, setIsCallConfirmationOpen] = useState(false);
  const closeCallConfirmation = useCallback(() => {
    callPromptOpen.current = false;
    setIsCallConfirmationOpen(false);
  }, []);
  useEffect(closeCallConfirmation, [channelId, closeCallConfirmation]);
  const confirmGroupCall = useCallback(() => {
    if (!callPromptOpen.current) return;
    closeCallConfirmation();
    if (!canUseMemberActions || channel?.isArchived) return;
    const recording = getRecordingState().status;
    if (
      !roomActor.getSnapshot().matches('idle') ||
      (recording !== 'idle' && recording !== 'error')
    ) {
      Alert.alert('Call unavailable', 'Please finish your current call or recording first.');
      return;
    }
    void startAudioCall(channelId);
  }, [channelId, canUseMemberActions, channel?.isArchived, closeCallConfirmation]);
  // `confirmed`: the caller already asked (the redesigned room's call tray), so
  // a channel call starts without the confirmation sheet.
  const handleCallPress = useCallback(
    async (options?: { confirmed?: boolean }) => {
      if (!canUseMemberActions) {
        Alert.alert('Join channel', 'Join this channel before starting a call.');
        return;
      }

      const isUserInThisCall = currentCallChannelId === channelId && !currentConversationId;
      if (isInCall && !isUserInThisCall) {
        Alert.alert(
          'Already in a call',
          'Please leave your current call before starting a new one.',
        );
        return;
      }
      if (isInCall) {
        router.push('/(protected)/native-call');
        return;
      }
      if (!isChannel) {
        await startAudioCall(channelId);
        return;
      }
      if (callPromptOpen.current) return;
      callPromptOpen.current = true;
      // Reuse the globally synced roster, as desktop does; no extra query per header.
      const active = roomActor
        .getSnapshot()
        .context.activeCalls.find(
          call => call.channelId === channelId && call.callOrigin !== CallOrigin.CONVERSATION,
        );
      if (active) {
        callPromptOpen.current = false;
        router.push({
          pathname: '/(protected)/native-call',
          params: { channelId: active.externalId },
        });
        return;
      }
      if (options?.confirmed === true) {
        // The tray already asked, so an archived channel says why nothing starts.
        if (channel?.isArchived) {
          callPromptOpen.current = false;
          Alert.alert('Call unavailable', 'This channel is archived.');
          return;
        }
        confirmGroupCall();
        return;
      }
      setIsCallConfirmationOpen(true);
    },
    [
      canUseMemberActions,
      channel?.isArchived,
      confirmGroupCall,
      channelId,
      isInCall,
      currentCallChannelId,
      currentConversationId,
      isChannel,
      router,
    ],
  );

  const handleLeaveChannel = useCallback(() => {
    if (!canLeaveChannel) return;

    Alert.alert('Leave channel?', `You will be removed from #${displayName}.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Leave',
        style: 'destructive',
        onPress: (): void => {
          void zero.mutate(mutators.channel.leaveChannel({ channelId, updatedAt: Date.now() }));
          openBaseConversationListRoute(router, 'channels');
        },
      },
    ]);
  }, [canLeaveChannel, channelId, displayName, router, zero]);

  return {
    channel,
    displayName,
    isTitlePending,
    isDM,
    isChannel,
    isPrivateChannel,
    isSelfDm,
    dmProfileUserId,
    dmStatusEmoji,
    dmStatusContent,
    isOnline,
    memberCount,
    memberLabel,
    canAddPeople,
    canPromoteToChannel,
    canUseMemberActions,
    canLeaveChannel,
    isStarred,
    handleStarToggle,
    handleCallPress,
    isCallConfirmationOpen,
    closeCallConfirmation,
    confirmGroupCall,
    handleLeaveChannel,
  };
};
