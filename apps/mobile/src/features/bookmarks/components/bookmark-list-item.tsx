import {
  Bookmark,
  Check,
  CircleCheck,
  ChevronRight,
  AlarmClock,
  MessageSquareText,
} from 'lucide-react-native';
import { BookmarkEntityType, type Bookmark as BookmarkRow } from '@xyne/shared';
import { type ReactElement, useCallback } from 'react';
import { Pressable, Text, View, type GestureResponderEvent } from 'react-native';
import { useCSSVariable } from 'uniwind';

import Avatar from '@/src/components/ui/avatar';
import { ListRowPressable } from '@/src/components/ui/list-row-pressable';
import { ListRowDivider } from '@/src/components/ui/settings-list';
import { PresenceDot } from '@/src/components/ui/presence-dot';
import type { MessageActionsTarget } from '@/src/features/chat/v2/components/message-actions-sheet';
import {
  getPendingReminderFromMetadata,
  getReminderDueInLabel,
} from '@/src/features/chat/v3/model/reminder';
import { useZero } from '@/src/hooks/useZero';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';
import { mutators } from '@/src/zero/mutators';
import { useBubbleAccent } from '@/src/theme/useBubbleAccent';

import {
  formatBookmarkDateLabel,
  formatReminderFallbackLabel,
  getCompletionTimestamp,
  getReminderTimestamp,
  type BookmarkTab,
} from '../bookmark-utils';
import { useBookmarkMessage } from '../hooks/use-bookmark-message';

type BookmarkListItemProps = {
  activeTab: BookmarkTab;
  bookmark: BookmarkRow;
  currentUserId: string;
  isTarget: boolean;
  onRemind?: ((target: MessageActionsTarget) => void) | undefined;
};

export const BookmarkListItem = ({
  activeTab,
  bookmark,
  currentUserId,
  isTarget,
  onRemind,
}: BookmarkListItemProps): ReactElement => {
  const { accentSoft } = useBubbleAccent();
  const zero = useZero();
  const foregroundColor = useCSSVariable('--color-foreground') as string;
  const {
    hasLiveMessage,
    hydratedMessage,
    reminder,
    channelId,
    channelName,
    preview,
    avatarUserIds,
    avatarFallbackUsers,
    presenceUserId,
    open: handleOpen,
    actionsTarget,
  } = useBookmarkMessage(bookmark, currentUserId);
  const pendingReminder = getPendingReminderFromMetadata(bookmark.metadata);

  const statusLabel = pendingReminder
    ? getReminderDueInLabel(pendingReminder)
    : reminder
      ? formatReminderFallbackLabel(reminder)
      : activeTab === 'complete'
        ? `Completed ${formatBookmarkDateLabel(getCompletionTimestamp(bookmark))}`
        : `Bookmarked ${formatBookmarkDateLabel(bookmark.createdAt)}`;
  const hasReminder = !!reminder;
  const isComplete = activeTab === 'complete';
  const reminderAt = getReminderTimestamp(bookmark);
  const isOverdue =
    !isComplete &&
    reminderAt !== null &&
    reminderAt <= Date.now() &&
    reminder?.enabled !== false &&
    reminder?.status !== 'CANCELLED' &&
    reminder?.status !== 'DISMISSED';
  const chipLabel = isOverdue ? 'Overdue' : statusLabel;
  const canOpen = !!channelId;

  const handleMarkDone = useCallback(
    (event: GestureResponderEvent): void => {
      event.stopPropagation();
      void haptics.success();
      void zero.mutate(
        mutators.bookmark.remove({
          entityId: bookmark.entityId,
          entityType: BookmarkEntityType.MESSAGE,
          timestamp: Date.now(),
          markAsDone: true,
        }),
      );
    },
    [bookmark.entityId, zero],
  );

  const handleRemind = useCallback(
    (event: GestureResponderEvent): void => {
      event.stopPropagation();
      if (!onRemind) return;
      const target = actionsTarget();
      if (!target) return;
      onRemind(target);
    },
    [actionsTarget, onRemind],
  );

  return (
    <ListRowPressable
      accessibilityLabel={`Open bookmarked message in ${channelName}`}
      disabled={!canOpen}
      onPress={handleOpen}
      className={cn(
        'w-full bg-tabs-screen',

        !canOpen ? 'opacity-70' : '',
      )}
      {...(isTarget ? { style: { backgroundColor: accentSoft } } : {})}
    >
      <View className='flex-row px-3 py-[14px]'>
        <View className='relative size-12 shrink-0'>
          {avatarUserIds.length > 0 ? (
            <>
              <Avatar
                userIds={avatarUserIds}
                size={48}
                rounded={false}
                {...(avatarFallbackUsers ? { fallbackUsers: avatarFallbackUsers } : {})}
              />
              {presenceUserId ? <PresenceDot userId={presenceUserId} /> : null}
            </>
          ) : (
            <View className='size-12 items-center justify-center rounded-full bg-muted/20'>
              <Bookmark size={18} color={foregroundColor} fill={foregroundColor} />
            </View>
          )}
        </View>
        <View className='ml-3 min-w-0 flex-1'>
          <View className='flex-row items-start justify-between gap-2'>
            <Text
              className='min-w-0 flex-1 text-base font-medium text-primary-text'
              numberOfLines={1}
            >
              {channelName}
            </Text>
            <Text
              className='shrink-0 text-[12px] tabular-nums text-chat-time-text'
              numberOfLines={1}
            >
              {formatBookmarkDateLabel(hydratedMessage?.createdAt ?? bookmark.createdAt)}
            </Text>
          </View>
          <Text
            className='mt-0.5 text-[15px] font-medium text-chat-preview-msg-text'
            numberOfLines={2}
          >
            {preview}
          </Text>

          <View className='mt-3 flex-row items-center gap-2'>
            <View
              className={cn(
                'flex-row items-center gap-1.5 rounded-full px-2.5 py-1',
                isOverdue ? 'bg-red-500' : 'bg-muted/15',
              )}
            >
              {isComplete ? (
                <CircleCheck size={12} color={isOverdue ? '#fff' : foregroundColor} />
              ) : hasReminder || isOverdue ? (
                <AlarmClock size={12} color={isOverdue ? '#fff' : foregroundColor} />
              ) : (
                <MessageSquareText size={12} color={foregroundColor} />
              )}
              <Text
                className={cn(
                  'text-xs font-semibold',
                  isOverdue ? 'text-white' : 'text-foreground',
                )}
                numberOfLines={1}
              >
                {chipLabel}
              </Text>
            </View>
          </View>
        </View>

        <View className='ml-2 items-center gap-3'>
          <ChevronRight size={18} color={foregroundColor} />
          {isComplete ? null : (
            <>
              <Pressable
                accessibilityRole='button'
                accessibilityLabel='Mark bookmark complete'
                hitSlop={10}
                onPress={handleMarkDone}
                className='size-8 items-center justify-center rounded-full bg-muted/10 active:opacity-75'
              >
                <Check size={16} color={foregroundColor} />
              </Pressable>
              <Pressable
                accessibilityRole='button'
                accessibilityLabel='Remind me'
                hitSlop={10}
                disabled={!channelId || !hasLiveMessage}
                onPress={handleRemind}
                className='size-8 items-center justify-center rounded-full bg-muted/10 active:opacity-75'
              >
                <AlarmClock size={16} color={foregroundColor} />
              </Pressable>
            </>
          )}
        </View>
      </View>
    </ListRowPressable>
  );
};

/** Rows sit on the screen background, so this hairline is the only separation.
 *  Uses the profile/settings divider token, inset to where the row's text
 *  starts (px-3 + 48pt avatar + ml-3) rather than the settings default. */
const BOOKMARK_DIVIDER_INSET = 72;

export const BookmarkListDivider = (): ReactElement => (
  <ListRowDivider inset={BOOKMARK_DIVIDER_INSET} />
);
