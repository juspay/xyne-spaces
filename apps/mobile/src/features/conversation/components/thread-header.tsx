import { useCallback, useMemo, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Bell,
  BellOff,
  ChevronLeft,
  Ellipsis,
  Link,
  Mic,
  Minimize2,
  Phone,
  Tag,
  type LucideIcon,
} from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';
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
  ROOM_HEADER_BUTTON_ICON_SIZE,
  ROOM_HEADER_BUTTON_SIZE,
  ROOM_HEADER_HIT_SLOP,
  ROOM_HEADER_CHANNEL_TITLE_PADDING_LEFT,
  ROOM_HEADER_PADDING_BOTTOM,
  ROOM_HEADER_PADDING_LEFT,
  ROOM_HEADER_PADDING_RIGHT,
  ROOM_HEADER_PADDING_TOP,
  ROOM_HEADER_SUBTITLE_GAP,
  THREAD_HEADER_AVATAR_OVERLAP,
  THREAD_HEADER_AVATAR_SIZE,
  THREAD_HEADER_GAP,
  THREAD_HEADER_MAX_AVATARS,
  THREAD_HEADER_Z_INDEX,
} from '../constants/room';
import { FIXED_ROW_MAX_FONT_SCALE } from '../constants/interaction';
import { useParkThread } from '../hooks/use-park-thread';
import { useSelfFace } from '../hooks/use-self-face';
import { roomKindOf, roomTitle, threadPlaceLabel } from '../model/room-title';
import { replyCountLabel, stripRepliers } from '../model/thread-strip';
import { colorOf } from '../model/token-color';
import type { TrayRow } from '../model/tray-row';
import { CallButton, CallTray } from './trays/call-tray';
import { IconButton } from './icon-button';
import { OverlappingAvatars } from './overlapping-avatars';
import { ThreadCallTray, ThreadContextTray, ThreadTagsTray } from './trays/thread-tool-trays';
import { TrayCard, TrayCardSection, useTrayClose } from './trays/tray-card';
import { TrayRowButton } from './trays/tray-row';

type ThreadHeaderProps = {
  channelId: string;
  threadId: string;
  onBack: () => void;
};

/**
 * The thread screen's header, built as the room's: back on the left, then the
 * repliers with their count (which opens the parent conversation), then Ask AI
 * about the thread, the call button with its tray, and "⋯", a tray with the
 * classic header's thread actions and Park, which keeps the thread as a
 * bubble. Under the count, "in #room" always says where the thread lives, as
 * Slack and Discord do, however it was opened (the room, a notification,
 * Search, a bubble). Absolutely positioned, because the thread screen reserves
 * its height with a spacer below it.
 */
export function ThreadHeader({ channelId, threadId, onBack }: ThreadHeaderProps): ReactElement {
  const insets = useSafeAreaInsets();
  const foreground = colorOf(useCSSVariable('--color-spaces-foreground'));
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
  const roomKind = roomKindOf(channel?.scopeType);
  const isPrivate = roomKind === 'channel' && isPrivateChannel;
  const roomName = roomTitle(displayName, roomKind, isPrivate);
  const place = threadPlaceLabel(displayName, roomKind, { isPrivate, isSelfDm });
  const title = replyCount > 0 ? replyCountLabel(replyCount) : 'Thread';
  const park = useParkThread({ channelId, threadId, onBack });
  // The classic header's menu: the same actions, run the same way, from a tray.
  const overflow = useThreadHeaderOverflow(channelId, threadId, canUseMemberActions);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const openMenu = useCallback((): void => setIsMenuOpen(true), []);
  const closeMenu = useCallback((): void => setIsMenuOpen(false), []);
  const [isCallTrayOpen, setIsCallTrayOpen] = useState(false);
  const openCallTray = useCallback((): void => setIsCallTrayOpen(true), []);
  const closeCallTray = useCallback((): void => setIsCallTrayOpen(false), []);
  // The call tray has asked already, so the room's call starts at once.
  const callRoom = useCallback(
    (): void => void handleCallPress({ confirmed: true }),
    [handleCallPress],
  );
  const { handleAction } = overflow;
  const callThread = useCallback((): void => handleAction('start-call'), [handleAction]);
  const threadCallDisabled =
    overflow.actions.find(action => action.id === 'start-call')?.disabled === true;

  return (
    <View
      className='absolute left-0 right-0 top-0 bg-spaces-background'
      style={[styles.header, { paddingTop: insets.top }]}
    >
      <View className='flex-row items-center' style={styles.bar}>
        <IconButton label='Back' size={ROOM_HEADER_BUTTON_SIZE} onPress={onBack}>
          <ChevronLeft size={ROOM_HEADER_BUTTON_ICON_SIZE} color={foreground} />
        </IconButton>

        <Pressable
          accessibilityRole='button'
          // The button covers the count, so its label says it too.
          accessibilityLabel={`${title}, open conversation ${roomName}`}
          hitSlop={ROOM_HEADER_HIT_SLOP}
          onPress={handleOpenParentConversation}
          className='min-w-0 flex-1 flex-row items-center active:opacity-60'
          style={styles.open}
        >
          <OverlappingAvatars
            userIds={replierIds}
            size={THREAD_HEADER_AVATAR_SIZE}
            overlap={THREAD_HEADER_AVATAR_OVERLAP}
            self={self}
          />
          <View className='min-w-0 flex-1' style={styles.titles}>
            {/* The thread screen reserves the header's height, so its words grow only so far. */}
            <Text
              className='text-[16px] font-medium leading-5 tracking-[-0.24px] text-spaces-foreground'
              numberOfLines={1}
              maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
            >
              {title}
            </Text>
            {displayName ? (
              <Text
                className='text-[12px] leading-4 text-spaces-subtle'
                numberOfLines={1}
                maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
              >
                {place}
              </Text>
            ) : null}
          </View>
        </Pressable>

        <IconButton
          label='Ask AI about this thread'
          size={ROOM_HEADER_BUTTON_SIZE}
          onPress={handleAskAI}
        >
          <XyneAIStarIcon size={ROOM_HEADER_BUTTON_ICON_SIZE} />
        </IconButton>
        <CallButton onPress={openCallTray} />
        <IconButton label='More thread actions' size={ROOM_HEADER_BUTTON_SIZE} onPress={openMenu}>
          <Ellipsis size={ROOM_HEADER_BUTTON_ICON_SIZE} color={foreground} />
        </IconButton>
      </View>

      {isMenuOpen ? <ThreadMenu overflow={overflow} onPark={park} onClosed={closeMenu} /> : null}
      {isCallTrayOpen ? (
        <CallTray
          roomName={roomName}
          isDm={roomKind === 'dm'}
          onRoomCall={callRoom}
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
    </View>
  );
}

type ThreadMenuRowId = ThreadHeaderOverflowAction['id'] | 'park';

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

type ThreadMenuEntry = { row: TrayRow<ThreadMenuRowId>; icon: LucideIcon };

const PARK_ENTRY: ThreadMenuEntry = {
  row: {
    id: 'park',
    title: 'Keep as bubble',
    subtitle: 'Float it over other screens',
    disabled: false,
  },
  icon: Minimize2,
};

/**
 * The classic menu's actions as tray rows, notifications first as the one used
 * most. Its call is the header's call button here, so it is left out.
 */
function threadMenuEntries(overflow: ThreadHeaderOverflow): ThreadMenuEntry[] {
  const notifications = overflow.actions.filter(action => action.id === 'toggle-subscription');
  const rest = overflow.actions.filter(
    action => action.id !== 'toggle-subscription' && action.id !== 'start-call',
  );
  return [...notifications, ...rest].map(action => ({
    row: {
      id: action.id,
      title: action.label,
      subtitle: null,
      disabled:
        action.disabled === true ||
        (action.id === 'toggle-subscription' && overflow.isSubscriptionResolving),
    },
    icon: actionIcon(action.systemImage),
  }));
}

type ThreadMenuProps = {
  overflow: ThreadHeaderOverflow;
  onPark: () => void;
  /** The tray has animated away and can unmount. */
  onClosed: () => void;
};

/**
 * The thread header's "⋯": the "+" tray's card with the classic thread menu
 * (notifications, notes, context, tags), then Park on a card of its own. A
 * choice runs once the tray has gone, so a tray it opens does not rise under it.
 */
function ThreadMenu({ overflow, onPark, onClosed }: ThreadMenuProps): ReactElement {
  const { motion, close, dismiss } = useTrayClose(onClosed);

  const run = (id: ThreadMenuRowId): void => {
    // Rows stay on screen while the tray slides away; only the first choice counts.
    if (motion.isHiding()) return;
    void close().then(() => (id === 'park' ? onPark() : overflow.handleAction(id)));
  };

  const sections = [threadMenuEntries(overflow), [PARK_ENTRY]];
  return (
    <TrayCard motion={motion} title='Thread' onDismiss={dismiss}>
      {sections.map((entries, index) => (
        <TrayCardSection key={entries[0]?.row.id ?? index} last={index === sections.length - 1}>
          {entries.map(({ row, icon }) => (
            <TrayRowButton key={row.id} row={row} icon={icon} onPress={run} />
          ))}
        </TrayCardSection>
      ))}
    </TrayCard>
  );
}

const styles = StyleSheet.create({
  header: { zIndex: THREAD_HEADER_Z_INDEX },
  bar: {
    paddingTop: ROOM_HEADER_PADDING_TOP,
    paddingBottom: ROOM_HEADER_PADDING_BOTTOM,
    paddingLeft: ROOM_HEADER_PADDING_LEFT,
    paddingRight: ROOM_HEADER_PADDING_RIGHT,
  },
  open: { paddingLeft: ROOM_HEADER_CHANNEL_TITLE_PADDING_LEFT, columnGap: THREAD_HEADER_GAP },
  titles: { rowGap: ROOM_HEADER_SUBTITLE_GAP },
});
