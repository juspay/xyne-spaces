import { type ReactElement } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { ChevronDown, Phone, Users } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import { haptics } from '@/src/utils/haptics';

import {
  ROOM_HEADER_BUTTON_ICON_SIZE,
  ROOM_HEADER_BUTTON_SIZE,
  ROOM_HEADER_CALL_CHEVRON_MARGIN_LEFT,
  ROOM_HEADER_CHEVRON_SIZE,
} from '../../constants/room';
import { MIN_TOUCH_TARGET } from '../../constants/interaction';
import { colorOf } from '../../model/token-color';
import type { TrayRow } from '../../model/tray-row';
import { TrayCard, TrayCardSection, useTrayClose } from './tray-card';
import { TrayRowButton } from './tray-row';

/** Up and down to 44 for the 36 tall button, which is wider already. */
const BUTTON_SLOP_Y = (MIN_TOUCH_TARGET - ROOM_HEADER_BUTTON_SIZE) / 2;
const BUTTON_HIT_SLOP = { top: BUTTON_SLOP_Y, bottom: BUTTON_SLOP_Y } as const;

/** Figma's header call button: a phone with a chevron, which opens the call tray. */
export function CallButton({ onPress }: { onPress: () => void }): ReactElement {
  const foreground = colorOf(useCSSVariable('--color-spaces-foreground'));
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel='Call'
      hitSlop={BUTTON_HIT_SLOP}
      onPressIn={() => void haptics.buttonTap()}
      onPress={onPress}
      className='flex-row items-center rounded-full active:opacity-60'
      style={styles.call}
    >
      <View className='items-center justify-center' style={styles.callIcon}>
        <Phone size={ROOM_HEADER_BUTTON_ICON_SIZE} color={foreground} />
      </View>
      <ChevronDown size={ROOM_HEADER_CHEVRON_SIZE} color={foreground} style={styles.callChevron} />
    </Pressable>
  );
}

type CallRowId = 'thread-call' | 'room-call';

type CallTrayProps = {
  /** "#payments-core", or the person or group's name. */
  roomName: string;
  /** A DM's call rings the person; the room's call is open to everyone in it. */
  isDm: boolean;
  onRoomCall: () => void;
  /** In a thread: a call with the people in it, picked first. */
  onThreadCall?: (() => void) | undefined;
  /**
   * The thread's call can't start (it has one already, notes are recording,
   * or the user can't edit it), so its row shows, dimmed, rather than doing nothing.
   */
  threadCallDisabled?: boolean;
  /** The tray has animated away and can unmount. */
  onClosed: () => void;
};

/**
 * The call button's tray, the same in the room and in a thread: call the
 * room, and in a thread first a call with the thread's people. A choice runs
 * once the tray has gone, so its sheet or call screen does not rise under it.
 */
export function CallTray({
  roomName,
  isDm,
  onRoomCall,
  onThreadCall,
  threadCallDisabled = false,
  onClosed,
}: CallTrayProps): ReactElement {
  const { motion, close, dismiss } = useTrayClose(onClosed);

  const run = (id: CallRowId): void => {
    // Rows stay on screen while the tray slides away; only the first choice counts.
    if (motion.isHiding()) return;
    void close().then(() => (id === 'thread-call' ? onThreadCall?.() : onRoomCall()));
  };

  const roomRow: TrayRow<CallRowId> = {
    id: 'room-call',
    title: `Call ${roomName}`,
    subtitle: isDm ? null : 'Everyone here can join',
    disabled: false,
  };
  const threadRow: TrayRow<CallRowId> = {
    id: 'thread-call',
    title: 'Start thread call',
    // The overflow gives no reason, so the row says only that it is unavailable.
    subtitle: threadCallDisabled
      ? 'Not available in this thread'
      : 'Invite the people in this thread',
    disabled: threadCallDisabled,
  };

  return (
    <TrayCard motion={motion} title='Call' onDismiss={dismiss}>
      <TrayCardSection last>
        {onThreadCall ? <TrayRowButton row={threadRow} icon={Users} onPress={run} /> : null}
        <TrayRowButton row={roomRow} icon={Phone} onPress={run} />
      </TrayCardSection>
    </TrayCard>
  );
}

const styles = StyleSheet.create({
  call: { height: ROOM_HEADER_BUTTON_SIZE },
  callIcon: { width: ROOM_HEADER_BUTTON_SIZE, height: ROOM_HEADER_BUTTON_SIZE },
  callChevron: { marginLeft: ROOM_HEADER_CALL_CHEVRON_MARGIN_LEFT },
});
