import { memo, useCallback, useMemo, type ReactElement } from 'react';
import { View } from 'react-native';
import { v4 as uuidv4 } from 'uuid';
import type { User } from '@xyne/shared';
import { usePendingByMessageId } from '@xyne/shared/messages';

import { groupReactionsForPill } from '@/src/components/chat/message/reactions/reaction-pill.utils';
import { useChatRenderTokens } from '@/src/features/chat/v2/components/chat/message-row';
import { toggleReaction } from '@/src/features/chat/v3/overlays/toggleReaction';
import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';
import { useZero } from '@/src/hooks/useZero';
import { haptics } from '@/src/utils/haptics';

import { REACTION_CHIP_GAP } from '../constants';
import { useTransientSheet } from '../hooks/use-transient-sheet';
import { AddReactionSheet } from './add-reaction-sheet';
import { useConversationCanReact } from './conversation-palette';
import { AddReactionChip, ReactionChip, emojiSpokenName } from './reaction-chip';
import { ReactionsSheet } from './reactions-sheet';

const ROW_STYLE = { gap: REACTION_CHIP_GAP } as const;

type ReactionChipsProps = {
  paintRow: ChatPaintRow;
  currentUser: User | undefined;
  hydrateCustomEmoji: boolean;
};

/**
 * Emoji and count chips under a message, ended by a "+" that opens the emoji
 * picker. Tapping a chip adds or takes back your own reaction (Figma
 * "Reaction chip"); holding it opens who reacted. Where you cannot react, a
 * tap opens who reacted too.
 * The "+" follows the hold menu's reaction rail: absent where the screen does
 * not allow reacting and on a message that has not been sent.
 */
export const ReactionChips = memo(function ReactionChips({
  paintRow,
  currentUser,
  hydrateCustomEmoji,
}: ReactionChipsProps): ReactElement | null {
  const { mutedForeground } = useChatRenderTokens();
  const details = useTransientSheet();
  const picker = useTransientSheet();
  const reactions = paintRow.reactionPreview?.reactions;
  const { messageId } = paintRow;
  const canReact = useConversationCanReact();
  const pendingEntry = usePendingByMessageId(messageId ?? '');
  const reactableMessageId = canReact && !pendingEntry ? messageId : undefined;
  const groups = useMemo(() => groupReactionsForPill(reactions ?? []), [reactions]);

  const { open: openDetails } = details;
  const handleOpenDetails = useCallback((): void => {
    void haptics.buttonTap();
    openDetails();
  }, [openDetails]);

  const zero = useZero();
  const currentUserId = currentUser?.id;
  const handleToggle = useCallback(
    (emojiName: string): void => {
      if (!reactableMessageId || !currentUserId) return;
      void haptics.buttonTap();
      const hasReacted = (reactions ?? []).some(
        reaction => reaction.emojiName === emojiName && reaction.userId === currentUserId,
      );
      toggleReaction(zero, {
        messageId: reactableMessageId,
        emojiName,
        hasReacted,
        createId: uuidv4,
      });
    },
    [currentUserId, reactableMessageId, reactions, zero],
  );
  const canToggle = !!reactableMessageId && !!currentUserId;

  const { open: openPicker } = picker;
  const handleOpenPicker = useCallback((): void => {
    void haptics.buttonTap();
    openPicker();
  }, [openPicker]);

  if (!reactions || groups.length === 0) return null;

  return (
    <View className='flex-row flex-wrap' style={ROW_STYLE}>
      {groups.map(group => (
        <ReactionChip
          key={group.emojiName}
          id={group.emojiName}
          label={String(group.count)}
          emojiName={group.emojiName}
          hydrateCustomEmoji={hydrateCustomEmoji}
          accessibilityLabel={`${group.count} ${emojiSpokenName(group.emojiName)} ${group.count === 1 ? 'reaction' : 'reactions'}`}
          accessibilityHint={canToggle ? 'Adds or removes your reaction' : 'Shows who reacted'}
          {...(currentUserId
            ? {
                selected: reactions.some(
                  reaction =>
                    reaction.emojiName === group.emojiName && reaction.userId === currentUserId,
                ),
              }
            : {})}
          onPress={canToggle ? handleToggle : handleOpenDetails}
          onLongPress={handleOpenDetails}
        />
      ))}
      {reactableMessageId ? (
        <AddReactionChip iconColor={mutedForeground} onPress={handleOpenPicker} />
      ) : null}
      {details.mounted ? (
        <ReactionsSheet
          reactions={reactions}
          currentUserId={currentUser?.id}
          // Your row in who-reacted takes back that reaction with the chips' own toggle.
          onRemove={canToggle ? handleToggle : undefined}
          hydrateCustomEmoji={hydrateCustomEmoji}
          isOpen={details.isOpen}
          onOpenChange={details.onOpenChange}
          onDismiss={details.onDismiss}
        />
      ) : null}
      {reactableMessageId && picker.mounted ? (
        <AddReactionSheet
          messageId={reactableMessageId}
          reactions={reactions}
          currentUserId={currentUser?.id}
          isOpen={picker.isOpen}
          onOpenChange={picker.onOpenChange}
          onDismiss={picker.onDismiss}
        />
      ) : null}
    </View>
  );
});
