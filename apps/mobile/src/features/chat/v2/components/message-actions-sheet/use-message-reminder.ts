import type { DateTimePickerEvent } from '@react-native-community/datetimepicker';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { Alert, Keyboard, Platform } from 'react-native';
import { v4 as uuidv4 } from 'uuid';
import { BookmarkEntityType, type Bookmark } from '@xyne/shared';

import { useUserBookmarks } from '@/src/hooks/useUserBookmarks';
import { useUser } from '@/src/hooks/useUsers';
import { useZero } from '@/src/hooks/useZero';
import { mutators } from '@/src/zero/mutators';
import { haptics } from '@/src/utils/haptics';

import type { MessageActionsTarget } from './message-actions-target';
import {
  buildReminderMessagePreview,
  upsertReminderMetadataWithContext,
  type ReminderMetadataContext,
} from './message-reminder-utils';
import { CUSTOM_REMINDER_DEFAULT_DELAY_MS, type ReminderPreset } from './message-reminder-config';

type ReminderPickerMode = 'date' | 'time' | null;
type ReminderView = 'presets' | 'custom';

function initialCustomTime(): Date {
  const date = new Date(Date.now() + CUSTOM_REMINDER_DEFAULT_DELAY_MS);
  date.setSeconds(0, 0);
  return date;
}

const mergeDatePart = (current: Date, selected: Date): Date => {
  const next = new Date(current);
  next.setFullYear(selected.getFullYear(), selected.getMonth(), selected.getDate());
  return next;
};

const mergeTimePart = (current: Date, selected: Date): Date => {
  const next = new Date(current);
  next.setHours(selected.getHours(), selected.getMinutes(), 0, 0);
  return next;
};

type UseMessageReminderArgs = {
  target: MessageActionsTarget | null;
  isOpen: boolean;
  currentUserId?: string | undefined;
  /** Puts the picker away once a reminder is set, or on close. */
  onClose: () => void;
  /** Told the time once a reminder is set. Only Bookmarks passes it, for its toast. */
  onSet?: ((remindAt: number) => void) | undefined;
  /**
   * The message's bookmark as the caller already holds it, used until the live
   * query has loaded: without it an active row would be "added", which changes
   * nothing. Only Bookmarks passes it.
   */
  bookmark?: Bookmark | undefined;
};

export type MessageReminder = {
  view: ReminderView;
  setView: Dispatch<SetStateAction<ReminderView>>;
  customDateTime: Date;
  pickerMode: ReminderPickerMode;
  setPickerMode: Dispatch<SetStateAction<ReminderPickerMode>>;
  /** The custom value, or a fresh default once it has slipped into the past. */
  pickerValue: Date;
  close: () => void;
  handlePresetPress: (preset: ReminderPreset) => void;
  handlePickerChange: (event: DateTimePickerEvent, selectedDate?: Date) => void;
  handleApplyCustom: () => void;
};

/**
 * The reminder picker's steps and state (presets, custom date and time) and
 * the bookmark mutation, shared by the classic sheet and the conversation's tray.
 */
export function useMessageReminder({
  target,
  isOpen,
  currentUserId,
  onClose,
  onSet,
  bookmark,
}: UseMessageReminderArgs): MessageReminder {
  const zero = useZero();
  const { getBookmarkByEntity } = useUserBookmarks({ enabled: isOpen });
  const sender = useUser(target?.message.senderId ?? '');

  const [view, setView] = useState<ReminderView>('presets');
  const [customDateTime, setCustomDateTime] = useState<Date>(() => initialCustomTime());
  const [pickerMode, setPickerMode] = useState<ReminderPickerMode>(null);

  useEffect(() => {
    if (!isOpen) {
      setView('presets');
      setPickerMode(null);
      return;
    }
    setCustomDateTime(initialCustomTime());
  }, [isOpen]);

  const reminderContext = useMemo<ReminderMetadataContext | null>(() => {
    const message = target?.message;
    if (!target || !message) return null;

    const senderName =
      sender?.displayName ??
      sender?.name ??
      sender?.email ??
      (message.senderId === currentUserId ? 'You' : undefined);

    return {
      messagePreview: buildReminderMessagePreview(
        message.content,
        (message.attachments ?? []).length > 0 || !!message.hasAttachment,
      ),
      conversationId: target.conversationId,
      initialMessageId: message.messageId,
      channelId: target.channelId,
      ...(target.threadId ? { threadId: target.threadId } : {}),
      ...(target.channelName ? { channelName: target.channelName } : {}),
      ...(target.channelScopeType ? { channelScopeType: target.channelScopeType } : {}),
      ...(senderName ? { senderName } : {}),
    };
  }, [currentUserId, sender?.displayName, sender?.email, sender?.name, target]);

  const close = useCallback(() => {
    Keyboard.dismiss();
    setPickerMode(null);
    onClose();
  }, [onClose]);

  const applyReminderAt = useCallback(
    (remindAtMs: number) => {
      const messageId = target?.message.messageId;
      if (!messageId || !reminderContext) return;

      const existingBookmark =
        getBookmarkByEntity(messageId, BookmarkEntityType.MESSAGE) ?? bookmark;
      const activeBookmark =
        existingBookmark && !existingBookmark.isDeleted && !existingBookmark.isCompleted
          ? existingBookmark
          : null;
      const metadata = upsertReminderMetadataWithContext(
        existingBookmark?.metadata,
        remindAtMs,
        reminderContext,
      );

      try {
        if (activeBookmark) {
          void zero.mutate(
            mutators.bookmark.updateMetadata({
              entityId: messageId,
              entityType: BookmarkEntityType.MESSAGE,
              metadata,
              timestamp: Date.now(),
            }),
          );
        } else {
          void zero.mutate(
            mutators.bookmark.add({
              entityId: messageId,
              entityType: BookmarkEntityType.MESSAGE,
              bookmarkId: uuidv4(),
              timestamp: Date.now(),
              metadata,
            }),
          );
        }
        void haptics.success();
        onSet?.(remindAtMs);
        close();
      } catch {
        Alert.alert('Reminder failed', 'Please try again.');
      }
    },
    [bookmark, close, getBookmarkByEntity, onSet, reminderContext, target?.message.messageId, zero],
  );

  const handlePresetPress = useCallback(
    (preset: ReminderPreset) => {
      applyReminderAt(preset.getTime());
    },
    [applyReminderAt],
  );

  const handlePickerChange = useCallback(
    (event: DateTimePickerEvent, selectedDate?: Date) => {
      if (Platform.OS === 'android') {
        setPickerMode(null);
      }
      if (event.type !== 'set' || !selectedDate || !pickerMode) return;

      setCustomDateTime(current =>
        pickerMode === 'date'
          ? mergeDatePart(current, selectedDate)
          : mergeTimePart(current, selectedDate),
      );
    },
    [pickerMode],
  );

  const handleApplyCustom = useCallback(() => {
    const remindAtMs = customDateTime.getTime();
    if (remindAtMs <= Date.now()) {
      Alert.alert('Choose a future time', 'Reminder time should be later than now.');
      return;
    }
    applyReminderAt(remindAtMs);
  }, [applyReminderAt, customDateTime]);

  const pickerValue = customDateTime > new Date() ? customDateTime : initialCustomTime();

  return {
    view,
    setView,
    customDateTime,
    pickerMode,
    setPickerMode,
    pickerValue,
    close,
    handlePresetPress,
    handlePickerChange,
    handleApplyCustom,
  };
}
