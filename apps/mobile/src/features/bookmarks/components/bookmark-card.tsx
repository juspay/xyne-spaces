import { type Bookmark as BookmarkRow } from '@xyne/shared';
import {
  AlarmClock,
  AlarmClockOff,
  BookmarkMinus,
  Check,
  CircleCheck,
  Clock,
  Link,
  MessageSquare,
  Undo2,
} from 'lucide-react-native';
import { memo, type ReactElement } from 'react';
import { Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useCSSVariable } from 'uniwind';

import { useUserSnapshot } from '@/src/components/ui/avatar/avatar.utils';
import { ICON_SIZE, cssVar } from '@/src/design-system';
import type { MessageActionsTarget } from '@/src/features/chat/v2/components/message-actions-sheet';
import { REMINDER_PRESETS } from '@/src/features/chat/v2/components/message-actions-sheet/message-reminder-config';
import { upsertReminderMetadataWithContext } from '@/src/features/chat/v2/components/message-actions-sheet/message-reminder-utils';
import { messageActionLink } from '@/src/features/chat/v3/overlays/messageActionLink';
import {
  CARD_BODY_LINES,
  CardButton,
  HeldCard,
  LoadingCard,
  MenuGlyph,
  PlaceStrip,
  TimeStrip,
  placeIconOf,
  placeText,
  type CardAccessibilityAction,
} from '@/src/features/conversation/components/card-list';
import { PersonFace } from '@/src/features/conversation/components/person-face';
import { TICKET_ASSIGNEE_SIZE } from '@/src/features/conversation/constants/message-rows';
import { useNow } from '@/src/features/conversation/hooks/use-now';
import { colorOf } from '@/src/features/conversation/model/token-color';
import { ContextMenu } from '@/src/ui/context-menu';
import { toast, type ToastAction } from '@/src/ui/toast';
import { getActiveWorkspaceId } from '@/src/utils/activeWorkspace';
import { normalizeWorkspaceIdForLink } from '@/src/utils/deepLinkWorkspace';
import { cn } from '@/src/utils/cn';
import { copyToClipboard } from '@/src/utils/clipboard';

import {
  bookmarkMessageTimeLabel,
  completedLabel,
  getCompletionTimestamp,
  getReminderTimestamp,
  omitBookmarkMetadata,
  reminderMenuLabel,
  reminderRelativeLabel,
  reminderSetLabel,
  reminderTimeLabel,
  type BookmarkView,
} from '../bookmark-utils';
import { BOOKMARK_RIBBON_HEIGHT, BOOKMARK_RIBBON_WIDTH } from '../constants';
import { useBookmarkMessage, type BookmarkMessage } from '../hooks/use-bookmark-message';
import { useBookmarkMutations } from '../hooks/use-bookmark-mutations';

/** An overdue reminder's second button: the picker's own "In 1 hour". */
const SNOOZE_PRESET = REMINDER_PRESETS.find(preset => preset.id === '1h');

/** Beside Change reminder: "Overdue", or when it will remind. */
const reminderValueOf = (
  remindAt: number | null,
  isOverdue: boolean,
  now: number,
): string | undefined => {
  if (remindAt === null) return undefined;
  return isOverdue ? 'Overdue' : reminderMenuLabel(remindAt, now);
};

/** "Reminder set for …", with an Undo: after the tray, and after In 1 hour. */
export const showReminderSetToast = (remindAt: number, undo: () => void): void => {
  toast.show({
    title: `Reminder set for ${reminderSetLabel(remindAt, Date.now())}`,
    icon: 'bell',
    action: { label: 'Undo', onPress: undo },
  });
};

/** Opens the reminder tray on a card's message; `bookmark` is the row as it was before. */
export type OpenReminderTray = (
  target: MessageActionsTarget,
  title: string,
  bookmark: BookmarkRow,
) => void;

type BookmarkCardProps = {
  bookmark: BookmarkRow;
  view: BookmarkView;
  currentUserId: string;
  onRemind: OpenReminderTray;
  /** The message a notification opened on, lit with an accent ring. */
  isTarget?: boolean;
};

/**
 * One bookmark, the same card in every tab: the card lists' held card with a
 * strip on top that says what kind it is — where it was saved from, when it
 * reminds, or when it was done — and the message in the panel. A tap opens
 * the message; a hold opens the tab's actions.
 */
export const BookmarkCard = memo(function BookmarkCard({
  bookmark,
  view,
  currentUserId,
  onRemind,
  isTarget = false,
}: BookmarkCardProps): ReactElement {
  const message = useBookmarkMessage(bookmark, currentUserId);
  const now = useNow();
  const actions = useBookmarkActions(bookmark, message, view, onRemind);

  const sender = useUserSnapshot(message.hydratedMessage?.senderId ?? '');
  const title =
    sender?.displayName || sender?.name || message.reminder?.senderName || message.channelName;
  const remindAt = getReminderTimestamp(bookmark);
  const isOverdue = view === 'reminders' && remindAt !== null && remindAt <= now;

  if (message.isLoading) return <LoadingCard label='Loading bookmark' />;

  // An overdue card's buttons sit inside its pressable, so screen readers get them as actions.
  const overdueActions: CardAccessibilityAction[] = isOverdue
    ? [
        { name: 'done', label: 'Done', run: actions.markDone },
        ...(actions.snooze && SNOOZE_PRESET
          ? [{ name: 'snooze', label: SNOOZE_PRESET.label, run: actions.snooze }]
          : []),
      ]
    : [];

  return (
    <HeldCard
      onPress={message.open}
      accessibilityLabel={`${title}: ${message.preview}`}
      accessibilityHint='Opens the message. Hold for more.'
      accessibilityActions={overdueActions}
      frameClassName={isOverdue ? 'bg-spaces-warning-soft' : undefined}
      isTarget={isTarget}
      header={
        <CardStrip
          bookmark={bookmark}
          message={message}
          view={view}
          now={now}
          remindAt={remindAt}
          isOverdue={isOverdue}
        />
      }
      menu={
        <BookmarkCardMenu
          view={view}
          onOpen={message.open}
          title={title}
          reminderValue={reminderValueOf(remindAt, isOverdue, now)}
          actions={actions}
        />
      }
    >
      <View className='p-3'>
        {view === 'saved' ? <SavedRibbon /> : null}
        <View className={cn('flex-row items-center gap-2', view === 'saved' && 'pr-6')}>
          {message.hydratedMessage?.senderId ? (
            <PersonFace userId={message.hydratedMessage.senderId} size={TICKET_ASSIGNEE_SIZE} />
          ) : null}
          <Text
            numberOfLines={1}
            className='shrink text-body-sm font-spaces-semibold text-spaces-foreground'
          >
            {title}
          </Text>
          {message.hydratedMessage ? (
            <Text className='text-body-xs font-spaces-normal text-spaces-muted'>
              {bookmarkMessageTimeLabel(message.hydratedMessage.createdAt, now)}
            </Text>
          ) : null}
        </View>
        <Text
          numberOfLines={CARD_BODY_LINES}
          className={cn(
            'mt-1 text-body font-spaces-normal',
            view === 'completed' ? 'text-spaces-muted' : 'text-spaces-foreground',
          )}
        >
          {message.preview}
        </Text>
        {isOverdue ? (
          <View className='mt-3 flex-row gap-2'>
            <CardButton
              label='Done'
              iconRole='success-soft-foreground'
              icon={Check}
              onPress={actions.markDone}
            />
            {actions.snooze && SNOOZE_PRESET ? (
              <CardButton label={SNOOZE_PRESET.label} icon={Clock} onPress={actions.snooze} />
            ) : null}
          </View>
        ) : null}
      </View>
    </HeldCard>
  );
});

type CardStripProps = {
  bookmark: BookmarkRow;
  message: BookmarkMessage;
  view: BookmarkView;
  now: number;
  remindAt: number | null;
  isOverdue: boolean;
};

/** Above the panel, what kind of bookmark this is and where its message was sent. */
function CardStrip({
  bookmark,
  message,
  view,
  now,
  remindAt,
  isOverdue,
}: CardStripProps): ReactElement {
  const isThread = !!message.threadId;
  // Saved draws the place's icon, so only the other strips spell out the "#".
  const place = placeText(message.channelName, message.scopeType, isThread, view !== 'saved');

  if (view === 'saved') {
    return <PlaceStrip icon={placeIconOf(message.scopeType, isThread)} place={place} />;
  }

  if (view === 'reminders') {
    const at = remindAt ?? now;
    return (
      <TimeStrip
        icon={AlarmClock}
        time={reminderTimeLabel(at, now)}
        relative={reminderRelativeLabel(at, now)}
        place={place}
        isWarning={isOverdue}
      />
    );
  }

  return (
    <View className='h-9 flex-row items-center gap-2 px-3'>
      <View className='size-4 items-center justify-center rounded-full bg-spaces-success-soft'>
        <DoneCheck />
      </View>
      <Text
        numberOfLines={1}
        className='shrink-0 text-body-sm font-spaces-medium text-spaces-success-soft-foreground'
      >
        {completedLabel(getCompletionTimestamp(bookmark), now)}
      </Text>
      <Text
        numberOfLines={1}
        className='flex-1 text-right text-body-xs font-spaces-normal text-spaces-muted'
      >
        {place}
      </Text>
    </View>
  );
}

function DoneCheck(): ReactElement {
  const color = colorOf(useCSSVariable(cssVar('success-soft-foreground')));
  return <Check size={ICON_SIZE.xs} color={color} />;
}

/** The accent ribbon hanging from a saved card's panel edge. */
function SavedRibbon(): ReactElement {
  const accent = colorOf(useCSSVariable(cssVar('accent')));
  return (
    <View className='absolute right-3 top-0'>
      <Svg width={BOOKMARK_RIBBON_WIDTH} height={BOOKMARK_RIBBON_HEIGHT} viewBox='0 0 12 16'>
        <Path d='M0 0h12v15.2l-6-3.9-6 3.9z' fill={accent} />
      </Svg>
    </View>
  );
}

type BookmarkActions = {
  /** Absent until the message has synced, which the reminder picker needs. */
  remind: (() => void) | undefined;
  markDone: () => void;
  /** "In 1 hour"; absent while the message's conversation is unknown, which a reminder needs. */
  snooze: (() => void) | undefined;
  clearReminder: () => void;
  markNotDone: () => void;
  remove: () => void;
  /** Absent while the message's conversation is unknown, which the link needs. */
  copyLink: (() => void) | undefined;
};

/**
 * What a card can do to its bookmark, each with the toast that says so and an
 * Undo that puts the bookmark back the way it was: `revive` a done or removed
 * one with the metadata it had, `rewrite` an active one's.
 */
function useBookmarkActions(
  bookmark: BookmarkRow,
  message: BookmarkMessage,
  view: BookmarkView,
  onRemind: OpenReminderTray,
): BookmarkActions {
  const { revive, rewrite, finish } = useBookmarkMutations();
  const { entityId, metadata: previous } = bookmark;
  const { channelId, conversationId, threadId, reminder, scopeType } = message;
  const undo = (restore: () => void): ToastAction => ({ label: 'Undo', onPress: restore });

  return {
    remind:
      channelId && message.hasLiveMessage
        ? (): void => {
            const target = message.actionsTarget();
            if (target) {
              onRemind(target, view === 'reminders' ? 'Change reminder' : 'Remind me', bookmark);
            }
          }
        : undefined,
    // The toast's success tone buzzes as the classic row's Done does.
    markDone: (): void => {
      finish(entityId, true);
      toast.success('Marked as done', { action: undo(() => revive(entityId, previous)) });
    },
    snooze:
      channelId && conversationId && SNOOZE_PRESET
        ? (): void => {
            const at = SNOOZE_PRESET.getTime();
            rewrite(
              entityId,
              upsertReminderMetadataWithContext(previous, at, {
                messagePreview: reminder?.messagePreview ?? message.preview,
                conversationId,
                initialMessageId: reminder?.initialMessageId ?? entityId,
                channelId,
                ...(threadId ? { threadId } : {}),
                ...(reminder?.channelName ? { channelName: reminder.channelName } : {}),
                ...(scopeType ? { channelScopeType: scopeType } : {}),
                ...(reminder?.senderName ? { senderName: reminder.senderName } : {}),
              }),
            );
            showReminderSetToast(at, () => rewrite(entityId, previous));
          }
        : undefined,
    clearReminder: (): void => {
      // `snoozeUntil` is the older field the server still schedules from.
      rewrite(entityId, omitBookmarkMetadata(previous, ['reminder', 'snoozeUntil']));
      toast.info('Reminder cleared, kept in Saved', {
        action: undo(() => rewrite(entityId, previous)),
      });
    },
    markNotDone: (): void => {
      const metadata = omitBookmarkMetadata(previous, ['completion', 'reminder']);
      // Done by its metadata alone, a bookmark is still active, and `add` leaves an active one be.
      if (bookmark.isCompleted) revive(entityId, metadata);
      else rewrite(entityId, metadata);
      // Putting the completion back marks it done again, under its original date.
      toast.info('Moved back to Saved', { action: undo(() => rewrite(entityId, previous)) });
    },
    remove: (): void => {
      finish(entityId, false);
      toast.success('Bookmark removed', { action: undo(() => revive(entityId, previous)) });
    },
    copyLink:
      channelId && conversationId
        ? (): void => {
            const workspaceId = normalizeWorkspaceIdForLink(getActiveWorkspaceId());
            copyToClipboard(
              messageActionLink({
                channelId,
                conversationId,
                messageId: entityId,
                ...(threadId ? { threadId } : {}),
                ...(workspaceId ? { workspaceId } : {}),
                isThread: !!threadId,
              }),
              () => toast.success('Link copied', { duration: 'short' }),
            );
          }
        : undefined,
  };
}

type BookmarkCardMenuProps = {
  view: BookmarkView;
  onOpen: () => void;
  title: string;
  /** Beside Change reminder: the time, or "Overdue". */
  reminderValue: string | undefined;
  actions: BookmarkActions;
};

/**
 * What a hold on a card offers, by tab. Completed has no Remove: the shared
 * `remove` mutator only finds a bookmark that is not done.
 */
function BookmarkCardMenu({
  view,
  onOpen,
  title,
  reminderValue,
  actions,
}: BookmarkCardMenuProps): ReactElement {
  return (
    <ContextMenu.Content label={title}>
      <ContextMenu.Item
        label='Open message'
        icon={<MenuGlyph icon={MessageSquare} />}
        onSelect={onOpen}
      />
      {view === 'saved' ? (
        <ContextMenu.Item
          label='Remind me'
          icon={<MenuGlyph icon={AlarmClock} />}
          disabled={!actions.remind}
          onSelect={actions.remind}
        />
      ) : null}
      {/* Arrays, not fragments: the menu counts and staggers its items through `Children.toArray`. */}
      {view === 'reminders'
        ? [
            <ContextMenu.Item
              key='change'
              label='Change reminder'
              icon={<MenuGlyph icon={AlarmClock} />}
              {...(reminderValue ? { value: reminderValue } : {})}
              disabled={!actions.remind}
              onSelect={actions.remind}
            />,
            <ContextMenu.Item
              key='done'
              label='Mark as done'
              icon={<MenuGlyph icon={CircleCheck} />}
              onSelect={actions.markDone}
            />,
            <ContextMenu.Item
              key='clear'
              label='Clear reminder'
              icon={<MenuGlyph icon={AlarmClockOff} />}
              onSelect={actions.clearReminder}
            />,
          ]
        : null}
      {view === 'completed' ? (
        <ContextMenu.Item
          label='Mark as not done'
          icon={<MenuGlyph icon={Undo2} />}
          onSelect={actions.markNotDone}
        />
      ) : null}
      {actions.copyLink ? (
        <ContextMenu.Item
          label='Copy link'
          icon={<MenuGlyph icon={Link} />}
          onSelect={actions.copyLink}
        />
      ) : null}
      {view === 'completed'
        ? null
        : [
            <ContextMenu.Separator key='separator' />,
            <ContextMenu.Item
              key='remove'
              label='Remove bookmark'
              icon={<MenuGlyph icon={BookmarkMinus} token='accent' />}
              destructive
              onSelect={actions.remove}
            />,
          ]}
    </ContextMenu.Content>
  );
}
