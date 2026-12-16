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
import { BookmarkEntityType } from '@xyne/shared';

import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import { currentChatDb } from '@/src/features/chat/v3/local/chatDb';
import { journalOp } from '@/src/features/chat/v3/local/ops/enqueue';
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
}: UseMessageReminderArgs): MessageReminder {
  const zero = useZero();
  // Chat V3 (read once per mount; this sheet opens from the Bookmarks list): the change is
  // recorded until the server answers, so one made offline survives a restart.
  const isV3 = useChatV3OnMount();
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

      const existingBookmark = getBookmarkByEntity(messageId, BookmarkEntityType.MESSAGE);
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
        const db = isV3 ? currentChatDb() : null;
        const timestamp = Date.now();
        const entity = { entityId: messageId, entityType: BookmarkEntityType.MESSAGE };
        if (activeBookmark) {
          void journalOp(
            db,
            { kind: 'bookmark', messageId, mode: 'update', timestamp, metadata },
            zero.mutate(mutators.bookmark.updateMetadata({ ...entity, metadata, timestamp })),
          );
        } else {
          const bookmarkId = uuidv4();
          void journalOp(
            db,
            { kind: 'bookmark', messageId, mode: 'add', bookmarkId, timestamp, metadata },
            zero.mutate(mutators.bookmark.add({ ...entity, bookmarkId, timestamp, metadata })),
          );
        }
        void haptics.success();
        close();
      } catch {
        Alert.alert('Reminder failed', 'Please try again.');
      }
    },
    [close, getBookmarkByEntity, isV3, reminderContext, target?.message.messageId, zero],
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
