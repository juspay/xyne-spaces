import { useCallback, useState, type ReactElement } from 'react';
import {
  Bell,
  BellOff,
  Hash,
  Link,
  Lock,
  Mic,
  Minimize2,
  Phone,
  X,
  Tag,
  User,
  Users,
  type LucideIcon,
} from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import { XyneAIStarIcon } from '@/src/components/icons';
import { cssVar } from '@/src/design-system';
import { useThreadHeaderActions } from '@/src/components/chat/thread-header-v3/use-thread-header-actions';
import type {
  ThreadHeaderOverflow,
  ThreadHeaderOverflowAction,
} from '@/src/features/chat/thread-header/thread-header-overflow';
import { useConversationHeaderData } from '@/src/hooks/useConversationHeaderData';
import { useThreadHeaderOverflow } from '@/src/hooks/useThreadHeaderOverflow';

import { THREAD_HEADER_PLACE_ICON_SIZE, THREAD_HEADER_Z_INDEX } from '../constants/conversation';
import { useParkThread } from '../hooks/use-park-thread';
import {
  conversationKindOf,
  conversationTitle,
  type ConversationKind,
} from '../model/conversation-title';
import { ConversationHeader, type ConversationHeaderMenuItem } from './conversation-header';
import { CallTray } from './trays/call-tray';
import { ThreadCallTray, ThreadContextTray, ThreadTagsTray } from './trays/thread-tool-trays';

type ThreadHeaderProps = {
  channelId: string;
  threadId: string;
  onBack: () => void;
};

/**
 * The thread screen's glass header, built as the conversation's: back, then
 * "Thread" over the conversation it lives in, named as that conversation's own
 * header names it and led by a mark that tells its kind at a glance: "#" for a
 * channel, a lock for a private one, a person for a DM (your own included),
 * people for a group. That holds however the thread was opened (the
 * conversation, a notification, Search, a bubble), and it opens that
 * conversation. Its reply count is the thread's own "N replies" line.
 * Then Call with its tray and "⋮": Ask AI about the thread, the classic
 * header's thread actions, and Keep as bubble (Remove bubble once it is one).
 */
export function ThreadHeader({ channelId, threadId, onBack }: ThreadHeaderProps): ReactElement {
  const { channel, displayName, isDM, isPrivateChannel, canUseMemberActions, handleCallPress } =
    useConversationHeaderData(channelId, { enabled: false });
  const { handleOpenParentConversation, handleAskAI } = useThreadHeaderActions({
    channelId,
    threadId,
    channel,
    isDM,
  });
  const subtle = useCSSVariable(cssVar('subtle')) as string;
  const conversationKind = conversationKindOf(channel?.scopeType);
  const isPrivate = conversationKind === 'channel' && isPrivateChannel;
  const conversationName = conversationTitle(displayName, conversationKind, isPrivate);
  const placeMark = threadPlaceMark(conversationKind, isPrivate, subtle);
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
          title='Thread'
          // The mark stands in for a channel's "#", so every kind reads name-first.
          subtitle={displayName || null}
          subtitleLeading={placeMark}
          accessibilityLabel={
            displayName
              ? `Thread in ${threadPlaceWords(displayName, conversationKind, isPrivate)}, open conversation`
              : 'Thread'
          }
          onPress={handleOpenParentConversation}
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

/** What the header's mark says aloud: "#design", "the private channel leads", "a direct message with Priya". */
function threadPlaceWords(name: string, kind: ConversationKind, isPrivate: boolean): string {
  if (kind === 'dm') return `a direct message with ${name}`;
  if (kind === 'group') return `the group ${name}`;
  return isPrivate ? `the private channel ${name}` : `#${name}`;
}

/** The mark before the thread's conversation: its kind, at the subtitle's size. */
function threadPlaceMark(kind: ConversationKind, isPrivate: boolean, color: string): ReactElement {
  const Icon = kind === 'dm' ? User : kind === 'group' ? Users : isPrivate ? Lock : Hash;
  return <Icon size={THREAD_HEADER_PLACE_ICON_SIZE} color={color} strokeWidth={2.25} />;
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
