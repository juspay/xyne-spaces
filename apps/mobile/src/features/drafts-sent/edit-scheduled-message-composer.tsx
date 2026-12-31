import { format } from 'date-fns';
import { Clock } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { Alert, Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { KeyboardStickyView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { ConversationInput } from '@/src/components/input-composer';
import type {
  ChatInputEditingMessage,
  ChatInputSendHandler,
} from '@/src/components/input-composer/input-composer.types';
import { getChatKeyboardStickyOffset } from '@/src/features/chat/v3/composer/chatKeyboardConfig';
import { useZero } from '@/src/hooks/useZero';
import { buildComposerContentForSend } from '@/src/utils/prepareComposerContentForSend';
import { showMessageToast } from '@/src/utils/toast';
import { haptics } from '@/src/utils/haptics';
import { awaitMutation } from '@/src/zero/awaitMutation';
import { mutators } from '@/src/zero/mutators';

import type { DelayedMessageRow } from './drafts-sent-utils';

type EditScheduledMessageComposerProps = {
  isOpen: boolean;
  row: DelayedMessageRow | null;
  onOpenChange: (open: boolean) => void;
};

/** How an edit went, for the editor to say in its own way. */
export type ScheduledEditFeedback = {
  saved: () => void;
  /** Nothing left to send: the message stays as it was. */
  empty: () => void;
  failed: (message: string) => void;
};

/**
 * Saving an edited scheduled message, for either editor: the message the
 * composer edits, and its Send. `feedback` should be stable.
 */
export function useScheduledMessageEdit(
  row: DelayedMessageRow | null,
  feedback: ScheduledEditFeedback,
): { editingMessage: ChatInputEditingMessage | null; handleSend: ChatInputSendHandler } {
  const zero = useZero();

  const handleSend = useCallback<ChatInputSendHandler>(
    async (payload, restore) => {
      if (!row) {
        restore();
        return;
      }

      const content = buildComposerContentForSend(payload.text, payload.html);
      if (!content) {
        feedback.empty();
        restore();
        return;
      }

      try {
        await awaitMutation(
          zero.mutate(
            mutators.delayedMessages.edit({
              id: row.id,
              content: content.trim(),
              updatedAt: row.updatedAt,
            }),
          ),
        );
        feedback.saved();
      } catch (error: unknown) {
        restore();
        feedback.failed(error instanceof Error ? error.message : 'Please try again.');
      }
    },
    [feedback, row, zero],
  );

  // Built once per edit target: the composer starts a fresh edit session (and remounts) whenever
  // this object's identity changes, which would drop what the user has typed so far.
  const rowId = row?.id;
  const rowConversationId = row?.conversationId;
  const rowChannelId = row?.channelId;
  const rowContent = row?.content;
  const editingMessage = useMemo((): ChatInputEditingMessage | null => {
    if (rowId === undefined || rowChannelId === undefined || rowContent === undefined) return null;
    return {
      messageId: rowId,
      conversationId: rowConversationId ?? rowChannelId,
      channelId: rowChannelId,
      content: rowContent,
    };
  }, [rowChannelId, rowContent, rowConversationId, rowId]);

  return { editingMessage, handleSend };
}

/**
 * Edit a scheduled message with the same ConversationInput dock used in chat.
 */
export function EditScheduledMessageComposer({
  isOpen,
  row,
  onOpenChange,
}: EditScheduledMessageComposerProps): ReactElement | null {
  const insets = useSafeAreaInsets();
  const stickyOffset = getChatKeyboardStickyOffset(insets.bottom);
  const foreground = useCSSVariable('--color-foreground') as string;
  const mutedForeground = useCSSVariable('--color-muted-foreground') as string;
  const border = useCSSVariable('--color-border') as string;
  const surface = useCSSVariable('--color-conversation-input-surface') as string;
  const [activeRow, setActiveRow] = useState<DelayedMessageRow | null>(null);

  useEffect(() => {
    if (isOpen && row) {
      setActiveRow(row);
      return;
    }
    if (!isOpen) setActiveRow(null);
  }, [isOpen, row]);

  const close = useCallback((): void => {
    Keyboard.dismiss();
    onOpenChange(false);
  }, [onOpenChange]);

  const feedback = useMemo(
    (): ScheduledEditFeedback => ({
      saved: (): void => {
        void haptics.success();
        showMessageToast('Scheduled message updated', 'success');
        close();
      },
      empty: () => Alert.alert('Nothing to save', 'Add a message before updating.'),
      failed: message => Alert.alert('Could not update', message),
    }),
    [close],
  );
  const { editingMessage, handleSend } = useScheduledMessageEdit(activeRow, feedback);

  if (!isOpen || !activeRow) return null;

  const scheduledLabel = format(activeRow.scheduledFor, 'MMM d, yyyy h:mm a');

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents='box-none'>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel='Dismiss edit'
        style={StyleSheet.absoluteFill}
        className='bg-black/40'
        onPress={close}
      />

      <KeyboardStickyView offset={stickyOffset} style={styles.dock} pointerEvents='box-none'>
        <View style={{ backgroundColor: surface }}>
          <View
            className='mx-3 mt-2 flex-row items-center gap-2 rounded-t-xl bg-conversation-input-pill-bg px-3 py-2'
            style={{
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: border.length === 7 ? `${border}59` : border,
            }}
          >
            <Clock size={14} color={mutedForeground} />
            <Text className='flex-1 text-[13px]' style={{ color: foreground }} numberOfLines={1}>
              Scheduled for{' '}
              <Text className='font-semibold' style={{ color: foreground }}>
                {scheduledLabel}
              </Text>
            </Text>
          </View>

          <ConversationInput
            key={activeRow.id}
            conversationId={activeRow.channelId}
            {...(activeRow.conversationId ? { threadId: activeRow.conversationId } : {})}
            editingMessage={editingMessage}
            onCancelEdit={close}
            onSend={handleSend}
            editPlaceholder='Edit scheduled message…'
            includeBottomSafeArea
          />
        </View>
      </KeyboardStickyView>
    </View>
  );
}

const styles = StyleSheet.create({
  dock: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 40,
  },
});
