import { memo, useCallback, useEffect, useState, type ReactElement } from 'react';
import {
  Pressable,
  Text,
  View,
  type GestureResponderEvent,
  type PressableStateCallbackType,
  type ViewStyle,
} from 'react-native';
import { router } from 'expo-router';

import { useUserSnapshot } from '@/src/components/ui/avatar/avatar.utils';
import { useChatUserProfileActionsSheet } from '@/src/features/chat/v2/components/chat/chat-user-profile-actions-sheet';
import { PaintTimeLabel } from '@/src/features/chat/v2/components/chat/paint-time-label';
import { AvatarCutout } from '@/src/ui/avatar/avatar-cutout';
import { avatarGap } from '@/src/ui/avatar/avatar.geometry';

import {
  CALL_BUTTON_BORDER,
  CALL_BUTTON_GAP,
  CALL_BUTTON_HEIGHT,
  CALL_BUTTON_HIT_SLOP,
  CALL_BUTTON_PADDING_X,
  CALL_CARD_RADIUS,
  CALL_ENDED_FACE_OVERLAP,
  CALL_ENDED_FACE_RADIUS,
  CALL_ENDED_FACE_SIZE,
  CALL_ENDED_HEAD_GAP,
  CALL_ENDED_HEAD_HEIGHT,
  CALL_ENDED_HEAD_PADDING_X,
  CALL_ENDED_PANEL_GAP,
  CALL_ENDED_PANEL_PADDING,
  CALL_ENDED_PANEL_RADIUS,
  CALL_ENDED_SUMMARY_GAP,
  CALL_HEADER_HEIGHT,
  CALL_ICON_TILE_RADIUS,
  CALL_ICON_TILE_SIZE,
  CALL_JOIN_HEIGHT,
  CALL_JOIN_HIT_SLOP,
  CALL_JOIN_PADDING_X,
  CALL_LIVE_DOT_OFFSET,
  CALL_LIVE_DOT_SIZE,
  CALL_LIVE_FACE_OVERLAP,
  CALL_LIVE_FACE_RADIUS,
  CALL_LIVE_FACE_SIZE,
  CALL_LIVE_GAP,
  CALL_LIVE_PADDING_LEFT,
  CALL_LIVE_PADDING_RIGHT,
  CALL_LIVE_PADDING_Y,
  CALL_MAX_FACES,
  CARD_UNDER_HEADER_OFFSET,
  MESSAGE_AVATAR_SIZE,
  MESSAGE_CARD_FRAME_PADDING,
  PRESSED_OPACITY,
} from '../constants';
import type { CallCardView } from '../hooks/use-call-card';
import { useNow } from '../hooks/use-now';
import { useOpenSenderProfile } from '../hooks/use-open-sender-profile';
import { useSelfFace } from '../hooks/use-self-face';
import { callCardLine, callFaceStack } from '../model/call-card';
import { cornerDotLayout } from '../model/face-stack';
import { lowerMeridiem } from '../model/message-time';
import { threadRoutePathname } from '../thread-route';
import { useConversationPalette } from './conversation-palette';
import { PhoneCancelIcon, PhoneIcon } from './call-icons';
import { SenderFace } from './message-avatar';
import {
  MESSAGE_HEADER_CLASS,
  MESSAGE_HEADER_STYLE,
  MESSAGE_META_TEXT_CLASS,
  MESSAGE_NAME_TEXT_CLASS,
  MESSAGE_SELF_NAME_TEXT_CLASS,
} from './message-row-style';
import { OverlappingAvatars } from './overlapping-avatars';

/** The "You're in" timer counts seconds. */
const SECOND_MS = 1000;

const AVATAR_COLUMN_STYLE = { width: MESSAGE_AVATAR_SIZE } as const;
const CARD_UNDER_HEADER_STYLE = { marginTop: CARD_UNDER_HEADER_OFFSET } as const;
const HEADER_SPACER_STYLE = { height: CALL_HEADER_HEIGHT } as const;
const LIVE_STYLE = {
  borderRadius: CALL_CARD_RADIUS,
  paddingLeft: CALL_LIVE_PADDING_LEFT,
  paddingRight: CALL_LIVE_PADDING_RIGHT,
  paddingVertical: CALL_LIVE_PADDING_Y,
  columnGap: CALL_LIVE_GAP,
} as const;
const TILE_STYLE = {
  width: CALL_ICON_TILE_SIZE,
  height: CALL_ICON_TILE_SIZE,
  borderRadius: CALL_ICON_TILE_RADIUS,
} as const;
const LIVE_DOT = cornerDotLayout(
  CALL_ICON_TILE_SIZE,
  CALL_LIVE_DOT_SIZE,
  CALL_LIVE_DOT_OFFSET,
  avatarGap(CALL_ICON_TILE_SIZE),
);
const LIVE_DOT_HOLES = [LIVE_DOT.hole];
const LIVE_DOT_STYLE = {
  position: 'absolute',
  left: LIVE_DOT.dot.x,
  top: LIVE_DOT.dot.y,
  width: LIVE_DOT.dot.width,
  height: LIVE_DOT.dot.height,
  borderRadius: LIVE_DOT.dot.radius,
} as const;
const JOIN_STYLE: ViewStyle = {
  height: CALL_JOIN_HEIGHT,
  paddingHorizontal: CALL_JOIN_PADDING_X,
  borderRadius: CALL_JOIN_HEIGHT / 2,
};
const JOIN_PRESSED_STYLE: ViewStyle = { ...JOIN_STYLE, opacity: PRESSED_OPACITY };
const JOIN_HIT_SLOP = { top: CALL_JOIN_HIT_SLOP, bottom: CALL_JOIN_HIT_SLOP } as const;
const getJoinStyle = ({ pressed }: PressableStateCallbackType): ViewStyle =>
  pressed ? JOIN_PRESSED_STYLE : JOIN_STYLE;
const ENDED_STYLE = {
  borderRadius: CALL_CARD_RADIUS,
  paddingHorizontal: MESSAGE_CARD_FRAME_PADDING,
  paddingBottom: MESSAGE_CARD_FRAME_PADDING,
} as const;
const HEAD_STYLE = {
  height: CALL_ENDED_HEAD_HEIGHT,
  paddingHorizontal: CALL_ENDED_HEAD_PADDING_X,
  columnGap: CALL_ENDED_HEAD_GAP,
} as const;
const PANEL_STYLE = {
  borderRadius: CALL_ENDED_PANEL_RADIUS,
  padding: CALL_ENDED_PANEL_PADDING,
  rowGap: CALL_ENDED_PANEL_GAP,
} as const;
const SUMMARY_STYLE = { columnGap: CALL_ENDED_SUMMARY_GAP } as const;
const ACTIONS_STYLE = { columnGap: CALL_BUTTON_GAP } as const;
const BUTTON_STYLE: ViewStyle = {
  height: CALL_BUTTON_HEIGHT,
  paddingHorizontal: CALL_BUTTON_PADDING_X,
  borderRadius: CALL_BUTTON_HEIGHT / 2,
  borderWidth: CALL_BUTTON_BORDER,
};
const BUTTON_PRESSED_STYLE: ViewStyle = { ...BUTTON_STYLE, opacity: PRESSED_OPACITY };
const BUTTON_HIT_SLOP = { top: CALL_BUTTON_HIT_SLOP, bottom: CALL_BUTTON_HIT_SLOP } as const;
const getButtonStyle = ({ pressed }: PressableStateCallbackType): ViewStyle =>
  pressed ? BUTTON_PRESSED_STYLE : BUTTON_STYLE;

type CallMessageProps = {
  view: CallCardView;
  channelId: string;
  conversationId: string;
  messageId: string | null;
  timeLabel: string;
};

/**
 * A call in the room (Figma Widgets "Calls"), drawn as a message from whoever
 * started it: their face, the name and time header, then the call's card.
 * While the call loads, the starter is unknown, so the row keeps the header's
 * room empty and stands at its final height from the start. Only a call that
 * cannot be found (a recording, or one not yours to see) drops that room,
 * leaving the card alone in the body column.
 */
export const CallMessage = memo(function CallMessage({
  view,
  channelId,
  conversationId,
  messageId,
  timeLabel,
}: CallMessageProps): ReactElement {
  const { starterId, reservesHeader } = view;
  const profileActions = useChatUserProfileActionsSheet();
  const starter = useStarter(starterId);
  const openProfile = useOpenSenderProfile({
    userId: starterId ?? '',
    displayName: starter.name,
  });
  const onOpenProfile = profileActions ? openProfile : null;

  return (
    <>
      <View style={AVATAR_COLUMN_STYLE}>
        {starterId ? (
          <CallStarterFace userId={starterId} starter={starter} onOpenProfile={onOpenProfile} />
        ) : null}
      </View>
      <View className='min-w-0 flex-1'>
        {starterId ? (
          <CallHeader
            starter={starter}
            onOpenProfile={onOpenProfile}
            messageId={messageId}
            timeLabel={timeLabel}
          />
        ) : reservesHeader ? (
          <View style={HEADER_SPACER_STYLE} />
        ) : null}
        <View style={starterId ? CARD_UNDER_HEADER_STYLE : undefined}>
          <CallCard view={view} channelId={channelId} conversationId={conversationId} />
        </View>
      </View>
    </>
  );
});

type Starter = { isSelf: boolean; name: string };

/** The starter as the message's header names them: you as "You", anyone else by name. */
function useStarter(userId: string | null): Starter {
  const self = useSelfFace();
  const user = useUserSnapshot(userId ?? '');
  const isSelf = userId !== null && self?.id === userId;
  return { isSelf, name: isSelf ? (self?.name ?? '') : user?.displayName || user?.name || '' };
}

/** The starter's face, opening their profile as a message's face does. */
function CallStarterFace({
  userId,
  starter,
  onOpenProfile,
}: {
  userId: string;
  starter: Starter;
  onOpenProfile: ((event: GestureResponderEvent) => void) | null;
}): ReactElement {
  const face = <SenderFace userId={userId} displayName={starter.name} isSelf={starter.isSelf} />;
  if (!onOpenProfile) return face;
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={`Open ${starter.name} profile actions`}
      hitSlop={6}
      onPress={onOpenProfile}
    >
      {face}
    </Pressable>
  );
}

/** The message header's name and time, in its own styles. */
function CallHeader({
  starter,
  onOpenProfile,
  messageId,
  timeLabel,
}: {
  starter: Starter;
  onOpenProfile: ((event: GestureResponderEvent) => void) | null;
  messageId: string | null;
  timeLabel: string;
}): ReactElement {
  return (
    <View className={MESSAGE_HEADER_CLASS} style={MESSAGE_HEADER_STYLE}>
      <Text
        className={starter.isSelf ? MESSAGE_SELF_NAME_TEXT_CLASS : MESSAGE_NAME_TEXT_CLASS}
        numberOfLines={1}
        {...(onOpenProfile ? { onPress: onOpenProfile } : {})}
      >
        {starter.isSelf ? 'You' : starter.name}
      </Text>
      <PaintTimeLabel
        messageId={messageId}
        timeLabel={lowerMeridiem(timeLabel)}
        textClass={MESSAGE_META_TEXT_CLASS}
      />
    </View>
  );
}

/**
 * The card itself. "AI Notes" and "Transcript" open the call's thread on its
 * summary or its transcript, as the classic card's "View Summary" and "View
 * Transcript" do; "Catch up" opens the call's own page. While the call is
 * live, tapping the row opens the same thread, as a tap on any message does;
 * once you are in it, the tap takes you back to the call (see `SystemRow`).
 */
const CallCard = memo(function CallCard({
  view,
  channelId,
  conversationId,
}: {
  view: CallCardView;
  channelId: string;
  conversationId: string;
}): ReactElement {
  const openThread = useCallback(
    (isTranscript: boolean): void => {
      if (!channelId || !conversationId) return;
      router.push({
        pathname: threadRoutePathname(),
        params: {
          channelId,
          threadId: conversationId,
          isTranscript: isTranscript ? 'true' : 'false',
        },
      });
    },
    [channelId, conversationId],
  );
  const openNotes = useCallback((): void => openThread(false), [openThread]);
  const openTranscript = useCallback((): void => openThread(true), [openThread]);

  if (view.state === 'live' || view.state === 'in') return <LiveCall view={view} />;
  return <EndedCall view={view} onOpenNotes={openNotes} onOpenTranscript={openTranscript} />;
});

/**
 * Figma "Live: how long, how many" and "You're in": the phone with a green
 * dot, the title over the line, the faces, and Join unless you are in it.
 */
function LiveCall({ view }: { view: CallCardView }): ReactElement {
  const { foreground } = useConversationPalette();
  const { faceIds, moreCount } = callFaceStack(view.peopleIds, CALL_MAX_FACES);

  return (
    <View className='flex-row items-center bg-spaces-surface' style={LIVE_STYLE}>
      {/* The dot sits beside the cut tile, not in it, so the tile's cut never clips the dot. */}
      <View>
        <AvatarCutout
          width={CALL_ICON_TILE_SIZE}
          height={CALL_ICON_TILE_SIZE}
          holes={LIVE_DOT_HOLES}
        >
          <View className='items-center justify-center bg-spaces-background' style={TILE_STYLE}>
            <PhoneIcon color={foreground} />
          </View>
        </AvatarCutout>
        <View className='bg-spaces-indicator-positive' style={LIVE_DOT_STYLE} />
      </View>
      <View className='min-w-0 flex-1'>
        <Text
          className='text-[14px] font-medium leading-[18px] tracking-[-0.14px] text-spaces-foreground'
          numberOfLines={1}
        >
          {view.title}
        </Text>
        {view.state === 'in' ? (
          <InCallLine startedAt={view.startedAt} />
        ) : (
          <LiveLine startedAt={view.startedAt} peopleCount={view.peopleIds.length} />
        )}
      </View>
      {faceIds.length > 0 ? (
        <OverlappingAvatars
          userIds={faceIds}
          size={CALL_LIVE_FACE_SIZE}
          overlap={CALL_LIVE_FACE_OVERLAP}
          radius={CALL_LIVE_FACE_RADIUS}
          moreCount={moreCount}
        />
      ) : null}
      {view.state === 'live' && view.openCall ? (
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Join'
          onPress={view.openCall}
          hitSlop={JOIN_HIT_SLOP}
          className='items-center justify-center bg-spaces-indicator-positive'
          style={getJoinStyle}
        >
          <Text className='text-[14px] font-medium leading-[18px] tracking-[-0.14px] text-spaces-accent-foreground'>
            Join
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const LINE_CLASS = 'text-[12px] leading-4 text-spaces-muted';

/** "12 min · 4 people", moved on by the room's shared minute clock. */
function LiveLine({
  startedAt,
  peopleCount,
}: {
  startedAt: number;
  peopleCount: number;
}): ReactElement {
  const now = useNow();
  return (
    <Text className={LINE_CLASS} numberOfLines={1}>
      {callCardLine('live', { elapsedMs: now - startedAt, peopleCount })}
    </Text>
  );
}

/**
 * "You're in · 12:40". It counts seconds, so it keeps its own clock, and only
 * this line re-renders on each tick; the clock stops once you leave the call.
 */
function InCallLine({ startedAt }: { startedAt: number }): ReactElement {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), SECOND_MS);
    return (): void => clearInterval(timer);
  }, []);
  return (
    <Text className={LINE_CLASS} numberOfLines={1}>
      {callCardLine('in', { elapsedMs: now - startedAt })}
    </Text>
  );
}

/**
 * Figma "Ended, you were in it" and "Ended, you missed it": a head naming the
 * call over a panel with its length, who was in it, and the ways to catch up.
 */
function EndedCall({
  view,
  onOpenNotes,
  onOpenTranscript,
}: {
  view: CallCardView;
  onOpenNotes: () => void;
  onOpenTranscript: () => void;
}): ReactElement {
  const { muted } = useConversationPalette();
  const { faceIds, moreCount } = callFaceStack(view.peopleIds, CALL_MAX_FACES);
  const line = callCardLine(view.state, {
    peopleCount: view.peopleIds.length,
    timesLabel: view.timesLabel,
  });

  return (
    <View className='bg-spaces-surface' style={ENDED_STYLE}>
      <View className='flex-row items-center' style={HEAD_STYLE}>
        <PhoneCancelIcon color={muted} />
        <Text className={LINE_CLASS}>Call ended</Text>
        <Text
          className='min-w-0 flex-1 text-[12px] font-medium leading-4 text-spaces-foreground'
          numberOfLines={1}
        >
          {view.title}
        </Text>
      </View>
      <View className='bg-spaces-background' style={PANEL_STYLE}>
        <View className='flex-row items-center' style={SUMMARY_STYLE}>
          <View className='min-w-0 flex-1'>
            {view.lengthLabel ? (
              <Text className='text-[16px] font-medium leading-5 tracking-[-0.24px] text-spaces-foreground'>
                {view.lengthLabel}
              </Text>
            ) : null}
            <Text className={LINE_CLASS} numberOfLines={1}>
              {line}
            </Text>
          </View>
          {faceIds.length > 0 ? (
            <OverlappingAvatars
              userIds={faceIds}
              size={CALL_ENDED_FACE_SIZE}
              overlap={CALL_ENDED_FACE_OVERLAP}
              radius={CALL_ENDED_FACE_RADIUS}
              moreCount={moreCount}
            />
          ) : null}
        </View>
        <View className='flex-row' style={ACTIONS_STYLE}>
          {view.state === 'missed' && view.openCatchUp ? (
            <CallButton label='Catch up' onPress={view.openCatchUp} isPrimary />
          ) : (
            <CallButton label='AI Notes' onPress={onOpenNotes} />
          )}
          <CallButton label='Transcript' onPress={onOpenTranscript} />
        </View>
      </View>
    </View>
  );
}

/**
 * Figma Button, Medium: 40 tall, fully round. Secondary is a 1.5 inside
 * outline; Primary fills it with the accent, its outline the same colour so
 * both stand the same size.
 */
function CallButton({
  label,
  onPress,
  isPrimary = false,
}: {
  label: string;
  onPress: () => void;
  isPrimary?: boolean;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={BUTTON_HIT_SLOP}
      className={
        isPrimary
          ? 'items-center justify-center border-spaces-accent bg-spaces-accent'
          : 'items-center justify-center border-spaces-outline'
      }
      style={getButtonStyle}
    >
      <Text
        className={
          isPrimary
            ? 'text-[14px] font-medium leading-[18px] tracking-[-0.14px] text-spaces-accent-foreground'
            : 'text-[14px] font-medium leading-[18px] tracking-[-0.14px] text-spaces-foreground'
        }
      >
        {label}
      </Text>
    </Pressable>
  );
}
