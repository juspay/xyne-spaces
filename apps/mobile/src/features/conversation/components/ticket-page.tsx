import { type ReactElement, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, Hash } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import { SafeAreaView } from '@/src/components/ui/safe-area-view';
import {
  ChatThread,
  type ChatThreadProps,
} from '@/src/features/chat/v2/components/chat/chat-thread';
import { MONO_FONT } from '@/src/features/chat/v2/components/conversation-composer/utils/markdownStyle';
import { useJoinableChannel } from '@/src/hooks/useJoinableChannel';
import { TicketTabPager, type TicketTab } from '@/src/screens/ticket-details/ticket-tab-pager';
import { SegmentedControl } from '@/src/ui/segmented-control';
import { haptics } from '@/src/utils/haptics';

import {
  PRESSED_OPACITY,
  ROOM_HEADER_BUTTON_SIZE,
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
} from '../constants';
import { dueDateLabel, ticketPriorityMark, ticketStatusGlyph } from '../model/ticket-card';
import { colorOf } from '../model/token-color';
import { getThreadTypingBarMinimumHeight } from '../model/typing-bar';
import { CONVERSATION_RENDERERS } from '../renderers';
import { ConversationPaletteProvider } from './conversation-palette';
import { ThreadCardHoldMenu } from './hold-menu';
import { IconButton } from './icon-button';
import { ConversationJumpArrow } from './jump-arrow';
import { PersonFace } from './person-face';
import { ThreadTypingBar } from './room-typing-bar';
import { PriorityBars, StatusGlyph } from './ticket-card';
import { openView, TicketEditTray, type TicketEditTrayProps } from './ticket-edit-tray';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'thread', label: 'Thread' },
] as const;

type TicketPageProps = {
  number: string;
  title: string;
  /** Null until the ticket's own row has loaded, so the ring never guesses beside a default word. */
  statusLabel: string | null;
  statusV2: string;
  priority: string | null;
  /** Null when the ticket is unassigned; the face only for a person, not a group. */
  assignee: { name: string; userId: string | null } | null;
  etaMs: number | null;
  isOverdue: boolean;
  project: string | null;
  labels: readonly string[];
  createdBy: string | null;
  description: string | null;
  channel: { id: string; name: string } | null;
  activeTab: TicketTab;
  onTabChange: (tab: TicketTab) => void;
  onBack: () => void;
  onOpenChannel: (channelId: string) => void;
  /** What the rows edit, and the classic editors that save it; the page adds what it already has. */
  edit: Omit<TicketEditTrayProps, 'selectedPriority' | 'etaMs' | 'assigneeUserId' | 'isUnassigned'>;
  /** The ticket's thread, as the classic ticket screen draws it. */
  thread: ReactNode;
};

/**
 * The ticket page under `ui.conversation` (Figma 1927:26002): a top bar with
 * back and the ticket number, an Overview / Thread pill, and the two
 * pages under it, swiped between as on the classic screen. The overview has
 * the ticket's properties, its description and the channel it is talked about
 * in; tapping Status, Priority, Assignee, Due or Labels edits it in a tray.
 */
export function TicketPage({
  number,
  activeTab,
  onTabChange,
  onBack,
  thread,
  edit,
  ...overview
}: TicketPageProps): ReactElement {
  const foreground = colorOf(useCSSVariable('--color-spaces-foreground'));

  return (
    <View className='flex-1 bg-spaces-background'>
      <SafeAreaView style={styles.fill} edges={['top']}>
        <View className='flex-row items-center justify-between' style={styles.bar}>
          <IconButton label='Back' size={ROOM_HEADER_BUTTON_SIZE} onPress={onBack}>
            <ChevronLeft size={TICKET_PAGE_BUTTON_ICON_SIZE} color={foreground} />
          </IconButton>
          <Text
            className='min-w-0 shrink text-[14px] leading-5 text-spaces-subtle'
            style={styles.number}
            numberOfLines={1}
          >
            {number}
          </Text>
          {/* No overflow menu yet; keeps the number centred. */}
          <View style={styles.button} />
        </View>
        <View className='items-center' style={styles.tabs}>
          <View style={styles.tabsTrack}>
            <SegmentedControl
              options={TABS}
              value={activeTab}
              onValueChange={onTabChange}
              accessibilityLabel='Ticket sections'
            />
          </View>
        </View>
        <TicketTabPager
          activeTab={activeTab}
          onTabChange={onTabChange}
          overview={<TicketOverview {...overview} editors={edit.editors} />}
          thread={thread}
        />
      </SafeAreaView>
      <TicketEditTray
        {...edit}
        selectedPriority={overview.priority}
        etaMs={overview.etaMs}
        assigneeUserId={overview.assignee?.userId ?? null}
        isUnassigned={overview.assignee === null}
      />
    </View>
  );
}

/**
 * The ticket's Thread tab in the conversation look: the classic screen's
 * `ChatThread` with the thread card's rows, jump arrow and hold menu (its
 * Android modal, as the tab pager clips like the card) and its typing bar,
 * which on this full screen keeps clear of the home indicator.
 */
export function TicketThread(props: ChatThreadProps): ReactElement {
  const { shouldShowJoinChannel } = useJoinableChannel(props.channelId);
  return (
    <ConversationPaletteProvider canReact={!shouldShowJoinChannel}>
      <ChatThread
        {...props}
        renderers={CONVERSATION_RENDERERS}
        surfaceClassName='bg-spaces-background'
        messageActionsView={ThreadCardHoldMenu}
        composerInput={ThreadTypingBar}
        composerMinimumHeight={getThreadTypingBarMinimumHeight}
        composerIntrinsicHeight
        scrollToBottomButton={ConversationJumpArrow}
      />
    </ConversationPaletteProvider>
  );
}

type TicketOverviewProps = Omit<
  TicketPageProps,
  'number' | 'activeTab' | 'onTabChange' | 'onBack' | 'thread' | 'edit'
> &
  Pick<TicketEditTrayProps, 'editors'>;

/**
 * Figma 1927:26006: the title, the property rows, Description and Talked
 * about in. Once the ticket has loaded, an editable row shows even when empty
 * so it can be set; an empty read-only one is left out.
 */
function TicketOverview({
  title,
  statusLabel,
  statusV2,
  priority,
  assignee,
  etaMs,
  isOverdue,
  project,
  labels,
  createdBy,
  description,
  channel,
  onOpenChannel,
  editors,
}: TicketOverviewProps): ReactElement {
  const insets = useSafeAreaInsets();
  const subtle = colorOf(useCSSVariable('--color-spaces-subtle'));
  const priorityMark = ticketPriorityMark(priority);
  const due = dueDateLabel(etaMs);
  // The status row stands for the ticket's own row: the editors need it to save.
  const loaded = statusLabel !== null;
  // One field at a time: a second row tapped while the tray opens is ignored.
  const edit = (open: () => void) => (): void => {
    if (openView(editors) === null) open();
  };

  return (
    <ScrollView
      style={styles.fill}
      contentContainerStyle={[styles.overview, { paddingBottom: Math.max(insets.bottom, 16) }]}
    >
      <Text
        accessibilityRole='header'
        className='text-[24px] font-semibold leading-[30px] tracking-[-0.72px] text-spaces-foreground'
        style={styles.title}
      >
        {title}
      </Text>

      {statusLabel ? (
        <PropertyRow
          label='Status'
          value={statusLabel}
          hint='Change status'
          onPress={edit(editors.handleOpenStatusPicker)}
        >
          <StatusGlyph glyph={ticketStatusGlyph(statusV2)} />
          <ValueText>{statusLabel}</ValueText>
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
      {assignee || loaded ? (
        <PropertyRow
          label='Assignee'
          value={assignee?.name ?? 'Unassigned'}
          hint='Change assignee'
          onPress={edit(editors.handleOpenAssigneePicker)}
          busy={editors.isAssigneeUpdating}
        >
          {assignee?.userId ? (
            <PersonFace
              userId={assignee.userId}
              size={TICKET_PAGE_FACE_SIZE}
              radius={TICKET_PAGE_FACE_RADIUS}
            />
          ) : null}
          <ValueText empty={!assignee}>{assignee?.name ?? 'Unassigned'}</ValueText>
        </PropertyRow>
      ) : null}
      {due || loaded ? (
        <PropertyRow
          label='Due'
          value={!due ? 'None' : isOverdue ? `${due}, overdue` : due}
          hint='Change due date'
          onPress={edit(editors.handleOpenDueDatePicker)}
        >
          <ValueText empty={!due} overdue={isOverdue}>
            {due || 'None'}
          </ValueText>
        </PropertyRow>
      ) : null}
      {project ? (
        <PropertyRow label='Project' value={project}>
          <ValueText>{project}</ValueText>
        </PropertyRow>
      ) : null}
      {labels.length > 0 || loaded ? (
        <PropertyRow
          label='Labels'
          value={labels.join(', ') || 'None'}
          hint='Change labels'
          onPress={edit(editors.handleOpenLabelsPicker)}
          wrap
        >
          {labels.length === 0 ? <ValueText empty>None</ValueText> : null}
          {labels.map(label => (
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
      {createdBy ? (
        <PropertyRow label='Created by' value={createdBy}>
          <ValueText>{createdBy}</ValueText>
        </PropertyRow>
      ) : null}

      {description ? (
        <>
          <Heading>Description</Heading>
          <Text className='text-[16px] leading-[22px] text-spaces-foreground'>{description}</Text>
        </>
      ) : null}

      {channel ? (
        <>
          <Heading>Talked about in</Heading>
          <Pressable
            accessibilityRole='button'
            accessibilityLabel={`Open ${channel.name}`}
            onPressIn={() => void haptics.buttonTap()}
            onPress={() => onOpenChannel(channel.id)}
            className='flex-row items-center bg-spaces-surface'
            style={({ pressed }) => [styles.channel, pressed && styles.pressed]}
          >
            <Hash size={TICKET_PAGE_CHANNEL_ICON_SIZE} color={subtle} />
            <Text
              className='min-w-0 flex-1 text-[16px] leading-[22px] text-spaces-foreground'
              numberOfLines={1}
            >
              {channel.name}
            </Text>
            <ChevronRight size={TICKET_PAGE_CHANNEL_ICON_SIZE} color={subtle} />
          </Pressable>
        </>
      ) : null}
    </ScrollView>
  );
}

type PropertyRowProps = {
  label: string;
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
  value,
  wrap = false,
  onPress,
  hint,
  busy = false,
  children,
}: PropertyRowProps): ReactElement {
  const rowStyle = wrap ? styles.wrapRow : styles.row;
  const content = (
    <>
      <Text className='text-[14px] leading-5 text-spaces-muted' style={styles.label}>
        {label}
      </Text>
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

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: { height: TICKET_PAGE_BAR_HEIGHT, paddingHorizontal: TICKET_PAGE_BAR_PADDING_X },
  button: { width: ROOM_HEADER_BUTTON_SIZE, height: ROOM_HEADER_BUTTON_SIZE },
  number: { fontFamily: MONO_FONT },
  tabs: { paddingBottom: TICKET_PAGE_TABS_PADDING_BOTTOM },
  tabsTrack: { width: TICKET_PAGE_TABS_WIDTH },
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
  pill: {
    maxWidth: '100%',
    height: TICKET_PAGE_PILL_HEIGHT,
    paddingHorizontal: TICKET_PAGE_PILL_PADDING_X,
  },
  heading: { marginTop: TICKET_PAGE_SECTION_GAP, marginBottom: TICKET_PAGE_HEADING_GAP },
  channel: {
    height: TICKET_PAGE_CHANNEL_HEIGHT,
    borderRadius: TICKET_PAGE_CHANNEL_RADIUS,
    paddingHorizontal: TICKET_PAGE_CHANNEL_PADDING_X,
    columnGap: TICKET_PAGE_CHANNEL_GAP,
  },
  pressed: { opacity: PRESSED_OPACITY },
});
