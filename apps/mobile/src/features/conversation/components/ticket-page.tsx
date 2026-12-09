import * as Clipboard from 'expo-clipboard';
import { FormFieldType } from '@xyne/shared';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, Hash, Link } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import { XyneAIStarIcon } from '@/src/components/icons';
import { SafeAreaView } from '@/src/components/ui/safe-area-view';
import {
  ChatThread,
  type ChatThreadProps,
} from '@/src/features/chat/v2/components/chat/chat-thread';
import { MONO_FONT } from '@/src/features/chat/v2/components/conversation-composer/utils/markdownStyle';
import { PillButton } from '@/src/features/channels/components/section-tray-parts';
import {
  jsonToStringArray,
  normalizeBooleanSaveValue,
  stripUserPrefix,
} from '@/src/features/xyne-desks/detail/custom-fields/form-field-helpers';
import { useJoinableChannel } from '@/src/hooks/useJoinableChannel';
import { TicketTabPager } from '@/src/screens/ticket-details/ticket-tab-pager';
import {
  useTicketDetailsController,
  type TicketDetailsController,
  type TicketDetailsScreenProps,
} from '@/src/screens/ticket-details/use-ticket-details-controller';
import { SegmentedControl } from '@/src/ui/segmented-control';
import { getUserDisplayName } from '@/src/utils/channel-utils';
import { formatCountLabel } from '@/src/utils/countLabel';
import { haptics } from '@/src/utils/haptics';
import { showMessageToast } from '@/src/utils/toast';

import {
  CONVERSATION_HEADER_BUTTON_ICON_SIZE,
  CONVERSATION_HEADER_BUTTON_SIZE,
} from '../constants/conversation';
import { PRESSED_OPACITY } from '../constants/interaction';
import {
  TICKET_PAGE_BAR_HEIGHT,
  TICKET_PAGE_BAR_PADDING_X,
  TICKET_PAGE_BUTTON_ICON_SIZE,
  TICKET_PAGE_CHANNEL_GAP,
  TICKET_PAGE_CHANNEL_HEIGHT,
  TICKET_PAGE_CHANNEL_ICON_SIZE,
  TICKET_PAGE_CHANNEL_PADDING_X,
  TICKET_PAGE_CHANNEL_RADIUS,
  TICKET_PAGE_FACE_RADIUS,
  TICKET_PAGE_FACE_SIZE,
  TICKET_PAGE_HEADING_GAP,
  TICKET_PAGE_LABEL_WIDTH,
  TICKET_PAGE_PADDING_TOP,
  TICKET_PAGE_PADDING_X,
  TICKET_PAGE_PILL_HEIGHT,
  TICKET_PAGE_PILL_PADDING_X,
  TICKET_PAGE_ROW_GAP,
  TICKET_PAGE_ROW_HEIGHT,
  TICKET_PAGE_SECTION_GAP,
  TICKET_PAGE_TABS_PADDING_BOTTOM,
  TICKET_PAGE_TABS_WIDTH,
  TICKET_PAGE_TITLE_GAP,
  TICKET_PAGE_VALUE_GAP,
  TICKET_PAGE_WRAP_PADDING_Y,
} from '../constants/ticket-page';
import { useTicketCustomFields, type TicketCustomField } from '../hooks/use-ticket-custom-fields';
import {
  customDateSaveValue,
  customDateValue,
  customFieldEditor,
  dueDateLabel,
  etaNotes,
  planningRiskNotice,
  ticketPriorityMark,
  ticketStatusGlyph,
} from '../model/ticket-card';
import { colorOf } from '../model/token-color';
import { CONVERSATION_TICKET_SKIN } from '../skin';
import { ConversationPaletteProvider } from './conversation-palette';
import { IconButton } from './icon-button';
import { PersonFace } from './person-face';
import { PriorityBars, StatusGlyph } from './cards/ticket-card';
import { FieldEditTray, openView, TicketEditTray, type FieldEdit } from './trays/ticket-edit-tray';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'thread', label: 'Thread' },
] as const;

/**
 * The ticket route under `ui.conversation`: the ticket screen's controller
 * drawn as the ticket page, its Thread tab in the conversation look.
 */
export function TicketPageScreen({
  targetMessageId,
  from,
  openStartedAtMs,
  chatOpenAttemptId,
  ...route
}: TicketDetailsScreenProps): ReactElement {
  const router = useRouter();
  const ticket = useTicketDetailsController(route);
  return (
    <TicketPage
      ticket={ticket}
      onOpenChannel={id =>
        router.dismissTo({ pathname: '/chat/[channelId]', params: { channelId: id } })
      }
      thread={
        <TicketThread
          channelId={ticket.channelId}
          threadId={ticket.conversationId}
          composerInsetMode='screen'
          parentTicketMd={ticket.parentTicketMd}
          parentTicketId={ticket.effectiveTicketId}
          onParentTicketPress={ticket.handleParentTicketPress}
          {...(targetMessageId ? { messageId: targetMessageId } : {})}
          {...(from ? { from } : {})}
          {...(openStartedAtMs !== undefined ? { openStartedAtMs } : {})}
          {...(chatOpenAttemptId ? { chatOpenAttemptId } : {})}
          hideHeader
        />
      }
    />
  );
}

type TicketPageProps = {
  ticket: TicketDetailsController;
  onOpenChannel: (channelId: string) => void;
  /** The ticket's thread. */
  thread: ReactNode;
};

/**
 * The ticket page: a top bar with back, the ticket number
 * (tap to copy), Ask AI and Copy link, an Overview / Thread pill with the
 * thread's unread count, and the two pages under it, swiped between as on
 * the classic screen.
 */
function TicketPage({ ticket, onOpenChannel, thread }: TicketPageProps): ReactElement {
  const foreground = colorOf(useCSSVariable('--color-spaces-foreground'));
  const [fieldEdit, setFieldEdit] = useState<FieldEdit | null>(null);
  const { activeTab, setActiveTab, ticketShortId, threadUnreadCount } = ticket;

  const copyNumber = (): void => {
    void Clipboard.setStringAsync(ticketShortId)
      .then(() => showMessageToast('Ticket ID copied', 'success'))
      .catch(() => showMessageToast('Unable to copy', 'error'));
  };

  return (
    <View className='flex-1 bg-spaces-background'>
      <SafeAreaView style={styles.fill} edges={['top']}>
        <View className='flex-row items-center' style={styles.bar}>
          <IconButton
            label='Back'
            size={CONVERSATION_HEADER_BUTTON_SIZE}
            onPress={ticket.handleBack}
          >
            <ChevronLeft size={TICKET_PAGE_BUTTON_ICON_SIZE} color={foreground} />
          </IconButton>
          {/* As wide as the right pair, so the number stays centred. */}
          <View style={styles.button} />
          <Pressable
            accessibilityRole='button'
            accessibilityLabel={`Ticket ${ticketShortId}`}
            accessibilityHint='Copies the ticket ID'
            disabled={ticketShortId === '—'}
            onPress={copyNumber}
            className='min-w-0 flex-1 items-center'
          >
            <Text
              className='text-[14px] leading-5 text-spaces-subtle'
              style={styles.number}
              numberOfLines={1}
            >
              {ticketShortId}
            </Text>
          </Pressable>
          <IconButton
            label='Ask AI'
            size={CONVERSATION_HEADER_BUTTON_SIZE}
            disabled={!ticket.conversationId}
            onPress={ticket.handleAskAI}
          >
            <XyneAIStarIcon size={CONVERSATION_HEADER_BUTTON_ICON_SIZE} />
          </IconButton>
          <IconButton
            label='Copy ticket link'
            size={CONVERSATION_HEADER_BUTTON_SIZE}
            disabled={!ticket.ticketShareLink}
            onPress={ticket.handleCopyTicketLink}
          >
            <Link size={CONVERSATION_HEADER_BUTTON_ICON_SIZE} color={foreground} />
          </IconButton>
        </View>
        <View className='items-center' style={styles.tabs}>
          <View style={styles.tabsTrack}>
            <SegmentedControl
              options={TABS}
              value={activeTab}
              onValueChange={setActiveTab}
              accessibilityLabel='Ticket sections'
            />
            {threadUnreadCount > 0 ? (
              <View pointerEvents='box-none' style={styles.badgeSlot}>
                <View
                  accessible
                  accessibilityLabel={`${threadUnreadCount} unread in the thread`}
                  className='items-center justify-center rounded-full bg-spaces-accent'
                  style={styles.badge}
                >
                  <Text className='text-[11px] font-semibold leading-[14px] text-spaces-accent-foreground'>
                    {formatCountLabel(threadUnreadCount)}
                  </Text>
                </View>
              </View>
            ) : null}
          </View>
        </View>
        <TicketTabPager
          activeTab={activeTab}
          onTabChange={setActiveTab}
          overview={
            <TicketOverview
              ticket={ticket}
              onOpenChannel={onOpenChannel}
              isEditing={fieldEdit !== null}
              onEditField={setFieldEdit}
            />
          }
          thread={thread}
        />
      </SafeAreaView>
      <TicketEditTray ticket={ticket} />
      <FieldEditTray edit={fieldEdit} onClose={() => setFieldEdit(null)} />
    </View>
  );
}

/**
 * The ticket's Thread tab in the conversation look: the classic screen's
 * `ChatThread` with the thread screen's rows, jump arrow, hold menu (its
 * Android modal, as the tab pager clips) and typing bar.
 */
function TicketThread(props: ChatThreadProps): ReactElement {
  const { shouldShowJoinChannel } = useJoinableChannel(props.channelId);
  return (
    <ConversationPaletteProvider canReact={!shouldShowJoinChannel}>
      <ChatThread {...props} skin={CONVERSATION_TICKET_SKIN} />
    </ConversationPaletteProvider>
  );
}

type TicketOverviewProps = {
  ticket: TicketDetailsController;
  onOpenChannel: (channelId: string) => void;
  /** A custom field or note is being edited in the page's own tray. */
  isEditing: boolean;
  onEditField: (edit: FieldEdit) => void;
};

/**
 * The overview: the title, the property rows, Description, the board's
 * fields and Talked about in. The title and description edit in place; a
 * row edits its field in a tray. Once the ticket has loaded, an editable row
 * shows even when empty so it can be set; an empty read-only one is left out.
 */
function TicketOverview({
  ticket,
  onOpenChannel,
  isEditing,
  onEditField,
}: TicketOverviewProps): ReactElement {
  const insets = useSafeAreaInsets();
  const subtle = colorOf(useCSSVariable('--color-spaces-subtle'));
  const { editors, assigneeRef, assigneeUserId, etaManagementView } = ticket;
  const now = new Date();
  // The ticket's own row: the editors need it to save.
  const loaded = Boolean(ticket.ticket);
  const priorityMark = ticketPriorityMark(ticket.selectedPriority);
  const due = dueDateLabel(ticket.etaMs, now);
  const stageDue = dueDateLabel(ticket.statusDeadlineMs, now);
  const created = dueDateLabel(ticket.createdAtMs, now);
  const notes = etaNotes(etaManagementView);
  const riskNotice = planningRiskNotice(etaManagementView);
  const assigneeName = assigneeRef ? ticket.assigneeDisplayName : null;
  const createdBy = ticket.reporter?.name ?? null;
  const createdById = ticket.ticket?.createdBy ?? null;
  const groupName = ticket.ticketUserGroupId ? ticket.userGroupDisplayName : null;
  // One field at a time: a second row tapped while a tray opens is ignored.
  const edit = (open: () => void) => (): void => {
    if (openView(editors) === null && !isEditing) open();
  };
  const editField = (fieldEdit: FieldEdit): (() => void) => edit(() => onEditField(fieldEdit));

  return (
    <KeyboardAwareScrollView
      style={styles.fill}
      keyboardShouldPersistTaps='handled'
      bottomOffset={72}
      // Closing an inline editor dismisses the keyboard; keep the scroll where it is.
      disableScrollOnKeyboardHide
      contentContainerStyle={[styles.overview, { paddingBottom: Math.max(insets.bottom, 16) }]}
    >
      <View style={styles.title}>
        <InlineEdit
          label='Title'
          value={ticket.title}
          placeholder='Untitled ticket'
          editable={loaded}
          onSave={ticket.handleSaveTitle}
          textClassName='text-[24px] font-semibold leading-[30px] tracking-[-0.72px] text-spaces-foreground'
          isHeader
        />
      </View>

      {loaded ? (
        <PropertyRow
          label='Status'
          value={ticket.statusLabel}
          hint='Change status'
          onPress={edit(editors.handleOpenStatusPicker)}
        >
          <StatusGlyph glyph={ticketStatusGlyph(ticket.ticketStatusV2)} />
          <ValueText>{ticket.statusLabel}</ValueText>
        </PropertyRow>
      ) : null}
      {priorityMark || loaded ? (
        <PropertyRow
          label='Priority'
          value={priorityMark?.label ?? 'None'}
          hint='Change priority'
          onPress={edit(editors.handleOpenPriorityPicker)}
        >
          {priorityMark ? <PriorityBars priority={priorityMark} /> : null}
          <ValueText empty={!priorityMark}>{priorityMark?.label ?? 'None'}</ValueText>
        </PropertyRow>
      ) : null}
      {assigneeName || loaded ? (
        <PropertyRow
          label='Assignee'
          value={assigneeName ?? 'Unassigned'}
          hint='Change assignee'
          onPress={edit(editors.handleOpenAssigneePicker)}
          busy={editors.isAssigneeUpdating}
        >
          {assigneeUserId ? (
            <PersonFace
              userId={assigneeUserId}
              size={TICKET_PAGE_FACE_SIZE}
              radius={TICKET_PAGE_FACE_RADIUS}
            />
          ) : null}
          <ValueText empty={!assigneeName}>{assigneeName ?? 'Unassigned'}</ValueText>
        </PropertyRow>
      ) : null}
      {due || loaded ? (
        <PropertyRow
          label='Due'
          value={!due ? 'None' : ticket.isDueDateOverdue ? `${due}, overdue` : due}
          hint='Change due date'
          onPress={edit(editors.handleOpenDueDatePicker)}
        >
          <ValueText empty={!due} overdue={ticket.isDueDateOverdue}>
            {due || 'None'}
          </ValueText>
        </PropertyRow>
      ) : null}
      {notes.length > 0 ? (
        <View className='flex-row flex-wrap' style={[styles.underValue, styles.values]}>
          {notes.map(note => (
            <View
              key={note.label}
              className='justify-center rounded-full bg-spaces-surface'
              style={styles.pill}
            >
              <Text
                className={`text-[12px] font-medium leading-4 ${note.tone === 'warning' ? 'text-spaces-warning' : 'text-spaces-muted'}`}
                numberOfLines={1}
              >
                {note.label}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {riskNotice ? (
        <View className='rounded-2xl bg-spaces-surface' style={[styles.underValue, styles.notice]}>
          <Text className='text-[14px] leading-5 text-spaces-foreground'>{riskNotice}</Text>
          <Pressable
            accessibilityRole='button'
            accessibilityLabel='Acknowledge planning risk'
            onPress={editField({
              kind: 'text',
              title: 'Acknowledge planning risk',
              note: riskNotice,
              value: '',
              placeholder: 'Reason for keeping the current dates',
              saveLabel: 'Confirm',
              requireText: true,
              // Closes on tap; a failed acknowledge toasts (runTicketMutation).
              onSave: reason => void editors.handleAcknowledgeEtaRisk(reason),
            })}
            style={({ pressed }) => [styles.noticeAction, pressed && styles.pressed]}
          >
            <Text className='text-[14px] font-medium leading-5 text-spaces-accent'>
              Acknowledge
            </Text>
          </Pressable>
        </View>
      ) : null}
      {ticket.showStatusDeadline ? (
        <PropertyRow
          label='Stage due'
          value={
            !stageDue ? 'None' : ticket.isStatusDeadlineOverdue ? `${stageDue}, overdue` : stageDue
          }
          hint='Change stage deadline'
          onPress={edit(editors.handleOpenStatusDeadlinePicker)}
        >
          <ValueText empty={!stageDue} overdue={ticket.isStatusDeadlineOverdue}>
            {stageDue || 'None'}
          </ValueText>
        </PropertyRow>
      ) : null}
      {ticket.labels.length > 0 || loaded ? (
        <PropertyRow
          label='Labels'
          value={ticket.labels.join(', ') || 'None'}
          hint='Change labels'
          onPress={edit(editors.handleOpenLabelsPicker)}
          wrap
        >
          {ticket.labels.length === 0 ? <ValueText empty>None</ValueText> : null}
          {ticket.labels.map(label => (
            <View
              key={label}
              className='justify-center rounded-full bg-spaces-surface'
              style={styles.pill}
            >
              <Text
                className='text-[12px] font-medium leading-4 text-spaces-foreground'
                numberOfLines={1}
              >
                {label}
              </Text>
            </View>
          ))}
        </PropertyRow>
      ) : null}
      {ticket.selectedTicketType || loaded ? (
        <PropertyRow
          label='Type'
          value={ticket.selectedTicketType ?? 'None'}
          hint='Change type'
          onPress={edit(editors.handleOpenTypePicker)}
        >
          <ValueText empty={!ticket.selectedTicketType}>
            {ticket.selectedTicketType ?? 'None'}
          </ValueText>
        </PropertyRow>
      ) : null}
      {ticket.rawProjectName ? (
        <PropertyRow label='Project' value={ticket.rawProjectName}>
          <ValueText>{ticket.rawProjectName}</ValueText>
        </PropertyRow>
      ) : null}
      {ticket.boardOnlyName || loaded ? (
        <PropertyRow
          label='Board'
          value={ticket.boardOnlyName ?? 'None'}
          hint='Change board'
          onPress={edit(editors.handleOpenBoardPicker)}
        >
          <ValueText empty={!ticket.boardOnlyName}>{ticket.boardOnlyName ?? 'None'}</ValueText>
        </PropertyRow>
      ) : null}
      {groupName || loaded ? (
        <PropertyRow
          label='User group'
          value={groupName ?? 'None'}
          hint='Change user group'
          onPress={edit(editors.handleOpenUserGroupPicker)}
          busy={editors.isUserGroupUpdating}
        >
          <ValueText empty={!groupName}>{groupName ?? 'None'}</ValueText>
        </PropertyRow>
      ) : null}
      {createdBy ? (
        <PropertyRow label='Created by' value={createdBy}>
          {createdById ? (
            <PersonFace
              userId={createdById}
              size={TICKET_PAGE_FACE_SIZE}
              radius={TICKET_PAGE_FACE_RADIUS}
            />
          ) : null}
          <ValueText>{createdBy}</ValueText>
        </PropertyRow>
      ) : null}
      {created ? (
        <PropertyRow label='Created' value={created}>
          <ValueText>{created}</ValueText>
        </PropertyRow>
      ) : null}

      {ticket.descriptionText || loaded ? (
        <>
          <Heading>Description</Heading>
          <InlineEdit
            label='Description'
            value={ticket.descriptionText ?? ''}
            placeholder='Add a description'
            editable={loaded}
            onSave={ticket.handleSaveDescription}
            textClassName='text-[16px] leading-[22px] text-spaces-foreground'
            multiline
          />
        </>
      ) : null}

      {loaded ? <CustomFields ticket={ticket} editField={editField} /> : null}

      {ticket.channel ? (
        <>
          <Heading>Talked about in</Heading>
          <Pressable
            accessibilityRole='button'
            accessibilityLabel={`Open ${ticket.channelDisplayName}`}
            onPressIn={() => void haptics.buttonTap()}
            onPress={() => onOpenChannel(ticket.channelId)}
            className='flex-row items-center bg-spaces-surface'
            style={({ pressed }) => [styles.channel, pressed && styles.pressed]}
          >
            <Hash size={TICKET_PAGE_CHANNEL_ICON_SIZE} color={subtle} />
            <Text
              className='min-w-0 flex-1 text-[16px] leading-[22px] text-spaces-foreground'
              numberOfLines={1}
            >
              {ticket.channelDisplayName}
            </Text>
            <ChevronRight size={TICKET_PAGE_CHANNEL_ICON_SIZE} color={subtle} />
          </Pressable>
        </>
      ) : null}
    </KeyboardAwareScrollView>
  );
}

/**
 * The board's custom fields as property rows (the classic Fields section):
 * read-only when the ticket is archived, empty ones behind a toggle, and
 * values from fields the board no longer defines.
 */
function CustomFields({
  ticket,
  editField,
}: {
  ticket: TicketDetailsController;
  editField: (edit: FieldEdit) => () => void;
}): ReactElement | null {
  const { fields, users, leftovers, isEmpty, emptyCount, hasEmptyToggle, showEmpty, toggleEmpty } =
    useTicketCustomFields({
      ticketId: ticket.effectiveTicketId,
      boardId: ticket.selectedBoardId,
      workspaceId: ticket.workspaceId,
    });
  if (isEmpty) return null;

  const people = users.map(user => ({
    value: user.id,
    label: getUserDisplayName(user),
    leading: (
      <PersonFace userId={user.id} size={TICKET_PAGE_FACE_SIZE} radius={TICKET_PAGE_FACE_RADIUS} />
    ),
  }));

  return (
    <>
      <Heading>Fields</Heading>
      {ticket.isArchived ? (
        <Text className='pb-2 text-[14px] leading-5 text-spaces-muted'>
          Read-only, as this ticket is archived
        </Text>
      ) : null}
      {fields.map(field => (
        <PropertyRow
          key={field.key}
          label={field.name}
          value={field.label || 'None'}
          hint={`Change ${field.name}`}
          {...(ticket.isArchived ? {} : { onPress: editField(fieldEditOf(field, people)) })}
        >
          <ValueText empty={!field.label}>{field.label || 'None'}</ValueText>
        </PropertyRow>
      ))}
      {leftovers.map(field => (
        <PropertyRow
          key={field.key}
          label={field.name}
          labelNote='No longer on this board'
          value={field.value}
        >
          <ValueText>{field.value}</ValueText>
        </PropertyRow>
      ))}
      {hasEmptyToggle ? (
        <Pressable
          accessibilityRole='button'
          onPress={toggleEmpty}
          className='justify-center self-start'
          style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}
        >
          <Text className='text-[14px] font-medium leading-5 text-spaces-muted'>
            {showEmpty
              ? 'Hide empty fields'
              : `Show ${emptyCount} empty field${emptyCount === 1 ? '' : 's'}`}
          </Text>
        </Pressable>
      ) : null}
    </>
  );
}

type Person = { value: string; label: string; leading: ReactNode };

/** The tray edit for a custom field, as the classic field editor picks its sheet. */
function fieldEditOf(field: TicketCustomField, people: readonly Person[]): FieldEdit {
  const { name: title, raw, save } = field;
  const options = (field.options ?? []).map(value => ({ value, label: value }));
  switch (customFieldEditor(field.type)) {
    case 'boolean':
      return {
        kind: 'choice',
        title,
        options: [
          { value: 'true', label: 'Yes' },
          { value: 'false', label: 'No' },
        ],
        selected: normalizeBooleanSaveValue(field.label),
        onSave: value => save([value]),
      };
    case 'single':
      return {
        kind: 'choice',
        title,
        options,
        selected: field.label || null,
        onSave: value => save([value]),
        ...(options.length > 8 ? { searchPlaceholder: 'Search' } : {}),
      };
    case 'multi': {
      const selected = jsonToStringArray(raw);
      return {
        kind: 'checks',
        title,
        options,
        selected,
        searchPlaceholder: options.length > 0 ? 'Search' : 'Search or add',
        allowCreate: options.length === 0,
        emptyLabel: 'No options',
        onSave: save,
      };
    }
    case 'user':
      return {
        kind: 'checks',
        title,
        options: people,
        selected: jsonToStringArray(raw).map(stripUserPrefix),
        searchPlaceholder: 'Search people',
        allowCreate: false,
        emptyLabel: 'No people found',
        onSave: save,
      };
    case 'date':
      return {
        kind: 'date',
        title,
        valueMs: customDateValue(raw),
        onSave: ms => save(customDateSaveValue(ms)),
      };
    default:
      return {
        kind: 'text',
        title,
        value: field.label,
        placeholder: 'Empty',
        numeric: field.type === FormFieldType.NUMBER,
        saveLabel: 'Save',
        onSave: text => save(text ? [text] : []),
      };
  }
}

/**
 * Text that edits in place (the classic title and description): tapped, it
 * becomes a field with Cancel and Save under it; an empty or unchanged save
 * changes nothing (the controller's guard).
 */
function InlineEdit({
  label,
  value,
  placeholder,
  editable,
  onSave,
  textClassName,
  multiline = false,
  isHeader = false,
}: {
  label: string;
  value: string;
  placeholder: string;
  editable: boolean;
  onSave: (next: string) => void;
  textClassName: string;
  multiline?: boolean;
  isHeader?: boolean;
}): ReactElement {
  // The draft while editing; null when showing the text.
  const [draft, setDraft] = useState<string | null>(null);

  if (draft !== null) {
    return (
      <InlineEditField
        label={label}
        draft={draft}
        placeholder={placeholder}
        multiline={multiline}
        textClassName={textClassName}
        onChange={setDraft}
        onCancel={() => setDraft(null)}
        onSave={() => {
          onSave(draft);
          setDraft(null);
        }}
      />
    );
  }

  return (
    <Pressable
      accessibilityRole={isHeader ? 'header' : 'button'}
      accessibilityLabel={value || `${label}, empty`}
      {...(editable ? { accessibilityHint: `Edit ${label.toLowerCase()}` } : {})}
      disabled={!editable}
      onPress={() => setDraft(value)}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <Text className={value ? textClassName : `${textClassName} text-spaces-subtle`}>
        {value || placeholder}
      </Text>
    </Pressable>
  );
}

/** The editing half of `InlineEdit`, focused as it mounts. */
function InlineEditField({
  label,
  draft,
  placeholder,
  multiline,
  textClassName,
  onChange,
  onCancel,
  onSave,
}: {
  label: string;
  draft: string;
  placeholder: string;
  multiline: boolean;
  textClassName: string;
  onChange: (next: string) => void;
  onCancel: () => void;
  onSave: () => void;
}): ReactElement {
  const placeholderColor = colorOf(useCSSVariable('--color-spaces-subtle'));
  const inputRef = useRef<TextInput>(null);

  // A frame after mounting rather than `autoFocus` (jsx-a11y/no-autofocus).
  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return (): void => cancelAnimationFrame(frame);
  }, []);

  return (
    <View style={styles.inlineEdit}>
      <TextInput
        ref={inputRef}
        value={draft}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={placeholderColor}
        accessibilityLabel={label}
        multiline={multiline}
        {...(multiline ? {} : { returnKeyType: 'done' as const, onSubmitEditing: onSave })}
        className={`rounded-2xl bg-spaces-surface px-3 py-2 ${textClassName}`}
      />
      <View className='flex-row' style={styles.inlineActions}>
        <View style={styles.fill}>
          <PillButton label='Cancel' tone='neutral' onPress={onCancel} />
        </View>
        <View style={styles.fill}>
          <PillButton label='Save' onPress={onSave} />
        </View>
      </View>
    </View>
  );
}

type PropertyRowProps = {
  label: string;
  /** A muted line under the label. */
  labelNote?: string;
  /** What a screen reader hears after the label. */
  value: string;
  /** Lets the values run onto more lines (the label pills), padded to keep each line's air. */
  wrap?: boolean;
  /** Makes the row a button that edits its field; read-only rows leave it out. */
  onPress?: () => void;
  /** What pressing does, for a screen reader: "Change status". */
  hint?: string;
  /** The field is saving: dimmed and not pressable, as the classic row. */
  busy?: boolean;
  children: ReactNode;
};

function PropertyRow({
  label,
  labelNote,
  value,
  wrap = false,
  onPress,
  hint,
  busy = false,
  children,
}: PropertyRowProps): ReactElement {
  const rowStyle = wrap || labelNote ? styles.wrapRow : styles.row;
  const content = (
    <>
      <View style={styles.label}>
        <Text className='text-[14px] leading-5 text-spaces-muted'>{label}</Text>
        {labelNote ? (
          <Text className='text-[12px] leading-4 text-spaces-subtle'>{labelNote}</Text>
        ) : null}
      </View>
      <View
        className={`min-w-0 flex-1 flex-row items-center${wrap ? ' flex-wrap' : ''}`}
        style={styles.values}
      >
        {children}
      </View>
    </>
  );

  if (!onPress) {
    return (
      <View
        accessible
        accessibilityLabel={`${label}, ${value}`}
        className='flex-row items-center'
        style={rowStyle}
      >
        {content}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={`${label}, ${value}`}
      accessibilityHint={hint}
      accessibilityState={{ disabled: busy, busy }}
      disabled={busy}
      onPress={onPress}
      className='flex-row items-center'
      style={({ pressed }) => [rowStyle, (pressed || busy) && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

function ValueText({
  empty = false,
  overdue = false,
  children,
}: {
  /** A placeholder for an unset field ("None"), in the lowest text colour. */
  empty?: boolean;
  overdue?: boolean;
  children: string;
}): ReactElement {
  const tone = empty
    ? 'text-spaces-subtle'
    : overdue
      ? 'text-spaces-negative'
      : 'text-spaces-foreground';
  return (
    <Text className={`min-w-0 shrink text-[16px] leading-[22px] ${tone}`} numberOfLines={1}>
      {children}
    </Text>
  );
}

function Heading({ children }: { children: string }): ReactElement {
  return (
    <Text
      accessibilityRole='header'
      className='text-[14px] font-medium leading-[18px] text-spaces-muted'
      style={styles.heading}
    >
      {children}
    </Text>
  );
}

/** The thread segment's right end inside the 200 pill: the badge sits 8 in from it. */
const BADGE_SIZE = 18;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: {
    height: TICKET_PAGE_BAR_HEIGHT,
    paddingHorizontal: TICKET_PAGE_BAR_PADDING_X,
    columnGap: 4,
  },
  button: { width: CONVERSATION_HEADER_BUTTON_SIZE, height: CONVERSATION_HEADER_BUTTON_SIZE },
  number: { fontFamily: MONO_FONT },
  tabs: { paddingBottom: TICKET_PAGE_TABS_PADDING_BOTTOM },
  tabsTrack: { width: TICKET_PAGE_TABS_WIDTH },
  badgeSlot: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 8,
    justifyContent: 'center',
  },
  badge: { minWidth: BADGE_SIZE, height: BADGE_SIZE, paddingHorizontal: 5 },
  overview: { paddingTop: TICKET_PAGE_PADDING_TOP, paddingHorizontal: TICKET_PAGE_PADDING_X },
  title: { marginBottom: TICKET_PAGE_TITLE_GAP },
  row: { minHeight: TICKET_PAGE_ROW_HEIGHT, columnGap: TICKET_PAGE_ROW_GAP },
  wrapRow: {
    minHeight: TICKET_PAGE_ROW_HEIGHT,
    paddingVertical: TICKET_PAGE_WRAP_PADDING_Y,
    columnGap: TICKET_PAGE_ROW_GAP,
  },
  label: { width: TICKET_PAGE_LABEL_WIDTH },
  values: { gap: TICKET_PAGE_VALUE_GAP },
  /** Lines up with the values, under the row they belong to. */
  underValue: {
    marginLeft: TICKET_PAGE_LABEL_WIDTH + TICKET_PAGE_ROW_GAP,
    marginBottom: TICKET_PAGE_VALUE_GAP,
  },
  notice: { padding: TICKET_PAGE_CHANNEL_PADDING_X, rowGap: TICKET_PAGE_VALUE_GAP },
  noticeAction: { alignSelf: 'flex-start' },
  pill: {
    maxWidth: '100%',
    height: TICKET_PAGE_PILL_HEIGHT,
    paddingHorizontal: TICKET_PAGE_PILL_PADDING_X,
  },
  heading: { marginTop: TICKET_PAGE_SECTION_GAP, marginBottom: TICKET_PAGE_HEADING_GAP },
  toggle: { minHeight: TICKET_PAGE_ROW_HEIGHT },
  inlineEdit: { rowGap: TICKET_PAGE_VALUE_GAP },
  inlineActions: { columnGap: TICKET_PAGE_VALUE_GAP },
  channel: {
    height: TICKET_PAGE_CHANNEL_HEIGHT,
    borderRadius: TICKET_PAGE_CHANNEL_RADIUS,
    paddingHorizontal: TICKET_PAGE_CHANNEL_PADDING_X,
    columnGap: TICKET_PAGE_CHANNEL_GAP,
  },
  pressed: { opacity: PRESSED_OPACITY },
});
