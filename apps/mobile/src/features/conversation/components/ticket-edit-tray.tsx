import { useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { format } from 'date-fns';
import { Calendar, Clock, Plus, Search, User } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import {
  CheckCircle,
  PillButton,
  Radio,
} from '@/src/features/channels/components/section-tray-parts';
import { TICKET_PRIORITY_FILTER_OPTIONS } from '@/src/features/xyne-desks/tickets/constants';
import { clampPickerSelection, startOfDraft } from '@/src/screens/ticket-details/date-picker-draft';
import type { PickerOption } from '@/src/screens/ticket-details/picker-options';
import { useAssigneePickerCandidates } from '@/src/screens/ticket-details/use-assignee-picker-candidates';
import type { TicketDetailsEditors } from '@/src/screens/ticket-details/use-ticket-details-editors';
import { Tray } from '@/src/ui/tray';
import { OptionRow, TrayTitle } from '@/src/ui/tray/parts';
import { getUserDisplayName } from '@/src/utils/channel-utils';

import { TICKET_PAGE_FACE_RADIUS, TICKET_PAGE_FACE_SIZE } from '../constants';
import { ticketPriorityMark } from '../model/ticket-card';
import { colorOf } from '../model/token-color';
import { PersonFace } from './person-face';
import { PriorityBars } from './ticket-card';

type EditView = 'status' | 'priority' | 'assignee' | 'due' | 'labels';

export type TicketEditTrayProps = {
  /** The classic screen's editors: their open flags show the tray, their handlers save. */
  editors: TicketDetailsEditors;
  statusOptions: readonly PickerOption[];
  selectedStageName: string | null;
  selectedPriority: string | null;
  channelId: string;
  assigneePickerGroupId: string | null;
  assigneeUserId: string | null;
  /** Neither a person nor a group: a group assignee has no user id but is not unassigned. */
  isUnassigned: boolean;
  labelOptions: readonly PickerOption[];
  selectedLabelValues: readonly string[];
  etaMs: number | null;
  dueDateMin: Date;
};

/** What a view needs beyond the props: one choice per open, and the labels' save state. */
type ViewProps = TicketEditTrayProps & {
  /** Runs `save` only for the first choice since the tray opened. */
  choose: (save: () => void) => void;
  /** Lets a further choice through, once the user changes the draft after a refused save. */
  allowChoice: () => void;
  isSaving: boolean;
  setIsSaving: (saving: boolean) => void;
};

/** Which field's picker the editors have open, if any. */
export function openView(editors: TicketDetailsEditors): EditView | null {
  if (editors.isStatusPickerOpen) return 'status';
  if (editors.isPriorityPickerOpen) return 'priority';
  if (editors.isAssigneePickerOpen) return 'assignee';
  if (editors.isDueDatePickerOpen) return 'due';
  if (editors.isLabelsPickerOpen) return 'labels';
  return null;
}

/**
 * The ticket page's editing tray: one card with a view per editable field.
 * It is driven by the same open flags as the classic screen's sheets (the
 * page's rows call the editors' open handlers, with their guards), and each
 * choice goes through the editors' own select handler, which saves and drops
 * the flag, so the tray closes. Single choices save on tap; Labels and Due
 * save from their button.
 */
export function TicketEditTray(props: TicketEditTrayProps): ReactElement {
  const { editors } = props;
  const view = openView(editors);
  // Keeps the closing card on the view it was showing while it slides away.
  const lastView = useRef<EditView>('status');
  // Each open starts fresh: new drafts and searches, and one choice allowed.
  const openCount = useRef(0);
  const wasOpen = useRef(false);
  const chosen = useRef(false);
  if (view && !wasOpen.current) {
    openCount.current += 1;
    chosen.current = false;
  }
  wasOpen.current = view !== null;
  if (view) lastView.current = view;
  const [isSaving, setIsSaving] = useState(false);

  const viewProps: ViewProps = {
    ...props,
    choose: save => {
      if (chosen.current || openView(editors) === null) return;
      chosen.current = true;
      save();
    },
    allowChoice: () => {
      chosen.current = false;
    },
    isSaving,
    setIsSaving,
  };
  const key = openCount.current;

  const close = (): void => {
    editors.closeStatusPicker();
    editors.closePriorityPicker();
    editors.closeAssigneePicker();
    editors.closeDueDatePicker();
    editors.closeLabelsPicker();
  };

  return (
    <Tray.Root
      open={view !== null}
      onOpenChange={open => {
        if (!open) close();
      }}
      view={lastView.current}
    >
      {/* Labels saving can't be dismissed, so a late success never closes a reopened tray. */}
      <Tray.Content dismissible={!isSaving}>
        <Tray.Body>
          <Tray.View name='status' style={styles.shrink}>
            <ChoiceView
              key={key}
              title='Status'
              options={props.statusOptions}
              selected={props.selectedStageName}
              onSelect={value => viewProps.choose(() => editors.handleSelectStatus(value))}
            />
          </Tray.View>
          <Tray.View name='priority' style={styles.shrink}>
            <ChoiceView
              key={key}
              title='Priority'
              options={TICKET_PRIORITY_FILTER_OPTIONS.map(option => {
                const mark = ticketPriorityMark(option.value);
                return {
                  value: option.value,
                  label: mark?.label ?? option.label,
                  ...(mark ? { leading: <PriorityBars priority={mark} /> } : {}),
                };
              })}
              selected={props.selectedPriority}
              onSelect={value =>
                viewProps.choose(() =>
                  editors.handleSelectPriority(
                    value as (typeof TICKET_PRIORITY_FILTER_OPTIONS)[number]['value'],
                  ),
                )
              }
            />
          </Tray.View>
          <Tray.View name='assignee' style={styles.shrink}>
            <AssigneeView key={key} {...viewProps} />
          </Tray.View>
          <Tray.View name='due' style={styles.shrink}>
            <DueView key={key} {...viewProps} />
          </Tray.View>
          <Tray.View name='labels' style={styles.shrink}>
            <LabelsView key={key} {...viewProps} />
          </Tray.View>
        </Tray.Body>
      </Tray.Content>
    </Tray.Root>
  );
}

/** A view's frame: its title, an optional field above the list, the list, and an optional button. */
function TrayList({
  title,
  header,
  footer,
  disabled = false,
  children,
}: {
  title: string;
  header?: ReactNode;
  footer?: ReactNode;
  /** Dims the list and stops its presses (Labels while saving). */
  disabled?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <View className='px-3 pt-5 pb-3' style={styles.shrink}>
      <TrayTitle>{title}</TrayTitle>
      {header}
      <ScrollView
        bounces={false}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps='handled'
        pointerEvents={disabled ? 'none' : 'auto'}
        style={[styles.shrink, disabled && styles.disabled]}
      >
        {children}
      </ScrollView>
      {footer ? <View className='pt-3'>{footer}</View> : null}
    </View>
  );
}

type Choice = { value: string; label: string; leading?: ReactNode };

/** One of a few values, saved on tap (Status, Priority). */
function ChoiceView({
  title,
  options,
  selected,
  onSelect,
}: {
  title: string;
  options: readonly Choice[];
  selected: string | null;
  onSelect: (value: string) => void;
}): ReactElement {
  return (
    <TrayList title={title}>
      {options.map(option => (
        <OptionRow
          key={option.value}
          label={option.label}
          highlighted={option.value === selected}
          {...(option.leading ? { leading: option.leading } : {})}
          trailing={<Radio selected={option.value === selected} />}
          onPress={() => onSelect(option.value)}
        />
      ))}
    </TrayList>
  );
}

/** A pill search field for the tray's longer lists. */
function SearchField({
  value,
  onChangeText,
  placeholder,
}: {
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
}): ReactElement {
  const muted = colorOf(useCSSVariable('--color-spaces-muted'));
  return (
    <View className='mb-2 h-11 flex-row items-center rounded-full bg-spaces-surface px-4'>
      <Search size={18} color={muted} strokeWidth={2} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={muted}
        autoCapitalize='none'
        autoCorrect={false}
        returnKeyType='search'
        accessibilityLabel={placeholder}
        className='ml-2 flex-1 text-[16px] text-spaces-foreground'
      />
    </View>
  );
}

function AssigneeView({
  editors,
  channelId,
  assigneePickerGroupId,
  assigneeUserId,
  isUnassigned,
  choose,
}: ViewProps): ReactElement {
  const muted = colorOf(useCSSVariable('--color-spaces-muted'));
  const [query, setQuery] = useState('');
  const { candidates, emptyLabel } = useAssigneePickerCandidates({
    channelId,
    userGroupId: assigneePickerGroupId,
    query,
    selectedUserId: assigneeUserId,
  });
  const select = (userId: string | null): void =>
    choose(() => editors.handleSelectAssignee(userId));

  return (
    <TrayList
      title='Assignee'
      header={<SearchField value={query} onChangeText={setQuery} placeholder='Search members' />}
    >
      <OptionRow
        label='Unassigned'
        highlighted={isUnassigned}
        leading={<User size={20} color={muted} />}
        trailing={<Radio selected={isUnassigned} />}
        onPress={() => select(null)}
      />
      {candidates.map(user => (
        <OptionRow
          key={user.id}
          label={getUserDisplayName(user)}
          highlighted={user.id === assigneeUserId}
          leading={
            <PersonFace
              userId={user.id}
              size={TICKET_PAGE_FACE_SIZE}
              radius={TICKET_PAGE_FACE_RADIUS}
            />
          }
          trailing={<Radio selected={user.id === assigneeUserId} />}
          onPress={() => select(user.id)}
        />
      ))}
      {candidates.length === 0 ? (
        <Text className='px-3 py-6 text-center text-[15px] text-spaces-muted'>{emptyLabel}</Text>
      ) : null}
    </TrayList>
  );
}

/**
 * A date and time, as the classic Due Date sheet picks it: a spinner on iOS,
 * the system date and time dialogs on Android. No Clear: the ticket's ETA
 * cannot be unset (the classic sheet leaves Clear off for the same reason).
 */
function DueView({ editors, etaMs, dueDateMin, choose, allowChoice }: ViewProps): ReactElement {
  const muted = colorOf(useCSSVariable('--color-spaces-muted'));
  const [draft, setDraft] = useState(() => startOfDraft(etaMs, dueDateMin));
  const pick = (next: Date): void => {
    allowChoice();
    setDraft(clampPickerSelection(next, { value: etaMs, minimumDate: dueDateMin }));
  };
  // A new date seeded with "now" when the tray opened is in the past by Save.
  const save = (): void =>
    choose(() =>
      editors.handleSelectDueDate(
        etaMs === null ? Math.max(draft.getTime(), Date.now()) : draft.getTime(),
      ),
    );

  const openAndroid = (mode: 'date' | 'time'): void =>
    DateTimePickerAndroid.open({
      value: draft,
      mode,
      ...(mode === 'date' ? { minimumDate: dueDateMin } : {}),
      onChange: (event, picked) => {
        if (event.type !== 'set' || !picked) return;
        const next = new Date(draft);
        if (mode === 'date') {
          next.setFullYear(picked.getFullYear(), picked.getMonth(), picked.getDate());
        } else {
          next.setHours(picked.getHours(), picked.getMinutes(), 0, 0);
        }
        pick(next);
      },
    });

  return (
    <TrayList title='Due' footer={<PillButton label='Save' onPress={save} />}>
      {Platform.OS === 'ios' ? (
        <DateTimePicker
          value={draft}
          mode='datetime'
          display='spinner'
          minimumDate={dueDateMin}
          onChange={(event, picked) => {
            if (event.type !== 'dismissed' && picked) pick(picked);
          }}
        />
      ) : (
        <>
          <OptionRow
            label={format(draft, 'd MMM yyyy')}
            leading={<Calendar size={20} color={muted} />}
            onPress={() => openAndroid('date')}
          />
          <OptionRow
            label={format(draft, 'h:mm aaa')}
            leading={<Clock size={20} color={muted} />}
            onPress={() => openAndroid('time')}
          />
        </>
      )}
    </TrayList>
  );
}

/**
 * Any number of the project's labels, ticked into a draft, with a new one made
 * from the search; Done saves the difference and closes, or stays open if a
 * write failed (the editors toast it). While it saves, the list and the tray
 * hold still.
 */
function LabelsView({
  editors,
  labelOptions,
  selectedLabelValues,
  isSaving,
  setIsSaving,
}: ViewProps): ReactElement {
  const muted = colorOf(useCSSVariable('--color-spaces-muted'));
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<readonly string[]>(selectedLabelValues);

  const needle = query.trim().toLowerCase();
  const names = useMemo(() => {
    const all = labelOptions.map(option => option.value);
    for (const name of draft) if (!all.includes(name)) all.push(name);
    return needle ? all.filter(name => name.toLowerCase().includes(needle)) : all;
  }, [draft, labelOptions, needle]);
  const canCreate =
    needle.length > 0 &&
    !names.some(name => name.toLowerCase() === needle) &&
    !draft.some(name => name.toLowerCase() === needle);

  const toggle = (name: string): void =>
    setDraft(current =>
      current.includes(name) ? current.filter(item => item !== name) : [...current, name],
    );

  const save = (): void => {
    setIsSaving(true);
    editors
      .handleConfirmLabels([...draft])
      .catch(() => undefined)
      .finally(() => setIsSaving(false));
  };

  return (
    <TrayList
      title='Labels'
      header={
        <SearchField value={query} onChangeText={setQuery} placeholder='Search or create label' />
      }
      footer={
        <PillButton label={isSaving ? 'Saving…' : 'Done'} disabled={isSaving} onPress={save} />
      }
      disabled={isSaving}
    >
      {canCreate ? (
        <OptionRow
          label={`Create "${query.trim()}"`}
          emphasis
          leading={<Plus size={20} color={muted} />}
          onPress={() => {
            toggle(query.trim());
            setQuery('');
          }}
        />
      ) : null}
      {names.map(name => (
        <OptionRow
          key={name}
          label={name}
          highlighted={draft.includes(name)}
          trailing={<CheckCircle checked={draft.includes(name)} />}
          onPress={() => toggle(name)}
        />
      ))}
    </TrayList>
  );
}

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  disabled: { opacity: 0.5 },
});
