import { useCallback, useMemo } from 'react';
import { Alert } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { ChannelScopeType } from '@xyne/shared';
import { useCanReadTicket, useUser, useUsersById } from '@xyne/shared/hooks';

import { useLatestRef } from '@/src/components/input-composer/utils/use-latest-ref';
import { useAuthContextValues } from '@/src/contexts/AuthContext';
import { canShowChannelTickets } from '@/src/features/channel-tickets/gate';
import { useChannelTicketsWarmup } from '@/src/features/channel-tickets/load';
import { nextChannelOverrideLevel } from '@/src/features/chat/channel-settings/channel-notifications';
import {
  initialTabForSurface,
  type SearchSourceSurface,
} from '@/src/features/global-search/utils/search-tabs';
import { useChannelSections } from '@/src/hooks/useChannelSections';
import { useGetChannelUserStatus } from '@/src/hooks/useChannels';
import { useConversationHeaderData } from '@/src/hooks/useConversationHeaderData';
import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { subscribeMutationRestore } from '@/src/zero/awaitMutation';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';
import { showMessageToast } from '@/src/utils/toast';

import { CHANNEL_INFO_MAX_FACES } from '../constants/channel-info';
import {
  canPickSection,
  channelInfoActions,
  channelInfoContentRows,
  channelInfoSubtitle,
  createdLine,
  isChannelMuted,
  membersSummary,
  sectionLabel,
  type ChannelInfoActionId,
  type ChannelInfoContentRowId,
} from '../model/channel-info';
import { conversationKindOf, type ConversationKind } from '../model/conversation-title';

/** The classic info screen's sub-routes, all keyed by the channel id. */
type ChannelSubRoute =
  | '/(protected)/chat/[channelId]/files'
  | '/(protected)/chat/[channelId]/members'
  | '/(protected)/chat/[channelId]/pinned-messages'
  | '/(protected)/chat/[channelId]/canvases'
  | '/(protected)/chat/[channelId]/links'
  | '/(protected)/chat/[channelId]/tickets'
  | '/(protected)/chat/[channelId]/settings';

const CONTENT_ROUTES: Readonly<Record<ChannelInfoContentRowId, ChannelSubRoute>> = {
  files: '/(protected)/chat/[channelId]/files',
  tickets: '/(protected)/chat/[channelId]/tickets',
  pinned: '/(protected)/chat/[channelId]/pinned-messages',
  canvas: '/(protected)/chat/[channelId]/canvases',
  links: '/(protected)/chat/[channelId]/links',
};

type ChannelInfoModel = {
  kind: ConversationKind;
  /** The bare name: the tile already says it is a channel. */
  name: string;
  subtitle: string;
  description: string | null;
  isPrivateChannel: boolean;
  /** The other person (or yourself) in a one-to-one chat. */
  dmUserId: string | null;
  isOnline: boolean;
  dmStatusEmoji: string | null;
  dmStatusContent: string | null;
  actions: ChannelInfoActionId[];
  isMuted: boolean;
  /** Star and section need membership, as in the classic screen. */
  canStar: boolean;
  isStarred: boolean;
  /** Null hides the Section row. */
  section: string | null;
  /** Up to three faces for the members row, others before yourself. */
  memberFaces: string[];
  membersLabel: string;
  memberCount: number;
  contentRows: ChannelInfoContentRowId[];
  created: string | null;
  canPromoteToChannel: boolean;
  canLeaveChannel: boolean;
  currentSectionId: string | null;
  sections: readonly { id: string; name: string }[];
  onSearch: () => void;
  /** Starts the call; the call tray has already asked. */
  onCall: () => void;
  onToggleMute: () => void;
  onToggleStar: () => void;
  onMoveToSection: (sectionId: string | null) => void;
  onOpenMembers: () => void;
  onOpenContent: (id: ChannelInfoContentRowId) => void;
  /** Copies the conversation's id, saying so. */
  onCopyId: () => void;
  onOpenSettings: () => void;
  onOpenAvatar: () => void;
  onLeave: () => void;
};

/**
 * Everything the redesigned info screen shows and does. The data, permissions
 * and actions are the classic screen's (`useConversationHeaderData`, its
 * routes and tickets gate); Mute and Section reuse the mutations the Settings
 * screen and the channel list already make.
 */
export function useChannelInfo(channelId: string): ChannelInfoModel {
  const router = useRouter();
  const zeroRef = useLatestRef(useZero());
  const { userID: currentUserId } = useAuthContextValues();
  const header = useConversationHeaderData(channelId);
  const {
    channel,
    displayName,
    isDM,
    dmProfileUserId,
    memberCount,
    canUseMemberActions,
    handleCallPress,
  } = header;
  const kind = conversationKindOf(channel?.scopeType);

  const status = useGetChannelUserStatus(channelId);
  const isMember = status !== undefined;
  const isMuted = isChannelMuted(status ?? null);
  const { sections, addChannelsToSection, removeChannelsFromSection } = useChannelSections();
  const showSection = canPickSection(channel?.scopeType, isMember);

  // Same query the header data runs, so this subscribes to the rows it already loaded.
  const [participants] = useQuery(queries.channelParticipants({ channelId }), {
    enabled: !isDM,
  });
  const usersById = useUsersById();
  const memberFaces = useMemo(() => {
    const ids = (participants ?? []).map(participant => participant.userId);
    const others = ids.filter(id => id !== currentUserId);
    return (others.length > 0 ? others : ids).slice(0, CHANNEL_INFO_MAX_FACES);
  }, [currentUserId, participants]);
  const memberNames = memberFaces.map(id => usersById.get(id)?.name ?? '');

  // `useUser` has no skip: an empty id reads as no user and runs no query.
  const creator = useUser(channel?.createdBy ?? '');

  const canReadTicket = useCanReadTicket();
  const showTickets = canShowChannelTickets(channel, canReadTicket);
  useChannelTicketsWarmup(channelId, showTickets);

  const push = useCallback(
    (pathname: ChannelSubRoute): void => router.push({ pathname, params: { channelId } }),
    [channelId, router],
  );

  /** The classic screen's search: global search locked to this conversation. */
  const onSearch = useCallback((): void => {
    const sourceSurface: SearchSourceSurface =
      isDM || channel?.scopeType === ChannelScopeType.GROUP_DM ? 'dms' : 'channels';
    router.push({
      pathname: '/(protected)/global-search',
      params: {
        sourceSurface,
        initialTab: initialTabForSurface(sourceSurface),
        scopeChannelId: channelId,
        scopeLabel: displayName,
      },
    });
  }, [channel?.scopeType, channelId, displayName, isDM, router]);

  const onToggleMute = useCallback((): void => {
    // Unmuting returns both deliveries to the user's defaults, as the Settings switches do.
    const level = nextChannelOverrideLevel(isMuted);
    // Optimistic: Zero rolls the switch back on a rejected write, so only the alert remains.
    subscribeMutationRestore(
      zeroRef.current.mutate(
        mutators.notificationSettings.setChannelNotificationLevel({
          channelId,
          desktopNotificationLevel: level,
          mobileNotificationLevel: level,
          timestamp: Date.now(),
        }),
      ),
      () => {
        Alert.alert(isMuted ? 'Failed to unmute' : 'Failed to mute', 'Please try again.');
      },
    );
  }, [channelId, isMuted, zeroRef]);

  const onMoveToSection = useCallback(
    (sectionId: string | null): void => {
      if (sectionId === null) removeChannelsFromSection([channelId]);
      else addChannelsToSection([channelId], sectionId);
    },
    [addChannelsToSection, channelId, removeChannelsFromSection],
  );

  // Groups and channels list their members on their own screen; a one-to-one
  // chat's "member" is the other person.
  const onOpenMembers = useCallback((): void => {
    if (!isDM) push('/(protected)/chat/[channelId]/members');
    else if (dmProfileUserId) router.push(`/profile/${dmProfileUserId}`);
  }, [dmProfileUserId, isDM, push, router]);

  const onOpenAvatar = useCallback((): void => {
    if (!dmProfileUserId) return;
    router.push({
      pathname: '/(protected)/settings/profile-photo',
      params: { userId: dmProfileUserId },
    });
  }, [dmProfileUserId, router]);

  const onCall = useCallback((): void => {
    void handleCallPress({ confirmed: true });
  }, [handleCallPress]);
  const onOpenContent = useCallback(
    (id: ChannelInfoContentRowId): void => push(CONTENT_ROUTES[id]),
    [push],
  );
  const onCopyId = useCallback((): void => {
    void Clipboard.setStringAsync(channelId).then(() => {
      showMessageToast(
        isDM || kind !== 'channel' ? 'Chat ID copied' : 'Channel ID copied',
        'success',
      );
    });
  }, [channelId, isDM, kind]);
  const onOpenSettings = useCallback(
    (): void => push('/(protected)/chat/[channelId]/settings'),
    [push],
  );

  const description = channel?.description?.trim();

  return {
    kind,
    name: displayName,
    subtitle: channelInfoSubtitle(kind, header.isPrivateChannel, memberCount),
    description: description ? description : null,
    isPrivateChannel: kind === 'channel' && header.isPrivateChannel,
    dmUserId: isDM ? dmProfileUserId : null,
    isOnline: header.isOnline,
    dmStatusEmoji: header.dmStatusEmoji ?? null,
    dmStatusContent: header.dmStatusContent ?? null,
    actions: channelInfoActions({ canAddPeople: header.canAddPeople, canMute: isMember }),
    isMuted,
    canStar: canUseMemberActions,
    isStarred: header.isStarred,
    section: showSection ? sectionLabel(sections, status?.sectionId) : null,
    memberFaces: isDM ? [] : memberFaces,
    membersLabel: membersSummary(memberNames, memberCount),
    memberCount,
    contentRows: channelInfoContentRows(showTickets),
    created: createdLine(channel?.createdAt, creator?.name, new Date()),
    canPromoteToChannel: header.canPromoteToChannel,
    canLeaveChannel: header.canLeaveChannel,
    currentSectionId: status?.sectionId ?? null,
    sections,
    onSearch,
    onCall,
    onToggleMute,
    onToggleStar: header.handleStarToggle,
    onMoveToSection,
    onOpenMembers,
    onOpenContent,
    onCopyId,
    onOpenSettings,
    onOpenAvatar,
    onLeave: header.handleLeaveChannel,
  };
}
