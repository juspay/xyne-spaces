import { memo, useCallback, type ReactElement } from 'react';
import {
  Pressable,
  Text,
  View,
  type PressableStateCallbackType,
  type ViewStyle,
} from 'react-native';
import { Phone, PhoneOff } from 'lucide-react-native';
import { router } from 'expo-router';

import {
  CALL_BUTTON_BORDER,
  CALL_BUTTON_GAP,
  CALL_BUTTON_HEIGHT,
  CALL_BUTTON_PADDING_X,
  CALL_CARD_RADIUS,
  CALL_ENDED_HEAD_GAP,
  CALL_ENDED_HEAD_HEIGHT,
  CALL_ENDED_HEAD_PADDING_X,
  CALL_ENDED_ICON_SIZE,
  CALL_ENDED_PANEL_GAP,
  CALL_ENDED_PANEL_PADDING,
  CALL_ENDED_PANEL_RADIUS,
  CALL_ICON_SIZE,
  CALL_ICON_TILE_RADIUS,
  CALL_ICON_TILE_SIZE,
  CALL_LIVE_DOT_OFFSET,
  CALL_LIVE_DOT_RING,
  CALL_LIVE_DOT_SIZE,
  CALL_LIVE_GAP,
  CALL_LIVE_PADDING_LEFT,
  CALL_LIVE_PADDING_RIGHT,
  CALL_LIVE_PADDING_Y,
  MESSAGE_CARD_FRAME_PADDING,
  PRESSED_OPACITY,
} from '../constants';
import type { CallCardModel } from '../model/call-card';
import { threadRoutePathname } from '../thread-route';
import { useConversationPalette } from './conversation-palette';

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
const LIVE_DOT_STYLE = {
  position: 'absolute',
  top: CALL_LIVE_DOT_OFFSET,
  right: CALL_LIVE_DOT_OFFSET,
  width: CALL_LIVE_DOT_SIZE,
  height: CALL_LIVE_DOT_SIZE,
  borderRadius: CALL_LIVE_DOT_SIZE / 2,
  borderWidth: CALL_LIVE_DOT_RING,
} as const;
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
const ACTIONS_STYLE = { columnGap: CALL_BUTTON_GAP } as const;
const BUTTON_STYLE: ViewStyle = {
  height: CALL_BUTTON_HEIGHT,
  paddingHorizontal: CALL_BUTTON_PADDING_X,
  borderRadius: CALL_BUTTON_HEIGHT / 2,
  borderWidth: CALL_BUTTON_BORDER,
};
const BUTTON_PRESSED_STYLE: ViewStyle = { ...BUTTON_STYLE, opacity: PRESSED_OPACITY };
const getButtonStyle = ({ pressed }: PressableStateCallbackType): ViewStyle =>
  pressed ? BUTTON_PRESSED_STYLE : BUTTON_STYLE;

type CallCardProps = {
  model: CallCardModel;
  channelId: string;
  conversationId: string;
};

/**
 * A call in the room (Figma Widgets "Calls"): a live call as one row, an
 * ended one as a card with its length and the way to its notes. "AI Notes"
 * and "Transcript" open the call's thread on its summary or its transcript,
 * as the classic card's "View Summary" and "View Transcript" do. During the
 * call, tapping the row opens the same thread, as a tap on any message does.
 */
export const CallCard = memo(function CallCard({
  model,
  channelId,
  conversationId,
}: CallCardProps): ReactElement {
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

  if (model.state === 'live') return <LiveCall title={model.title} line={model.startedLabel} />;
  return <EndedCall model={model} onOpenNotes={openNotes} onOpenTranscript={openTranscript} />;
});

/** Figma "Live: how long, how many": the phone with a green dot, the title over when it started. */
function LiveCall({ title, line }: { title: string; line: string }): ReactElement {
  const { foreground } = useConversationPalette();
  return (
    <View className='flex-row items-center bg-spaces-surface' style={LIVE_STYLE}>
      <View className='items-center justify-center bg-spaces-background' style={TILE_STYLE}>
        <Phone size={CALL_ICON_SIZE} color={foreground} />
        <View className='border-spaces-background bg-spaces-positive' style={LIVE_DOT_STYLE} />
      </View>
      <View className='min-w-0 flex-1'>
        <Text
          className='text-[14px] font-medium leading-[18px] tracking-[-0.14px] text-spaces-foreground'
          numberOfLines={1}
        >
          {title}
        </Text>
        <Text className='text-[12px] leading-4 text-spaces-muted' numberOfLines={1}>
          {line}
        </Text>
      </View>
    </View>
  );
}

/** Figma "Ended, you were in it": a head naming the call over a panel with its length and actions. */
function EndedCall({
  model,
  onOpenNotes,
  onOpenTranscript,
}: {
  model: Extract<CallCardModel, { state: 'ended' }>;
  onOpenNotes: () => void;
  onOpenTranscript: () => void;
}): ReactElement {
  const { muted } = useConversationPalette();

  return (
    <View className='bg-spaces-surface' style={ENDED_STYLE}>
      <View className='flex-row items-center' style={HEAD_STYLE}>
        <PhoneOff size={CALL_ENDED_ICON_SIZE} color={muted} />
        <Text className='text-[12px] leading-4 text-spaces-muted'>Call ended</Text>
        <Text
          className='min-w-0 flex-1 text-[12px] font-medium leading-4 text-spaces-foreground'
          numberOfLines={1}
        >
          {model.title}
        </Text>
      </View>
      <View className='bg-spaces-background' style={PANEL_STYLE}>
        <View>
          {model.lengthLabel ? (
            <Text className='text-[16px] font-medium leading-5 tracking-[-0.24px] text-spaces-foreground'>
              {model.lengthLabel}
            </Text>
          ) : null}
          <Text className='text-[12px] leading-4 text-spaces-muted' numberOfLines={1}>
            {model.timesLabel}
          </Text>
        </View>
        <View className='flex-row' style={ACTIONS_STYLE}>
          <CallButton label='AI Notes' onPress={onOpenNotes} />
          <CallButton label='Transcript' onPress={onOpenTranscript} />
        </View>
      </View>
    </View>
  );
}

/** Figma Button, Secondary Medium: 40 tall, fully round, a 1.5 inside outline. */
function CallButton({ label, onPress }: { label: string; onPress: () => void }): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      onPress={onPress}
      className='items-center justify-center border-spaces-outline'
      style={getButtonStyle}
    >
      <Text className='text-[14px] font-medium leading-[18px] tracking-[-0.14px] text-spaces-foreground'>
        {label}
      </Text>
    </Pressable>
  );
}
