import type { Bookmark } from '@xyne/shared';
import { CalendarDays, Clock } from 'lucide-react-native';
import { useCallback, type ReactElement } from 'react';

import { useAuth } from '@/src/contexts/AuthContext';
import type { MessageActionsTarget } from '@/src/features/chat/v2/components/message-actions-sheet';
import { REMINDER_PRESETS } from '@/src/features/chat/v2/components/message-actions-sheet/message-reminder-config';
import {
  useMessageReminder,
  type MessageReminder,
} from '@/src/features/chat/v2/components/message-actions-sheet/use-message-reminder';

import { scheduleWhenLabel } from '../../model/schedule-time';
import { DateTimeStep, TrayStep } from './schedule-tray';
import { TrayCard, TrayCardSection, useTrayClose } from './tray-card';
import { TrayRowButton } from './tray-row';

type ReminderTrayProps = {
  target: MessageActionsTarget;
  /** "Remind me" by default; Bookmarks says "Change reminder" for one already set. */
  title?: string;
  /** The card has slid away, set or not. */
  onClosed: () => void;
  /** A reminder was set for this time. Only Bookmarks passes it, for its toast. */
  onSet?: (remindAt: number) => void;
  /** The message's bookmark as Bookmarks already holds it; see `useMessageReminder`. */
  bookmark?: Bookmark;
};

/** The hold menu's "Remind me": the classic sheet's presets and custom time in the "+" tray's card. */
export function ReminderTray({
  target,
  title = 'Remind me',
  onClosed,
  onSet,
  bookmark,
}: ReminderTrayProps): ReactElement {
  const { user } = useAuth();
  const { motion, dismiss } = useTrayClose(onClosed);
  const reminder = useMessageReminder({
    target,
    isOpen: true,
    currentUserId: user?.user_id,
    onClose: dismiss,
    onSet,
    bookmark,
  });
  return (
    <TrayCard
      motion={motion}
      title={title}
      // The iOS spinner turns on vertical drags, so the card holds still while it shows.
      dragToClose={reminder.pickerMode === null}
      onDismiss={dismiss}
    >
      <TrayStep step={reminder.view}>
        {reminder.view === 'presets' ? (
          <PresetsStep reminder={reminder} />
        ) : (
          <CustomStep reminder={reminder} />
        )}
      </TrayStep>
    </TrayCard>
  );
}

type StepProps = { reminder: MessageReminder };

/** The presets, each with the time it sets, then "Custom…". */
function PresetsStep({ reminder }: StepProps): ReactElement {
  const { handlePresetPress, setView } = reminder;
  const choose = useCallback(
    (id: string): void => {
      const preset = REMINDER_PRESETS.find(p => p.id === id);
      if (preset) handlePresetPress(preset);
      else setView('custom');
    },
    [handlePresetPress, setView],
  );
  return (
    <TrayCardSection last>
      {REMINDER_PRESETS.map(preset => (
        <TrayRowButton
          key={preset.id}
          row={{
            id: preset.id,
            title: preset.label,
            subtitle: scheduleWhenLabel(new Date(preset.getTime())),
            disabled: false,
          }}
          icon={Clock}
          onPress={choose}
        />
      ))}
      <TrayRowButton
        row={{ id: 'custom', title: 'Custom…', subtitle: 'Pick a date and time', disabled: false }}
        icon={CalendarDays}
        onPress={choose}
      />
    </TrayCardSection>
  );
}

/** The custom date and time, then Set reminder and Back. */
function CustomStep({ reminder }: StepProps): ReactElement {
  const { setPickerMode, setView } = reminder;
  const toggle = useCallback(
    (id: 'date' | 'time'): void => setPickerMode(current => (current === id ? null : id)),
    [setPickerMode],
  );
  const closePicker = useCallback((): void => setPickerMode(null), [setPickerMode]);
  const back = useCallback((): void => {
    setPickerMode(null);
    setView('presets');
  }, [setPickerMode, setView]);

  return (
    <DateTimeStep
      value={reminder.customDateTime}
      pickerMode={reminder.pickerMode}
      pickerValue={reminder.pickerValue}
      onTogglePicker={toggle}
      onPickerChange={reminder.handlePickerChange}
      onClosePicker={closePicker}
      commitLabel='Set reminder'
      onCommit={reminder.handleApplyCustom}
      onBack={back}
    />
  );
}
