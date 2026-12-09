import { useCallback, useMemo, useState, type ReactElement } from 'react';
import {
  Bell,
  BellOff,
  Link,
  Mic,
  Minimize2,
  Phone,
  X,
  Tag,
  type LucideIcon,
} from 'lucide-react-native';
import { parseRepliesMd } from '@xyne/shared';

import { XyneAIStarIcon } from '@/src/components/icons';
import { useThreadHeaderActions } from '@/src/components/chat/thread-header-v3/use-thread-header-actions';
import type {
  ThreadHeaderOverflow,
  ThreadHeaderOverflowAction,
} from '@/src/features/chat/thread-header/thread-header-overflow';
import { useConversationHeaderData } from '@/src/hooks/useConversationHeaderData';
import { useThreadHeaderOverflow } from '@/src/hooks/useThreadHeaderOverflow';

import {
  THREAD_HEADER_AVATAR_OVERLAP,
  THREAD_HEADER_AVATAR_SIZE,
  THREAD_HEADER_MAX_AVATARS,
  THREAD_HEADER_Z_INDEX,
} from '../constants/conversation';
import { useParkThread } from '../hooks/use-park-thread';
import { useSelfFace } from '../hooks/use-self-face';
import {
  conversationKindOf,
  conversationTitle,
  threadPlaceLabel,
} from '../model/conversation-title';
import { replyCountLabel, stripRepliers } from '../model/thread-strip';
import { ConversationHeader, type ConversationHeaderMenuItem } from './conversation-header';
import { CallTray } from './trays/call-tray';
import { OverlappingAvatars } from './overlapping-avatars';
import { ThreadCallTray, ThreadContextTray, ThreadTagsTray } from './trays/thread-tool-trays';

type ThreadHeaderProps = {
  channelId: string;
  threadId: string;
  onBack: () => void;
};

/**
 * The thread screen's glass header, built as the conversation's: back, the repliers
 * with their count (which opens the parent conversation) and, under it, "in
 * #channel" saying where the thread lives however it was opened (the conversation, a
 * notification, Search, a bubble), then Call with its tray and "⋮": Ask AI
 * about the thread, the classic header's thread actions, and Keep as bubble
 * (Remove bubble once it is one).
 */
export function ThreadHeader({ channelId, threadId, onBack }: ThreadHeaderProps): ReactElement {
  const {
    channel,
    displayName,
    isDM,
    isSelfDm,
    isPrivateChannel,
    canUseMemberActions,
    handleCallPress,
  } = useConversationHeaderData(channelId, { enabled: false });
  const { replyCount, repliesMd, handleOpenParentConversation, handleAskAI } =
    useThreadHeaderActions({
      channelId,
      threadId,
      channel,
      isDM,
    });
  const replierIds = useMemo(
    () => stripRepliers(parseRepliesMd(repliesMd).repliers, THREAD_HEADER_MAX_AVATARS),
    [repliesMd],
  );
  const self = useSelfFace();
  const conversationKind = conversationKindOf(channel?.scopeType);
  const isPrivate = conversationKind === 'channel' && isPrivateChannel;
  const conversationName = conversationTitle(displayName, conversationKind, isPrivate);
  const place = threadPlaceLabel(displayName, conversationKind, { isPrivate, isSelfDm });
  const title = replyCount > 0 ? replyCountLabel(replyCount) : 'Thread';
  const bubble = useParkThread({ channelId, threadId, onBack });
  // The classic header's menu: the same actions, run the same way, from "⋮".
  const overflow = useThreadHeaderOverflow(channelId, threadId, canUseMemberActions);
  const [isCallTrayOpen, setIsCallTrayOpen] = useState(false);
  const openCallTray = useCallback((): void => setIsCallTrayOpen(true), []);
  const closeCallTray = useCallback((): void => setIsCallTrayOpen(false), []);
  // The call tray has asked already, so the conversation's call starts at once.
  const callConversation = useCallback(
    (): void => void handleCallPress({ confirmed: true }),
    [handleCallPress],
  );
  const { handleAction } = overflow;
  const callThread = useCallback((): void => handleAction('start-call'), [handleAction]);
  const threadCallDisabled =
    overflow.actions.find(action => action.id === 'start-call')?.disabled === true;

  const menu = [
    [
      {
        id: 'ask-ai',
        label: 'Ask AI about this thread',
        icon: XyneAIStarIcon,
        onSelect: handleAskAI,
      },
    ],
    threadMenuItems(overflow),
    [
      bubble.isParked
        ? { id: 'unpark', label: 'Remove bubble', icon: X, onSelect: bubble.unpark }
        : { id: 'park', label: 'Keep as bubble', icon: Minimize2, onSelect: bubble.park },
    ],
  ];

  return (
    <>
      <ConversationHeader
        onBack={onBack}
        zIndex={THREAD_HEADER_Z_INDEX}
        actions={
          <ConversationHeader.Actions
            onCall={openCallTray}
            menu={menu}
            menuLabel='More thread actions'
          />
        }
      >
        <ConversationHeader.Title
          title={title}
          subtitle={displayName ? place : null}
          // The button covers the count, so its label says it too.
          accessibilityLabel={`${title}, open conversation ${conversationName}`}
          onPress={handleOpenParentConversation}
          leading={
            <OverlappingAvatars
              userIds={replierIds}
              size={THREAD_HEADER_AVATAR_SIZE}
              overlap={THREAD_HEADER_AVATAR_OVERLAP}
              self={self}
            />
          }
        />
      </ConversationHeader>
      {isCallTrayOpen ? (
        <CallTray
          conversationName={conversationName}
          isDm={conversationKind === 'dm'}
          onConversationCall={callConversation}
          onThreadCall={callThread}
          threadCallDisabled={threadCallDisabled}
          onClosed={closeCallTray}
        />
      ) : null}
      {overflow.isContextOpen ? (
        <ThreadContextTray
          key={threadId}
          threadId={threadId}
          canEdit={overflow.canEdit}
          onClose={overflow.closeContext}
        />
      ) : null}
      {overflow.isCallOpen ? (
        <ThreadCallTray
          key={threadId}
          channelId={channelId}
          threadId={threadId}
          onClose={overflow.closeCall}
        />
      ) : null}
      {overflow.isTagsOpen ? (
        <ThreadTagsTray
          key={threadId}
          channelId={channelId}
          threadId={threadId}
          canEdit={overflow.canEdit}
          onClose={overflow.closeTags}
        />
      ) : null}
    </>
  );
}

/** The classic menu names its icons as SF Symbols; these are the same pictures. */
function actionIcon(image: ThreadHeaderOverflowAction['systemImage']): LucideIcon {
  switch (image) {
    case 'phone':
      return Phone;
    case 'bell':
      return Bell;
    case 'bell.slash':
      return BellOff;
    case 'mic':
      return Mic;
    case 'link':
      return Link;
    case 'tag':
      return Tag;
  }
}

/**
 * The classic menu's actions, notifications first as the one used most. Its
 * call is the header's Call button here, so it is left out.
 */
function threadMenuItems(overflow: ThreadHeaderOverflow): ConversationHeaderMenuItem[] {
  const notifications = overflow.actions.filter(action => action.id === 'toggle-subscription');
  const rest = overflow.actions.filter(
    action => action.id !== 'toggle-subscription' && action.id !== 'start-call',
  );
  return [...notifications, ...rest].map(action => ({
    id: action.id,
    label: action.label,
    icon: actionIcon(action.systemImage),
    disabled:
      action.disabled === true ||
      (action.id === 'toggle-subscription' && overflow.isSubscriptionResolving),
    onSelect: () => overflow.handleAction(action.id),
  }));
}
