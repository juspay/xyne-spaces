import { ChannelScopeType, type Bookmark as BookmarkRow } from '@xyne/shared';
import * as Clipboard from 'expo-clipboard';
import {
  AlarmClock,
  AlarmClockOff,
  BookmarkMinus,
  Check,
  CircleCheck,
  Clock,
  Link,
  MessageSquare,
  MessagesSquare,
  Undo2,
} from 'lucide-react-native';
import { memo, useCallback, useRef, type ComponentType, type ReactElement } from 'react';
import { Pressable, Text, View, type AccessibilityActionEvent } from 'react-native';
import Animated, { ReduceMotion, useAnimatedStyle, withTiming } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { useCSSVariable } from 'uniwind';

import { useUserSnapshot } from '@/src/components/ui/avatar/avatar.utils';
import { DURATION, ICON_SIZE, cssVar } from '@/src/design-system';
import type { MessageActionsTarget } from '@/src/features/chat/v2/components/message-actions-sheet';
import { REMINDER_PRESETS } from '@/src/features/chat/v2/components/message-actions-sheet/message-reminder-config';
import { upsertReminderMetadataWithContext } from '@/src/features/chat/v2/components/message-actions-sheet/message-reminder-utils';
import { messageActionLink } from '@/src/features/chat/v3/overlays/messageActionLink';
import { MessageCardFrame } from '@/src/features/conversation/components/cards/message-card-frame';
import { PersonFace } from '@/src/features/conversation/components/person-face';
import {
  TICKET_ASSIGNEE_SIZE,
  TICKET_CARD_RADIUS,
  TICKET_STUB_RADIUS,
} from '@/src/features/conversation/constants/message-rows';
import { TARGET_HIGHLIGHT_FADE_MS } from '@/src/features/conversation/constants/reactions';
import { useNow } from '@/src/features/conversation/hooks/use-now';
import { useSkeletonPulse } from '@/src/features/conversation/hooks/use-skeleton-pulse';
import { colorOf } from '@/src/features/conversation/model/token-color';
import { ContextMenu, useContextMenuState } from '@/src/ui/context-menu';
import { MENU_ICON_SIZE } from '@/src/ui/context-menu/constants';
import { HashGlyph, PeopleGlyph, PersonGlyph, type GlyphProps } from '@/src/ui/icons';
import { toast, type ToastAction } from '@/src/ui/toast';
import { getActiveWorkspaceId } from '@/src/utils/activeWorkspace';
import { normalizeWorkspaceIdForLink } from '@/src/utils/deepLinkWorkspace';
import { haptics } from '@/src/utils/haptics';
import { cn } from '@/src/utils/cn';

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
import {
  BOOKMARK_BODY_LINES,
  BOOKMARK_LIFT_SCALE,
  BOOKMARK_RIBBON_HEIGHT,
  BOOKMARK_RIBBON_WIDTH,
} from '../constants';
import { useBookmarkMessage, type BookmarkMessage } from '../hooks/use-bookmark-message';
import { useBookmarkMutations } from '../hooks/use-bookmark-mutations';

/** Screen readers reach the hold menu through this, as they cannot hold. */
const MORE_ACTIONS = { name: 'longpress', label: 'More actions' };

const LIFT_MOTION = { duration: DURATION.normal, reduceMotion: ReduceMotion.System } as const;
const TARGET_FADE = {
  duration: TARGET_HIGHLIGHT_FADE_MS,
  reduceMotion: ReduceMotion.System,
} as const;

/** An overdue reminder's second button: the picker's own "In 1 hour". */
const SNOOZE_PRESET = REMINDER_PRESETS.find(preset => preset.id === '1h');

/** An overdue card's buttons sit inside its pressable, so screen readers get them as actions. */
const CARD_ACTIONS = [MORE_ACTIONS];
const OVERDUE_ACTIONS = [...CARD_ACTIONS, { name: 'done', label: 'Done' }];
const OVERDUE_SNOOZE_ACTIONS = SNOOZE_PRESET
  ? [...OVERDUE_ACTIONS, { name: 'snooze', label: SNOOZE_PRESET.label }]
  : OVERDUE_ACTIONS;

const accessibilityActionsOf = (
  isOverdue: boolean,
  canSnooze: boolean,
): readonly { name: string; label: string }[] => {
  if (!isOverdue) return CARD_ACTIONS;
  return canSnooze ? OVERDUE_SNOOZE_ACTIONS : OVERDUE_ACTIONS;
};

/** A saved card's place: its thread, its person or people, or its channel. */
const placeIconOf = (message: BookmarkMessage): ComponentType<GlyphProps> => {
  if (message.threadId) return MessagesSquare;
  if (message.scopeType === ChannelScopeType.DM) return PersonGlyph;
  if (message.scopeType === ChannelScopeType.GROUP_DM) return PeopleGlyph;
  return HashGlyph;
};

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

/**
 * The ring around the card a notification opened on. A ring rather than the
 * conversation's warning-soft fill, which an overdue card already wears; it
 * eases in and out on the conversation's target timing.
 */
function TargetRing({ isLit }: { isLit: boolean }): ReactElement {
  const style = useAnimatedStyle(() => ({ opacity: withTiming(isLit ? 1 : 0, TARGET_FADE) }));
  return (
    <Animated.View
      pointerEvents='none'
      className='absolute inset-0 border-2 border-spaces-accent'
      style={[{ borderRadius: TICKET_CARD_RADIUS }, style]}
    />
  );
}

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
 * One bookmark, the same card in every tab: the conversation's message card
 * frame with a strip on top that says what kind it is — where it was saved
 * from, when it reminds, or when it was done — and the message in the panel.
 * A tap opens the message; a hold opens the tab's actions.
 */
export const BookmarkCard = memo(function BookmarkCard(props: BookmarkCardProps): ReactElement {
  return (
    <ContextMenu.Root>
      <BookmarkCardBody {...props} />
    </ContextMenu.Root>
  );
});

/** Everything a card's strip, panel, buttons and menu say and do, worked out once. */
function BookmarkCardBody({
  bookmark,
  view,
  currentUserId,
  onRemind,
  isTarget = false,
}: BookmarkCardProps): ReactElement {
  const message = useBookmarkMessage(bookmark, currentUserId);
  const { open: openMenu, isOpen } = useContextMenuState('BookmarkCard');
  const anchorRef = useRef<View>(null);
  const now = useNow();
  const actions = useBookmarkActions(bookmark, message, view, onRemind);

  const sender = useUserSnapshot(message.hydratedMessage?.senderId ?? '');
  const title =
    sender?.displayName || sender?.name || message.reminder?.senderName || message.channelName;
  const remindAt = getReminderTimestamp(bookmark);
  const isOverdue = view === 'reminders' && remindAt !== null && remindAt <= now;

  /*
   * The frame's own pressable holds as well as taps, so it keeps its pressed
   * fade; `ContextMenu.Trigger` would wash a background the opaque frame hides.
   * Measured on the hold, as the trigger does. While its menu is open the
   * card lifts by scale alone: a shadow cannot fade in with it on Android.
   */
  const liftStyle = useAnimatedStyle(() => ({
    transform: [{ scale: withTiming(isOpen ? BOOKMARK_LIFT_SCALE : 1, LIFT_MOTION) }],
  }));
  const handleLongPress = useCallback((): void => {
    anchorRef.current?.measureInWindow((x, y, width, height) => {
      void haptics.buttonTap();
      openMenu({ x, y, width, height });
    });
  }, [openMenu]);
  const handleAccessibilityAction = (event: AccessibilityActionEvent): void => {
    const { actionName } = event.nativeEvent;
    if (actionName === 'done') actions.markDone();
    else if (actionName === 'snooze') actions.snooze?.();
    else handleLongPress();
  };

  if (message.isLoading) return <LoadingCard />;

  return (
    <Animated.View ref={anchorRef} collapsable={false} style={liftStyle}>
      <MessageCardFrame
        radius={TICKET_CARD_RADIUS}
        innerRadius={TICKET_STUB_RADIUS}
        onPress={message.open}
        onLongPress={handleLongPress}
        accessibilityRole='button'
        accessibilityLabel={`${title}: ${message.preview}`}
        accessibilityHint='Opens the message. Hold for more.'
        accessibilityActions={accessibilityActionsOf(isOverdue, actions.snooze !== undefined)}
        onAccessibilityAction={handleAccessibilityAction}
        frameClassName={isOverdue ? 'bg-spaces-warning-soft' : undefined}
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
            numberOfLines={BOOKMARK_BODY_LINES}
            className={cn(
              'mt-1 text-body font-spaces-normal',
              view === 'completed' ? 'text-spaces-muted' : 'text-spaces-foreground',
            )}
          >
            {message.preview}
          </Text>
          {isOverdue ? (
            <View className='mt-3 flex-row gap-2'>
              <CardButton label='Done' tone='success' icon={Check} onPress={actions.markDone} />
              {actions.snooze && SNOOZE_PRESET ? (
                <CardButton label={SNOOZE_PRESET.label} icon={Clock} onPress={actions.snooze} />
              ) : null}
            </View>
          ) : null}
        </View>
      </MessageCardFrame>
      <TargetRing isLit={isTarget} />
      <BookmarkCardMenu
        view={view}
        onOpen={message.open}
        title={title}
        reminderValue={reminderValueOf(remindAt, isOverdue, now)}
        actions={actions}
      />
    </Animated.View>
  );
}

/** A card's place, line and the line's end, as bar widths. */
export type PlaceholderWidths = readonly [place: string, line: string, rest: string];

/** A card's shape in grey bars: the loading list, and a card whose message has not arrived. */
export function BookmarkCardPlaceholder({
  widths: [place, line, rest],
}: {
  widths: PlaceholderWidths;
}): ReactElement {
  return (
    <MessageCardFrame
      radius={TICKET_CARD_RADIUS}
      innerRadius={TICKET_STUB_RADIUS}
      header={
        <View className='h-9 flex-row items-center gap-2 px-3'>
          <View className='size-4 rounded bg-spaces-foreground/10' />
          <View className={cn('h-3 rounded-full bg-spaces-foreground/10', place)} />
        </View>
      }
    >
      <View className='p-3'>
        <View className='flex-row items-center gap-2'>
          <View className='size-5 rounded-md bg-spaces-foreground/10' />
          <View className='h-3 w-24 rounded-full bg-spaces-foreground/10' />
        </View>
        <View className={cn('mt-3 h-3 rounded-full bg-spaces-foreground/10', line)} />
        <View className={cn('mt-2 h-3 rounded-full bg-spaces-foreground/10', rest)} />
      </View>
    </MessageCardFrame>
  );
}

const LOADING_WIDTHS: PlaceholderWidths = ['w-1/3', 'w-5/6', 'w-1/2'];

/** Bars where a card's words will be, rather than stand-in text, until its message arrives. */
function LoadingCard(): ReactElement {
  const pulseStyle = useSkeletonPulse();
  return (
    <Animated.View
      accessible
      accessibilityRole='progressbar'
      accessibilityLabel='Loading bookmark'
      style={pulseStyle}
    >
      <BookmarkCardPlaceholder widths={LOADING_WIDTHS} />
    </Animated.View>
  );
}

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
  const muted = colorOf(useCSSVariable(cssVar('muted')));
  const isDm =
    message.scopeType === ChannelScopeType.DM || message.scopeType === ChannelScopeType.GROUP_DM;
  const thread = message.threadId ? ' · thread' : '';
  // Saved draws the place's icon, so only the other strips spell out the "#".
  const place = `${isDm || view === 'saved' ? '' : '# '}${message.channelName}${thread}`;
  const strip = 'h-9 flex-row items-center gap-2 px-3';

  if (view === 'saved') {
    const PlaceIcon = placeIconOf(message);
    return (
      <View className={strip}>
        <PlaceIcon size={ICON_SIZE.sm} color={muted} />
        <Text
          numberOfLines={1}
          className='flex-1 text-body-sm font-spaces-medium text-spaces-muted'
        >
          {place}
        </Text>
      </View>
    );
  }

  // Takes what the time leaves and gives way first: the time never truncates.
  const placeLabel = (
    <Text
      numberOfLines={1}
      className='flex-1 text-right text-body-xs font-spaces-normal text-spaces-muted'
    >
      {place}
    </Text>
  );

  if (view === 'reminders') {
    const at = remindAt ?? now;
    return (
      <View className={strip}>
        <ReminderIcon isOverdue={isOverdue} />
        <Text
          numberOfLines={1}
          className={cn(
            'shrink-0 text-h4 font-spaces-semibold tabular-nums',
            isOverdue ? 'text-spaces-warning-soft-foreground' : 'text-spaces-foreground',
          )}
        >
          {reminderTimeLabel(at, now)}
        </Text>
        <Text
          numberOfLines={1}
          className={cn(
            'shrink-0 text-body-xs font-spaces-normal',
            isOverdue ? 'text-spaces-warning-soft-foreground' : 'text-spaces-muted',
          )}
        >
          {reminderRelativeLabel(at, now)}
        </Text>
        {placeLabel}
      </View>
    );
  }

  return (
    <View className={strip}>
      <View className='size-4 items-center justify-center rounded-full bg-spaces-success-soft'>
        <DoneCheck />
      </View>
      <Text
        numberOfLines={1}
        className='shrink-0 text-body-sm font-spaces-medium text-spaces-success-soft-foreground'
      >
        {completedLabel(getCompletionTimestamp(bookmark), now)}
      </Text>
      {placeLabel}
    </View>
  );
}

function ReminderIcon({ isOverdue }: { isOverdue: boolean }): ReactElement {
  const color = colorOf(
    useCSSVariable(cssVar(isOverdue ? 'warning-soft-foreground' : 'foreground')),
  );
  return <AlarmClock size={ICON_SIZE.sm} color={color} />;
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

type CardButtonProps = {
  label: string;
  icon: ComponentType<GlyphProps>;
  /** The success colour for the icon; the foreground by default. */
  tone?: 'success';
  onPress: () => void;
};

/** Done and In 1 hour, side by side under an overdue reminder's message. */
function CardButton({ label, icon, tone, onPress }: CardButtonProps): ReactElement {
  const Icon = icon;
  const color = colorOf(
    useCSSVariable(cssVar(tone === 'success' ? 'success-soft-foreground' : 'foreground')),
  );
  return (
    <Pressable
      accessibilityRole='button'
      onPress={onPress}
      className='h-9 flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-spaces-surface active:opacity-pressed'
    >
      <Icon size={ICON_SIZE.sm} color={color} />
      <Text className='text-body-sm font-spaces-medium text-spaces-foreground'>{label}</Text>
    </Pressable>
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
            void Clipboard.setStringAsync(
              messageActionLink({
                channelId,
                conversationId,
                messageId: entityId,
                ...(threadId ? { threadId } : {}),
                ...(workspaceId ? { workspaceId } : {}),
                isThread: !!threadId,
              }),
            );
            toast.success('Link copied', { duration: 'short' });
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
  const foreground = colorOf(useCSSVariable(cssVar('foreground')));
  const accent = colorOf(useCSSVariable(cssVar('accent')));
  const icon = (glyph: ComponentType<GlyphProps>, color = foreground): ReactElement => {
    const Glyph = glyph;
    return <Glyph size={MENU_ICON_SIZE} color={color} />;
  };

  return (
    <ContextMenu.Content label={title}>
      <ContextMenu.Item label='Open message' icon={icon(MessageSquare)} onSelect={onOpen} />
      {view === 'saved' ? (
        <ContextMenu.Item
          label='Remind me'
          icon={icon(AlarmClock)}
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
              icon={icon(AlarmClock)}
              {...(reminderValue ? { value: reminderValue } : {})}
              disabled={!actions.remind}
              onSelect={actions.remind}
            />,
            <ContextMenu.Item
              key='done'
              label='Mark as done'
              icon={icon(CircleCheck)}
              onSelect={actions.markDone}
            />,
            <ContextMenu.Item
              key='clear'
              label='Clear reminder'
              icon={icon(AlarmClockOff)}
              onSelect={actions.clearReminder}
            />,
          ]
        : null}
      {view === 'completed' ? (
        <ContextMenu.Item
          label='Mark as not done'
          icon={icon(Undo2)}
          onSelect={actions.markNotDone}
        />
      ) : null}
      {actions.copyLink ? (
        <ContextMenu.Item label='Copy link' icon={icon(Link)} onSelect={actions.copyLink} />
      ) : null}
      {view === 'completed'
        ? null
        : [
            <ContextMenu.Separator key='separator' />,
            <ContextMenu.Item
              key='remove'
              label='Remove bookmark'
              icon={icon(BookmarkMinus, accent)}
              destructive
              onSelect={actions.remove}
            />,
          ]}
    </ContextMenu.Content>
  );
}
