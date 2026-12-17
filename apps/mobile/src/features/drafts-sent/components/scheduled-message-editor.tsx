import { ChevronRight, Clock } from 'lucide-react-native';
import { useCallback, useMemo, type ReactElement } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { KeyboardController, KeyboardStickyView } from 'react-native-keyboard-controller';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { MessageInput } from '@/src/features/conversation/components/composer/message-input';
import {
  SCHEDULED_PILL_GAP,
  SCHEDULED_PILL_HEIGHT,
  SCHEDULED_PILL_ICON_SIZE,
  SCHEDULED_PILL_PADDING_X,
} from '@/src/features/conversation/constants/composer';
import { MIN_TOUCH_TARGET } from '@/src/features/conversation/constants/interaction';
import { scheduleConfirmLabel } from '@/src/features/conversation/model/schedule-time';
import { colorOf } from '@/src/features/conversation/model/token-color';
import { toast } from '@/src/ui/toast';
import { haptics } from '@/src/utils/haptics';

import type { DelayedMessageRow } from '../drafts-sent-utils';
import {
  useScheduledMessageEdit,
  type ScheduledEditFeedback,
} from '../edit-scheduled-message-composer';

type ScheduledMessageEditorProps = {
  /** The message being edited; null when closed. */
  row: DelayedMessageRow | null;
  onClose: () => void;
  /** Opens the Reschedule tray for the message; the pill follows the new time. */
  onReschedule: (row: DelayedMessageRow) => void;
  /** Where the dock rests while the keyboard is down: above the floating bottom bar. */
  bottomOffset: number;
};

/**
 * The new design's editor for a scheduled message: the conversation's own
 * composer in edit mode, over a dimmed screen, with when it sends in the
 * conversation's scheduled-pill look above it. The classic screen keeps
 * `EditScheduledMessageComposer`; both save through `useScheduledMessageEdit`.
 */
export function ScheduledMessageEditor({
  row,
  onClose,
  onReschedule,
  bottomOffset,
}: ScheduledMessageEditorProps): ReactElement | null {
  const close = useCallback((): void => {
    Keyboard.dismiss();
    onClose();
  }, [onClose]);

  const feedback = useMemo(
    (): ScheduledEditFeedback => ({
      saved: (): void => {
        void haptics.success();
        toast.success('Scheduled message updated');
        close();
      },
      empty: () =>
        toast.warning('Nothing to save', { description: 'Add a message before updating.' }),
      failed: message => toast.error('Could not update', { description: message }),
    }),
    [close],
  );
  const { editingMessage, handleSend } = useScheduledMessageEdit(row, feedback);

  if (!row) return null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents='box-none'>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel='Stop editing'
        style={StyleSheet.absoluteFill}
        className='bg-spaces-backdrop opacity-scrim-strong'
        onPress={close}
      />
      {/* Above the bar while the keyboard is down, right on the keyboard once it is up. */}
      <KeyboardStickyView offset={{ closed: -bottomOffset, opened: 0 }} style={styles.dock}>
        {/* Solid, as the conversation's own bar is, so the list does not show through the strips. */}
        <View className='bg-spaces-background pt-2'>
          <SendsAtPill
            scheduledFor={row.scheduledFor}
            onPress={() => {
              // Opened once the keyboard is down, or the tray rises behind it.
              void KeyboardController.dismiss().then(() => onReschedule(row));
            }}
          />
          <MessageInput
            key={row.id}
            conversationId={row.channelId}
            {...(row.conversationId ? { threadId: row.conversationId } : {})}
            editingMessage={editingMessage}
            onCancelEdit={close}
            onSend={handleSend}
            includeBottomSafeArea={false}
          />
        </View>
      </KeyboardStickyView>
    </View>
  );
}

/** Up and down to 44; the pill is already wider than that. */
const PILL_HIT_SLOP_Y = (MIN_TOUCH_TARGET - SCHEDULED_PILL_HEIGHT) / 2;
const PILL_HIT_SLOP = { top: PILL_HIT_SLOP_Y, bottom: PILL_HIT_SLOP_Y } as const;

/**
 * "Sends Fri 18 Dec at 9:00 am", quiet, as the conversation's scheduled pill;
 * a tap changes the time.
 */
function SendsAtPill({
  scheduledFor,
  onPress,
}: {
  scheduledFor: number;
  onPress: () => void;
}): ReactElement {
  const [mutedToken, subtleToken] = useCSSVariable([cssVar('muted'), cssVar('subtle')]);
  const label = scheduleConfirmLabel(new Date(scheduledFor));
  return (
    <View className='px-4'>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`${label}. Change time`}
        hitSlop={PILL_HIT_SLOP}
        onPress={onPress}
        className='max-w-full flex-row items-center self-start rounded-full bg-spaces-surface active:opacity-pressed'
        style={styles.pill}
      >
        <Clock size={SCHEDULED_PILL_ICON_SIZE} color={colorOf(mutedToken)} />
        <Text
          numberOfLines={1}
          className='shrink text-body-xs font-spaces-normal text-spaces-muted'
        >
          {label}
        </Text>
        <ChevronRight size={SCHEDULED_PILL_ICON_SIZE} color={colorOf(subtleToken)} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  pill: {
    minHeight: SCHEDULED_PILL_HEIGHT,
    paddingHorizontal: SCHEDULED_PILL_PADDING_X,
    columnGap: SCHEDULED_PILL_GAP,
  },
});
