import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from 'react-native';
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { format } from 'date-fns';
import { Calendar, Clock, Plus, User, Users } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE } from '@/src/design-system';
import { PillButton } from '@/src/features/channels/components/section-tray-parts';
import { Checkbox } from '@/src/ui/checkbox';
import { Radio } from '@/src/ui/radio';
import { TICKET_PRIORITY_FILTER_OPTIONS } from '@/src/features/xyne-desks/tickets/constants';
import { clampPickerSelection, startOfDraft } from '@/src/screens/ticket-details/date-picker-draft';
import { useAssigneePickerCandidates } from '@/src/screens/ticket-details/use-assignee-picker-candidates';
import type { TicketDetailsController } from '@/src/screens/ticket-details/use-ticket-details-controller';
import type { TicketDetailsEditors } from '@/src/screens/ticket-details/use-ticket-details-editors';
import { TicketPriorityIcon, TicketStatusIcon } from '@/src/ui/icons';
import { Tray } from '@/src/ui/tray';
import { OptionRow, TrayTitle } from '@/src/ui/tray/parts';
import { getUserDisplayName } from '@/src/utils/channel-utils';

import { TICKET_PAGE_FACE_RADIUS, TICKET_PAGE_FACE_SIZE } from '../../constants/ticket-page';
import { clockLabel } from '../../model/message-time';
import { ticketPriorityMark } from '../../model/ticket-card';
import { colorOf } from '../../model/token-color';
import { SearchPill } from '../channel-info/find-field';
import { PersonFace } from '../person-face';

type EditView =
  | 'status'
  | 'priority'
  | 'assignee'
  | 'due'
  | 'stageDue'
  | 'labels'
  | 'userGroup'
  | 'board'
  | 'type';

type TicketEditTrayProps = {
  /** The ticket screen's controller: its editors' open flags show the tray, their handlers save. */
  ticket: TicketDetailsController;
};

/** What a view needs beyond the props: one choice per open. */
type ViewProps = TicketEditTrayProps & {
  /** Runs `save` only for the first choice since the tray opened. */
  choose: (save: () => void) => void;
  /** Lets a further choice through, once the user changes the draft after a refused save. */
  allowChoice: () => void;
};

/** Which field's picker the editors have open, if any. */
export function openView(editors: TicketDetailsEditors): EditView | null {
  if (editors.isStatusPickerOpen) return 'status';
  if (editors.isPriorityPickerOpen) return 'priority';
  if (editors.isAssigneePickerOpen) return 'assignee';
  if (editors.isDueDatePickerOpen) return 'due';
  if (editors.isStatusDeadlinePickerOpen) return 'stageDue';
  if (editors.isLabelsPickerOpen) return 'labels';
  if (editors.isUserGroupPickerOpen) return 'userGroup';
  if (editors.isBoardPickerOpen) return 'board';
  if (editors.isTypePickerOpen) return 'type';
  return null;
}

/**
 * The ticket page's editing tray: one card with a view per editable field.
 * It is driven by the same open flags as the classic screen's sheets (the
 * page's rows call the editors' open handlers, with their guards), and each
 * choice goes through the editors' own select handler, which saves and drops
 * the flag, so the tray closes. Single choices save on tap; Labels and the
 * dates save from their button.
 */
export function TicketEditTray({ ticket }: TicketEditTrayProps): ReactElement {
  const { editors } = ticket;
  const subtle = colorOf(useCSSVariable('--color-spaces-muted'));
  const view = openView(editors);
  // Noted during render: each open starts fresh (new drafts and searches, keyed
  // on its count), and the closing card stays on the view it was showing.
  const [shown, setShown] = useState({ view, lastView: view ?? 'status', openCount: view ? 1 : 0 });
  if (shown.view !== view) {
    setShown({
      view,
      lastView: view ?? shown.lastView,
      openCount: view && !shown.view ? shown.openCount + 1 : shown.openCount,
    });
  }
  const key = shown.openCount;
  // The open whose one choice has been taken.
  const chosen = useRef<number | null>(null);

  const viewProps: ViewProps = {
    ticket,
    choose: save => {
      if (chosen.current === key || openView(editors) === null) return;
      chosen.current = key;
      save();
    },
    allowChoice: () => {
      chosen.current = null;
    },
  };
  const { choose } = viewProps;

  const close = (): void => {
    editors.closeStatusPicker();
    editors.closePriorityPicker();
    editors.closeAssigneePicker();
    editors.closeDueDatePicker();
    editors.closeStatusDeadlinePicker();
    editors.closeLabelsPicker();
    editors.closeUserGroupPicker();
    editors.closeBoardPicker();
    editors.closeTypePicker();
  };

  return (
    <Tray.Root
      open={view !== null}
      onOpenChange={open => {
        if (!open) close();
      }}
      view={shown.lastView}
    >
      <Tray.Content>
        <Tray.Body>
          <Tray.View name='status' style={styles.shrink}>
            <ChoiceView
              key={key}
              title='Status'
              options={ticket.statusOptions.map(option => {
                const mark = ticket.statusMarks[option.value];
                return {
                  ...option,
                  leading: <TicketStatusIcon status={mark?.status} progress={mark?.progress} />,
                };
              })}
              selected={ticket.selectedStageName}
              emptyLabel={ticket.selectedBoardId ? 'No statuses found' : 'No board linked'}
              onSelect={value => choose(() => editors.handleSelectStatus(value))}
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
                  leading: <TicketPriorityIcon priority={option.value} />,
                };
              })}
              selected={ticket.selectedPriority}
              onSelect={value =>
                choose(() =>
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
            <DateView
              key={key}
              title='Due'
              mode='datetime'
              valueMs={ticket.etaMs}
              minimumDate={ticket.dueDateMin}
              onEdit={viewProps.allowChoice}
              onSave={ms => choose(() => editors.handleSelectDueDate(ms))}
            />
          </Tray.View>
          <Tray.View name='stageDue' style={styles.shrink}>
            <DateView
              key={key}
              title='Stage due'
              mode='datetime'
              valueMs={ticket.statusDeadlineMs}
              minimumDate={ticket.statusDeadlineMin}
              onEdit={viewProps.allowChoice}
              onSave={ms => choose(() => editors.handleSelectStatusDeadline(ms))}
            />
          </Tray.View>
          <Tray.View name='labels' style={styles.shrink}>
            <LabelsView key={key} {...viewProps} />
          </Tray.View>
          <Tray.View name='userGroup' style={styles.shrink}>
            <ChoiceView
              key={key}
              title='User group'
              options={ticket.userGroupOptions.map(option => ({
                ...option,
                leading: <Users size={ICON_SIZE.md} color={subtle} />,
              }))}
              selected={ticket.ticketUserGroupId}
              searchPlaceholder='Search groups'
              emptyLabel='No groups found'
              onSelect={value => choose(() => editors.handleSelectUserGroup(value))}
            />
          </Tray.View>
          <Tray.View name='board' style={styles.shrink}>
            <ChoiceView
              key={key}
              title='Board'
              options={ticket.boardOptions}
              selected={ticket.selectedBoardId}
              searchPlaceholder='Search boards'
              emptyLabel={ticket.isBoardsLoading ? 'Loading boards…' : 'No boards found'}
              onSelect={value => choose(() => editors.handleSelectBoard(value))}
            />
          </Tray.View>
          <Tray.View name='type' style={styles.shrink}>
            <ChoiceView
              key={key}
              title='Type'
              options={ticket.typeOptions}
              selected={ticket.selectedTicketType}
              emptyLabel='No types found'
              onSelect={value => choose(() => editors.handleSelectType(value))}
            />
          </Tray.View>
        </Tray.Body>
      </Tray.Content>
    </Tray.Root>
  );
}

/** A view's frame: its title, an optional field above the list, the list, and an optional button. */
function TrayList({
  title,
  note,
  header,
  footer,
  children,
}: {
  title: string;
  /** A muted line under the title, saying what the view is about. */
  note?: string;
  header?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <View className='px-3 pt-5 pb-3' style={styles.shrink}>
      <TrayTitle>{title}</TrayTitle>
      {note ? (
        <Text className='px-3 pb-3 text-body-sm font-spaces-normal text-spaces-foreground'>
          {note}
        </Text>
      ) : null}
      {header}
      <ScrollView
        bounces={false}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps='handled'
        style={styles.shrink}
      >
        {children}
      </ScrollView>
      {footer ? <View className='pt-3'>{footer}</View> : null}
    </View>
  );
}

type Choice = { value: string; label: string; leading?: ReactNode };

/** Keeps the choices whose label holds the search, ignoring case. */
function matching(options: readonly Choice[], query: string): readonly Choice[] {
  const needle = query.trim().toLowerCase();
  return needle ? options.filter(option => option.label.toLowerCase().includes(needle)) : options;
}

/** The line a list shows when nothing is in it. */
function EmptyLine({ children }: { children: string }): ReactElement {
  return (
    <Text className='px-3 py-6 text-center text-body-sm font-spaces-normal text-spaces-muted'>
      {children}
    </Text>
  );
}

/** One of a list of values, saved on tap; a search above it when `searchPlaceholder` is set. */
function ChoiceView({
  title,
  options,
  selected,
  onSelect,
  searchPlaceholder,
  emptyLabel,
}: {
  title: string;
  options: readonly Choice[];
  selected: string | null;
  onSelect: (value: string) => void;
  searchPlaceholder?: string;
  emptyLabel?: string;
}): ReactElement {
  const [query, setQuery] = useState('');
  const shown = matching(options, query);
  return (
    <TrayList
      title={title}
      {...(searchPlaceholder
        ? {
            header: (
              <SearchPill
                value={query}
                onChangeText={setQuery}
                placeholder={searchPlaceholder}
                className='mb-2'
              />
            ),
          }
        : {})}
    >
      {shown.map(option => (
        <OptionRow
          key={option.value}
          label={option.label}
          highlighted={option.value === selected}
          {...(option.leading ? { leading: option.leading } : {})}
          trailing={<Radio checked={option.value === selected} />}
          onPress={() => onSelect(option.value)}
        />
      ))}
      {shown.length === 0 && emptyLabel ? <EmptyLine>{emptyLabel}</EmptyLine> : null}
    </TrayList>
  );
}

function AssigneeView({ ticket, choose }: ViewProps): ReactElement {
  const { editors, channelId, assigneePickerGroupId, assigneeUserId } = ticket;
  const isUnassigned = ticket.assigneeRef === null;
  const muted = colorOf(useCSSVariable('--color-spaces-muted'));
  const [query, setQuery] = useState('');
  const { candidates, emptyLabel } = useAssigneePickerCandidates({
    channelId,
    userGroupId: assigneePickerGroupId ?? null,
    query,
    selectedUserId: assigneeUserId,
  });
  const select = (userId: string | null): void =>
    choose(() => editors.handleSelectAssignee(userId));

  return (
    <TrayList
      title='Assignee'
      header={
        <SearchPill
          value={query}
          onChangeText={setQuery}
          placeholder='Search members'
          className='mb-2'
        />
      }
    >
      <OptionRow
        label='Unassigned'
        highlighted={isUnassigned}
        leading={<User size={ICON_SIZE.md} color={muted} />}
        trailing={<Radio checked={isUnassigned} />}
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
          trailing={<Radio checked={user.id === assigneeUserId} />}
          onPress={() => select(user.id)}
        />
      ))}
      {candidates.length === 0 ? <EmptyLine>{emptyLabel}</EmptyLine> : null}
    </TrayList>
  );
}

/**
 * A date (and time), as the classic date sheet picks it: a spinner on iOS,
 * the system dialogs on Android. The ticket's dates cannot be unset (the
 * classic sheet leaves Clear off for them); a custom date field passes
 * `onClear`.
 */
function DateView({
  title,
  mode,
  valueMs,
  minimumDate,
  onEdit,
  onSave,
  onClear,
}: {
  title: string;
  mode: 'date' | 'datetime';
  valueMs: number | null;
  minimumDate?: Date;
  /** The draft changed: a save refused earlier may be tried again. */
  onEdit?: () => void;
  onSave: (ms: number) => void;
  onClear?: () => void;
}): ReactElement {
  const muted = colorOf(useCSSVariable('--color-spaces-muted'));
  const [draft, setDraft] = useState(() => startOfDraft(valueMs, minimumDate));
  const pick = (next: Date): void => {
    onEdit?.();
    setDraft(
      clampPickerSelection(next, { value: valueMs, ...(minimumDate ? { minimumDate } : {}) }),
    );
  };
  // A new date seeded with "now" when the tray opened is in the past by Save.
  const save = (): void =>
    onSave(
      valueMs === null && minimumDate ? Math.max(draft.getTime(), Date.now()) : draft.getTime(),
    );

  const openAndroid = (part: 'date' | 'time'): void =>
    DateTimePickerAndroid.open({
      value: draft,
      mode: part,
      ...(part === 'date' && minimumDate ? { minimumDate } : {}),
      onChange: (event, picked) => {
        if (event.type !== 'set' || !picked) return;
        const next = new Date(draft);
        if (part === 'date') {
          next.setFullYear(picked.getFullYear(), picked.getMonth(), picked.getDate());
        } else {
          next.setHours(picked.getHours(), picked.getMinutes(), 0, 0);
        }
        pick(next);
      },
    });

  return (
    <TrayList
      title={title}
      footer={
        <View className='gap-2'>
          <PillButton label='Save' onPress={save} />
          {onClear ? <PillButton label='Clear' tone='neutral' onPress={onClear} /> : null}
        </View>
      }
    >
      {Platform.OS === 'ios' ? (
        <DateTimePicker
          value={draft}
          mode={mode}
          display='spinner'
          {...(minimumDate ? { minimumDate } : {})}
          onChange={(event, picked) => {
            if (event.type !== 'dismissed' && picked) pick(picked);
          }}
        />
      ) : (
        <>
          <OptionRow
            label={format(draft, 'd MMM yyyy')}
            leading={<Calendar size={ICON_SIZE.md} color={muted} />}
            onPress={() => openAndroid('date')}
          />
          {mode === 'datetime' ? (
            <OptionRow
              label={clockLabel(draft)}
              leading={<Clock size={ICON_SIZE.md} color={muted} />}
              onPress={() => openAndroid('time')}
            />
          ) : null}
        </>
      )}
    </TrayList>
  );
}

/**
 * Any number of values ticked into a draft, optionally with a new one made
 * from the search; the button saves the draft.
 */
function ChecksView({
  title,
  options,
  selected,
  searchPlaceholder,
  allowCreate = false,
  emptyLabel,
  onSave,
}: {
  title: string;
  options: readonly Choice[];
  selected: readonly string[];
  searchPlaceholder: string;
  /** A search no option matches can be added as a new value. */
  allowCreate?: boolean;
  emptyLabel?: string;
  onSave: (values: string[]) => void;
}): ReactElement {
  const muted = colorOf(useCSSVariable('--color-spaces-muted'));
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<readonly string[]>(selected);

  const needle = query.trim().toLowerCase();
  const shown = useMemo(() => {
    const all: Choice[] = [...options];
    for (const value of draft) {
      if (!all.some(option => option.value === value)) all.push({ value, label: value });
    }
    return matching(all, query);
  }, [draft, options, query]);
  const canCreate =
    allowCreate &&
    needle.length > 0 &&
    !shown.some(option => option.label.toLowerCase() === needle) &&
    !draft.some(value => value.toLowerCase() === needle);

  const toggle = (value: string): void =>
    setDraft(current =>
      current.includes(value) ? current.filter(item => item !== value) : [...current, value],
    );

  return (
    <TrayList
      title={title}
      header={
        <SearchPill
          value={query}
          onChangeText={setQuery}
          placeholder={searchPlaceholder}
          className='mb-2'
        />
      }
      footer={<PillButton label='Done' onPress={() => onSave([...draft])} />}
    >
      {canCreate ? (
        <OptionRow
          label={`Create "${query.trim()}"`}
          emphasis
          leading={<Plus size={ICON_SIZE.md} color={muted} />}
          onPress={() => {
            toggle(query.trim());
            setQuery('');
          }}
        />
      ) : null}
      {shown.map(option => (
        <OptionRow
          key={option.value}
          label={option.label}
          highlighted={draft.includes(option.value)}
          {...(option.leading ? { leading: option.leading } : {})}
          trailing={<Checkbox checked={draft.includes(option.value)} />}
          onPress={() => toggle(option.value)}
        />
      ))}
      {shown.length === 0 && !canCreate && emptyLabel ? <EmptyLine>{emptyLabel}</EmptyLine> : null}
    </TrayList>
  );
}

/**
 * The project's labels, with a new one made from the search; Done saves the
 * difference and closes at once. Zero shows the change now; a failed write
 * toasts (runTicketMutation) and Zero rolls it back.
 */
function LabelsView({ ticket }: ViewProps): ReactElement {
  const { editors } = ticket;
  return (
    <ChecksView
      title='Labels'
      options={ticket.labelOptions}
      selected={ticket.selectedLabelValues}
      searchPlaceholder='Search or create label'
      allowCreate
      onSave={values => {
        editors.handleConfirmLabels(values).catch(() => {});
        editors.closeLabelsPicker();
      }}
    />
  );
}

/** A custom field's or note's edit, opened by the page rather than by the editors. */
export type FieldEdit =
  | {
      kind: 'text';
      title: string;
      value: string;
      placeholder: string;
      /** Says what is asked, above the field. */
      note?: string;
      numeric?: boolean;
      saveLabel: string;
      /** Save stays off until something is typed. */
      requireText?: boolean;
      /** Closes on tap; a failed save toasts. */
      onSave: (text: string) => void;
    }
  | {
      kind: 'choice';
      title: string;
      options: readonly Choice[];
      selected: string | null;
      searchPlaceholder?: string;
      onSave: (value: string) => void;
    }
  | {
      kind: 'checks';
      title: string;
      options: readonly Choice[];
      selected: readonly string[];
      searchPlaceholder: string;
      allowCreate: boolean;
      emptyLabel: string;
      onSave: (values: string[]) => void;
    }
  | { kind: 'date'; title: string; valueMs: number | null; onSave: (ms: number | null) => void };

/**
 * The tray for edits the page opens itself (a custom field, the planning-risk
 * acknowledgement): `edit` shows it, `onClose` drops it. Each save closes it.
 */
export function FieldEditTray({
  edit,
  onClose,
}: {
  edit: FieldEdit | null;
  onClose: () => void;
}): ReactElement {
  // The closing card keeps showing the last edit.
  const [last, setLast] = useState(edit);
  const [openCount, setOpenCount] = useState(0);
  if (edit && edit !== last) {
    setLast(edit);
    setOpenCount(count => count + 1);
  }
  const shown = edit ?? last;
  const done =
    <T,>(save: (value: T) => void) =>
    (value: T): void => {
      save(value);
      onClose();
    };

  return (
    <Tray.Root
      open={edit !== null}
      onOpenChange={open => {
        if (!open) onClose();
      }}
      view={shown?.kind ?? 'text'}
    >
      <Tray.Content>
        <Tray.Body>
          <Tray.View name='text' style={styles.shrink}>
            {shown?.kind === 'text' ? (
              <TextView key={openCount} edit={shown} onClose={onClose} />
            ) : null}
          </Tray.View>
          <Tray.View name='choice' style={styles.shrink}>
            {shown?.kind === 'choice' ? (
              <ChoiceView
                key={openCount}
                title={shown.title}
                options={shown.options}
                selected={shown.selected}
                {...(shown.searchPlaceholder ? { searchPlaceholder: shown.searchPlaceholder } : {})}
                onSelect={done(shown.onSave)}
              />
            ) : null}
          </Tray.View>
          <Tray.View name='checks' style={styles.shrink}>
            {shown?.kind === 'checks' ? (
              <ChecksView
                key={openCount}
                title={shown.title}
                options={shown.options}
                selected={shown.selected}
                searchPlaceholder={shown.searchPlaceholder}
                allowCreate={shown.allowCreate}
                emptyLabel={shown.emptyLabel}
                onSave={done(shown.onSave)}
              />
            ) : null}
          </Tray.View>
          <Tray.View name='date' style={styles.shrink}>
            {shown?.kind === 'date' ? (
              <DateView
                key={openCount}
                title={shown.title}
                mode='date'
                valueMs={shown.valueMs}
                onSave={done(shown.onSave)}
                onClear={() => done(shown.onSave)(null)}
              />
            ) : null}
          </Tray.View>
        </Tray.Body>
      </Tray.Content>
    </Tray.Root>
  );
}

/** Free text, focused on arrival; Save saves and closes. */
function TextView({
  edit,
  onClose,
}: {
  edit: Extract<FieldEdit, { kind: 'text' }>;
  onClose: () => void;
}): ReactElement {
  const placeholderColor = colorOf(useCSSVariable('--color-spaces-muted'));
  const inputRef = useRef<TextInputInstance>(null);
  const [text, setText] = useState(edit.value);

  // One frame after mounting, as the card is still morphing into this view.
  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return (): void => cancelAnimationFrame(frame);
  }, []);

  const save = (): void => {
    edit.onSave(text.trim());
    onClose();
  };

  return (
    <TrayList
      title={edit.title}
      {...(edit.note ? { note: edit.note } : {})}
      footer={
        <PillButton
          label={edit.saveLabel}
          disabled={edit.requireText === true && !text.trim()}
          onPress={save}
        />
      }
    >
      <TextInput
        ref={inputRef}
        value={text}
        onChangeText={setText}
        placeholder={edit.placeholder}
        placeholderTextColor={placeholderColor}
        accessibilityLabel={edit.title}
        multiline={!edit.numeric}
        keyboardType={edit.numeric ? 'numeric' : 'default'}
        className='rounded-field bg-spaces-surface px-4 py-3 text-body font-spaces-normal text-spaces-foreground'
        style={styles.textInput}
      />
    </TrayList>
  );
}

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  textInput: { minHeight: 48, maxHeight: 160 },
});
