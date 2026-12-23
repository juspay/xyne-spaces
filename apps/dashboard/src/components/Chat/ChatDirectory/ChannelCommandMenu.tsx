import { stripDlpTokens } from '@xyne/shared';
import { logger, Event as LogEvent } from '../../../utils/logger';
import React, { ReactElement, useEffect, useMemo, useState, useRef, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Command } from 'cmdk';
import {
  CalendarDays,
  LayoutGrid,
  MessageSquare,
  SignalHigh,
  X,
  ChevronDown,
  Maximize2,
  Loader2,
  AudioLines,
} from 'lucide-react';
import {
  ChatDefault,
  UserTwo,
  Hashtag,
  Lock02Close,
  TicketToken,
  FolderDefault,
  File02Text,
  Phone,
  EnvelopeDefault,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowDown,
  ArrowTurnDownLeft,
  SearchDefault,
  CheckTickSingle,
} from '@xyne/icons';
import * as Tabs from '@radix-ui/react-tabs';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Channel, ChannelVisibility, isDeskChannelType, TicketPriority } from '@xyne/shared';
import { ChannelChipIcon, resolveChipName, PRIORITY_ICON_COLOR } from './FilterChipNode';
import {
  isDMChannel,
  isGroupDMChannel,
  isOneToOneDMChannel,
  getDMParticipantIdsToFetch,
  parseDMParticipantIds,
  getDMNames,
  formatChannelLabel,
  resolveChannelLabel,
} from './ChatDirectory.utils';
import { useChannelDisplayName } from '../../../hooks/useChannelDisplayName';
import { Tooltip } from '../../ui/Tooltip/Tooltip';
import { useAuthContextValues } from '../../../hooks/useAuth';
import Avatar from '../../ui/Avatar/Avatar';
import ChannelIcon from '../ChannelIcon/ChannelIcon';
import Badge from '../../ui/Badge';
import { DisplaySearchResult } from '../../../types/search';
import {
  TabType,
  TAB_TO_DOC_TYPE,
  TAB_LABELS,
  RECENTS_STARRED_CAP,
  MERGED_DISPLAY_LIMIT,
  MERGED_CANDIDATE_LIMIT,
  ChipType,
  type ChipData,
  type SearchScopeToggles,
  type PaletteRestore,
  ChannelCommandMenuProps,
  TYPE_SUGGESTIONS,
  SearchableTypes,
  GROUP_KEY_TO_DOC_TYPE,
  BACKEND_GROUP_KEYS,
  ALL_TAB_SKELETON_GROUPS,
  RESULT_GROUP_LABELS,
  getRelevantTabs,
} from './ChannelCommandMenu.types';

/**
 * What the palette stores on its history entry so a back-navigation can rebuild the
 * search it was showing — the query, its chips, and the scope it ran at.
 */
type PalettePayload = PaletteRestore;
import type { ChannelTriggerType, UserTriggerType } from './MentionPlugin';
import { loadRecents } from '../../../utils/contextPickerRecents';
import { RecentSearches, useRecentSearches, type RecentSearchEntry } from './RecentSearches';
import { QueryFilterChips } from './QueryFilterChips';
import ThreadContextPanel from '../ThreadContextPanel/ThreadContextPanel';
import {
  buildContextItemFromResult,
  buildContextItemFromChannel,
} from '../ThreadContextPanel/contextItem.utils';
import { ChannelCategory, NON_STARRED_CATEGORIES } from './ChatDirectory.types';
import {
  navigateToSearchResult,
  navigateToUser,
  openSearchResult,
} from '../../../utils/searchNavigation';
import { isElectronApp } from '../../../utils/electronApp';
import { useAllChannels, useChannelByName } from '../../../hooks/useChannels';
import { useAffinityCallback } from '../../../hooks/useAffinityCallback';
import { useDeskContacts } from '../../../hooks/useDeskContacts';
import { useDeskPeople, ALL_DESK } from '../../../hooks/useDeskPeople';
import { useUsers, useUserSearch, useUser } from '../../../hooks/useUsers';
import { useUserGroups } from '../../../hooks/useUserGroup';
import { makeMentionHighlightsBuilder } from '../../../search/mentionHighlights';
import {
  expectFullPageReady,
  holdForFullPage,
  openFullPage,
  focusFullPageSearch,
  isFullPageSearchPath,
  isPaletteHeldUnseen,
  prefersReducedMotion,
  playPendingCollapse,
  revealCollapseOrigin,
  takeResumingSearch,
  markCollapseContentReady,
  abandonCollapse,
  whenFullPageReady,
  recordExpandToFullPage,
  recordResultOpened,
  recordReturnBanner,
  recordSessionEnd,
  saveFullPageOrigin,
  SELECTED_RESULT_PARAM,
  searchToResultsParams,
} from './cmdkFullPage';
import { useCmdkPolicyOptions } from '../../../hooks/useCmdkSearchConfig';
import { announceFullPageOpened } from '../../../hooks/usePageCoverage';
import { ReturnBanner } from './ReturnBanner';
import { useUserGroupSearch } from '@xyne/shared/hooks';
import { QuickDmComposer } from './SlashCommands/QuickDmComposer';
import type { CommandTarget } from './SlashCommands/QuickDmComposer';
import { ResultActionsMenu } from './ResultActionsMenu';
import { SlashCommandPalette } from './SlashCommands/SlashCommandPalette';
import { useSlashCommands, type SlashCommandClickInfo } from './SlashCommands/useSlashCommands';
import { getCommand, COMMAND_KINDS } from './SlashCommands/commands';
import { useSlashCommandMetrics } from '../../../hooks/useSlashCommandMetrics';
import type { SlashSelectionType } from '../../../types/slashCommandEvents';
import { CallConfirmationModal } from '../../Call/CallConfirmationModal';
import { ActionModal } from '../../Call/ActionModal';
import { cn } from '../../../utils/classNames';
import { htmlToPlainText } from '../../../utils/sanitizer';
import SearchResultItem from './SearchResultItem';
import SearchSectionSkeleton, { type SkeletonVariant } from './SearchSectionSkeleton';
import {
  getUserDisplayName,
  isNonHumanUser,
  isUserDeactivated,
} from '../../../utils/userDisplayName';
import { LexicalSearchInput, type InitialQueryData, type InsertText } from './LexicalSearchInput';
import { StatusIndicator } from '../../ui/StatusIndicator';
import { useSearchMetrics, CMDK_USER_LIMIT } from '../../../hooks/useSearchMetrics';
import {
  filterChannelsBySearchableNames,
  rankUsersWithMfu,
  toChannelCandidates,
  toUserCandidates,
  type ChannelSearchItem,
} from '../../../utils/rankingUtils';
import { mergeRankedCandidates, type RankedCandidate } from '@xyne/shared/utils';
import type { User } from '../../../machines/stateMachine';
import { searchMetricsService } from '../../../services/searchMetricsService';
import { useHistoryBackedOverlay } from '../../../hooks/useHistoryBackedOverlay';
import {
  clearLastSearchState,
  type SearchResultsFilters,
} from '../../../hooks/useSearchResultsScreen';
import { buildTokens, type ResultsMention } from '../../../search/filterRegistry';
import { useScope, useShortcutById } from '../../../shortcuts';
import { useSearchMode } from '../../../hooks/useSearchMode';
import { usePlatform } from '../../../hooks/usePlatform';
import { FilePreviewModal } from '../../FileViewer/FileViewerModal';
import { TYPE_AUTOCOMPLETE_REGEX, parseTypeFilter } from '../../../utils/searchFilterParser';
import { TicketPreviewPanel } from './TicketPreviewPanel';
import { DATE_RANGE_OPTIONS } from '../../../search/filterRegistry';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { queries } from '../../../zero/queries';
import { DEFAULT_SEARCH_FILTERS, resolveDateKeyword } from '../../../search/filterModel';
import { hasExactSearchQuotes } from '../../../utils/exactSearch';
import { apiInstance } from '../../../services/clients/apiClient';
import { MergeTicketsDialog } from '../../Tickets/MergeTicketsDialog/MergeTicketsDialog';
import { CmdkFeedbackView, useCanPostSearchFeedback } from '../SearchFeedback';
import { toast } from 'sonner';
import Button from '../../ui/Button';
import { AiAnswerCard } from './AiAnswerCard';

type SearchResultsDocType = SearchResultsFilters['docType'];

/**
 * The concrete window a date preset stands for, shown beside its label. The chip itself
 * carries the keyword so the window stays live, but the row still says what it means now.
 * Null for a typed date, which is already its own answer.
 */
const dateOptionHint = (value: string): string | null => {
  const bounds = resolveDateKeyword(value);
  if (!bounds) return null;
  return bounds.after === bounds.before ? bounds.after : `${bounds.after} – ${bounds.before}`;
};

/** One entry in the category tab strip. */
type TabDefinition = { id: TabType; label: string; icon?: ReactElement };

function stripHtmlTags(html: string): string {
  return htmlToPlainText(html) || html;
}
/**
 * Bring a clicked tab to the middle of its own strip — and nothing else.
 *
 * This used to be `scrollIntoView({ inline: 'center' })`, which is not a
 * request to scroll one element: it scrolls *every* scrollable ancestor until
 * the target is centred in each. Harmless in a dialog, where there are none.
 * Not harmless once this menu renders inside a page that scrolls — the Streams
 * add-column palette lives in a horizontally scrolling stream, so centring a tab
 * inside a 380px panel also centred that panel in the stream, and the whole row
 * of columns slid sideways every time you picked a category.
 *
 * Scrolling the strip by the delta between the two centres does the visible
 * half of the old behaviour and stops at the strip's own edge.
 */
const centreTabInStrip = (tab: HTMLElement): void => {
  const strip = tab.closest<HTMLElement>('[data-tab-strip]');
  if (!strip) return;
  const tabBox = tab.getBoundingClientRect();
  const stripBox = strip.getBoundingClientRect();
  strip.scrollBy({
    left: tabBox.left + tabBox.width / 2 - (stripBox.left + stripBox.width / 2),
    behavior: 'smooth',
  });
};

/**
 * How a chosen row is marked.
 *
 * `filled` is the multi-select reading: a solid brand-coloured tick, the same
 * weight as a checkbox, because in the Ask AI picker choosing and un-choosing is
 * the whole interaction and the mark is the control.
 *
 * `outline` is for lists where the mark is a *fact*, not a control — the Streams
 * add palette showing which columns the stream already holds. Those rows are inert,
 * and a row of solid brand ticks down the side of an inert list reads as seven
 * buttons demanding attention.
 */
export type SelectionVariant = 'filled' | 'outline';

const selectionTickClass = (variant: SelectionVariant): string =>
  cn(
    'shrink-0 flex items-center justify-center w-4 h-4 rounded-full',
    variant === 'outline'
      ? 'border border-border text-muted-foreground'
      : 'bg-primary text-primary-foreground',
  );

// Exported so the Ask AI inline context picker (XyneAISidebar/ContextPicker)
// renders channel rows with this exact component instead of a copy.
export const ChannelCommandItem = ({
  channel,
  currentUserID,
  unreadCount,
  onSelect,
  onItemMouseDown,
  getChannelIcon,
  isSelected = false,
  selectionVariant = 'filled',
}: {
  channel: Channel;
  currentUserID: string;
  unreadCount: number;
  onSelect: (displayName: string) => void;
  onItemMouseDown?: (e: React.MouseEvent) => void;
  getChannelIcon: (channel: Channel) => ReactElement;
  isSelected?: boolean;
  selectionVariant?: SelectionVariant;
}): ReactElement | null => {
  const { displayName } = useChannelDisplayName(channel, currentUserID);
  const { isMobile } = usePlatform();
  const otherUserId = isOneToOneDMChannel(channel.scopeType)
    ? (parseDMParticipantIds(channel).find(id => id !== currentUserID) ?? '')
    : '';
  const targetUser = useUser(otherUserId);
  const isDeactivated = isUserDeactivated(targetUser);
  const hasStatus =
    !isDeactivated &&
    targetUser &&
    (targetUser.activityStatus || targetUser.statusEmoji || targetUser.statusContent);

  return (
    <Command.Item
      key={channel.id}
      value={`channel-${channel.id}-${displayName}`}
      data-item-label={displayName}
      data-result-id={channel.id}
      data-result-type='channel'
      onSelect={() => onSelect(displayName)}
      onMouseDownCapture={onItemMouseDown}
      className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer mt-1.5 aria-selected:bg-accent ${!isMobile && 'hover:bg-accent'}`}
      style={{ WebkitTapHighlightColor: 'transparent' }}
    >
      <div className='flex items-center justify-center h-4 w-5 shrink-0 text-muted-foreground'>
        {getChannelIcon(channel)}
      </div>
      <div className='flex-1 min-w-0 flex items-center gap-1'>
        <span
          className={`text-left text-[15px] leading-[1.2] tracking-[-0.1px] truncate ${isDeactivated ? 'text-muted-foreground' : 'text-foreground'}`}
        >
          {displayName}
        </span>
        {hasStatus && (
          <StatusIndicator
            statusEmoji={targetUser.statusEmoji}
            statusContent={targetUser.statusContent}
            statusExpiryAt={targetUser.statusExpiryAt}
            activityStatus={targetUser.activityStatus}
            size='sm'
          />
        )}
        {isDeactivated && (
          <span className='shrink-0 text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded'>
            Deactivated
          </span>
        )}
      </div>
      {isSelected ? (
        <span className={selectionTickClass(selectionVariant)}>
          <CheckTickSingle size={10} />
        </span>
      ) : (
        unreadCount > 0 && (
          <Badge variant='success' className='font-mono shrink-0 text-xs px-1.5 py-0'>
            {unreadCount}
          </Badge>
        )
      )}
    </Command.Item>
  );
};

// Call-site override for the shared ui/Button in the desk-merge bar: the primitive
// ships `focus-visible:ring-[3px]`, but nothing inside the palette is Tab-reachable
// (Tab is intercepted for tab-cycling), so that ring only ever appears as a
// click-then-Tab artifact. Overridden here rather than in ui/Button, which other
// screens rely on for real keyboard navigation.
const MERGE_BAR_BUTTON_NO_RING = 'focus-visible:outline-hidden focus-visible:ring-0';

const DEFAULT_ENABLED_TABS: TabType[] = [
  TabType.MESSAGES,
  TabType.USERS,
  TabType.CHANNELS,
  TabType.ATTACHMENTS,
  TabType.TICKETS,
  TabType.DESK,
];

// A backend result group belongs to the active tab (ALL shows all; Files shows every
// media kind). Prevents stale cross-tab groups from flashing during the search debounce.
const backendGroupBelongsToTab = (groupKey: string, tab: TabType): boolean => {
  if (tab === TabType.ALL) return true;
  if (tab === TabType.MESSAGES) return groupKey === 'conversation';
  if (tab === TabType.TICKETS) return groupKey === 'ticket';
  if (tab === TabType.ATTACHMENTS) {
    return (
      groupKey === 'attachment' ||
      groupKey === 'canvas' ||
      groupKey === 'transcript' ||
      groupKey === 'recording'
    );
  }
  if (tab === TabType.CANVAS) return groupKey === 'canvas';
  if (tab === TabType.CALL) return groupKey === 'transcript';
  if (tab === TabType.RECORDING) return groupKey === 'recording';
  if (tab === TabType.DESK) return groupKey === 'desk';
  return false;
};

// Faint format hints for filters that open NO typeahead popup, so the caret would
// otherwise sit after a bare colon with no cue. Shown only while the value is empty
// (regex ends at `:` ) and cleared as soon as the user types a value.
const TEXT_FILTER_HINTS: Record<string, string> = {
  before: 'YYYY-MM-DD',
  after: 'YYYY-MM-DD',
  on: 'YYYY-MM-DD',
  range: 'last 7 days',
  board: 'board name',
  tags: 'tag1, tag2',
  entity: 'Big Basket, Swiggy',
  // Board stages are per-board, so there's no workspace-wide candidate list to offer —
  // both of these stay typed-only, hinted rather than picked.
  stage: 'stage name',
  status: 'open',
  // `type:` with no value - hint the value set; `typeAutocomplete` completes it once you type.
  type: 'messages, files, tickets…',
};
const TEXT_FILTER_HINT_REGEX =
  /\b(before|after|on|range|board|tags|entity|stage|status|type):\s*$/i;

/** The scope a new palette session starts with — the same defaults the results page uses. */
const DEFAULT_SCOPE_TOGGLES: SearchScopeToggles = {
  onlyMyChannels: DEFAULT_SEARCH_FILTERS.onlyMyChannels,
  includeBotMessages: DEFAULT_SEARCH_FILTERS.includeBotMessages,
};

/**
 * The `mentions:` result sections, in the same order `availableMentionTargets` concatenates
 * them — the rendered offsets are derived from that array, so the two must not drift.
 */
const MENTION_GROUPS = [
  { key: 'people', type: ChipType.USER, heading: 'People' },
  { key: 'userGroups', type: ChipType.USER_GROUP, heading: 'User Groups' },
  { key: 'channels', type: ChipType.CHANNEL, heading: 'Channels' },
] as const;

type MentionGroupKey = (typeof MENTION_GROUPS)[number]['key'];

/**
 * Label for a selected filter chip, as shown in the palette: `from: alice`, `#general`,
 * `@alice`. Same output as `buildChipText`, which can't be reused here because it expects
 * the fuller `ChipData` type.
 */
const chipSummaryLabel = (mention: { type: ChipType; prefix?: string; name?: string }): string => {
  const name = mention.name ?? '';
  if (mention.prefix) return `${mention.prefix} ${name}`.trim();
  return `${mention.type === ChipType.USER ? '@' : '#'}${name}`;
};

/** Rows shown per section before "Show more", and the ceiling once expanded. */
const MENTION_GROUP_PAGE = 5;
const MENTION_GROUP_MAX = 20;

/** expandedCategories key for the merged section — not a ChannelCategory, it spans types. */
const MERGED_CATEGORY = 'merged-people-channels';

/**
 * A row in the merged list is either a person or a channel/DM. The two narrowings below
 * are sound because `toUserCandidates` is the only producer of `type: 'user'` and it only
 * ever carries a user, while `toChannelCandidates` produces 'dm' and 'channel' and only
 * ever carries a channel item.
 */
type MergedCandidate = RankedCandidate<User | ChannelSearchItem>;

const isMergedUser = (candidate: MergedCandidate): candidate is RankedCandidate<User> =>
  candidate.type === 'user';

const isMergedChannel = (
  candidate: MergedCandidate,
): candidate is RankedCandidate<ChannelSearchItem> => candidate.type !== 'user';

const isPreviewableTicketResult = (result: DisplaySearchResult | null): boolean =>
  !!result &&
  (result.type === 'ticket' ||
    (result.type === 'conversation' && result.searchContext?.subApp === 'DESK'));

// Skeleton row shape per tab — each tab draws a different row in SearchResultItem. Everything
// else (Messages, All) uses the message row.
const TAB_SKELETON_VARIANT: Partial<Record<TabType, SkeletonVariant>> = {
  [TabType.TICKETS]: 'ticket',
  [TabType.ATTACHMENTS]: 'file',
  [TabType.DESK]: 'desk',
};
const skeletonVariantFor = (tab: TabType | undefined): SkeletonVariant =>
  (tab && TAB_SKELETON_VARIANT[tab]) ?? 'message';

// A loading section: skeleton rows under the heading the results will arrive under, so they
// land in place instead of shifting the list.
const SkeletonGroup = ({
  heading,
  rows,
  variant,
}: {
  heading: string;
  rows: number;
  variant?: SkeletonVariant;
}): ReactElement => (
  <div className='mb-4'>
    <Command.Group
      heading={heading}
      className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
    >
      <SearchSectionSkeleton rows={rows} variant={variant ?? 'message'} />
    </Command.Group>
  </div>
);

// A cmdk item, not a button, so arrow keys reach it. No `data-item-label` on purpose — that
// would splice "See N more" into the input's ghost preview.
const SeeMoreItem = ({
  value,
  label,
  onSelect,
  hoverable,
  trackCategory,
  trackName,
  trackMetadata,
  onMouseEnter,
}: {
  value: string;
  label: string;
  onSelect: () => void;
  hoverable: boolean;
  trackCategory: string;
  trackName: string;
  trackMetadata: string;
  // Lets mention lists clear their row highlight on hover so only this row greys (avoids a double).
  onMouseEnter?: () => void;
}): ReactElement => (
  <Command.Item
    value={value}
    onSelect={onSelect}
    onMouseEnter={onMouseEnter}
    className={`w-full px-2 py-1.5 mt-1 text-sm text-muted-foreground rounded-lg text-left cursor-pointer transition-colors aria-selected:text-foreground aria-selected:bg-accent ${hoverable ? 'hover:text-foreground hover:bg-accent' : ''}`}
    style={{ WebkitTapHighlightColor: 'transparent', userSelect: 'none' }}
    data-track-category={trackCategory}
    data-track-name={trackName}
    data-track-metadata={trackMetadata}
  >
    {label}
  </Command.Item>
);

/**
 * Expand-only "Show more" for the `@` / `mentions:` typeaheads. A real `<button>` (not a cmdk
 * `Command.Item`) with `onMouseDown` → `preventDefault`, so clicking it never blurs the Lexical
 * editor — the arrow-key mention commands are registered on that editor and stop firing the moment
 * it loses focus. Expand-only: the caller hides it once its section is expanded, so there is no
 * "See less" toggle.
 */
function MentionShowMoreButton({
  onExpand,
  trackName,
}: {
  onExpand: () => void;
  trackName: string;
}): ReactElement {
  return (
    <button
      type='button'
      onMouseDown={e => e.preventDefault()}
      onClick={onExpand}
      className='flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground'
      data-track-category='SEARCH'
      data-track-name={trackName}
    >
      <span className='flex h-4 w-5 shrink-0 items-center justify-center'>
        <ChevronDown size={14} />
      </span>
      Show more
    </button>
  );
}

/** The only sections whose "See more" expands in place — the valid keys for expandedCategories and toggleCategoryExpansion. */
type ExpandableCategory = ChannelCategory | 'users' | typeof MERGED_CATEGORY;

/** One flat `@`-typeahead row — a person or user-group; `type` drives which chip a pick lands. */
interface AtMentionCandidate {
  type: ChipType; // USER | USER_GROUP
  id: string;
  name: string;
  alias?: string | null; // user-group `@`-handle; shown bold with `name` as the secondary line
  email?: string;
  isDeactivated?: boolean;
}

/** The user-group glyph — 👥 on a green tile, sized to match the xs avatars in people rows. */
function UserGroupGlyph({ isDeactivated }: { isDeactivated?: boolean }): ReactElement {
  return (
    <span
      className={`flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-sm border ${
        isDeactivated ? 'bg-muted border-muted-foreground/30' : 'bg-green-50 border-green-200'
      }`}
    >
      <span className='text-[14px] leading-none'>👥</span>
    </span>
  );
}

function AtMentionRow({
  item,
  index,
  selectedMentionIndex,
  onSelect,
  onHover,
  isMobile,
}: {
  item: AtMentionCandidate;
  index: number;
  selectedMentionIndex: number;
  onSelect: (item: AtMentionCandidate) => void;
  onHover: (index: number) => void;
  isMobile: boolean;
}): ReactElement {
  const isUserGroup = item.type === ChipType.USER_GROUP;
  // One line like the user rows: a name-sized foreground label + a muted secondary. A group
  // reads `@alias` with its display name as the secondary; a user reads name + email.
  const primaryLabel = isUserGroup ? (item.alias ?? item.name) : item.name;
  const secondaryLabel = isUserGroup
    ? item.alias && item.name !== item.alias
      ? item.name
      : undefined
    : item.email;
  return (
    <Command.Item
      key={`${item.type}-${item.id}`}
      value={`mention-${item.type}-${item.id}`}
      onSelect={() => onSelect(item)}
      onMouseEnter={() => onHover(index)}
      className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-all duration-150 mt-1.5 ${
        index === selectedMentionIndex ? 'cmdk-active-row' : ''
      } ${!isMobile && 'active:bg-muted active:scale-[0.98]'}`}
      style={{ WebkitTapHighlightColor: 'transparent' }}
    >
      {isUserGroup ? (
        <UserGroupGlyph isDeactivated={item.isDeactivated ?? false} />
      ) : (
        <Avatar userId={item.id} size='xs' />
      )}
      <div className='flex-1 min-w-0 flex items-baseline gap-2'>
        <span
          className={`min-w-0 truncate text-[15px] leading-[1.2] tracking-[-0.1px] ${item.isDeactivated ? 'text-muted-foreground' : 'text-foreground'}`}
        >
          {primaryLabel}
        </span>
        {item.isDeactivated && (
          <span className='self-center shrink-0 text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded'>
            Deactivated
          </span>
        )}
        {secondaryLabel && (
          <span className='min-w-0 truncate text-xs text-muted-foreground'>{secondaryLabel}</span>
        )}
      </div>
    </Command.Item>
  );
}

/** Owned by the always-mounted {@link ChannelCommandMenu} wrapper and handed to the palette. */
interface ChannelCommandMenuShellState {
  seedCommandMode: boolean;
  setSeedCommandMode: (seed: boolean) => void;
  restoredQuery: InitialQueryData | null;
  setRestoredQuery: (query: InitialQueryData | null) => void;
  restoredToggles: SearchScopeToggles | null;
  markNavigating: () => void;
  setPayload: (payload: PalettePayload) => void;
  shortcutRequest: ShortcutRequest | null;
}

/** A shortcut press that opened the palette; `nonce` makes each press distinct. */
interface ShortcutRequest {
  nonce: number;
  startSession: boolean;
}

// The longest a palette opening on a carried search keeps its list hidden waiting for it.
const CARRIED_SEARCH_HOLD_MS = 400;
// How long the palette waits for the results route before closing anyway.
const HAND_OFF_TIMEOUT_MS = 3000;
// How long, once the route is there, it waits for the page's search to settle: past this the page
// opens on its own loading state, so the click never feels lost.
const FULL_PAGE_READY_TIMEOUT_MS = 500;
// How long an expand waits before its icon turns into a spinner: most are ready before it.
const EXPAND_SPINNER_DELAY_MS = 200;

const ChannelCommandMenuContent = ({
  channels,
  starred,
  directMessages,
  currentUserID,
  unreadCounts,
  open,
  onOpenChange,
  contextSelectionMode = false,
  selectionVariant = 'filled',
  contextItems = [],
  onContextItemToggle,
  onContextSelectionConfirm,
  initialMention,
  initialQuery,
  initialToggles,
  enabledTabs,
  aiOverview = false,
  inline = false,
  compactTabs = false,
  onTabChange,
  initialTab,
  hideTabs = false,
  deskMergeEnabled = false,
  ticketView = null,
  onRemoveTicketView,
  fullPageSearch = false,
  returnBanner = false,
  deferHistory = false,
  sessionOrigin = 'search',
  preferredResultId = null,
  overPageDialog = false,
  seedCommandMode,
  setSeedCommandMode,
  restoredQuery,
  setRestoredQuery,
  restoredToggles,
  markNavigating,
  setPayload,
  shortcutRequest,
}: ChannelCommandMenuProps & ChannelCommandMenuShellState): ReactElement | null => {
  const navigate = useNavigate();
  const channelData = useAllChannels();
  // Anchor for the profile-view fallback in navigateToUser: clicking a
  // deactivated user with no prior DM otherwise lands nowhere (backend 404s the
  // createDm). The profile route is nested under a channel, so we anchor it on
  // whichever channel the user was already viewing — falling back to #general —
  // so the profile opens in place instead of yanking them into another channel.
  const location = useLocation();
  const currentChannelIdFromRoute = useMemo(() => {
    const match = location.pathname.match(/\/chat\/dir\/([^/?#]+)/);
    return match?.[1] ?? null;
  }, [location.pathname]);
  const generalChannelForProfileFallback = useChannelByName('general');
  const profileFallbackAnchorChannelId =
    currentChannelIdFromRoute ?? generalChannelForProfileFallback?.id ?? null;
  const { workspaceId } = useAuthContextValues(); // Per-user, per-workspace key for recents
  const commandRef = useRef<HTMLDivElement | null>(null);
  // MutationObserver (owned by attachCommandRef) that recomputes the ⌥↵ hint when cmdk adds/removes rows.
  const rowListObserverRef = useRef<MutationObserver | null>(null);
  // The highlighted result row the ⌥↵ Actions menu opens above.
  const actionsAnchorRef = useRef<HTMLElement | null>(null);
  // Tracks whether the most recent activation gesture (mouse or keyboard)
  // carried a Cmd/Ctrl modifier. cmdk's onSelect strips the event and a
  // synthetic .click() strips modifier flags, so we prime this ref from
  // onMouseDownCapture and from the Enter branch of handleCommandKeyDown.
  const lastModifierRef = useRef<boolean>(false);
  // Slash-command usage funnel (logs-only). `lastSlashSelectionRef` is primed by
  // the mouse/keyboard handlers before cmdk's synthetic onSelect fires, so the
  // click event can record how the row was chosen (mouse / tab / arrow+enter).
  // `slashSessionActiveRef`/`slashInvokedRef` drive the session start/end effects.
  const slashMetrics = useSlashCommandMetrics({ userId: currentUserID });
  const lastSlashSelectionRef = useRef<SlashSelectionType>('unknown');
  const slashSessionActiveRef = useRef(false);
  const slashInvokedRef = useRef(false);
  // The last rendered view (`stage:command:count`) logged, so a changed view —
  // including one reached by backspacing — re-emits, but a consecutive identical
  // render (e.g. async result settling) doesn't.
  const lastSlashImpressionKeyRef = useRef('');
  const openedAtHrefRef = useRef('');
  useEffect(() => {
    if (open) {
      openedAtHrefRef.current = window.location.pathname + window.location.search;
    }
  }, [open]);

  useScope('command', open);

  const { searchMode } = useSearchMode();

  // Opened from a ticket screen: tickets only, so nothing that reaches beyond them (the AI
  // answer, the jump to the all-types results page, the ALL tab) is offered.
  const isInTicketView = ticketView !== null;
  const ticketViewName = ticketView?.viewName ?? null;

  // The top-bar palette (screen mode, tabs hidden) always routes to the results page;
  // the default cmd+K popup renders results inline. Both show the "Expand to full-page search"
  // row, but only the screen palette lets it own the default Enter target.
  const isScreenPalette = hideTabs && searchMode === 'screen';

  // The row's onSelect fires for both a click and an Enter press, and cmdk hands it no
  // event — so the pointer path stamps this ref and Enter falls through to the default.
  const showResultsTriggerRef = useRef<'click' | 'keyboard'>('keyboard');

  // Guards the jump to the results page against a double activation (onClick + onSelect).
  // Reset whenever the palette opens again.
  const navigatingToResultsRef = useRef(false);
  useEffect(() => {
    if (open) navigatingToResultsRef.current = false;
  }, [open]);

  // True from an expand's click until full page has opened out of the palette and it closes. The
  // palette is inert meanwhile: no keys, no dismiss, no clicks.
  const [growingToFullPage, setGrowingToFullPage] = useState(false);
  // An expand still waiting for the results page after EXPAND_SPINNER_DELAY_MS.
  const [expandIsSlow, setExpandIsSlow] = useState(false);
  const ExpandIcon = expandIsSlow ? Loader2 : Maximize2;
  const policyOptions = useCmdkPolicyOptions();

  // The return banner offered for this open: dismissing hides it until the palette closes, and a
  // show is counted once per open, when it first actually renders.
  const [returnBannerDismissed, setReturnBannerDismissed] = useState(false);
  const returnBannerCountedRef = useRef(false);
  useEffect(() => {
    if (!open) return;
    setReturnBannerDismissed(false);
    returnBannerCountedRef.current = false;
  }, [open]);
  const growingToFullPageRef = useRef(false);
  growingToFullPageRef.current = growingToFullPage;

  // Platform detection - needs to be before useEffects that depend on it
  const { isMobile } = usePlatform();

  // How this Cmd+K session ends, for the open-size policy: in full page once it expands. Not
  // recorded on mobile, where the policy never applies (see GlobalCommandMenu).
  const endedInFullPageRef = useRef(false);
  const wasOpenRef = useRef(open);
  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open) {
      if (!wasOpen) endedInFullPageRef.current = false;
      return;
    }
    if (!wasOpen || !fullPageSearch || !workspaceId || isMobile) return;
    recordSessionEnd(
      { workspaceId, userId: currentUserID, searchSessionId },
      endedInFullPageRef.current ? 'full' : 'modal',
      sessionOrigin,
      policyOptions,
    );
    // Only the open/close edge ends a session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // A collapse from full page covers the results until the page it returns to is underneath;
  // that is when the history entry stops being deferred, and when the cover lifts. Closing the
  // palette mid-collapse lifts it too. Only the app-level palette collapses from full page.
  const deferHistoryRef = useRef(deferHistory);
  deferHistoryRef.current = deferHistory;
  useEffect(() => {
    if (!fullPageSearch) return;
    if (!open) abandonCollapse();
    else if (!deferHistory) revealCollapseOrigin();
  }, [fullPageSearch, deferHistory, open]);

  // Opens full page out of the palette, then closes the palette, once the page is ready behind it.
  const pendingHandOffRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    const leave = pendingHandOffRef.current;
    if (!leave || !isFullPageSearchPath(location.pathname)) return;
    pendingHandOffRef.current = null;
    const root = commandRef.current;
    // With reduced motion nothing is held back: the palette goes as soon as the page is there.
    if (prefersReducedMotion()) {
      leave();
      return;
    }
    // Only once the results page's search has settled — its first paint is a placeholder list —
    // and that paint has landed.
    void whenFullPageReady(FULL_PAGE_READY_TIMEOUT_MS).then(() =>
      requestAnimationFrame(() => {
        if (root) void openFullPage(root).then(leave);
        else leave();
      }),
    );
  }, [location.pathname]);

  // Which of on:/after:/before: opened the date list — it decides what a pick means.
  const [dateTrigger, setDateTrigger] = useState<'on:' | 'after:' | 'before:'>('on:');

  // While seeding, feed the editor a `/` through the existing initial-query path; a restored
  // search goes down the same path. Otherwise pass the caller's query straight through.
  // Memoized so the reference stays stable across renders.
  const effectiveInitialQuery = useMemo(
    () =>
      seedCommandMode ? { mentions: [], text: '/' } : restoredQuery ? restoredQuery : initialQuery,
    [seedCommandMode, restoredQuery, initialQuery],
  );

  // Apply the session's scope on open: a restored search brings its own toggles, a new session
  // starts from the defaults. The hook's defaults only cover a fresh mount, and the palette
  // stays mounted across open/close, so every open has to push the toggles in.
  const sessionScope = restoredToggles ?? initialToggles ?? DEFAULT_SCOPE_TOGGLES;
  useEffect(() => {
    if (!open) return;
    setOnlyMyChannels(sessionScope.onlyMyChannels);
    setIncludeBotMessages(sessionScope.includeBotMessages);
    // Runs once per open: re-running on every toggle change would fight the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useShortcutById(
    'command.close',
    () => {
      onOpenChange(false);
    },
    {
      enabled: open,
    },
  );

  const allUsers = useUsers();
  // Map users by ID for quick lookup
  const usersById = useMemo(() => {
    return new Map(allUsers.map(user => [user.id, user]));
  }, [allUsers]);

  // Move 'allChannels' definition up here to pass to hook
  const allChannels = useMemo(() => {
    const result: Array<{
      channel: Channel;
      category: ChannelCategory;
      searchableNames?: string[];
      searchNames?: string[];
    }> = [];

    // Add starred channels
    starred.forEach(channel => {
      const dmNames = getDMNames(channel, currentUserID, usersById);
      result.push({
        channel,
        category: ChannelCategory.STARRED,
        searchableNames: dmNames.display,
        searchNames: dmNames.search,
      });
    });

    // Add regular channels
    channels.forEach(channel => {
      result.push({
        channel,
        category: ChannelCategory.CHANNELS,
        searchableNames: [channel.name],
      });
    });

    // Add direct messages
    directMessages.forEach(channel => {
      const dmNames = getDMNames(channel, currentUserID, usersById);
      result.push({
        channel,
        category: ChannelCategory.DIRECT_MESSAGES,
        searchableNames: dmNames.display,
        searchNames: dmNames.search,
      });
    });

    return result;
  }, [channels, starred, directMessages, usersById]);

  const getResultChannelLabel = useCallback(
    (result: DisplaySearchResult): string | undefined => {
      const channelId = result.searchContext?.channelId;
      if (!channelId) return undefined;
      const channel = allChannels.find(item => item.channel.id === channelId);
      return channel ? formatChannelLabel(channel) : undefined;
    },
    [allChannels],
  );

  // Map of user IDs the current user has a 1:1 DM with → recency index
  // (0 = first DM in `directMessages`, which is the recency-ordered list also
  // used by the empty-state DIRECT MESSAGES section). `rankUsers` uses this
  // both as a "frequent contact" signal AND as a tie-breaker so the `from:`
  // typeahead's empty state mirrors the plain-search DM ordering.
  const dmContactRecency = useMemo(() => {
    const map = new Map<string, number>();
    directMessages.forEach(channel => {
      if (isOneToOneDMChannel(channel.scopeType)) {
        const participants = parseDMParticipantIds(channel);
        const otherUserId = participants.find(id => id !== currentUserID);
        if (otherUserId && !map.has(otherUserId)) map.set(otherUserId, map.size);
      }
    });
    return map;
  }, [directMessages, currentUserID]);

  // Resolved enabled tabs — computed early so useEffects below can reference it
  const activeEnabledTabs = enabledTabs ?? DEFAULT_ENABLED_TABS;

  // Mention search state - declared before useSearchMetrics so it can be passed to the hook
  const [mentionSearchQuery, setMentionSearchQuery] = useState('');
  const [mentionSearchType, setMentionSearchType] = useState<ChipType | null>(null);
  // True only during the ~100ms settle window after a chip commit, until mentionSearchType
  // clears. Must be a transient ref, not a derived check: a fresh typeahead and a stale
  // echo of the last commit carry identical render state, so only history tells them apart.
  const justCommittedMentionRef = useRef(false);
  // Which `mentions:` sections have been expanded past their first five rows.
  const [expandedMentionGroups, setExpandedMentionGroups] = useState<
    Record<MentionGroupKey, boolean>
  >({ people: false, channels: false, userGroups: false });

  // Reuse this component's existing usersById + allUserGroups (no re-subscription) to resolve
  // each mention chip's display forms for result highlighting.
  const allUserGroups = useUserGroups();
  const userGroupsById = useMemo(
    () => new Map(allUserGroups.map(group => [group.id, group])),
    [allUserGroups],
  );
  const buildMentionHighlights = useMemo(
    () => makeMentionHighlightsBuilder(usersById, userGroupsById),
    [usersById, userGroupsById],
  );

  const {
    searchResults: backendResults,
    isSearching: isLoading,
    isSearchPending,
    isLocalSearchPending,
    searchError: error,
    paginationState,
    isLoadingMore,
    isGrouped,
    resetSearchState,
    onOpen,
    searchNextImmediately,
    onClose,
    onResultClick,
    setScrollContainer,
    searchSessionId,
    text: searchText,
    setText: setSearchText,
    inputRef,
    isAiQuery,
    // New hookstate
    activeTab,
    setActiveTab,

    selectedMentions,
    setSelectedMentions,
    includeBotMessages,
    setIncludeBotMessages,
    onlyMyChannels,
    setOnlyMyChannels,
    loadMoreRef,
    filteredLocalUsers,
    filteredLocalChannels,
    typeFilter,
    searchText: cleanedSearchText,
    // Clipboard tracking callbacks
    onPasteDetected,
    onManualKeystroke,
    markRecentReplay,
  } = useSearchMetrics({
    // Context-selection pickers reuse this menu but aren't Cmd+K, so they send no surface.
    ...(!contextSelectionMode && { surface: 'cmdk' as const }),
    allChannels,
    mentionSearchType,
    // Default "my channels" ON everywhere (restrict to the user's channels by default),
    // unless we're restoring a search that ran at a different scope.
    defaultOnlyMyChannels: initialToggles?.onlyMyChannels ?? true,
    defaultIncludeBotMessages: initialToggles?.includeBotMessages ?? false,
    // Classifying costs a request per settled query, so only surfaces that can show the
    // overview ask for it (the backend gates the feature itself on cmdk_ai_intent_config.enabled).
    classifyIntent: aiOverview && !isInTicketView,
    // cmd+k hides archived tickets on its Desk and Tickets tabs (the hook gates this by
    // active tab). There is no toggle here to opt back in.
    defaultExcludeArchived: true,
    buildMentionHighlights,
    searchLocalOnlyOnShownTabs: true,
    ticketView,
  });

  // A collapse from full page keeps this palette unseen, full page still up, until it shows the
  // search it carries — the query seeded into the editor and its searches settled — so it is never
  // seen empty, or with the unfiltered lists it shows while matching, and filled in after. It waits
  // at most a moment for that (see markCollapseContentReady).
  const carriedText = effectiveInitialQuery?.text.trim() ?? '';
  const carriedSearchShown =
    (!effectiveInitialQuery ||
      ((!carriedText || searchText.includes(carriedText)) &&
        selectedMentions.length >= effectiveInitialQuery.mentions.length)) &&
    !isSearchPending &&
    !isLoading &&
    !isLocalSearchPending;
  // Any open on a carried search (a quick return, a Back onto the palette) keeps its list out of
  // sight the same way until it shows that search, so the resting lists and the unfiltered matches
  // never flash first. Released once per open, so typing afterwards never hides it.
  const carriesSearch = !!carriedText || (effectiveInitialQuery?.mentions.length ?? 0) > 0;
  const [carriedListReleased, setCarriedListReleased] = useState(false);
  useEffect(() => {
    if (!open) {
      setCarriedListReleased(false);
      return;
    }
    if (!carriesSearch || carriedSearchShown) setCarriedListReleased(true);
  }, [open, carriesSearch, carriedSearchShown]);
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => setCarriedListReleased(true), CARRIED_SEARCH_HOLD_MS);
    return (): void => clearTimeout(timer);
  }, [open]);
  const holdingCarriedList = open && carriesSearch && !carriedListReleased;
  useEffect(() => {
    if (open && fullPageSearch && carriedSearchShown && !holdingCarriedList) {
      markCollapseContentReady();
    }
  }, [open, fullPageSearch, carriedSearchShown, holdingCarriedList]);

  // Bots, apps and agents post BOT-type messages, which search hides unless the Bot toggle is
  // on — so a `from:` one of them would find nothing. Adding one turns the toggle on; it stays
  // on for the rest of the session (removing the chip doesn't undo it) until the next open.
  const hasBotAuthorFilter = selectedMentions.some(
    mention => mention.prefix === 'from:' && isNonHumanUser(usersById.get(mention.id)),
  );
  useEffect(() => {
    if (hasBotAuthorFilter) setIncludeBotMessages(true);
  }, [hasBotAuthorFilter, setIncludeBotMessages]);

  // In a ticket view, the skeleton fills the list while a search runs and nothing is listed yet.
  const showTicketViewSkeleton =
    isInTicketView && (isLoading || isSearchPending) && backendResults.length === 0;

  // The wrapper registers the global shortcuts (they have to work before the palette has
  // ever mounted) and hands each press over here, where the search session lives. A collapse from
  // full page starts one too: it reopens the palette on the search the page ran, which then runs
  // at once, served from the hand-off cache — unless there is no search to run, when nothing
  // would use the skip (it would land on the first letter typed instead).
  const handledShortcutRef = useRef(0);
  useEffect(() => {
    const pressed = !!shortcutRequest && shortcutRequest.nonce !== handledShortcutRef.current;
    if (shortcutRequest && pressed) handledShortcutRef.current = shortcutRequest.nonce;
    if (!open) return;
    // Set by the app-level palette's host (GlobalCommandMenu), for it alone.
    const resuming = fullPageSearch && takeResumingSearch();
    const resume = resuming && carriesSearch;
    if (!searchSessionId && ((pressed && shortcutRequest?.startSession) || resuming)) {
      onOpen(pressed ? 'keyboard_shortcut' : 'click', { resume });
    } else if (resume) {
      searchNextImmediately();
    }
  }, [
    open,
    shortcutRequest,
    fullPageSearch,
    carriesSearch,
    searchSessionId,
    onOpen,
    searchNextImmediately,
  ]);

  // Aliases to match old usage if needed or just use new names
  const search = cleanedSearchText;
  const setSearch = setSearchText;

  const [expandedCategories, setExpandedCategories] = useState<Set<ExpandableCategory>>(new Set());
  const isFlatAllView = activeTab === TabType.ALL && !isGrouped;

  // type:channels shows grouped local channels (same as CHANNELS tab) — used by the
  // no-search channel browse further down.
  const types = parseTypeFilter(typeFilter);
  const isChannelsType = types.includes(SearchableTypes.CHANNELS);

  // Category tabs the active filters can narrow to (null = no constraint). Drives which local
  // quick-switch sections stay relevant — no tab ever moves. `searchText` is raw (with tokens).
  const relevantTabs = useMemo(
    () => getRelevantTabs(selectedMentions, searchText),
    [selectedMentions, searchText],
  );

  // Show the local People / Channels+DMs sections only when the filters can target that category.
  // No filter (null) shows both; from:/assignee:/priority:/date/with:/@/# scope to content and hide them.
  const showGroupedUsers = !relevantTabs || relevantTabs.has(TabType.USERS);
  const showGroupedLocalResults = !relevantTabs || relevantTabs.has(TabType.CHANNELS);

  // Check if user has selected from:/with: or in: mention filters (for reordering results)
  // Only count in: mentions that are CHANNEL type (not USER type from in: combined list)
  const hasFromOrInFilter = selectedMentions.some(
    m =>
      m.prefix === 'from:' ||
      m.prefix === 'with:' ||
      (m.prefix === 'in:' && m.type === ChipType.CHANNEL),
  );

  // Only show merge option when a desk channel is explicitly scoped via in:<channel>
  const hasDeskChannelFilter = selectedMentions.some(
    m => m.prefix === 'in:' && m.type === ChipType.CHANNEL,
  );

  // Shared Cmd+K user rank for the plain-search USERS section. Hoisted so the
  // strong-match check below and the rendered section use the exact same order.
  // Uses rankUsersWithMfu (not plain rankUsers) because filteredLocalUsers is the
  // 25-capped `useUserSearch` window: a frequently-used person who matches the query
  // but ranks past the cap would be sliced out before ranking. rankUsersWithMfu
  // recovers those query-matching weighted users from the full `allUsers` list.
  // Re-render once when affinity weights finish loading so the empty People-tab ranking re-reads
  // them (rankUsersWithMfu reads getUserWeight imperatively; same fix as GlobalCommandMenu browse).
  const affinityVersion = useAffinityCallback();
  const rankedLocalUsers = useMemo(() => {
    void affinityVersion;
    return rankUsersWithMfu(filteredLocalUsers, allUsers, cleanedSearchText, dmContactRecency);
  }, [filteredLocalUsers, allUsers, cleanedSearchText, dmContactRecency, affinityVersion]);

  /**
   * ONE merged people + DM + channel list, for the flat ALL view only.
   *
   * Exactly the rows the sections already render — `rankedLocalUsers` (the USERS section)
   * and `filteredLocalChannels` (STARRED, CHANNELS, GROUP DMS) — reordered into one list.
   * Nothing is searched again and nothing new is admitted: the only change is the order.
   *
   * Each entry is tagged with the shared match tier, then `mergeRankedCandidates` applies
   * affinity once across both, so a person and a channel can share a rung and compete
   * directly. See docs/cmdk-search-ranking.md §15.
   *
   * Only computed when the merged list will actually render, so the per-entity tabs pay
   * nothing for it.
   */

  const mergedLocalResults = useMemo<MergedCandidate[]>(() => {
    void affinityVersion;
    if (activeTab !== TabType.ALL) return [];

    // BROWSE (nothing typed): one list of every conversation, ordered by affinity — there is
    // no query for tiers to describe, so `tierOf` puts them all on the top rung and affinity
    // alone decides. 1:1 DMs are INCLUDED here, unlike in search: browse shows no people
    // rows for them to duplicate, and a DM is the thing you navigate to.
    if (!cleanedSearchText.trim()) {
      return mergeRankedCandidates<User | ChannelSearchItem>(
        [
          toChannelCandidates(
            filteredLocalChannels.filter(({ category }) => category !== ChannelCategory.STARRED),
            '',
          ),
        ],
        MERGED_CANDIDATE_LIMIT,
      );
    }
    // SEARCH: people and regular channels only.
    //
    // 1:1 DMs are out because the other participant is already here as a person, and
    // selecting them opens that very conversation (navigateToUser ->
    // resolveOrCreateDmChannelId) — the row would only ever be the same human twice.
    // Self-DMs go with them; their only participant is you.
    //
    // Group DMs are out for a different reason: they keep their own GROUP DMS section,
    // rendered separately below. Their match quality is borrowed from a participant, so
    // mixing them in means a dozen group chats crowding out the person you actually typed.
    //
    // Starred is out too, for the same reason — it keeps its own section. It is a category,
    // not a scopeType, so it has to be filtered by category: a starred GROUP DM carries
    // category STARRED rather than DIRECT_MESSAGES, which is how it fell through both the
    // merged list and the GROUP DMS section and disappeared entirely.
    const mergeableChannels = filteredLocalChannels.filter(
      ({ channel, category }) =>
        !isDMChannel(channel.scopeType) && category !== ChannelCategory.STARRED,
    );

    return mergeRankedCandidates<User | ChannelSearchItem>(
      [
        toUserCandidates(rankedLocalUsers, cleanedSearchText),
        toChannelCandidates(mergeableChannels, cleanedSearchText),
      ],
      MERGED_CANDIDATE_LIMIT,
    );
  }, [activeTab, cleanedSearchText, rankedLocalUsers, filteredLocalChannels, affinityVersion]);

  // Slack-style strong user match: when the top-ranked user's full name
  // prefix-matches the query, the USERS section renders ABOVE the "Show
  // results for" row and the default Enter target becomes that top user.
  // Only applies to plain search (no from:/in:/with: chips, USERS section
  // shown and non-empty) — filter-chip ordering otherwise wins.
  //

  // Which trigger opened the channel typeahead: '#' acts like Slack's quick
  // switcher (navigate on select, show only regular channels); 'in:' creates a
  // filter chip and includes DMs/Group DMs.
  const [channelTrigger, setChannelTrigger] = useState<ChannelTriggerType | null>(null);

  const [userTrigger, setUserTrigger] = useState<UserTriggerType | null>(null);
  const [selectedMentionIndex, setSelectedMentionIndex] = useState(0);
  // Render-driving mirror of hasNavigatedRef: true once the user engages a specific row this
  // session (ArrowUp/Down or hover). Drives the two-tier highlight (gray resting -> blue active)
  // and whether the action-word ghost (Select/Open/Search) shows. Reset on query/chip change.
  const [hasNavigated, setHasNavigated] = useState(false);
  const markNavigated = useCallback(() => setHasNavigated(true), []);
  // Hovering a mention candidate is engagement too — highlight it (index) and mark navigated so
  // it renders in the active (blue) tier with its Select/Open ghost. (Programmatic resets to 0
  // stay on the raw setter so they don't count as navigation.)
  const selectMention = useCallback(
    (index: number) => {
      setSelectedMentionIndex(index);
      markNavigated();
    },
    [markNavigated],
  );

  const replaceTriggerChipsRef = useRef<((chips: ChipData[]) => void) | null>(null);
  const insertMentionRef = useRef<
    ((item: { id: string; name: string; email?: string; type?: ChipType }) => void) | null
  >(null);

  const commitEntityRef = useRef<(() => boolean) | null>(null);
  const insertTextRef = useRef<InsertText | null>(null);
  const toggleQuotesRef = useRef<(() => void) | null>(null);

  /**
   * The only three filters with no typed syntax: they're search *modes*, not values, so
   * they can't be expressed as `prefix:value` and need a control of their own. Everything
   * else is reachable by typing its prefix (see CHIP_PREFIXES).
   */
  const SEARCH_MODE_TOGGLES = [
    {
      id: 'myChannels',
      label: '@Ch',
      tooltip: 'Only my channels',
      isOn: onlyMyChannels,
      toggle: () => setOnlyMyChannels(v => !v),
    },
    {
      id: 'bot',
      label: 'Bot',
      tooltip: 'Include bot messages',
      isOn: includeBotMessages,
      toggle: () => setIncludeBotMessages(v => !v),
    },
    {
      id: 'exact',
      label: '"ab"',
      tooltip: 'Exact message match',
      // Derived, not stored: exact mode *is* the query being quoted. Delete either quote
      // and the pill goes dark on its own, because there is no second place holding the
      // mode that could disagree with what the box says.
      isOn: hasExactSearchQuotes(searchText),
      // Puts real quotes around the free text (chips excluded), the same characters the
      // user could type by hand and the same ones the backend keys off.
      toggle: () => toggleQuotesRef.current?.(),
    },
  ];

  // Type autocomplete - derived from searchText
  const typeAutocomplete = useMemo(() => {
    const match = searchText.match(TYPE_AUTOCOMPLETE_REGEX);
    if (!match || match[1] === undefined) {
      return { suffix: '', suggestion: null, match: null };
    }
    const query = match[1].split(',').pop() || '';
    if (query.length === 0) {
      return { suffix: '', suggestion: null, match: null };
    }
    const suggestion = TYPE_SUGGESTIONS.find(
      t =>
        t.name.toLowerCase().startsWith(query.toLowerCase()) &&
        t.name.toLowerCase() !== query.toLowerCase(),
    );
    return {
      suffix: suggestion ? suggestion.name.slice(query.length) : '',
      suggestion,
      match,
    };
  }, [searchText]);
  // Highlighted-row state, synced from the DOM (aria-selected) by syncEnterIntent:
  // enterWillOpen = Enter opens the row vs. runs a search; activeItemLabel = its name.
  const [enterWillOpen, setEnterWillOpen] = useState(false);
  const [activeItemLabel, setActiveItemLabel] = useState<string | null>(null);
  // Whether the highlighted row is a user/channel — the only rows ⌥↵ can act on. Gates the footer
  // Actions hint so it isn't shown (misleadingly) on messages/tickets/etc. where ⌥↵ does nothing.
  const [activeItemActionable, setActiveItemActionable] = useState(false);

  // Slash-command mode (`/call`, `/chat`, `/askai`). All command state + logic lives in the hook;
  // the parent feeds it the shared cmdk selection (activeItemLabel/hasNavigated) and wires its
  // outputs into the ghost text, mention guards, keyboard handler, and the palette render below.
  // Metrics: a command was applied or a target picked. Reads the gesture primed
  // by the mouse/keyboard handlers, and marks `slashInvokedRef` for terminal
  // clicks so the session-end reason is 'invoke'. Must run synchronously with the
  // priming gesture — the dispatch handlers call `onCommandClick` inline, so the
  // ref still holds the gesture that triggered this click; a deferred emit would
  // read a stale/reset value.
  const handleSlashCommandClick = useCallback(
    (info: SlashCommandClickInfo): void => {
      const selectionType = lastSlashSelectionRef.current;
      lastSlashSelectionRef.current = 'unknown';
      // The ⌥↵ Actions menu dispatches a command WITHOUT first typing `/`, so the commandActive
      // effect hasn't opened a slash session yet (⌥↵ Call never enters command mode at all) and
      // onClick would be dropped for want of a session id. Demand-start one here (mirroring the
      // effect's start branch) so the click — and its `source` — is logged; the effect won't
      // double-start because slashSessionActiveRef is now set.
      if (!slashSessionActiveRef.current) {
        slashSessionActiveRef.current = true;
        slashInvokedRef.current = false;
        lastSlashImpressionKeyRef.current = '';
        slashMetrics.onSessionStart();
      }
      if (info.terminal) slashInvokedRef.current = true;
      slashMetrics.onClick({
        stage: info.stage,
        command: info.command,
        selectionType,
        terminal: info.terminal,
        ...(info.targetType && { targetType: info.targetType }),
        ...(info.destination && { destination: info.destination }),
        ...(info.source && { source: info.source }),
      });
    },
    [slashMetrics],
  );

  const slash = useSlashCommands({
    open,
    onOpenChange,
    currentUserID,
    activeItemLabel,
    hasNavigated,
    resetSearchState,
    navigate: path => void navigate(path),
    onCommandClick: handleSlashCommandClick,
    dmContactRecency,
  });
  // The parent owns the input box, ghost, keydown handler, mention guards and the compose/confirm
  // overlays, so it reads these fields directly. Everything the palette needs is handed to it as the
  // whole `slash` controller (below) — so adding a command never adds another prop here.
  const {
    commandActive,
    commandText,
    commandTarget,
    isComposing,
    pendingChannelCall,
    recordingConflict,
    setRecordingConflict,
    commandGhost,
    setActiveCommandWord,
    setPendingChannelCall,
    clearTarget,
    applyCommand,
    startChannelCall,
    isInCommandMode,
    onSetTextReady,
    handleEditorText,
  } = slash;

  // ⌥↵ Actions menu: the highlighted user/channel result to act on (Message / Call). Null = closed.
  const [actionsMenuTarget, setActionsMenuTarget] = useState<CommandTarget | null>(null);

  // ── Slash-command funnel: session start / end ────────────────────────────
  // A session spans one entry into command mode (`/`) until a command executes
  // or the box leaves command mode. `commandActive` covers discovery, picker,
  // compose and call-confirm; pairing it with `open` ends the session when the
  // box closes. Declared before the impression effect so the session id exists
  // when the first impression fires.
  useEffect(() => {
    const inCommandMode = commandActive && open;
    if (inCommandMode && !slashSessionActiveRef.current) {
      slashSessionActiveRef.current = true;
      slashInvokedRef.current = false;
      lastSlashImpressionKeyRef.current = '';
      slashMetrics.onSessionStart();
    } else if (!inCommandMode && slashSessionActiveRef.current) {
      slashSessionActiveRef.current = false;
      const reason = slashInvokedRef.current ? 'invoke' : !open ? 'abandon' : 'clear';
      slashMetrics.onSessionEnd(reason);
      slashInvokedRef.current = false;
    }
  }, [commandActive, open, slashMetrics]);

  // ── Slash-command funnel: impressions ────────────────────────────────────
  // Fire once per distinct options view — the `/` discovery list, then each
  // command's picker — deduped by a stage+command key so keystrokes within the
  // same view don't re-log.
  useEffect(() => {
    // `isComposing` means a target is picked and the composer is on screen — there's no options
    // view to impress, so bail. This drops the phantom picker impression on the ⌥↵ Message path
    // (which seeds `/chat ` then jumps straight to compose) and, in the normal `/chat` flow, stops
    // re-logging the picker once a recipient is chosen. Clearing the key lets the picker re-log if
    // the user goes back to it.
    if (!(commandActive && open && commandText.startsWith('/')) || isComposing) {
      lastSlashImpressionKeyRef.current = '';
      return;
    }
    const kind = slash.commandKind;
    const def = kind ? getCommand(kind) : null;
    // A bare/partial `/` prefix shows the discovery list; any *resolved* command
    // (`kind` set) shows its own view — a picker (`/chat`/`/call`), the `/goto`
    // sections, or a single run row for an action (`/askai`/`/record`).
    const stage: 'discovery' | 'picker' = kind ? 'picker' : 'discovery';
    const command = kind;

    // Count the rows the palette actually renders for the current view.
    let optionsCount: number;
    if (!def) {
      // Discovery: the palette filters the command list by the raw typed prefix.
      optionsCount = COMMAND_KINDS.filter(k =>
        k.startsWith(commandText.slice(1).toLowerCase()),
      ).length;
    } else if (def.type === 'action') {
      optionsCount = 1; // a single run row (`/askai`, `/record`)
    } else if (def.type === 'goto') {
      optionsCount = slash.commandNavResults.length + slash.commandGotoExtras.length;
    } else {
      optionsCount =
        slash.commandUserResults.length +
        slash.commandChannelResults.length +
        slash.commandGroupDmResults.length;
    }

    // The typed text driving the view — the partial command word for discovery
    // (`/ch`), or just the command token for a resolved command (`/chat`). Never
    // the picker's recipient/query arg (PII), so drop everything after the first
    // token for discovery and use `/<command>` once one is resolved.
    const typedText = command ? `/${command}` : (commandText.split(/\s/)[0] ?? commandText);

    // Emit when the rendered view changes (stage + command + count + typed text),
    // so each intermediate text re-emits — `/ch`, `/cha`, `/c`, `/` all get their
    // own line, and backspacing re-logs them. Only a consecutive identical render
    // (e.g. picker results settling) is skipped. Re-visited views re-log — dedupe
    // per session in the query if a dashboard needs unique-per-session counts.
    const key = `${stage}:${command ?? ''}:${optionsCount}:${typedText}`;
    if (key === lastSlashImpressionKeyRef.current) return;

    // Debounce ~300ms so rapid typing (`/`→`/c`→`/ch`→`/chat`) collapses to the
    // view the user actually pauses on — one impression per settled view, not a
    // log line per keystroke. A change before the timer fires cancels it via the
    // cleanup and restarts the countdown toward the new view; leaving command
    // mode also cancels it (guard above returns without scheduling).
    const timer = setTimeout(() => {
      lastSlashImpressionKeyRef.current = key;
      slashMetrics.onImpression(stage, command, optionsCount, typedText);
    }, 300);
    return () => clearTimeout(timer);
  }, [
    commandActive,
    open,
    commandText,
    slash.commandKind,
    slash.commandNavResults,
    slash.commandGotoExtras,
    slash.commandUserResults,
    slash.commandChannelResults,
    slash.commandGroupDmResults,
    slashMetrics,
    isComposing,
  ]);

  // Once the seeded `/` actually lands (command mode is genuinely active), drop the seed flag so
  // normal search resumes if the user later clears the slash.
  useEffect(() => {
    if (seedCommandMode && commandText.startsWith('/')) {
      setSeedCommandMode(false);
    }
  }, [seedCommandMode, commandText, setSeedCommandMode]);

  const syncEnterIntent = useCallback((): void => {
    const container = commandRef.current;
    // The auto-select timer below can fire after the Command unmounts (Escape mid-timer), leaving a
    // null container — bail before the querySelector.
    if (!container) return;
    const active = container.querySelector('[cmdk-item][aria-selected="true"]');
    const willOpen = !!active && active.getAttribute('data-show-results-item') !== 'true';
    setEnterWillOpen(willOpen);
    setActiveItemLabel(willOpen ? (active?.getAttribute('data-item-label') ?? null) : null);
    // At rest (nothing selected yet) fall back to the first enabled row — the row ⌥↵ acts on
    // (matching resolveActionTarget) — so the hint is right before any arrow/hover.
    const actionRow = active ?? container.querySelector('[cmdk-item]:not([aria-disabled="true"])');
    const resultType = actionRow?.getAttribute('data-result-type');
    setActiveItemActionable(resultType === 'user' || resultType === 'channel');
  }, []);

  // Callback ref for the <Command> root. Recompute the ⌥↵ hint when rows actually land instead of
  // guessing with a setTimeout: sync once on mount (browse rows are already children), then observe
  // the results list for late/streamed rows. Null on unmount/branch swap → disconnect.
  const attachCommandRef = useCallback(
    (node: HTMLDivElement | null): void => {
      commandRef.current = node;
      rowListObserverRef.current?.disconnect();
      rowListObserverRef.current = null;
      if (!node) return;
      // Opened by collapsing full page: start at full page and shrink into place. Played here,
      // when the root attaches, because Radix mounts the dialog content a render after `open`.
      if (fullPageSearch && !inline && !contextSelectionMode) {
        // The palette waits for this page when it expands: have its code in by then.
        import('../SearchResults/SearchResults').catch(() => undefined);
        playPendingCollapse(node, deferHistoryRef.current);
      }
      syncEnterIntent();
      // Observe the results list, not the <Command> root: the footer hint syncEnterIntent toggles
      // sits outside [cmdk-list], so scoping here avoids re-firing on our own hint writes.
      const listEl = node.querySelector('[cmdk-list]') ?? node;
      const observer = new MutationObserver((): void => syncEnterIntent());
      observer.observe(listEl, { childList: true, subtree: true });
      rowListObserverRef.current = observer;
    },
    [syncEnterIntent, fullPageSearch, inline, contextSelectionMode],
  );

  // Ghost suffix telling the user what Enter does - shown when there's typed text or a filter
  // chip and no mention typeahead is open. getScreenSearchSuffix() picks the text.
  const screenSearchActive =
    !mentionSearchType && (Boolean(searchText.trim()) || selectedMentions.length > 0);
  // What Tab fills: the rest of the highlighted row's name after what's been typed
  // (`vaib` → `hav Garg`), or '' when the ghost below shows no completion. Mirrors the
  // completion check in getScreenSearchSuffix.
  const getOpenRowCompletion = (): string => {
    if (mentionSearchType || !enterWillOpen || !activeItemLabel || !searchText.trim()) return '';
    if (!activeItemLabel.toLowerCase().startsWith(searchText.toLowerCase())) return '';
    return activeItemLabel.slice(searchText.length);
  };
  const getScreenSearchSuffix = (): string => {
    // Preview the highlighted row - " - Search" for the search row, else the row
    // name's completion + " - Open".
    if (!enterWillOpen) return '\u00a0\u2013 Search';
    // Match the RAW typed text so the completion lines up after it (the ghost sits
    // right after the input); bare " - Open" when it can't (empty text left of a chip, or a
    // filter prefix, where startsWith("") would otherwise splice the whole row name).
    if (
      searchText.trim() &&
      activeItemLabel &&
      activeItemLabel.toLowerCase().startsWith(searchText.toLowerCase())
    ) {
      // nbsp: a leading space in the remainder would collapse in the ghost span.
      const completion = activeItemLabel.slice(searchText.length).replace(/^ /, '\u00a0');
      return `${completion}\u00a0\u2013 Open`;
    }
    return '\u00a0\u2013 Open';
  };
  // Format hint for a no-popup text filter whose value is still empty (e.g. "before:"
  // -> "YYYY-MM-DD"). No leading space (matches the mention preview / raw filter text).
  const textFilterHint = useMemo(() => {
    const match = searchText.match(TEXT_FILTER_HINT_REGEX);
    const keyword = match?.[1]?.toLowerCase();
    const hint = keyword ? TEXT_FILTER_HINTS[keyword] : undefined;
    return hint ?? '';
  }, [searchText]);

  // `popupFilterHint` and the final `autocompleteSuffix` are assembled lower down, after the
  // mention-candidate arrays (availableUsers / availableChannels / availablePriorities) they
  // read to inline-complete the highlighted row's name.

  // Empty-query browse: replace the placeholder with "<name> - Open" for the hovered/arrowed
  // row. Active in every cmd+K mode now (activeItemLabel is only set for a real openable row).
  const openTargetLabel = !searchText.trim() ? activeItemLabel : null;

  /**
   * The URL for the results screen: the palette's search as results-page params
   * (searchToResultsParams), with the label the page's top bar shows.
   */
  function buildSearchParams(
    text: string,
    mentions: typeof selectedMentions,
    byId: typeof usersById,
    channels: typeof allChannels,
    tab?: SearchResultsDocType,
  ): URLSearchParams {
    const { params, filters } = searchToResultsParams({
      text,
      chips: mentions as ResultsMention[],
      docType: tab,
      toggles: { onlyMyChannels, includeBotMessages },
    });

    // The human-readable label the top bar shows. Same tokens the results page renders,
    // resolved through the palette's own user/channel data.
    const display = buildTokens(filters, {
      userName: id => {
        const user = byId.get(id);
        return user ? getUserDisplayName(user) : undefined;
      },
      channelName: id => {
        const found = channels.find(c => c.channel.id === id);
        return found ? formatChannelLabel(found) : undefined;
      },
      userGroupName: id => {
        const group = userGroupsById.get(id);
        return group ? (group.alias ?? group.name) : undefined;
      },
    })
      // Prefix + value: the token splits them so the glyph can sit between, but the label
      // is one string and needs both, or it reads `Nasim Sheikh` instead of `from:Nasim`.
      .map(token => `${token.prefix ?? ''}${token.label}`)
      // Free text sits after the chips, matching how it was typed ("test @user").
      .concat(text.trim() ? [text.trim()] : [])
      .join(' ');
    if (display) params.set('display', display);

    return params;
  }

  // Keep the palette's history entry carrying the current search. The palette can be left
  // in many ways — opening a DM, a channel, a message, a ticket, the results page — and
  // each goes through its own handler, so recording it here is what makes ANY of them
  // restorable when the user comes back.
  useEffect(() => {
    if (!open) return;
    setPayload({
      text: searchText,
      // The cast is the hook's looser `prefix: string` meeting the editor's prefix union —
      // same values at runtime, they're only ever set from that union.
      mentions: selectedMentions.map(m => ({ ...m, name: m.name ?? m.id })) as ChipData[],
      // Scope travels with the search: without it, back-navigation would restore the query
      // but silently re-run it at the default scope.
      toggles: { onlyMyChannels, includeBotMessages },
      // The view too, or coming back would restore the query outside it.
      ...(ticketView ? { ticketView } : {}),
      // And how it started: a Cmd+F search brought back by Back is still one.
      sessionOrigin,
    });
  }, [
    open,
    searchText,
    selectedMentions,
    onlyMyChannels,
    includeBotMessages,
    ticketView,
    sessionOrigin,
    setPayload,
  ]);

  // Leave the palette for the full-screen results page via the "Expand to full-page search" row.
  // Logged as its own event so the jump-out rate is readable per palette and trigger.
  const goToSearchResults = (
    trigger: 'click' | 'keyboard',
    // The header icon, or a section's "See N more"; left out for the row or the banner standing
    // in for it.
    via?: 'header' | 'see_more',
    // The tab to land on, for "See N more"; otherwise the one the palette is on.
    tab?: SearchResultsDocType,
  ): void => {
    // The row fires both onClick and cmdk's onSelect for one activation — first one wins. Over a
    // dialog the palette never leaves for the results page (its ways out aren't offered).
    if (navigatingToResultsRef.current || overPageDialog) return;
    navigatingToResultsRef.current = true;
    showResultsTriggerRef.current = 'keyboard';

    // Mark the close as a navigation so the palette's entry isn't popped out from under
    // us. The search itself is already on that entry, kept current by the effect above.
    markNavigating();

    // Metrics must never be able to swallow the navigation. "See N more" is tracked by its own
    // row (SEE_MORE_SECTION), not as the show-results row.
    try {
      if (via !== 'see_more' && searchSessionId && currentUserID) {
        searchMetricsService.trackShowResults({
          searchSessionId,
          userId: currentUserID,
          queryText: searchText.trim(),
          tab: activeTab,
          trigger,
          searchMode,
          filtersUsed: selectedMentions.length,
        });
      }
    } catch {
      // Swallowed on purpose — a broken log line must not block the results page.
    }
    // An empty palette has nothing to remember; full page opens on its recents instead.
    if (searchText.trim() || selectedMentions.length > 0) recentSearches.save();
    // Remembered so collapsing full page returns the user here, not to a modal over the results.
    saveFullPageOrigin(openedAtHrefRef.current, sessionOrigin);
    endedInFullPageRef.current = true;
    if (workspaceId && currentUserID) {
      const ids = { workspaceId, userId: currentUserID, searchSessionId };
      // The banner stands in for the row while it shows, so it is the entry point.
      const fromBanner = !via && showReturnBanner;
      if (fromBanner) recordReturnBanner(ids, 'clicked', policyOptions);
      // A Cmd+F palette goes to full page too, but never teaches the open-size policy.
      recordExpandToFullPage(
        ids,
        via ?? (fromBanner ? 'banner' : 'expand_row'),
        fullPageSearch && !isMobile && sessionOrigin === 'search',
      );
    }

    // Land on the tab the user was already filtering by — Messages stays on Messages,
    // Files on Files, and so on. Tabs with no results-page docType (and plain All) fall
    // through to undefined, which leaves the page on its own default.
    const docType = tab ?? TAB_TO_DOC_TYPE[activeTab as keyof typeof TAB_TO_DOC_TYPE];
    const resultsParams = buildSearchParams(
      searchText,
      selectedMentions,
      usersById,
      allChannels,
      docType,
    );
    // The highlighted result stays highlighted across the switch: the one highlighted now, or —
    // reaching for the expand icon moves the pointer off the list, which clears the highlight —
    // the last one highlighted.
    const selectedResultId =
      commandRef.current
        ?.querySelector('[cmdk-item][aria-selected="true"][data-result-id]')
        ?.getAttribute('data-result-id') ?? lastHighlightedResultIdRef.current;
    if (selectedResultId) resultsParams.set(SELECTED_RESULT_PARAM, selectedResultId);
    const resultsUrl = `/search-results?${resultsParams.toString()}`;
    const leave = (): void => {
      growingToFullPageRef.current = false;
      setGrowingToFullPage(false);
      setExpandIsSlow(false);
      onOpenChange(false);
      announceFullPageOpened();
      // The page's box takes focus once the palette has gone, but stops waiting after a while: a
      // search slower than that would leave focus nowhere, so the hand-off gives it to the box.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (!active || active === document.body) focusFullPageSearch();
      });
    };
    // Only the app-level palette grows: a page's own copy (the chat directory's) is rendered inside
    // the page full page keeps underneath, whose frozen location never shows the hand-off. Mobile
    // has no modal size to grow from — the palette is already full screen — the top bar's inline
    // palette sits in a popover, not over the page, and a palette opened over full page (mod+/)
    // has nothing to grow over: the route's search changes, not its path.
    const root = commandRef.current;
    if (!root || !fullPageSearch || isMobile || inline || isFullPageSearchPath(location.pathname)) {
      leave();
      void navigate(resultsUrl);
      return;
    }
    // The palette holds still while the page gets ready behind it, then full page opens out of it
    // (the effect on the location).
    growingToFullPageRef.current = true;
    setGrowingToFullPage(true);
    setTimeout(() => {
      if (growingToFullPageRef.current) setExpandIsSlow(true);
    }, EXPAND_SPINNER_DELAY_MS);
    holdForFullPage(root);
    pendingHandOffRef.current = leave;
    expectFullPageReady();
    void navigate(resultsUrl);
    // A navigation that never lands must not strand the user in a palette that no longer responds.
    setTimeout(() => {
      if (pendingHandOffRef.current !== leave) return;
      pendingHandOffRef.current = null;
      leave();
    }, HAND_OFF_TIMEOUT_MS);
  };

  // A section's "See N more": full page on that section's tab, grown into like the expand row.
  const handleSeeMoreNavigate = (tab: SearchResultsDocType): void => {
    goToSearchResults('click', 'see_more', tab);
  };

  const acceptTypeAutocomplete = useCallback(() => {
    if (!typeAutocomplete.suggestion || !typeAutocomplete.match) return;
    if (insertTextRef.current && typeAutocomplete.suffix) {
      insertTextRef.current(typeAutocomplete.suffix);
    }
    const beforeType = searchText.slice(0, typeAutocomplete.match.index) || '';
    const newText = beforeType + 'type:' + typeAutocomplete.suggestion.name;
    setSearch(newText);
  }, [typeAutocomplete, searchText, setSearch]);

  // File preview modal state
  const [previewFile, setPreviewFile] = useState<{
    fileName: string;
    fileUrl: string;
    mimeType: string;
    fileSize: number;
  } | null>(null);
  const [previewTicket, setPreviewTicket] = useState<DisplaySearchResult | null>(null);
  const [hoveredResult, setHoveredResult] = useState<DisplaySearchResult | null>(null);
  // The result row last highlighted, by the arrows or the pointer, for the expand to carry.
  const lastHighlightedResultIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open) lastHighlightedResultIdRef.current = null;
  }, [open]);
  const [keyboardSelectedResult, setKeyboardSelectedResult] = useState<DisplaySearchResult | null>(
    null,
  );

  // ── Ticket merge mode (only when opened via support screen search button) ─
  const [deskMergeMode, setDeskMergeMode] = useState(false);
  const [selectedMergeTickets, setSelectedMergeTickets] = useState<
    Map<string, DisplaySearchResult>
  >(new Map());
  const [showMergeDialog, setShowMergeDialog] = useState(false);

  // Whether the search feedback view is showing in place of the results.
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  // Feedback is about search results, so it's hidden in the context-picker and desk-merge modes.
  const canPostFeedback = useCanPostSearchFeedback() && !contextSelectionMode && !deskMergeMode;

  // Only the real search palette keeps history — not the context picker or desk-merge mode.
  const recentSearchesEnabled = !contextSelectionMode && !deskMergeMode;
  const recentSearches = useRecentSearches({
    open,
    enabled: recentSearchesEnabled,
    workspaceId,
    userId: currentUserID,
    query: {
      text: searchText,
      filterChips: selectedMentions as ChipData[],
      tab: activeTab,
      onlyMyChannels,
      includeBotMessages,
    },
  });

  // Extract ticketId from a desk email result for merge
  const getDeskTicketId = (result: DisplaySearchResult): string | null => {
    if (result.type === 'conversation' && result.searchContext?.subApp === 'DESK') {
      return result.searchContext?.ticketId || null;
    }
    return null;
  };

  const toggleDeskMergeMode = useCallback(() => {
    setDeskMergeMode(prev => {
      if (prev) setSelectedMergeTickets(new Map());
      return !prev;
    });
  }, []);

  const handleToggleDeskMergeSelect = useCallback((result: DisplaySearchResult) => {
    const ticketId = result.searchContext?.ticketId;
    if (!ticketId) return;
    setSelectedMergeTickets(prev => {
      const next = new Map(prev);
      if (next.has(ticketId)) {
        next.delete(ticketId);
      } else {
        next.set(ticketId, result);
      }
      return next;
    });
  }, []);

  const clearDeskMergeSelection = useCallback(() => {
    setSelectedMergeTickets(new Map());
  }, []);

  const DISPLAY_LIMIT = 5;

  // Suppress hover highlights when dialog first opens to prevent dual-highlight
  // (CSS :hover on one item + aria-selected on another) when mouse is already resting in the dialog area
  const [suppressHover, setSuppressHover] = useState(false);
  const hasNavigatedRef = useRef(false);

  // Suppress hover on open to prevent dual-highlight when mouse is already in dialog area
  useEffect(() => {
    if (open) {
      setSuppressHover(true);
    }
  }, [open]);

  // Track previous search text to detect when cleared
  const prevSearchTextRef = useRef('');

  // Handle Lexical editor change - extract text and mentions
  const handleEditorChange = useCallback(
    (
      text: string,
      mentions: Array<{ id: string; type: ChipType; prefix?: string; name?: string }>,
    ) => {
      // Slash-command mode: the hook consumes `/`-prefixed text (keeping it OUT of the search
      // hook so Vespa never runs) and returns true; keep prevSearchTextRef in sync and bail.
      if (handleEditorText(text)) {
        // On the transition INTO command mode, drop any prior query + mentions so a pending
        // debounced Vespa search can't repopulate results and the old query doesn't resurface
        // when Cmd+K reopens (resetSearchState clears results/pagination but not the query text).
        if (!prevSearchTextRef.current.startsWith('/')) {
          setSearch('');
          setSelectedMentions([]);
        }
        prevSearchTextRef.current = text;
        return;
      }

      const trimmedText = text.trim();
      const prevTrimmedText = prevSearchTextRef.current.trim();

      // Start a new session when text is cleared (had content, now empty)
      // BUT don't trigger if mentions are present (indicates filter operator usage like from:/in:)
      if (prevTrimmedText && !trimmedText && mentions.length === 0) {
        onClose('clear');
        onOpen('keyboard_shortcut');
      }

      setSearch(text);
      setSearchText(text); // This will be used for search, mentions filtered separately
      setSelectedMentions(mentions);

      // Update refs for next comparison
      prevSearchTextRef.current = text;
    },
    [onClose, onOpen, handleEditorText],
  );

  // On a mention pick: quick-switch (navigate to the DM/channel) only when the box is truly
  // empty; otherwise it becomes a prefix-less mention-filter chip (mentions/channelMentions).
  const handleMentionSelect = useCallback(
    async (mention: { id: string; name: string; type: ChipType; email?: string }) => {
      // Quick-switch only for a "pure" bare mention: no chips AND nothing typed before the
      // trigger. "hi @vishal" has preceding text, so it becomes a mention filter instead.
      const triggerChar = mention.type === ChipType.CHANNEL ? '#' : '@';
      const triggerIndex = searchText.lastIndexOf(triggerChar);
      const hasTextBeforeMention =
        triggerIndex > 0 && searchText.slice(0, triggerIndex).trim().length > 0;
      // A `mentions:` pick is always a filter — the user asked for one by name. Only a
      // bare `@`/`#` in an otherwise-empty box still jumps to the DM/channel.
      const isQuickSwitch =
        mentionSearchType !== ChipType.MENTIONS &&
        selectedMentions.length === 0 &&
        !hasTextBeforeMention;

      if (mention.type === ChipType.CHANNEL && channelTrigger === '#' && isQuickSwitch) {
        setMentionSearchType(null);
        setMentionSearchQuery('');
        setChannelTrigger(null);
        setSelectedMentionIndex(0);
        onOpenChange(false);
        void navigate(`/chat/dir/${mention.id}`);
        return;
      }

      // Navigate to the DM only in quick-switch; otherwise fall through to a mention chip.
      if (mention.type === ChipType.USER && userTrigger === '@' && isQuickSwitch) {
        setMentionSearchType(null);
        setMentionSearchQuery('');
        setUserTrigger(null);
        setSelectedMentionIndex(0);
        onOpenChange(false);

        // Use the same navigation logic as clicking a user in default view
        const result: DisplaySearchResult = {
          id: mention.id,
          type: 'user',
          title: mention.name,
          subtitle: mention.email || '',
          relevanceScore: 1,
          metadata: {},
        };
        await navigateToUser(result, navigate, channelData || [], {
          callerUserId: currentUserID,
          ...(profileFallbackAnchorChannelId && { profileFallbackAnchorChannelId }),
        });
        return;
      }

      if (insertMentionRef.current) {
        // Open the settle window (see declaration) — hides the suffix for this commit only.
        justCommittedMentionRef.current = true;
        insertMentionRef.current({
          id: mention.id,
          name: mention.name,
          type: mention.type,
          ...(mention.email ? { email: mention.email } : {}),
        });

        // Clear mention search state after a delay to allow insertion to complete
        setTimeout(() => {
          justCommittedMentionRef.current = false;
          setMentionSearchType(null);
          setMentionSearchQuery('');
          setChannelTrigger(null);
          setUserTrigger(null);
          setSelectedMentionIndex(0);
        }, 100);
      }
    },
    [
      channelTrigger,
      userTrigger,
      onOpenChange,
      navigate,
      selectedMentions,
      searchText,
      mentionSearchType,
    ],
  );

  /**
   * Land a picked date as a single chip. A preset carries its keyword and shows its label
   * (`before:Last 7 days`); a typed day carries the date itself. Either way it's one chip,
   * and the keyword is expanded to its two bounds at the request boundary
   * (`dateFiltersFromChips`), so what's sent is unchanged — only what's read is friendlier.
   */
  const selectDate = useCallback(
    (option: { id: string; name: string }) => {
      // `on:` keeps the keyword, so the window stays live. A bound prefix means something
      // else entirely — `before:yesterday` is "older than yesterday", not "on yesterday" —
      // so the preset is resolved to a concrete date and lands on that bound.
      const bounds = dateTrigger === 'on:' ? null : resolveDateKeyword(option.id);
      const resolved = bounds ? bounds.after : option.id;
      void handleMentionSelect({ id: resolved, name: resolved, type: ChipType.DATE });
    },
    [handleMentionSelect, dateTrigger],
  );

  // Store the insertMention function when it's ready
  const handleCommitEntityReady = useCallback((commitEntity: () => boolean) => {
    commitEntityRef.current = commitEntity;
  }, []);

  const handleInsertMentionReady = useCallback(
    (
      insertMention: (item: { id: string; name: string; email?: string; type?: ChipType }) => void,
    ) => {
      insertMentionRef.current = insertMention;
    },
    [],
  );

  // Handle user search from mention plugin
  const handleUserSearch = useCallback(
    (query: string | null, trigger?: '@' | 'from:' | 'to:' | 'with:' | 'assignee:' | 'in:@') => {
      // In `/call`/`/chat` mode, `@` is a literal character in the message — never
      // open the user mention picker.
      if (isInCommandMode()) return;
      if (query === null) {
        // Mention search was cancelled/cleared
        setMentionSearchType(null);
        setMentionSearchQuery('');
        setUserTrigger(null);
        setSelectedMentionIndex(0);
        return;
      }
      setMentionSearchQuery(query);
      setMentionSearchType(ChipType.USER);
      setUserTrigger(trigger ?? 'from:');
      setSelectedMentionIndex(0); // Reset selection when search changes
    },
    [isInCommandMode],
  );

  // Handle channel search from mention plugin
  const handleChannelSearch = useCallback(
    (query: string | null, trigger?: '#' | 'in:' | 'in:#' | 'in:@') => {
      // In `/call`/`/chat` mode, `#` is a literal character in the message — never
      // open the channel mention picker.
      if (isInCommandMode()) return;
      if (query === null) {
        // Mention search was cancelled/cleared
        setMentionSearchType(null);
        setMentionSearchQuery('');
        setChannelTrigger(null);
        setSelectedMentionIndex(0);
        return;
      }
      setMentionSearchQuery(query);
      // When trigger is 'in:@', we want to show DMs (not users!)
      // When trigger is 'in:#', we want to show only channels
      // When trigger is 'in:', we want to show both channels and DMs
      // When trigger is '#', we want to show only channels (quick switcher)
      if (trigger === 'in:@') {
        // 'in:@' shows DMs only (not users!)
        setMentionSearchType(ChipType.CHANNEL);
        setChannelTrigger('in:@');
      } else if (trigger === 'in:#') {
        // Show only channels (like '#' trigger but with 'in:' prefix)
        setMentionSearchType(ChipType.CHANNEL);
        setChannelTrigger('in:#');
      } else if (trigger === '#') {
        // '#' trigger - show only channels (Slack-style quick switcher)
        setMentionSearchType(ChipType.CHANNEL);
        setChannelTrigger('#');
      } else {
        // Plain 'in:' - show both channels and DMs
        setMentionSearchType(ChipType.CHANNEL);
        setChannelTrigger('in:');
      }
      setSelectedMentionIndex(0); // Reset selection when search changes
    },
    [isInCommandMode],
  );

  // Handle priority search from mention plugin. Priority is a closed enum, so
  // there is no backend lookup — we just track the typed query to filter the
  // static value list (availablePriorities).
  const handlePrioritySearch = useCallback(
    (query: string | null) => {
      // In `/call`/`/chat` mode, `priority:` is literal message text.
      if (isInCommandMode()) return;
      if (query === null) {
        setMentionSearchType(null);
        setMentionSearchQuery('');
        setSelectedMentionIndex(0);
        return;
      }
      setMentionSearchQuery(query);
      setMentionSearchType(ChipType.PRIORITY);
      setSelectedMentionIndex(0);
    },
    [isInCommandMode],
  );

  // Date search from the mention plugin. Like priority, the candidates are a fixed list,
  // so there's no lookup — we just track the typed query and which bound was triggered.
  const handleDateSearch = useCallback(
    (query: string | null, trigger?: 'on:' | 'after:' | 'before:') => {
      if (isInCommandMode()) return;
      if (trigger) setDateTrigger(trigger);
      if (query === null) {
        setMentionSearchType(null);
        setMentionSearchQuery('');
        setSelectedMentionIndex(0);
        return;
      }
      setMentionSearchQuery(query);
      setMentionSearchType(ChipType.DATE);
      setSelectedMentionIndex(0);
    },
    [isInCommandMode],
  );

  // Board search. Boards are a workspace list, so candidates come from Zero rather than a
  // static enum — but like priority there's no backend lookup, just name filtering.
  const handleBoardSearch = useCallback(
    (query: string | null) => {
      if (isInCommandMode()) return;
      if (query === null) {
        setMentionSearchType(null);
        setMentionSearchQuery('');
        setSelectedMentionIndex(0);
        return;
      }
      setMentionSearchQuery(query);
      setMentionSearchType(ChipType.BOARD);
      setSelectedMentionIndex(0);
    },
    [isInCommandMode],
  );

  // `mentions:` search. The only typeahead over two kinds of thing — a message can mention
  // a person or reference a channel — so the picked candidate's own type lands on the chip.
  const handleMentionsSearch = useCallback(
    (query: string | null) => {
      if (isInCommandMode()) return;
      if (query === null) {
        setMentionSearchType(null);
        setMentionSearchQuery('');
        setSelectedMentionIndex(0);
        return;
      }
      setMentionSearchQuery(query);
      setMentionSearchType(ChipType.MENTIONS);
      setUserTrigger(null);
      setChannelTrigger(null);
      setSelectedMentionIndex(0);
    },
    [isInCommandMode],
  );

  // `from:` typeahead user candidates. Uses the same data source and rank as
  // plain user search (useUserSearch + rankUsers) so a query like "abhi"
  // returns the same Abhisheks in the same order regardless of how the user
  // typed it. ChatInput `@` mentions still go through useMentionSearch
  // because they need chat-context signals (channel participants, recency).

  // When using 'in:' (plain), we want to show both channels AND users
  // So we need to also fetch users for that case
  // But NOT for 'in:#' which should only show channels
  // `mentions:` searches people too, so it has to reach `useUserSearch` with the query.
  // Left out, the hook is called with '' — which returns the default everyone-list, and
  // rankUsersWithMfu only *ranks* what it's handed, so nothing would filter it back down.
  const mentionUsersQuery =
    mentionSearchType === ChipType.USER ||
    mentionSearchType === ChipType.MENTIONS ||
    channelTrigger === 'in:'
      ? mentionSearchQuery
      : '';
  const mentionUsers = useUserSearch(mentionUsersQuery, CMDK_USER_LIMIT);

  const deskChannelId = useMemo(() => {
    const inMention = selectedMentions.find(m => m.type === ChipType.CHANNEL && m.prefix === 'in:');
    if (!inMention) return undefined;
    const match = allChannels.find(c => c.channel.id === inMention.id);
    return match && isDeskChannelType(match.channel.type) ? inMention.id : undefined;
  }, [selectedMentions, allChannels]);
  const isDeskContext = !!deskChannelId || activeTab === TabType.DESK;
  const deskContacts = useDeskContacts(deskChannelId);
  const deskPeopleId = deskChannelId ?? (activeTab === TabType.DESK ? ALL_DESK : undefined);
  const deskPeople = useDeskPeople(deskPeopleId);
  const isDeskPeopleTrigger = isDeskContext && (userTrigger === 'from:' || userTrigger === 'to:');

  // Available users - populated when:
  // 1. mentionSearchType is USER (direct user search like @, from:, assignee:, in:@)
  // 2. channelTrigger is 'in:' (combined search - show both channels and users)
  // In a Desk channel, `from:`/`to:` instead surface synced mailbox contacts
  // (id = email) so the chip carries an address for the mail from/to filter.
  const availableUsers = useMemo<
    Array<{ id: string; name: string; status?: string; email?: string; displayName?: string }>
  >(() => {
    if (isDeskPeopleTrigger) {
      const raw = mentionSearchQuery.trim();
      const q = raw.toLowerCase();
      const deskPool = userTrigger === 'to:' ? deskPeople.recipients : deskPeople.senders;
      const byEmail = new Map<string, { email: string; name: string | null }>();
      for (const p of deskPool) {
        const e = p.email.toLowerCase();
        if (!byEmail.has(e)) byEmail.set(e, { email: p.email, name: p.name });
      }
      for (const c of deskContacts) {
        const e = c.email.toLowerCase();
        const existing = byEmail.get(e);
        if (!existing) byEmail.set(e, { email: c.email, name: c.name });
        else if (!existing.name && c.name) existing.name = c.name;
      }
      const pool = Array.from(byEmail.values());
      const matches = q
        ? pool.filter(
            p => p.email.toLowerCase().includes(q) || (p.name?.toLowerCase().includes(q) ?? false),
          )
        : pool;
      const items = matches.slice(0, CMDK_USER_LIMIT).map(p => ({
        id: p.email,
        name: p.name || p.email,
        email: p.email,
      }));
      const looksLikeEmail = /\S+@\S+\.\S+/.test(raw);
      const exactMatch = items.some(i => i.email.toLowerCase() === q);
      if (looksLikeEmail && !exactMatch) {
        items.unshift({ id: raw, name: raw, email: raw });
      }
      return items;
    }

    // `to:` is desk-only and handled above; scoped to USER mode so a stale trigger from an
    // earlier `to:` can't blank the People section of a later `mentions:` search.
    if (userTrigger === 'to:' && mentionSearchType === ChipType.USER) return [];
    if (
      mentionSearchType !== ChipType.USER &&
      mentionSearchType !== ChipType.MENTIONS &&
      channelTrigger !== 'in:'
    )
      return [];
    // `useUserSearch` slices to CMDK_USER_LIMIT *before* ranking, so a frequently-used
    // person can be dropped from `mentionUsers` entirely. `rankUsersWithMfu` recovers
    // MFU-weighted matches from the full `allUsers` list so they can float back up.
    return rankUsersWithMfu(mentionUsers, allUsers, mentionSearchQuery, dmContactRecency).map(
      user => ({
        id: user.id,
        name: user.name,
        status: user.status,
        ...(user.displayName && { displayName: user.displayName }),
        ...(user.email && { email: user.email }),
      }),
    );
  }, [
    isDeskPeopleTrigger,
    userTrigger,
    deskContacts,
    deskPeople,
    mentionUsers,
    allUsers,
    mentionSearchQuery,
    mentionSearchType,
    channelTrigger,
    dmContactRecency,
  ]);

  // Filter mention results for channels.
  // Mirrors the plain-search regular/DM split in useSearchMetrics so `in:` typeahead
  // matches the same channels the rest of the app does (fuzzy + hyphen-strip via
  // searchChannels). DM/Group DM matching is unchanged: comma-split AND-semantics
  // against participant searchableNames.

  // Regular channels (excludes DMs) - used for `in:` and `in:#` triggers
  // When DESK tab is active, show only email channels; otherwise exclude them.
  const availableRegularChannels = useMemo(() => {
    if (mentionSearchType !== ChipType.CHANNEL && mentionSearchType !== ChipType.MENTIONS)
      return [];

    // Filter to only regular channels (no DMs), then scope by active tab
    const regularChannels = allChannels.filter(({ channel }) => {
      if (isDMChannel(channel.scopeType)) return false;
      if (activeTab === TabType.DESK) return isDeskChannelType(channel.type);
      return true;
    });

    // Apply search filtering
    const filtered = filterChannelsBySearchableNames(regularChannels, mentionSearchQuery, {
      excludeDMs: false, // Already filtered above
    });

    // Apply stricter filtering when there's a query
    const query = mentionSearchQuery.toLowerCase().trim();
    if (query) {
      const queryParts = query.split(/[,\s]+/).filter(Boolean);
      const strictlyFiltered = filtered.filter(({ channel }) => {
        const nameLower = channel.name.toLowerCase();
        return queryParts.every(part => nameLower.includes(part));
      });
      return strictlyFiltered.map(({ channel }) => ({ channel, displayName: channel.name }));
    }

    return filtered.map(({ channel }) => ({ channel, displayName: channel.name }));
  }, [allChannels, mentionSearchQuery, mentionSearchType, activeTab]);

  // Helper to get display name for a DM channel - includes self-DMs (notes to yourself)
  const getDMDisplayNameWithSelf = useCallback(
    (channel: Channel, searchableNames?: string[]): string => {
      if (!isDMChannel(channel.scopeType)) return channel.name;

      // For DMs, use participant names if available
      if (searchableNames && searchableNames.length > 0) {
        return searchableNames.join(', ');
      }

      // Fallback: try to get names from usersById
      const otherUserIds = getDMParticipantIdsToFetch(channel, currentUserID);

      // Check if this is a self-DM (only current user)
      const allParticipants = parseDMParticipantIds(channel);
      const isSelfDM = allParticipants.length === 1 && allParticipants[0] === currentUserID;

      if (isSelfDM) {
        // For self-DMs, show "You" or the user's own name
        const currentUser = usersById.get(currentUserID);
        const currentUserName = currentUser
          ? currentUser.displayName || currentUser.name
          : undefined;
        return currentUserName ? `${currentUserName} (You)` : 'You';
      }

      // Regular DM with others
      const otherNames = otherUserIds
        .map(id => {
          const u = usersById.get(id);
          return u ? u.displayName || u.name : undefined;
        })
        .filter((n): n is string => !!n);

      return otherNames.length > 0 ? otherNames.join(', ') : 'Group Chat';
    },
    [usersById, currentUserID],
  );

  // DMs and Group DMs - used for `in:` trigger (includes self-DMs / notes to yourself)
  // Hidden when DESK tab is active — only email channels are relevant there.
  const availableDMs = useMemo(() => {
    if (mentionSearchType !== ChipType.CHANNEL) return [];
    if (activeTab === TabType.DESK) return [];

    // Filter to only DM channels
    const dmChannels = allChannels.filter(({ channel }) => isDMChannel(channel.scopeType));

    // Apply search filtering
    const filtered = filterChannelsBySearchableNames(dmChannels, mentionSearchQuery, {
      excludeDMs: false,
    });

    // Apply stricter filtering when there's a query
    const query = mentionSearchQuery.toLowerCase().trim();
    if (query) {
      const queryParts = query.split(/[,\s]+/).filter(Boolean);
      const strictlyFiltered = filtered.filter(({ channel, searchableNames }) => {
        // Check if this is a self-DM
        const allParticipants = parseDMParticipantIds(channel);
        const isSelfDM = allParticipants.length === 1 && allParticipants[0] === currentUserID;

        if (isSelfDM) {
          // For self-DMs, check if query matches current user's name or "you"
          const currentUserName = usersById.get(currentUserID)?.name?.toLowerCase() || '';
          const selfDMNames = ['you', currentUserName].filter(Boolean);
          return queryParts.every(part => selfDMNames.some(name => name.includes(part)));
        }

        // Get names to check: use searchableNames or fallback to usersById lookup
        const namesToCheck =
          searchableNames && searchableNames.length > 0
            ? searchableNames
            : getDMParticipantIdsToFetch(channel, currentUserID)
                .map(id => usersById.get(id)?.name)
                .filter((n): n is string => !!n);

        if (namesToCheck.length === 0) return false;

        const namesLower = namesToCheck.map(n => n.toLowerCase());
        // All query parts must match at least one participant name
        return queryParts.every(part => namesLower.some(name => name.includes(part)));
      });

      // Map to display format, filtering out DMs with no resolvable names
      return strictlyFiltered
        .map(({ channel, searchableNames }) => {
          const displayName = getDMDisplayNameWithSelf(channel, searchableNames);
          // Only include if we have actual participant names
          if (displayName === 'Group Chat') {
            return null;
          }
          return { channel, displayName };
        })
        .filter((item): item is { channel: Channel; displayName: string } => item !== null);
    }

    // No query: show all DMs including self-DMs (with proper display names)
    return filtered
      .map(({ channel, searchableNames }) => {
        const displayName = getDMDisplayNameWithSelf(channel, searchableNames);
        // Only include if we have actual participant names
        if (displayName === 'Group Chat') {
          return null;
        }
        return { channel, displayName };
      })
      .filter((item): item is { channel: Channel; displayName: string } => item !== null);
  }, [
    allChannels,
    mentionSearchQuery,
    mentionSearchType,
    getDMDisplayNameWithSelf,
    usersById,
    currentUserID,
    activeTab,
  ]);

  // Legacy export for backward compatibility (combines both)
  const availableChannels = useMemo(() => {
    return [...availableRegularChannels, ...availableDMs];
  }, [availableRegularChannels, availableDMs]);

  // `mentions:` and the bare `@` typeahead both offer user-groups — picking one lands a
  // `groupMentions` filter. The shared hook matches name + alias.
  const availableUserGroups = useUserGroupSearch(mentionSearchQuery, MENTION_GROUP_MAX);

  // The `@` typeahead's flat list: people, then user-groups (paged). Other USER triggers
  // (from:/assignee:/…) are people-only. `type` tells the editor which chip to land.
  const atMentionItems = useMemo<AtMentionCandidate[]>(() => {
    const people: AtMentionCandidate[] = availableUsers.map(user => ({
      type: ChipType.USER,
      id: user.id,
      name: getUserDisplayName(user),
      isDeactivated: isUserDeactivated(user),
      ...(user.email ? { email: user.email } : {}),
    }));
    // Only the bare `@` list is sectioned + paged; other user triggers stay one people list.
    if (mentionSearchType !== ChipType.USER || userTrigger !== '@') return people;

    // People first, then user-groups; each keeps its own order and pages independently.
    const visiblePeople = people.slice(
      0,
      expandedMentionGroups.people ? MENTION_GROUP_MAX : MENTION_GROUP_PAGE,
    );
    const groups: AtMentionCandidate[] = availableUserGroups.map(group => ({
      type: ChipType.USER_GROUP,
      id: group.id,
      name: group.name,
      alias: group.alias ?? null,
      isDeactivated: group.isActive === false,
    }));
    const visibleGroups = groups.slice(
      0,
      expandedMentionGroups.userGroups ? MENTION_GROUP_MAX : MENTION_GROUP_PAGE,
    );
    return [...visiblePeople, ...visibleGroups];
  }, [availableUsers, availableUserGroups, mentionSearchType, userTrigger, expandedMentionGroups]);

  // Commit a picked `@` row — person (may quick-switch to DM) or user-group chip; routed by type.
  const handleAtMentionSelect = useCallback(
    (item: AtMentionCandidate) =>
      void handleMentionSelect({
        id: item.id,
        // A group's chip reads its `@`-handle (alias), like the compose box; users keep their name.
        name: item.type === ChipType.USER_GROUP ? (item.alias ?? item.name) : item.name,
        type: item.type,
        ...(item.email ? { email: item.email } : {}),
      }),
    [handleMentionSelect],
  );

  /** `mentions:` candidates by section (people/user-groups/channels). Regular channels only (no DMs). */
  const mentionCandidates = useMemo<
    Record<MentionGroupKey, Array<{ id: string; name: string; type: ChipType }>>
  >(() => {
    if (mentionSearchType !== ChipType.MENTIONS) {
      return { people: [], channels: [], userGroups: [] };
    }
    return {
      people: availableUsers
        .slice(0, MENTION_GROUP_MAX)
        .map(u => ({ id: u.id, name: u.name, type: ChipType.USER })),
      channels: availableRegularChannels
        .slice(0, MENTION_GROUP_MAX)
        .map(({ channel, displayName }) => ({
          id: channel.id,
          name: displayName,
          type: ChipType.CHANNEL,
        })),
      userGroups: availableUserGroups
        .slice(0, MENTION_GROUP_MAX)
        // Show/commit the `@`-handle (alias) like the compose box, falling back to the name.
        .map(g => ({ id: g.id, name: g.alias ?? g.name, type: ChipType.USER_GROUP })),
    };
  }, [mentionSearchType, availableUsers, availableRegularChannels, availableUserGroups]);

  useEffect(() => {
    setExpandedMentionGroups({ people: false, channels: false, userGroups: false });
  }, [mentionSearchQuery, mentionSearchType]);

  /** The flat list the keyboard indexes — exactly the visible rows, so arrows never hit a hidden one. */
  const availableMentionTargets = useMemo<Array<{ id: string; name: string; type: ChipType }>>(
    () =>
      MENTION_GROUPS.flatMap(group =>
        mentionCandidates[group.key].slice(
          0,
          expandedMentionGroups[group.key] ? MENTION_GROUP_MAX : MENTION_GROUP_PAGE,
        ),
      ),
    [mentionCandidates, expandedMentionGroups],
  );

  // Priority typeahead — the closed TicketPriority enum, prefix-filtered by the query.
  // `id` is the canonical uppercase value (wire/backend); `name` is the capitalized
  // dropdown label. The chip renders lowercase (buildChipText), so the two are decoupled.
  const availablePriorities = useMemo(() => {
    if (mentionSearchType !== ChipType.PRIORITY) return [];
    const query = mentionSearchQuery.trim().toLowerCase();
    return Object.values(TicketPriority)
      .map(value => ({ id: value, name: value.charAt(0) + value.slice(1).toLowerCase() }))
      .filter(({ id }) => (query ? id.toLowerCase().startsWith(query) : true));
  }, [mentionSearchType, mentionSearchQuery]);

  const [allBoardsForSearch] = useCachedQuery(queries.getAllBoardsList());
  /** Board candidates, filtered by name. The chip carries the id the backend matches on. */
  const availableBoards = useMemo(() => {
    if (mentionSearchType !== ChipType.BOARD) return [];
    const query = mentionSearchQuery.trim().toLowerCase();
    const boards = (allBoardsForSearch ?? []) as ReadonlyArray<{ id: string; name: string }>;
    return boards
      .filter(b => (query ? b.name?.toLowerCase().includes(query) : true))
      .slice(0, 20)
      .map(b => ({ id: b.id, name: b.name }));
  }, [mentionSearchType, mentionSearchQuery, allBoardsForSearch]);

  /**
   * Date candidates: the presets resolved to concrete dates, plus whatever the user has
   * typed if it already looks like a date. `id` is the date the chip carries; `name` is the
   * label. Presets resolve here so the chip holds a real date rather than a keyword the
   * parser may not know.
   */
  const availableDates = useMemo(() => {
    if (mentionSearchType !== ChipType.DATE) return [];
    const query = mentionSearchQuery.trim().toLowerCase();
    // The chip carries the *keyword*, not the window it resolves to: a preset means "last
    // 7 days from whenever this runs", and freezing it to today's dates would quietly go
    // stale in a restored search. Only offered when we can resolve it, so a chip never
    // stands for a window the backend and the UI would compute differently.
    const presets = DATE_RANGE_OPTIONS.filter(
      opt => opt.value && resolveDateKeyword(opt.value),
    ).map(opt => ({ id: opt.value, name: opt.label }));
    // A typed date is always offered first, so an exact day never needs a preset.
    const typed = /^\d{4}-\d{2}-\d{2}$/.test(query) ? [{ id: query, name: query }] : [];
    return [
      ...typed,
      ...presets.filter(o => (query ? o.name.toLowerCase().includes(query) : true)),
    ];
  }, [mentionSearchType, mentionSearchQuery]);

  // The highlighted candidate in the open mention popup — the exact row Enter/click selects.
  // Reads the same arrays the Enter handler indexes, so the ghost never disagrees with Enter.
  const mentionActiveLabel = useMemo<string | null>(() => {
    if (mentionSearchType === ChipType.USER) {
      // People + user-groups are one interleaved list under `@`. The ghost completes to the
      // row's displayed primary — a group's `@`-handle (alias), a person's name.
      const item = atMentionItems[selectedMentionIndex];
      return item ? (item.alias ?? item.name) : null;
    }
    if (mentionSearchType === ChipType.CHANNEL) {
      return availableChannels[selectedMentionIndex]?.displayName ?? null;
    }
    if (mentionSearchType === ChipType.DATE) {
      return availableDates[selectedMentionIndex]?.name ?? null;
    }
    if (mentionSearchType === ChipType.BOARD) {
      return availableBoards[selectedMentionIndex]?.name ?? null;
    }
    if (mentionSearchType === ChipType.PRIORITY) {
      return availablePriorities[selectedMentionIndex]?.name ?? null;
    }
    if (mentionSearchType === ChipType.MENTIONS) {
      return availableMentionTargets[selectedMentionIndex]?.name ?? null;
    }
    return null;
  }, [
    mentionSearchType,
    atMentionItems,
    availableChannels,
    availablePriorities,
    availableDates,
    availableBoards,
    availableMentionTargets,
    selectedMentionIndex,
  ]);

  // Ghost suffix for an OPEN filter typeahead: previews the highlighted candidate + the action
  // Enter triggers - " - Select" for the filter prefixes (from/to/with/assignee/in/priority),
  // " - Open" for the @/# nav. Shown as soon as the typeahead is open (a selector is inherently a
  // "pick a value" context, so the first candidate previews at rest); the row's gray→blue tier
  // still signals navigation. Empty when there's no matching candidate.
  const popupFilterHint = useMemo(() => {
    // While a commit settles, mentionSearchType is still set for a few frames — hide the
    // suffix so it doesn't stack on the just-inserted pill at the pre-commit caret position.
    if (justCommittedMentionRef.current) return '';
    if (!mentionSearchType || !mentionActiveLabel) return '';
    const query = mentionSearchQuery.trim();
    // @/# navigate on select; every other prefix builds a filter chip (a "select"). A user-group
    // under `@` has no open target — picking it builds a groupMentions chip — so it reads "Select".
    const activeAtGroupRow =
      mentionSearchType === ChipType.USER &&
      atMentionItems[selectedMentionIndex]?.type === ChipType.USER_GROUP;
    const action =
      (userTrigger === '@' || channelTrigger === '#') && !activeAtGroupRow ? 'Open' : 'Select';
    // No value typed yet: preview the highlighted candidate ("from: Vaibhav Garg - Select"),
    // which is what Enter/Tab/Right picks, without waiting for the user to navigate.
    if (!query) return `${mentionActiveLabel}\u00a0\u2013 ${action}`;
    // Typed value: inline-complete the remainder; nbsp keeps a leading space from collapsing.
    if (mentionActiveLabel.toLowerCase().startsWith(query.toLowerCase())) {
      const completion = mentionActiveLabel.slice(query.length).replace(/^ /, '\u00a0');
      return `${completion}\u00a0\u2013 ${action}`;
    }
    return '';
  }, [
    mentionSearchType,
    mentionSearchQuery,
    userTrigger,
    channelTrigger,
    mentionActiveLabel,
    atMentionItems,
    selectedMentionIndex,
    // Not read by the memo body — forces a recompute when a chip lands; a ref change alone
    // never re-renders, so without this the memo could serve the stale pre-commit suffix.
    selectedMentions.length,
  ]);

  // Never surface a ghost when the input is truly empty (no free text AND no chip). A stale
  // mention popup or a mid-delete transition can otherwise leave the suffix floating at the
  // caret with nothing to anchor to ("ghost text floating when deleted").
  const inputIsEmpty = !searchText.trim() && selectedMentions.length === 0;
  // The slash-command ghost wins first: command text lives in `commandText`, so
  // `searchText` (and thus `inputIsEmpty`) is empty during a `/call`/`/chat`; without
  // this priority the command format preview would be suppressed.
  const autocompleteSuffix = commandGhost.suffix
    ? commandGhost.suffix
    : inputIsEmpty
      ? undefined
      : typeAutocomplete.suffix ||
        textFilterHint ||
        popupFilterHint ||
        (screenSearchActive ? getScreenSearchSuffix() : undefined);

  // Reset expanded categories only when search text is cleared completely
  useEffect(() => {
    if (!searchText.trim()) {
      setExpandedCategories(new Set());
    }
  }, [searchText]);

  // Close ticket preview when switching tabs
  useEffect(() => {
    if (previewTicket) {
      setPreviewTicket(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // A tab-switch swaps the result set, so reset the navigation flag (new tab re-auto-selects row 0)
  // and the ghost. activeItemActionable is deliberately NOT reset — syncEnterIntent owns it and the
  // row-swap MutationObserver recomputes it; forcing false here races that sync and clobbers it.
  useEffect(() => {
    hasNavigatedRef.current = false;
    setHasNavigated(false);
    setActiveItemLabel(null);
    setEnterWillOpen(false);
  }, [activeTab]);

  // Reset active tab if the current tab is no longer in the enabled set.
  // In inline mode, fall back to the first enabled tab (never ALL).
  useEffect(() => {
    // When hideTabs is true (screen-mode popup), ALL is always valid — no reset needed
    if (!hideTabs && !activeEnabledTabs.includes(activeTab)) {
      setActiveTab(inline ? (activeEnabledTabs[0] ?? TabType.ALL) : TabType.ALL);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeEnabledTabs, inline, hideTabs]);

  // Clear desk merge mode when switching away from DESK tab
  useEffect(() => {
    if (activeTab !== TabType.DESK) {
      setDeskMergeMode(false);
      setSelectedMergeTickets(new Map());
    }
  }, [activeTab]);

  // Clear desk merge mode when the desk channel filter is removed
  useEffect(() => {
    if (!hasDeskChannelFilter) {
      setDeskMergeMode(false);
      setSelectedMergeTickets(new Map());
    }
  }, [hasDeskChannelFilter]);

  // Reset state when menu closes; also reset tab on open so dialog always starts on ALL
  useEffect(() => {
    if (!open) {
      setSeedCommandMode(false);
      setSearch('');
      setSearchText('');
      setSelectedMentions([]);
      setMentionSearchQuery('');
      setMentionSearchType(null);
      setChannelTrigger(null);
      setUserTrigger(null);
      // Ghost/selection state must reset too, or a reopen shows the last session's
      // preview: openTargetLabel falls back to activeItemLabel when the query is empty,
      // so a stale label renders as a "‹prev item› – Open" placeholder.
      setSelectedMentionIndex(0);
      setHasNavigated(false);
      hasNavigatedRef.current = false;
      setEnterWillOpen(false);
      setActiveItemLabel(null);
      // Close the ⌥↵ Actions menu on palette close too. It renders as a sibling (survives the
      // dialog), so a leftover target keeps the popup open over a stale, detached anchor row and
      // re-surfaces it on the next Cmd+K open.
      setActionsMenuTarget(null);
      actionsAnchorRef.current = null;
      setActiveTab(TabType.ALL);
      onTabChange?.(TabType.ALL);
      resetSearchState();
      setExpandedCategories(new Set());
      setPreviewTicket(null);
      setDeskMergeMode(false);
      setSelectedMergeTickets(new Map());
      setShowMergeDialog(false);
      setFeedbackOpen(false);

      // Reset the previous search text refs
      prevSearchTextRef.current = '';
      lastModifierRef.current = false;

      if (searchSessionId) {
        onClose();
      }
    } else if (!inline) {
      // When opening the non-inline dialog, start on initialTab if provided, else ALL
      setActiveTab(initialTab ?? TabType.ALL);
    } else if (inline && !searchSessionId) {
      // Inline mode (screen-mode popup): start a search session so performSearch fires
      onOpen('click');
    }
  }, [
    open,
    searchSessionId,
    onClose,
    onOpen,
    resetSearchState,
    inline,
    initialTab,
    setSeedCommandMode,
  ]);

  const toggleCategoryExpansion = (category: ExpandableCategory): void => {
    setExpandedCategories(prev => {
      const newSet = new Set(prev);
      if (newSet.has(category)) {
        newSet.delete(category);
      } else {
        newSet.add(category);
      }
      return newSet;
    });
  };

  const consumeModifier = (): boolean => {
    const modifier = lastModifierRef.current;
    lastModifierRef.current = false;
    return modifier && !isMobile;
  };

  // Restore the recent's tab, scope, and query so it re-runs with the same results.
  const handleRecentSearchSelect = (entry: RecentSearchEntry): void => {
    // Tag this search's origin so its impression + session-end carry query_source='RECENT'.
    markRecentReplay();
    setActiveTab(entry.tab);
    setOnlyMyChannels(entry.toggles?.onlyMyChannels ?? true);
    setIncludeBotMessages(entry.toggles?.includeBotMessages ?? false);
    setRestoredQuery({ text: entry.text, mentions: entry.filterChips });
  };

  const handleChannelSelect = async (
    channel: Channel,
    displayName: string,
    rankPosition?: number,
  ): Promise<void> => {
    if (contextSelectionMode && onContextItemToggle) {
      onContextItemToggle(buildContextItemFromChannel(channel, displayName));
      return;
    }
    const route = `/chat/dir/${channel.id}`;

    // Track click on channel if metrics available
    onResultClick(
      { id: channel.id, type: 'channel' } as DisplaySearchResult,
      rankPosition ?? 1,
      channel.id,
      route,
    );

    if (consumeModifier()) {
      const channelResult = { id: channel.id, type: 'channel' } as DisplaySearchResult;
      await openSearchResult(
        channelResult,
        { modifier: true, isElectron: isElectronApp(), isMobile },
        navigate,
        channelData || [],
        { callerUserId: currentUserID },
      );
      onOpenChange(false);
      return;
    }

    void navigate(route);
    onOpenChange(false);
  };

  const handleBackendResultSelect = async (
    result: DisplaySearchResult,
    rankPosition: number,
  ): Promise<void> => {
    // Desk merge mode: clicking a desk email toggles selection instead of navigating
    if (deskMergeMode && getDeskTicketId(result)) {
      handleToggleDeskMergeSelect(result);
      return;
    }

    if (contextSelectionMode && onContextItemToggle) {
      onContextItemToggle(buildContextItemFromResult(result));
      return;
    }

    // Track click on search result
    if (searchText.trim()) {
      onResultClick(result, rankPosition, result.searchContext?.channelId);
    }
    // Skip user/channel opens — recents capture content searches, not navigation to a person/channel.
    if (result.type !== 'user' && result.type !== 'channel') recentSearches.save();
    // Remember what this result was found with, so reopening Cmd+K straight after brings it back.
    // Content results only, like recents: jumping to a person or channel is navigation. Not from a
    // Cmd+F search: it is scoped to where it was opened and never teaches the policy.
    if (
      fullPageSearch &&
      sessionOrigin === 'search' &&
      workspaceId &&
      result.type !== 'user' &&
      result.type !== 'channel' &&
      (searchText.trim() || selectedMentions.length > 0)
    ) {
      recordResultOpened(
        { workspaceId, userId: currentUserID },
        {
          text: searchText.trim(),
          filterChips: selectedMentions as ChipData[],
          tab: activeTab,
          toggles: { onlyMyChannels, includeBotMessages },
        },
      );
    }

    const useModifier = consumeModifier();

    try {
      if (useModifier) {
        await openSearchResult(
          result,
          { modifier: true, isElectron: isElectronApp(), isMobile },
          navigate,
          channelData || [],
          {
            callerUserId: currentUserID,
            ...(profileFallbackAnchorChannelId && { profileFallbackAnchorChannelId }),
          },
        );
      } else {
        await navigateToSearchResult(result, navigate, channelData || [], {
          callerUserId: currentUserID,
          ...(profileFallbackAnchorChannelId && { profileFallbackAnchorChannelId }),
        });
      }
      onOpenChange(false);
    } catch (err) {
      logger.error(LogEvent.FRONTEND_ERROR, {
        type: 'migrated_console_error',
        message: String('Navigation failed:'),
        error: err,
      });
    }
  };

  const handleItemMouseDown = (e: React.MouseEvent): void => {
    lastModifierRef.current = e.metaKey || e.ctrlKey;
    // Metrics: prime the slash-command selection gesture before cmdk's onSelect.
    lastSlashSelectionRef.current = 'mouse';
  };

  // Mouse hover and keyboard selection both write `aria-selected`, but through
  // different mechanisms: cmdk drives the hovered item declaratively from its
  // own `value` state (onPointerMove), while the auto-select effect and the
  // ArrowUp/Down handler set `aria-selected` directly via setAttribute. cmdk
  // only re-renders (and so only clears) the item it tracks, leaving the
  // manually-set row stuck as a second highlighted "selected" row — and the
  // Enter handler reads the first such row, so it can act on a different item
  // than the one under the cursor. On mouse movement, reconcile to a single
  // source of truth: the row under the pointer wins (cmdk's own hover target),
  // matching the conventional cmdk/Slack behaviour where the mouse moves the
  // selection. Deferred to rAF so cmdk's pointer-driven re-render lands first.
  const reconcileHoverSelection = useCallback((): void => {
    requestAnimationFrame(() => {
      const items = commandRef.current?.querySelectorAll('[cmdk-item]:not([aria-disabled="true"])');
      if (!items || items.length === 0) return;
      const hovered = Array.from(items).find(item => item.matches(':hover'));
      if (!hovered) return;
      lastHighlightedResultIdRef.current = hovered.getAttribute('data-result-id');
      items.forEach(item => {
        item.setAttribute('aria-selected', item === hovered ? 'true' : 'false');
      });
      // Hover moves aria-selected (an attribute) — the row-list MutationObserver only watches
      // childList, so it's blind to this. Recompute the hint here or it freezes while hovering.
      syncEnterIntent();
      markNavigated();
    });
  }, [syncEnterIntent, markNavigated]);

  const handleFilePreview = useCallback((result: DisplaySearchResult): void => {
    // Handle attachment preview - show file preview modal
    if (result.type !== 'attachment' || !result.searchContext?.internalUrl) {
      return;
    }

    const { attachmentId, internalUrl } = result.searchContext;
    // Cmd+K stays open behind the preview so closing the preview returns to the
    // results instead of dismissing the whole palette.
    setPreviewFile({
      fileName: result.title,
      fileUrl: attachmentId ? `/attachments/${attachmentId}/download` : internalUrl,
      mimeType: result.searchContext.mimeType || 'application/octet-stream',
      fileSize: result.searchContext.fileSize || 0,
    });
  }, []);

  // Handle mouse hover over ticket and Desk items to show preview
  const handleTicketMouseEnter = useCallback(
    (result: DisplaySearchResult): void => {
      setHoveredResult(result);
      setKeyboardSelectedResult(null); // Clear keyboard selection when mouse takes over
      // Only update when preview is already open
      if (!previewTicket) {
        return;
      }
      if (!isPreviewableTicketResult(result)) {
        // In ALL tab, close preview when hovering over a non-previewable item.
        if (activeTab === TabType.ALL) {
          setPreviewTicket(null);
        }
        return;
      }
      // Only update if the preview target is different.
      if (previewTicket.id !== result.id) {
        setPreviewTicket(result);
      }
    },
    [previewTicket, activeTab],
  );

  // Handle mouse leave to clear hover state
  const handleTicketMouseLeave = useCallback((): void => {
    setHoveredResult(null);
  }, []);

  const getChannelIcon = (channel: Channel): ReactElement => (
    <ChannelIcon channel={channel} glyphClassName='text-muted-foreground' avatarSize='xs' />
  );

  /**
   * Channel tag for a ticket / file result row.
   *
   * The Vespa doc denormalizes both `searchContext.channelId` and
   * `metadata.channelName`, so this needs no lookup of its own: it resolves the id
   * against the already-loaded `allChannels`. No network call, no per-row hook.
   *
   * The row renders this as the phrase "in <name>", so a plain public channel
   * sends no icon — a hashtag would only repeat the word. Anything the word can't
   * say keeps its `getChannelIcon` glyph: private lock, DM avatar, group. The
   * fallback path (channel not in the local set — not a member, not yet loaded)
   * has only the denormalized name, so it reads as public.
   */
  const getResultChannelTag = (
    result: DisplaySearchResult,
  ): { name: string; icon?: ReactElement | undefined } | undefined => {
    const entry = result.searchContext?.channelId
      ? allChannels.find(item => item.channel.id === result.searchContext?.channelId)
      : undefined;
    if (entry) {
      const { channel } = entry;
      const isPlainPublic =
        !isDMChannel(channel.scopeType) &&
        !isGroupDMChannel(channel.scopeType) &&
        channel.visibility !== ChannelVisibility.PRIVATE;
      return isPlainPublic
        ? { name: channel.name }
        : { name: channel.name, icon: getChannelIcon(channel) };
    }
    const fallbackName = result.metadata.channelName;
    if (!fallbackName) return undefined;
    return { name: fallbackName };
  };

  // Group results by type for display
  const groupedBackendResults = useMemo(() => {
    const groups: Record<string, DisplaySearchResult[]> = {};
    backendResults.forEach(result => {
      let groupKey: string;
      if (result.searchContext?.subApp === 'DESK') {
        groupKey = 'desk';
      } else if (result.type === 'attachment' && result.searchContext?.subApp) {
        const subAppKey = result.searchContext.subApp.toLowerCase();
        if (subAppKey === 'canvas') {
          groupKey = 'canvas';
        } else if (subAppKey === 'transcript') {
          groupKey = activeTab === TabType.RECORDING ? 'recording' : 'transcript';
        } else {
          groupKey = 'attachment';
        }
      } else {
        groupKey = result.type;
      }
      const group = groups[groupKey];
      if (group) {
        group.push(result);
      } else {
        groups[groupKey] = [result];
      }
    });
    return groups;
  }, [backendResults, activeTab]);

  const flatAllBackendResults = useMemo(
    () => backendResults.filter(result => result.type !== 'user' && result.type !== 'channel'),
    [backendResults],
  );

  // Group local channels by category
  const groupedChannels = useMemo(() => {
    const groups: Partial<Record<ChannelCategory, typeof filteredLocalChannels>> = {};
    filteredLocalChannels.forEach(item => {
      if (!groups[item.category]) {
        groups[item.category] = [];
      }
      groups[item.category]!.push(item);
    });
    return groups;
  }, [filteredLocalChannels]);

  const localGroupDMs =
    groupedChannels[ChannelCategory.DIRECT_MESSAGES]?.filter(({ channel }) =>
      isGroupDMChannel(channel.scopeType),
    ) ?? [];

  const iconSize = 14;

  const allTabDefinitions: TabDefinition[] = [
    {
      id: TabType.MESSAGES,
      label: TAB_LABELS[TabType.MESSAGES],
      icon: <ChatDefault size={iconSize} />,
    },
    { id: TabType.USERS, label: TAB_LABELS[TabType.USERS], icon: <UserTwo size={iconSize} /> },
    {
      id: TabType.CHANNELS,
      label: TAB_LABELS[TabType.CHANNELS],
      icon: <Hashtag size={iconSize} />,
    },
    {
      id: TabType.ATTACHMENTS,
      label: TAB_LABELS[TabType.ATTACHMENTS],
      icon: <FolderDefault size={iconSize} />,
    },
    { id: TabType.CANVAS, label: TAB_LABELS[TabType.CANVAS], icon: <File02Text size={iconSize} /> },
    {
      id: TabType.TICKETS,
      label: TAB_LABELS[TabType.TICKETS],
      icon: <TicketToken size={iconSize} />,
    },
    { id: TabType.CALL, label: TAB_LABELS[TabType.CALL], icon: <Phone size={iconSize} /> },
    {
      id: TabType.RECORDING,
      label: TAB_LABELS[TabType.RECORDING],
      icon: <AudioLines size={iconSize} />,
    },
    {
      id: TabType.DESK,
      label: TAB_LABELS[TabType.DESK],
      icon: <EnvelopeDefault size={iconSize} />,
    },
  ];

  const resolveTabLabel = (tab: TabType): string =>
    allTabDefinitions.find(t => t.id === tab)?.label ?? '';

  // Filters sent with feedback: selected tab, filter chips, and active toggles (@Ch, Bot, "ab").
  // The "All" tab has no label, so it's dropped.
  const feedbackFilters = [
    resolveTabLabel(activeTab),
    ...selectedMentions.map(chipSummaryLabel),
    ...SEARCH_MODE_TOGGLES.filter(toggle => toggle.isOn).map(toggle => toggle.label),
  ].filter(Boolean);

  // Tabs the active filters could fill — `in:#general` scopes to content within a channel,
  // so People and Channels can only come back empty. Not named `enabledTabs`: that's a prop,
  // and shadowing it would put `activeEnabledTabs` above into the temporal dead zone.
  const allowedTabs: TabDefinition[] = allTabDefinitions.filter(t =>
    activeEnabledTabs.includes(t.id),
  );
  const narrowedTabs: TabDefinition[] = relevantTabs
    ? allowedTabs.filter(tab => relevantTabs.has(tab.id))
    : allowedTabs;
  // An empty intersection means the filters conflict. Showing no tabs at all would strand
  // the user, so the strip is left alone — the same call getRelevantTabs makes for itself.
  const tabs: TabDefinition[] = narrowedTabs.length > 0 ? narrowedTabs : allowedTabs;

  // A filter that hides the current tab has to move the user off it; ALL means "no tab".
  useEffect(() => {
    // Same exemptions as the reset above: nothing to strand when hidden, no ALL when inline.
    if (hideTabs) return;
    if (activeTab === TabType.ALL || tabs.some(tab => tab.id === activeTab)) return;
    const fallback = inline ? (tabs[0]?.id ?? TabType.ALL) : TabType.ALL;
    setActiveTab(fallback);
    onTabChange?.(fallback);
    // `tabs` is rebuilt every render (it carries icon elements), so it can't be a dep —
    // the ids it holds are what matters, and they only move when relevance does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relevantTabs, activeEnabledTabs, activeTab, hideTabs, inline]);

  // Narrowed to one tab: select it. Keyed on the tab set, not `activeTab` — clicking the
  // selected tab drops to ALL, and re-running on that would re-select it and trap the user.
  const autoSelectedTabsRef = useRef<string | null>(null);
  useEffect(() => {
    if (hideTabs) return;
    const key = tabs.map(tab => tab.id).join(',');
    if (autoSelectedTabsRef.current === key) return;
    autoSelectedTabsRef.current = key;
    const only = tabs.length === 1 ? tabs[0] : undefined;
    if (!only || activeTab === only.id) return;
    setActiveTab(only.id);
    onTabChange?.(only.id);
    // `tabs` carries icon elements and is rebuilt every render, so relevance stands in for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relevantTabs, activeEnabledTabs, hideTabs]);

  const getCategoryLabel = (category: ChannelCategory): string => {
    switch (category) {
      case ChannelCategory.STARRED:
        return 'Starred';
      case ChannelCategory.CHANNELS:
        return 'Channels';
      case ChannelCategory.DIRECT_MESSAGES:
        return 'Direct Messages';
      case ChannelCategory.GROUP_DMS:
        return 'Group DMs';
      default:
        return '';
    }
  };

  const getGroupLabel = (type: string): string => RESULT_GROUP_LABELS[type] ?? '';

  const hasResults =
    ((activeTab === TabType.ALL || activeTab === TabType.CHANNELS) &&
      showGroupedLocalResults &&
      filteredLocalChannels.length > 0) ||
    ((activeTab === TabType.ALL || activeTab === TabType.USERS) &&
      showGroupedUsers &&
      filteredLocalUsers.length > 0) ||
    (activeTab !== TabType.CHANNELS && activeTab !== TabType.USERS && backendResults.length > 0);

  const showEmptyState = searchText.trim() && !isSearchPending && !hasResults;

  // Auto-select first result when search results change. Reset the
  // navigation flag when either the free-text query OR the active filter
  // chips change — both are inputs to the backend search.
  useEffect(() => {
    hasNavigatedRef.current = false;
    setHasNavigated(false);
    // Emptying the input (e.g. Cmd+A + backspace over a chip) must also drop the stale row
    // preview, or openTargetLabel keeps rendering "<prev item> - Open" over the placeholder.
    // In command mode `searchText` is empty but a picker row IS highlighted (its label drives
    // the `<name> – Select` ghost), so don't clear it there. `commandText` is a dep so the flag
    // resets on each command keystroke — the from:/in: ghost behaviour the picker mirrors.
    if (!commandActive && !searchText.trim() && selectedMentions.length === 0) {
      setActiveItemLabel(null);
      setEnterWillOpen(false);
    }
  }, [searchText, selectedMentions, commandText, commandActive]);

  // The user-facing banner shows a generic "Search is unavailable" message;
  // log the raw backend error to the console so devs can still triage from
  // DevTools without exposing implementation details in the UI.
  useEffect(() => {
    if (error)
      logger.warn(LogEvent.FRONTEND_ERROR, {
        type: 'migrated_console_warn',
        message: String('[Cmd+K search]'),
        context: [error],
      });
  }, [error]);

  // Signature of the backend result ORDER, not just count: a re-rank that keeps the same row
  // count (e.g. adding free-text to a `from:` filter) wouldn't change `backendResults.length`,
  // so the auto-select effect below wouldn't re-run and the highlight would stay stranded.
  const backendResultOrder = backendResults.map(r => r.id).join(',');

  // The query the carried result was picked for, once it has been shown selected in it.
  const carriedQueryRef = useRef<string | null>(null);
  useEffect(() => {
    carriedQueryRef.current = null;
  }, [preferredResultId]);
  useEffect(() => {
    // Auto-select fires when there's a query OR an active filter chip — the
    // latter catches the case where the user typed `from:<name>` / `in:<ch>`,
    // inserted a chip, and the backend returned results for that filter with
    // no free-text query.
    // Command mode (`/call`/`/chat`) keeps its text in `commandText`, not `searchText`,
    // and renders its own cmdk rows — so treat it as active and skip the `hasResults`
    // gate (which tracks Vespa results) so the first command row is highlighted at rest.
    const hasActiveSearch =
      searchText.trim().length > 0 || selectedMentions.length > 0 || commandActive;
    // While a mention typeahead is open, selection is owned by selectedMentionIndex — don't
    // also auto-select a cmdk row, or two rows light up.
    // The show-results row renders as soon as there's searchText (see showResultsForRow),
    // so a typed query is reason enough to fire even with zero hits.
    if (
      !hasActiveSearch ||
      (!hasResults && !commandActive && !searchText.trim()) ||
      hasNavigatedRef.current ||
      mentionSearchType
    )
      return;
    // Small delay to let DOM render the items
    const timer = setTimeout(() => {
      if (hasNavigatedRef.current) return;
      const items = commandRef.current?.querySelectorAll('[cmdk-item]:not([aria-disabled="true"])');
      if (items && items.length > 0) {
        const rows = Array.from(items);
        const showResultsIndex = rows.findIndex(
          item => item.getAttribute('data-show-results-item') === 'true',
        );

        // Rest on the result carried back from full page if it is here — for the search it came
        // with only: once the query moves on, the first result is the pick, as for any search —
        // else on the first real result; fall back to the show-results row when no real row is
        // selectable (zero hits, still streaming, or it's the only row).
        const query = searchText.trim();
        const carriedApplies =
          preferredResultId !== null &&
          (carriedQueryRef.current === null || carriedQueryRef.current === query);
        const carried = carriedApplies
          ? rows.findIndex(item => item.getAttribute('data-result-id') === preferredResultId)
          : -1;
        if (carried !== -1) carriedQueryRef.current = query;
        const firstReal =
          carried !== -1
            ? carried
            : rows.findIndex(item => item.getAttribute('data-show-results-item') !== 'true');
        const selectedIndex =
          firstReal !== -1 ? firstReal : showResultsIndex !== -1 ? showResultsIndex : 0;
        items.forEach((item, i) => {
          item.setAttribute('aria-selected', i === selectedIndex ? 'true' : 'false');
        });
      }
      // Sync the ghost to the row just selected. aria-selected is an attribute, which the
      // results-list observer (childList only) never sees — so without this the ghost keeps
      // its pre-selection state until the user arrows or hovers, though Enter opens this row.
      syncEnterIntent();
    }, 50);
    return () => clearTimeout(timer);
  }, [
    searchText,
    hasResults,
    activeTab,
    filteredLocalChannels.length,
    filteredLocalUsers.length,
    backendResultOrder,
    mentionSearchType,
    commandActive,
    // Adding/removing a chip flips the resting Enter target between the first result and
    // the "Expand to full-page search" row, so the auto-select has to re-run.
    selectedMentions.length,
    // The result carried back from full page: set as a collapse opens the palette.
    preferredResultId,
    // `commandText` is a dep (not read in the body) so the first-row auto-select
    // re-fires as the `/` command list / user picker narrows while typing.
    commandText,
    syncEnterIntent,
  ]);

  // Browse-mode hint sync lives in attachCommandRef's MutationObserver (the auto-select effect above
  // only runs during an active search).

  /**
   * The merged people/DM/channel list for the flat ALL view.
   *
   * One `Command.Group`, three kinds of row: people render as `SearchResultItem` (what the
   * PEOPLE section uses), channels and DMs as `ChannelCommandItem` (what the CHANNELS and
   * GROUP DMS sections use), so a row looks and behaves identically whichever list it
   * appears in. Order comes entirely from `mergedLocalResults`.
   */
  const renderMergedLocalResults = () => {
    if (mergedLocalResults.length === 0) return null;

    // Same collapse/expand contract as every other local section, so the fold behaves the
    // way the rest of the palette does. It expands in place rather than routing out: there
    // is no results page that shows people and channels together.
    const isExpanded = expandedCategories.has(MERGED_CATEGORY);
    const hasMore = mergedLocalResults.length > MERGED_DISPLAY_LIMIT;
    const displayItems =
      !isExpanded && hasMore
        ? mergedLocalResults.slice(0, MERGED_DISPLAY_LIMIT)
        : mergedLocalResults;
    const hiddenCount = mergedLocalResults.length - MERGED_DISPLAY_LIMIT;

    return (
      <div className='mb-4'>
        <Command.Group
          heading={`People & channels (${mergedLocalResults.length})`}
          className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
        >
          {displayItems.map((candidate, index) => {
            if (isMergedUser(candidate)) {
              const user = candidate.item;
              const result: DisplaySearchResult = {
                id: user.id,
                type: 'user' as const,
                title: getUserDisplayName(user),
                subtitle: user.email || '',
                relevanceScore: 1,
                metadata: {},
              };
              return (
                <SearchResultItem
                  key={`merged-user-${user.id}`}
                  result={result}
                  onSelect={res => handleBackendResultSelect(res, index + 1)}
                  onItemMouseDown={handleItemMouseDown}
                  isSelected={contextItems.some(c => c.id === `user-${user.id}`)}
                />
              );
            }

            if (!isMergedChannel(candidate)) return null;
            const { channel } = candidate.item;
            return (
              <ChannelCommandItem
                key={`merged-channel-${channel.id}`}
                channel={channel}
                currentUserID={currentUserID}
                unreadCount={unreadCounts[channel.id] ?? 0}
                onSelect={displayName => {
                  void handleChannelSelect(channel, displayName, index + 1);
                }}
                onItemMouseDown={handleItemMouseDown}
                getChannelIcon={getChannelIcon}
                selectionVariant={selectionVariant}
                isSelected={contextItems.some(c => c.id === `channel-${channel.id}`)}
              />
            );
          })}
          {hasMore && (
            <SeeMoreItem
              value='__see-more-merged__'
              label={isExpanded ? 'See less' : `See ${hiddenCount} more`}
              onSelect={() => toggleCategoryExpansion(MERGED_CATEGORY)}
              hoverable={!isMobile}
              trackCategory='CHANNEL_SEARCH'
              trackName='TOGGLE_CATEGORY_EXPANSION'
              trackMetadata={JSON.stringify({ category: MERGED_CATEGORY, isExpanded })}
            />
          )}
        </Command.Group>
      </div>
    );
  };

  // Backend sections shimmer while `isSearchPending`; local ones (People / Channels / DMs) are
  // synchronous and never do.
  const tabBackendGroupKeys = BACKEND_GROUP_KEYS.filter(groupKey =>
    backendGroupBelongsToTab(groupKey, activeTab),
  );
  // On ALL only Messages and Tickets shimmer, and only if the tab is enabled and the filters can
  // still target it.
  const isAllTabSkeletonGroup = (groupKey: string): boolean => {
    const tab = ALL_TAB_SKELETON_GROUPS[groupKey];
    return !!tab && activeEnabledTabs.includes(tab) && (!relevantTabs || relevantTabs.has(tab));
  };

  // Everything shown while a search is pending, in one place. Local sections (People / Channels /
  // DMs) are synchronous and never shimmer; results on screen answer the previous query.
  const renderBackendSkeleton = (): React.ReactNode => {
    // Flat mode loads as one list: sectioned skeletons would promise a layout it never renders.
    if (isFlatAllView) {
      return <SkeletonGroup heading={getGroupLabel('others')} rows={4} />;
    }
    // A specific tab is one entity type: one list under the tab's label, not a group's — Files
    // covers four groups. The ticket view draws its own skeleton.
    if (activeTab !== TabType.ALL) {
      if (showTicketViewSkeleton || tabBackendGroupKeys.length === 0) return null;
      return (
        <SkeletonGroup
          heading={allTabDefinitions.find(tab => tab.id === activeTab)?.label ?? ''}
          rows={4}
          variant={skeletonVariantFor(activeTab)}
        />
      );
    }
    // Sectioned ALL: only Messages and Tickets, when the filters can still target them.
    return tabBackendGroupKeys
      .filter(isAllTabSkeletonGroup)
      .map(groupKey => (
        <SkeletonGroup
          key={groupKey}
          heading={getGroupLabel(groupKey)}
          rows={3}
          variant={skeletonVariantFor(ALL_TAB_SKELETON_GROUPS[groupKey])}
        />
      ));
  };

  const renderFlatResults = (): React.ReactNode =>
    flatAllBackendResults.length > 0 && (
      <div className='mb-4'>
        <Command.Group
          heading={`${getGroupLabel('others')} (${flatAllBackendResults.length})`}
          className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
        >
          {flatAllBackendResults.map((result, index) => (
            <SearchResultItem
              key={`${result.type}-${result.id}`}
              result={result}
              channelDisplayName={getResultChannelLabel(result)}
              channelTag={getResultChannelTag(result)}
              onSelect={res => handleBackendResultSelect(res, index + 1)}
              onPreview={handleFilePreview}
              onItemMouseDown={handleItemMouseDown}
              onItemMouseEnter={handleTicketMouseEnter}
              onItemMouseLeave={handleTicketMouseLeave}
              isSelected={contextItems.some(c => c.id === `${result.type}-${result.id}`)}
              mergeMode={deskMergeMode && !!getDeskTicketId(result)}
              isMergeSelected={selectedMergeTickets.has(result.searchContext?.ticketId || '')}
              onToggleSelect={handleToggleDeskMergeSelect}
            />
          ))}
        </Command.Group>
      </div>
    );

  const renderSections = (): React.ReactNode =>
    tabBackendGroupKeys.map(groupKey => {
      const items = groupedBackendResults[groupKey];
      if (!items || items.length === 0) return null;

      const displayCount =
        activeTab !== TabType.ALL ? paginationState[activeTab].cumulativeCount : items.length;

      const isScreenAll = searchMode === 'screen' && activeTab === TabType.ALL;
      const displayItems = isScreenAll ? items.slice(0, 2) : items;
      const hiddenCount = items.length - displayItems.length;
      const sectionTab = GROUP_KEY_TO_DOC_TYPE[groupKey];

      // "See more" routes to the full results page with this section's tab
      // pre-selected. Offered on every tab, not just All: an active filter
      // (`assignee:`, `from:`) narrows the enabled tabs via getRelevantTabs and
      // moves activeTab off All, and those searches still need the way out.
      // Every section here is a capped slice, so there is more to see even when
      // nothing was truncated locally. Screen mode keeps its narrower rule: it
      // only offers the link when it actually cut items off. A ticket-screen search
      // never offers it: the results page would drop the view's filters, and the
      // list already pages in place.
      const showSeeMore =
        !!sectionTab && !isInTicketView && !overPageDialog && (!isScreenAll || hiddenCount > 0);

      return (
        <div key={groupKey} className='mb-4'>
          <Command.Group
            heading={
              isScreenAll ? getGroupLabel(groupKey) : `${getGroupLabel(groupKey)} (${displayCount})`
            }
            className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
          >
            {displayItems.map((result, index) => (
              <SearchResultItem
                key={result.id}
                result={result}
                channelDisplayName={getResultChannelLabel(result)}
                channelTag={getResultChannelTag(result)}
                onSelect={res => handleBackendResultSelect(res, index + 1)}
                onPreview={handleFilePreview}
                onItemMouseDown={handleItemMouseDown}
                onItemMouseEnter={handleTicketMouseEnter}
                onItemMouseLeave={handleTicketMouseLeave}
                isSelected={contextItems.some(c => c.id === `${result.type}-${result.id}`)}
                mergeMode={deskMergeMode && !!getDeskTicketId(result)}
                isMergeSelected={selectedMergeTickets.has(result.searchContext?.ticketId || '')}
                onToggleSelect={handleToggleDeskMergeSelect}
              />
            ))}
            {showSeeMore && sectionTab && (
              <SeeMoreItem
                value={`__see-more-backend-${groupKey}__`}
                label={hiddenCount > 0 ? `See ${hiddenCount} more` : 'See more'}
                onSelect={() => handleSeeMoreNavigate(sectionTab)}
                hoverable={!isMobile}
                trackCategory='SEARCH'
                trackName='SEE_MORE_SECTION'
                trackMetadata={JSON.stringify({ tab: sectionTab })}
              />
            )}
          </Command.Group>
        </div>
      );
    });

  // Render backend results for the search-active branch (flat list filtered by activeTab)
  const renderSearchBackendResults = () => (
    <>
      {isSearchPending
        ? renderBackendSkeleton()
        : isFlatAllView
          ? renderFlatResults()
          : renderSections()}

      {/* Infinite scroll trigger. The next page arrives as rows, so it loads as rows. */}
      {backendResults.length > 0 && paginationState[activeTab].hasMore && (
        <div ref={loadMoreRef}>
          {isLoadingMore && (
            <SearchSectionSkeleton rows={4} variant={skeletonVariantFor(activeTab)} />
          )}
        </div>
      )}
    </>
  );

  // Render backend results for the browse/no-search branch (sorted with expand/collapse)
  const renderDefaultBackendResults = () => (
    <>
      {Object.entries(groupedBackendResults)
        .filter(([type]) => backendGroupBelongsToTab(type, activeTab))
        .sort(([typeA], [typeB]) => {
          if (hasFromOrInFilter) {
            // When from:/in: filter is active, prioritize Messages/Tickets before Users
            const filterPriority: Record<string, number> = {
              conversation: 0,
              ticket: 1,
              attachment: 2,
              user: 3,
            };
            return (filterPriority[typeA] ?? 99) - (filterPriority[typeB] ?? 99);
          }
          // Default: prioritize 'user' type to render first
          if (typeA === 'user') return -1;
          if (typeB === 'user') return 1;
          return 0;
        })
        .map(([type, items]) => {
          const displayCount =
            activeTab === TabType.ALL ? items.length : paginationState[activeTab].cumulativeCount;
          const isUserType = type === 'user';
          // Only the users section expands here; other backend types route to the results page.
          const isExpanded = isUserType && expandedCategories.has('users');
          const hasMore = items.length > DISPLAY_LIMIT;
          const displayItems =
            isUserType && !isExpanded && hasMore ? items.slice(0, DISPLAY_LIMIT) : items;
          const hiddenCount = items.length - DISPLAY_LIMIT;
          const sectionTab = GROUP_KEY_TO_DOC_TYPE[type];

          return (
            <div key={type} className='mb-4'>
              <Command.Group
                heading={`${getGroupLabel(type)} (${displayCount})`}
                className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
              >
                {displayItems.map((result, index) => (
                  <SearchResultItem
                    key={result.id}
                    result={result}
                    channelDisplayName={getResultChannelLabel(result)}
                    channelTag={getResultChannelTag(result)}
                    onSelect={res => handleBackendResultSelect(res, index + 1)}
                    onPreview={handleFilePreview}
                    onItemMouseDown={handleItemMouseDown}
                    onItemMouseEnter={handleTicketMouseEnter}
                    onItemMouseLeave={handleTicketMouseLeave}
                    isSelected={contextItems.some(c => c.id === `${result.type}-${result.id}`)}
                  />
                ))}
                {isUserType && hasMore && (
                  <SeeMoreItem
                    value={`__see-more-default-${type}__`}
                    label={isExpanded ? 'See less' : `See ${hiddenCount} more`}
                    onSelect={() => toggleCategoryExpansion('users')}
                    hoverable={!isMobile}
                    trackCategory='CHANNEL_SEARCH'
                    trackName='TOGGLE_BACKEND_USER_EXPANSION'
                    trackMetadata={JSON.stringify({ type, isExpanded })}
                  />
                )}
                {/* Same routing link the search branch offers. This renderer runs when
                    a filter chip is applied with no free-text query (`from:`,
                    `assignee:`), so it needs the way out to the full results page too.
                    Users are excluded — their row above expands in place instead. */}
                {!isUserType && sectionTab && (
                  <SeeMoreItem
                    value={`__see-more-default-route-${type}__`}
                    label='See more'
                    onSelect={() => handleSeeMoreNavigate(sectionTab)}
                    hoverable={!isMobile}
                    trackCategory='SEARCH'
                    trackName='SEE_MORE_SECTION'
                    trackMetadata={JSON.stringify({ tab: sectionTab })}
                  />
                )}
              </Command.Group>
            </div>
          );
        })}

      {/* Infinite scroll trigger — rows, like the page it is fetching. */}
      {paginationState[activeTab].hasMore && (
        <div ref={loadMoreRef}>{isLoadingMore && <SearchSectionSkeleton rows={4} />}</div>
      )}
    </>
  );

  // Render the plain-search USERS section. Extracted so it can be rendered
  // above the "Expand to full-page search" row when there is a strong user match.
  const renderSearchUsersSection = () =>
    (activeTab === TabType.ALL || activeTab === TabType.USERS) &&
    showGroupedUsers &&
    filteredLocalUsers.length > 0 ? (
      <div className='mb-4'>
        {(() => {
          // Use the shared, hoisted Cmd+K user rank, then map to DisplaySearchResult.
          const allItems: DisplaySearchResult[] = rankedLocalUsers.map(user => ({
            id: user.id,
            type: 'user' as const,
            title: getUserDisplayName(user),
            subtitle: user.email || '',
            relevanceScore: 1,
            metadata: {},
          }));

          const totalItemsCount = allItems.length;
          const displayCount = totalItemsCount;

          const isExpanded = expandedCategories.has('users');
          // Full-screen (screen) mode: "See more" routes to the results page for ANY tab
          // (not just ALL); popup mode keeps the inline expand/collapse.
          const routeSeeMore = searchMode === 'screen' && !overPageDialog;
          const hasMore = totalItemsCount > DISPLAY_LIMIT;

          const displayItems = !isExpanded && hasMore ? allItems.slice(0, DISPLAY_LIMIT) : allItems;

          const hiddenCount = totalItemsCount - DISPLAY_LIMIT;

          return (
            <Command.Group
              heading={`${getGroupLabel('user')} (${displayCount})`}
              className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
            >
              {displayItems.map((item, index) => (
                <SearchResultItem
                  key={item.id}
                  result={item}
                  onSelect={res => handleBackendResultSelect(res, index + 1)}
                  onItemMouseDown={handleItemMouseDown}
                  isSelected={contextItems.some(c => c.id === `${item.type}-${item.id}`)}
                />
              ))}
              {hasMore && (
                <SeeMoreItem
                  value='__see-more-local-user__'
                  label={!routeSeeMore && isExpanded ? 'See less' : `See ${hiddenCount} more`}
                  onSelect={() =>
                    routeSeeMore
                      ? handleSeeMoreNavigate('people')
                      : toggleCategoryExpansion('users')
                  }
                  hoverable={!isMobile}
                  trackCategory={routeSeeMore ? 'SEARCH' : 'CHANNEL_SEARCH'}
                  trackName={routeSeeMore ? 'SEE_MORE_SECTION' : 'TOGGLE_CATEGORY_EXPANSION'}
                  trackMetadata={JSON.stringify({ category: 'users', isExpanded })}
                />
              )}
            </Command.Group>
          );
        })()}
      </div>
    ) : null;

  // Render the plain-search CHANNELS section. Extracted (like
  // renderSearchUsersSection) so it can be rendered above the "Show results
  // for" row when there is a strong channel match.
  const renderSearchChannelsSection = () =>
    (activeTab === TabType.ALL || activeTab === TabType.CHANNELS) &&
    showGroupedLocalResults &&
    (groupedChannels[ChannelCategory.CHANNELS]?.length ?? 0) > 0 ? (
      <div className='mb-4'>
        {(() => {
          const items = groupedChannels[ChannelCategory.CHANNELS] ?? [];
          const category = ChannelCategory.CHANNELS;
          const isExpanded = expandedCategories.has(category);
          const routeSeeMore = searchMode === 'screen' && !overPageDialog;
          const hasMore = items.length > DISPLAY_LIMIT;
          const displayItems = !isExpanded && hasMore ? items.slice(0, DISPLAY_LIMIT) : items;
          const hiddenCount = items.length - DISPLAY_LIMIT;

          return (
            <Command.Group
              heading={getCategoryLabel(category)}
              className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
            >
              {displayItems.map(({ channel }, index) => {
                const unreadCount = unreadCounts[channel.id] ?? 0;
                return (
                  <ChannelCommandItem
                    key={channel.id}
                    channel={channel}
                    currentUserID={currentUserID}
                    unreadCount={unreadCount}
                    onSelect={displayName => {
                      void handleChannelSelect(channel, displayName, index + 1);
                    }}
                    onItemMouseDown={handleItemMouseDown}
                    getChannelIcon={getChannelIcon}
                    selectionVariant={selectionVariant}
                    isSelected={contextItems.some(c => c.id === `channel-${channel.id}`)}
                  />
                );
              })}
              {hasMore && (
                <SeeMoreItem
                  value={`__see-more-group-dm-${category as string}__`}
                  label={!routeSeeMore && isExpanded ? 'See less' : `See ${hiddenCount} more`}
                  onSelect={() =>
                    routeSeeMore
                      ? handleSeeMoreNavigate('channels')
                      : toggleCategoryExpansion(category)
                  }
                  hoverable={!isMobile}
                  trackCategory={routeSeeMore ? 'SEARCH' : 'CHANNEL_SEARCH'}
                  trackName={
                    routeSeeMore ? 'SEE_MORE_SECTION' : 'TOGGLE_GROUP_DM_CATEGORY_EXPANSION'
                  }
                  trackMetadata={JSON.stringify({ category: category as string, isExpanded })}
                />
              )}
            </Command.Group>
          );
        })()}
      </div>
    ) : null;

  // Render the plain-search STARRED section. Extracted (like
  // renderSearchUsersSection / renderSearchChannelsSection) so it can be pinned
  // to the top of the list (both popup and screen).
  const renderSearchStarredSection = () =>
    (activeTab === TabType.ALL || activeTab === TabType.CHANNELS) &&
    showGroupedLocalResults &&
    (groupedChannels[ChannelCategory.STARRED]?.length ?? 0) > 0 ? (
      <div className='mb-4'>
        {(() => {
          const items = groupedChannels[ChannelCategory.STARRED] ?? [];
          const category = ChannelCategory.STARRED;
          const isExpanded = expandedCategories.has(category);
          const routeSeeMore = searchMode === 'screen' && !overPageDialog;
          const hasMore = items.length > DISPLAY_LIMIT;
          const displayItems = !isExpanded && hasMore ? items.slice(0, DISPLAY_LIMIT) : items;
          const hiddenCount = items.length - DISPLAY_LIMIT;

          return (
            <Command.Group
              heading={getCategoryLabel(category)}
              className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
            >
              {displayItems.map(({ channel }, index) => {
                const unreadCount = unreadCounts[channel.id] ?? 0;
                return (
                  <ChannelCommandItem
                    key={channel.id}
                    channel={channel}
                    currentUserID={currentUserID}
                    unreadCount={unreadCount}
                    onSelect={displayName => {
                      void handleChannelSelect(channel, displayName, index + 1);
                    }}
                    onItemMouseDown={handleItemMouseDown}
                    getChannelIcon={getChannelIcon}
                    selectionVariant={selectionVariant}
                    isSelected={contextItems.some(c => c.id === `channel-${channel.id}`)}
                  />
                );
              })}
              {hasMore && (
                <SeeMoreItem
                  value={`__see-more-channel-${category as string}__`}
                  label={!routeSeeMore && isExpanded ? 'See less' : `See ${hiddenCount} more`}
                  onSelect={() =>
                    routeSeeMore
                      ? handleSeeMoreNavigate('channels')
                      : toggleCategoryExpansion(category)
                  }
                  hoverable={!isMobile}
                  trackCategory={routeSeeMore ? 'SEARCH' : 'CHANNEL_SEARCH'}
                  trackName={
                    routeSeeMore ? 'SEE_MORE_SECTION' : 'TOGGLE_CHANNEL_CATEGORY_EXPANSION'
                  }
                  trackMetadata={JSON.stringify({ category: category as string, isExpanded })}
                />
              )}
            </Command.Group>
          );
        })()}
      </div>
    ) : null;

  const renderSearchLocalSections = () => (
    <>
      {/* 0. Starred (from local channels) */}
      {renderSearchStarredSection()}

      {/* 1. Users + channels. On ALL they are ONE clubbed list; every other tab keeps them
             as separate sections (the dedicated channels section below is skipped on ALL). */}
      {activeTab === TabType.ALL ? renderMergedLocalResults() : renderSearchUsersSection()}

      {/* 2. Group DMs (from local channels) */}
      {(activeTab === TabType.ALL || activeTab === TabType.CHANNELS) &&
        showGroupedLocalResults &&
        localGroupDMs.length > 0 &&
        (() => {
          // Cap the number of mounted rows (with an inline expand) the same way
          // the Starred / Channels sections do. A short query can match
          // thousands of DMs; mounting them all as cmdk items is what drove the
          // per-keystroke render + cmdk bookkeeping cost.
          const category = ChannelCategory.GROUP_DMS;
          const isExpanded = expandedCategories.has(category);
          const routeSeeMore = searchMode === 'screen' && !overPageDialog;
          const hasMore = localGroupDMs.length > DISPLAY_LIMIT;
          const displayItems =
            !isExpanded && hasMore ? localGroupDMs.slice(0, DISPLAY_LIMIT) : localGroupDMs;
          const hiddenCount = localGroupDMs.length - DISPLAY_LIMIT;
          return (
            <div className='mb-4'>
              <Command.Group
                heading={getCategoryLabel(category)}
                className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
              >
                {displayItems.map(({ channel }, index) => {
                  const unreadCount = unreadCounts[channel.id] ?? 0;
                  return (
                    <ChannelCommandItem
                      key={channel.id}
                      channel={channel}
                      currentUserID={currentUserID}
                      unreadCount={unreadCount}
                      onSelect={displayName => {
                        void handleChannelSelect(channel, displayName, index + 1);
                      }}
                      onItemMouseDown={handleItemMouseDown}
                      getChannelIcon={getChannelIcon}
                      selectionVariant={selectionVariant}
                      isSelected={contextItems.some(c => c.id === `channel-${channel.id}`)}
                    />
                  );
                })}
                {hasMore && (
                  <SeeMoreItem
                    value={`__see-more-group-dm-${category as string}__`}
                    label={!routeSeeMore && isExpanded ? 'See less' : `See ${hiddenCount} more`}
                    onSelect={() =>
                      routeSeeMore
                        ? handleSeeMoreNavigate('channels')
                        : toggleCategoryExpansion(category)
                    }
                    hoverable={!isMobile}
                    trackCategory={routeSeeMore ? 'SEARCH' : 'CHANNEL_SEARCH'}
                    trackName={
                      routeSeeMore ? 'SEE_MORE_SECTION' : 'TOGGLE_GROUP_DM_CATEGORY_EXPANSION'
                    }
                    trackMetadata={JSON.stringify({ category: category as string, isExpanded })}
                  />
                )}
              </Command.Group>
            </div>
          );
        })()}

      {/* 3. Channels (from local channels) */}
      {activeTab !== TabType.ALL && renderSearchChannelsSection()}
    </>
  );

  // One browse category group. Starred caps at 3 while Recents shows (so all three sections fit
  // above the fold); other categories, and Starred without Recents, use the default cap.
  const renderBrowseCategoryGroup = (category: ChannelCategory): ReactElement | null => {
    const items = groupedChannels[category] ?? [];
    if (items.length === 0) return null;
    const limit =
      category === ChannelCategory.STARRED && recentSearches.isVisible
        ? RECENTS_STARRED_CAP
        : DISPLAY_LIMIT;
    const isExpanded = expandedCategories.has(category);
    const shouldLimit = !search.trim();
    const hasMore = items.length > limit;
    const displayItems = shouldLimit && !isExpanded && hasMore ? items.slice(0, limit) : items;
    const hiddenCount = items.length - limit;

    return (
      <div key={category} className='mb-4'>
        <Command.Group
          heading={getCategoryLabel(category)}
          className='**:[[cmdk-group-heading]]:px-2  **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-["Geist_Mono"]'
        >
          {displayItems.map(({ channel }, index) => {
            const unreadCount = unreadCounts[channel.id] ?? 0;
            return (
              <ChannelCommandItem
                key={channel.id}
                channel={channel}
                currentUserID={currentUserID}
                unreadCount={unreadCount}
                onSelect={displayName => {
                  void handleChannelSelect(channel, displayName, index + 1);
                }}
                onItemMouseDown={handleItemMouseDown}
                getChannelIcon={getChannelIcon}
                selectionVariant={selectionVariant}
                isSelected={contextItems.some(c => c.id === `channel-${channel.id}`)}
              />
            );
          })}
          {shouldLimit && hasMore && (
            <SeeMoreItem
              value={`__see-more-browse-${category}__`}
              label={isExpanded ? 'See less' : `See ${hiddenCount} more`}
              onSelect={() => toggleCategoryExpansion(category)}
              hoverable={!isMobile}
              trackCategory='CHANNEL_SEARCH'
              trackName='TOGGLE_LOCAL_CHANNEL_EXPANSION'
              trackMetadata={JSON.stringify({ category, isExpanded })}
            />
          )}
        </Command.Group>
      </div>
    );
  };

  const canShowLocalBrowse =
    showGroupedLocalResults &&
    (activeTab === TabType.ALL || activeTab === TabType.CHANNELS || isChannelsType) &&
    filteredLocalChannels.length > 0;

  const renderBrowseChannels = (categories: ChannelCategory[]): ReactElement | null => {
    if (!canShowLocalBrowse) return null;
    return <>{categories.map(renderBrowseCategoryGroup)}</>;
  };

  // Shared confirmation for a `/call` on a channel. Rendered from every return branch
  // (below) so it survives the Cmd+K close — the menu unmounts its dialog, this stays.
  const channelCallConfirm = (
    <CallConfirmationModal
      isOpen={pendingChannelCall !== null}
      onClose={() => setPendingChannelCall(null)}
      onConfirm={() => {
        if (pendingChannelCall) startChannelCall(pendingChannelCall.id, pendingChannelCall.name);
        setPendingChannelCall(null);
      }}
    />
  );

  // `/record` invoked while a recording is already active — tell the user instead of starting a
  // second session. Same sibling-of-Cmd+K rendering as the call confirm so it survives the close.
  const recordingActiveDialog = (
    <ActionModal
      isOpen={recordingConflict}
      onClose={() => setRecordingConflict(false)}
      showIcon={false}
      title='Recording in progress'
      subtitle="You're already recording. Stop the current recording before starting a new one."
      buttons={[
        { label: 'Dismiss', variant: 'outline', onClick: () => setRecordingConflict(false) },
        {
          label: 'Go to recording',
          onClick: () => {
            setRecordingConflict(false);
            void navigate('/recordings');
          },
        },
      ]}
    />
  );

  // ⌥↵ Actions menu, rendered on top of the still-open palette (unlike the confirm dialogs, which
  // close it first). Running an action dispatches through the slash-command hook; Esc/backdrop just
  // closes the menu and hands focus back to the search editor.
  const resultActionsMenu = (
    <ResultActionsMenu
      open={actionsMenuTarget !== null}
      target={actionsMenuTarget}
      anchorRef={actionsAnchorRef}
      onRun={kind => {
        if (actionsMenuTarget) slash.invokeActionOnTarget(kind, actionsMenuTarget);
        setActionsMenuTarget(null);
      }}
      onClose={() => {
        setActionsMenuTarget(null);
        // Return focus to the search editor on the NEXT frame — after the DropdownMenu unmounts and
        // Radix's modal focus-scope finishes its cleanup. Focusing synchronously loses that race
        // (focus lands on <body>), which leaves cmd+K arrow navigation dead until the user clicks.
        requestAnimationFrame(() => {
          (
            commandRef.current?.querySelector('[contenteditable="true"]') as HTMLElement | null
          )?.focus();
        });
      }}
    />
  );

  const commandConfirmations = (
    <>
      {channelCallConfirm}
      {recordingActiveDialog}
      {resultActionsMenu}
      {!inline && previewFile && (
        <FilePreviewModal
          isOpen={!!previewFile}
          onClose={() => setPreviewFile(null)}
          fileName={stripHtmlTags(previewFile.fileName)}
          fileUrl={previewFile.fileUrl}
          mimeType={previewFile.mimeType}
          fileSize={previewFile.fileSize}
          // Cmd+K's own surface is z-[9999]; the preview opens on top of it and
          // its default z-56 would put it behind.
          zIndexClass='z-10002'
        />
      )}
    </>
  );

  if (inline && !open) return commandConfirmations;

  // Resolve the highlighted Cmd+K row into a chat/call target for the ⌥↵ Actions menu, then map it
  // to the full user/channel object. Only user & channel results are actionable — chat/call need a
  // target. Two rows can carry aria-selected at once (cmdk's own value + our manual arrow/hover
  // setAttribute), so a plain first-match can grab a row the user isn't looking at; prefer the one
  // whose label matches the visible "– Open" hint (activeItemLabel), then the first selected, then
  // the first enabled row (mirrors the Enter target fallback).
  const resolveActionTarget = (): { element: HTMLElement; target: CommandTarget } | null => {
    const container = commandRef.current;
    if (!container) return null;
    const selected = Array.from(
      container.querySelectorAll<HTMLElement>('[cmdk-item][aria-selected="true"]'),
    );
    const byLabel =
      activeItemLabel !== null
        ? selected.find(el => el.getAttribute('data-item-label') === activeItemLabel)
        : undefined;
    const element =
      byLabel ??
      selected[0] ??
      container.querySelector<HTMLElement>('[cmdk-item]:not([aria-disabled="true"])');
    if (!element) return null;
    const resultId = element.getAttribute('data-result-id');
    const resultType = element.getAttribute('data-result-type');
    if (!resultId || !resultType) return null;
    if (resultType === 'user') {
      const user = usersById.get(resultId);
      return user ? { element, target: { type: 'user', user } } : null;
    }
    if (resultType === 'channel') {
      const entry = allChannels.find(item => item.channel.id === resultId);
      if (!entry) return null;
      return {
        element,
        target: {
          type: 'channel',
          channel: entry.channel,
          displayName: getDMDisplayNameWithSelf(entry.channel, entry.searchableNames),
          isDm: isDMChannel(entry.channel.scopeType),
        },
      };
    }
    return null;
  };

  // Accept the currently highlighted mention row (user/channel/priority/DM). Shared by Enter
  // and by Tab/ArrowRight so `from:ar` + Tab completes the mention the same way Enter would,
  // instead of falling through to tab-cycling or the ticket-preview shortcut.
  const acceptHighlightedMention = (): void => {
    // Handle 'in:' trigger - Channels + DMs (NO Users)
    if (channelTrigger === 'in:') {
      const regularChannelCount = availableRegularChannels.length;

      if (selectedMentionIndex < regularChannelCount) {
        // Selecting a regular channel
        const channelIndex = selectedMentionIndex;
        if (availableRegularChannels[channelIndex]) {
          const { channel, displayName } = availableRegularChannels[channelIndex];
          void handleMentionSelect({
            id: channel.id,
            name: displayName,
            type: ChipType.CHANNEL,
          });
        }
      } else {
        // Selecting a DM
        const dmIndex = selectedMentionIndex - regularChannelCount;
        if (availableDMs[dmIndex]) {
          const { channel, displayName } = availableDMs[dmIndex];
          void handleMentionSelect({
            id: channel.id,
            name: displayName,
            type: ChipType.CHANNEL,
          });
        }
      }
      return;
    }

    // Handle 'in:#' trigger - Channels only (NO DMs)
    if (channelTrigger === 'in:#') {
      if (availableRegularChannels[selectedMentionIndex]) {
        const { channel, displayName } = availableRegularChannels[selectedMentionIndex];
        void handleMentionSelect({
          id: channel.id,
          name: displayName,
          type: ChipType.CHANNEL,
        });
      }
      return;
    }

    // Handle 'in:@' trigger - DMs only (NOT Users!)
    if (channelTrigger === 'in:@') {
      if (availableDMs[selectedMentionIndex]) {
        const { channel, displayName } = availableDMs[selectedMentionIndex];
        void handleMentionSelect({
          id: channel.id,
          name: displayName,
          type: ChipType.CHANNEL,
        });
      }
      return;
    }

    // Handle '#' trigger - only Channels (legacy combined list)
    if (channelTrigger === '#' && availableChannels[selectedMentionIndex]) {
      const { channel, displayName } = availableChannels[selectedMentionIndex];
      void handleMentionSelect({
        id: channel.id,
        name: displayName,
        type: ChipType.CHANNEL,
      });
      return;
    }

    // Board value selection (candidate list from Zero, no backend lookup).
    if (mentionSearchType === ChipType.BOARD && availableBoards[selectedMentionIndex]) {
      const board = availableBoards[selectedMentionIndex];
      void handleMentionSelect({ id: board.id, name: board.name, type: ChipType.BOARD });
      return;
    }

    // Date value selection. Goes through `selectDate` rather than handleMentionSelect: a
    // range has two bounds, which one chip can't hold, so it lands as two chips.
    if (mentionSearchType === ChipType.DATE && availableDates[selectedMentionIndex]) {
      selectDate(availableDates[selectedMentionIndex]);
      return;
    }

    // `mentions:` value selection — one list, two kinds; the candidate carries its type.
    if (mentionSearchType === ChipType.MENTIONS && availableMentionTargets[selectedMentionIndex]) {
      const target = availableMentionTargets[selectedMentionIndex];
      void handleMentionSelect({ id: target.id, name: target.name, type: target.type });
      return;
    }

    // Handle priority value selection (closed enum, no backend)
    if (mentionSearchType === ChipType.PRIORITY && availablePriorities[selectedMentionIndex]) {
      const priority = availablePriorities[selectedMentionIndex];
      void handleMentionSelect({
        id: priority.id,
        name: priority.name,
        type: ChipType.PRIORITY,
      });
      return;
    }

    // Regular user mention search (@, from:, with:, assignee:) — plus user-groups under `@`.
    // People and groups share one interleaved list; the item's own type decides the chip.
    if (mentionSearchType === ChipType.USER) {
      // Reuse the click handler so keyboard, click, and ghost all commit the same label —
      // a group's `@`-handle (alias), a person's name.
      const item = atMentionItems[selectedMentionIndex];
      if (item) handleAtMentionSelect(item);
    } else if (mentionSearchType === ChipType.CHANNEL && availableChannels[selectedMentionIndex]) {
      const { channel, displayName } = availableChannels[selectedMentionIndex];
      void handleMentionSelect({
        id: channel.id,
        name: displayName,
        type: ChipType.CHANNEL,
      });
    }
  };

  const handleCommandKeyDown = (e: React.KeyboardEvent<HTMLElement>): void => {
    // Mid-grow into full page the search is already on its way; swallow every key.
    if (growingToFullPageRef.current) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // Collapsing from full page, not on screen yet: Enter would open a row nobody can see.
    if (e.key === 'Enter' && isPaletteHeldUnseen()) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // A picked target renders its own UI (composer or confirm modal) — let it own all
    // keys (typing, Enter to send/confirm, its own @/# mention pickers).
    if (commandTarget) return;

    // While the ⌥↵ Actions menu is open it owns the keyboard (via its own document-level capture
    // handler); the palette must stay inert underneath.
    if (actionsMenuTarget) return;

    // Same while the feedback view is open, so typing in it doesn't move through the hidden results.
    if (feedbackOpen) return;

    // ── Slash-command mode: picker / `/` discovery ───────────────────────
    // Escape is intentionally NOT handled here — it falls through so the menu
    // closes like everywhere else (Radix dismiss), rather than a hidden
    // exit-command-mode step users aren't told about.
    if (commandActive) {
      // Tab / Right accept the command-name ghost (`/cal` → `/call `).
      if ((e.key === 'Tab' || e.key === 'ArrowRight') && commandGhost.canComplete) {
        e.preventDefault();
        e.stopPropagation();
        // Metrics: this is the only place Tab is a selection gesture (command-word autocomplete).
        lastSlashSelectionRef.current = e.key === 'Tab' ? 'tab' : 'arrow_right';
        applyCommand(commandGhost.word);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        return; // no tab-cycling in command mode
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        // Metrics: keyboard selection (arrow-navigate then Enter) — primed before the
        // synthetic click triggers cmdk's onSelect and the command dispatch.
        lastSlashSelectionRef.current = 'arrow_enter';
        const active = commandRef.current?.querySelector(
          '[cmdk-item][aria-selected="true"]',
        ) as HTMLElement | null;
        active?.click();
        return;
      }
      // ArrowUp/ArrowDown fall through to the shared list-navigation below.
    }

    // ── Tab / Right Arrow: accept the highlighted mention suggestion ──────
    // e.g. `from:ar` -> Tab/Right completes to `from:Arjun Rao`, mirroring Enter's mention
    // handling. Must run before tab-cycling and the ArrowRight ticket-preview shortcut below,
    // neither of which know about mention mode.
    if (
      ((e.key === 'Tab' && !e.shiftKey) || e.key === 'ArrowRight') &&
      mentionSearchType !== null
    ) {
      e.preventDefault();
      e.stopPropagation();
      acceptHighlightedMention();
      return;
    }

    if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'ArrowRight') {
      const completion = getOpenRowCompletion();
      if (completion && insertTextRef.current) {
        e.preventDefault();
        e.stopPropagation();
        insertTextRef.current(completion, { continueWord: true });
        return;
      }
    }

    // ── Tab / Shift+Tab: cycle filter tabs ──────────────────────────────
    // If type autocomplete suggestion is showing, Tab accepts it instead of cycling tabs
    if (e.key === 'Tab' && !(typeAutocomplete.suggestion && typeAutocomplete.match)) {
      e.preventDefault();
      e.stopPropagation();

      if (activeTab === TabType.ALL) {
        // From ALL: Tab → first tab, Shift+Tab → last tab
        const newTab = e.shiftKey ? tabs[tabs.length - 1]!.id : tabs[0]!.id;
        setActiveTab(newTab);
        onTabChange?.(newTab);
        return;
      }

      const idx = tabs.findIndex(t => t.id === activeTab);
      if (idx === -1) return; // Not found, shouldn't happen

      const next = e.shiftKey ? idx - 1 : idx + 1;

      if (next < 0 || next >= tabs.length) {
        if (inline || isInTicketView) {
          const wrappedIdx = ((next % tabs.length) + tabs.length) % tabs.length;
          setActiveTab(tabs[wrappedIdx]!.id);
          onTabChange?.(tabs[wrappedIdx]!.id);
        } else {
          setActiveTab(TabType.ALL);
          onTabChange?.(TabType.ALL);
        }
      } else {
        setActiveTab(tabs[next]!.id);
        onTabChange?.(tabs[next]!.id);
      }
      return;
    }

    // ── Arrow key handling ───────────────────────────────────────────────
    // cmdk expects a Command.Input with cmdk-input attribute for focus management.
    // Since we use LexicalSearchInput (ContentEditable), cmdk's native arrow key
    // navigation doesn't work. We manually manage aria-selected for navigation.
    // See: https://github.com/pacocoursey/cmdk/issues/322
    // When a mention typeahead is open, its own ArrowUp/Down handler (MentionPlugin) owns
    // navigation via selectedMentionIndex — don't also move aria-selected here.
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !mentionSearchType) {
      // We drive arrow nav imperatively; cmdk's own bubble-phase ArrowDown/Up handler would move
      // its selection and light up a SECOND row. cmdk skips it when the event is defaultPrevented,
      // so prevent it here (our onKeyDownCapture runs first).
      e.preventDefault();
      const items = commandRef.current?.querySelectorAll('[cmdk-item]:not([aria-disabled="true"])');
      if (!items || items.length === 0) return;

      // Find current selection (-1 if nothing selected yet)
      const currentIndex = Array.from(items).findIndex(
        item => item.getAttribute('aria-selected') === 'true',
      );

      // Calculate next index
      let nextIndex: number;
      if (e.key === 'ArrowDown') {
        nextIndex = currentIndex < 0 ? 0 : currentIndex >= items.length - 1 ? 0 : currentIndex + 1;
      } else {
        nextIndex = currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
      }

      // Update aria-selected on all items
      items.forEach((item, i) => {
        item.setAttribute('aria-selected', i === nextIndex ? 'true' : 'false');
      });
      syncEnterIntent();

      // Scroll into view if needed
      items[nextIndex]?.scrollIntoView({ block: 'nearest' });

      // Suppress mouse hover highlights while navigating with keyboard.
      setSuppressHover(true);
      hasNavigatedRef.current = true;
      markNavigated();

      // Track which result is currently selected via keyboard
      const newlySelectedItem = items[nextIndex];
      lastHighlightedResultIdRef.current =
        newlySelectedItem?.getAttribute('data-result-id') ?? null;
      // Keep the command ghost in sync when arrowing through the `/` command list.
      const navCommandWord = newlySelectedItem?.getAttribute('data-command-word');
      if (navCommandWord) setActiveCommandWord(navCommandWord);
      const resultId = newlySelectedItem?.getAttribute('data-result-id');
      const resultType = newlySelectedItem?.getAttribute('data-result-type');
      if (resultId && resultType) {
        const result = backendResults.find(r => r.type === resultType && r.id === resultId);
        setKeyboardSelectedResult(result || null);
        setHoveredResult(null); // Clear mouse hover state when using keyboard
      } else {
        setKeyboardSelectedResult(null);
      }

      // Linear-style preview: update preview when navigating to another ticket/Desk result.
      if (previewTicket) {
        const selectedResult =
          resultId && resultType
            ? backendResults.find(r => r.type === resultType && r.id === resultId)
            : undefined;
        if (selectedResult && isPreviewableTicketResult(selectedResult)) {
          if (selectedResult.id !== previewTicket.id) {
            setPreviewTicket(selectedResult);
          }
        } else {
          // Navigated to a non-previewable item, close the preview.
          setPreviewTicket(null);
        }
      }

      e.preventDefault();
      return;
    }

    // ArrowLeft: close ticket preview if open, otherwise do nothing (disable tab navigation)
    if (e.key === 'ArrowLeft') {
      if (previewTicket) {
        e.preventDefault();
        e.stopPropagation();
        setPreviewTicket(null);
      }
      return;
    }

    // ArrowRight: open ticket/Desk preview for the selected result.
    if (e.key === 'ArrowRight') {
      if (!typeAutocomplete.suggestion && !previewTicket) {
        // Check keyboard selection state (most reliable)
        const keyboardTicket = keyboardSelectedResult;
        // Check mouse hover state
        const mouseTicket = hoveredResult;

        // Use whichever is available
        const ticketToShow = isPreviewableTicketResult(keyboardTicket)
          ? keyboardTicket
          : isPreviewableTicketResult(mouseTicket)
            ? mouseTicket
            : null;

        if (ticketToShow) {
          e.preventDefault();
          e.stopPropagation();
          setPreviewTicket(ticketToShow);
          setKeyboardSelectedResult(ticketToShow);
          // Track preview click
          if (searchText.trim()) {
            const ticketIndex = backendResults.findIndex(
              r => r.type === ticketToShow.type && r.id === ticketToShow.id,
            );
            onResultClick(
              ticketToShow,
              ticketIndex >= 0 ? ticketIndex + 1 : 1,
              ticketToShow.searchContext?.channelId,
              undefined,
              true,
            );
          }
          return;
        }

        // Fallback: check DOM directly
        const selectedItem = commandRef.current?.querySelector('[cmdk-item][aria-selected="true"]');
        const resultType = selectedItem?.getAttribute('data-result-type');
        const resultId = selectedItem?.getAttribute('data-result-id');
        if (resultType && resultId) {
          const ticketIndex = backendResults.findIndex(
            r => r.type === resultType && r.id === resultId,
          );
          const ticket = ticketIndex >= 0 ? backendResults[ticketIndex] : undefined;
          if (ticket && isPreviewableTicketResult(ticket)) {
            e.preventDefault();
            e.stopPropagation();
            setPreviewTicket(ticket);
            setKeyboardSelectedResult(ticket);
            setHoveredResult(null);
            // Track preview click
            if (searchText.trim()) {
              onResultClick(
                ticket,
                ticketIndex + 1,
                ticket.searchContext?.channelId,
                undefined,
                true,
              );
            }
            return;
          }
        }
      }
      return;
    }

    // ── Tab / Right Arrow: Accept type autocomplete suggestion ───────────
    if (
      (e.key === 'Tab' || e.key === 'ArrowRight') &&
      typeAutocomplete.suggestion &&
      typeAutocomplete.match
    ) {
      e.preventDefault();
      e.stopPropagation();
      acceptTypeAutocomplete();
      return;
    }

    // ── Enter handling ───────────────────────────────────────────────────
    if (e.key !== 'Enter') return;

    // Shift+Enter → allow newline in Lexical
    if (e.shiftKey) return;

    // ⌥↵ → open the Actions menu (Message / Call) for the highlighted user/channel result. If the
    // row isn't actionable (message/ticket/etc.), fall through to normal Enter navigation.
    if (e.altKey && mentionSearchType === null) {
      const resolved = resolveActionTarget();
      if (resolved) {
        e.preventDefault();
        e.stopPropagation();
        actionsAnchorRef.current = resolved.element;
        setActionsMenuTarget(resolved.target);
        return;
      }
    }

    // An uncommitted `entity:<value>` becomes its chip instead of running the search.
    // This handler is on an ancestor's onKeyDownCapture, so it sees Enter before Lexical
    // does — the editor can't claim this key itself (see EntityChipPlugin).
    if (commitEntityRef.current?.()) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // If mention search is active, let the mention selection handle Enter
    if (mentionSearchType !== null) {
      e.preventDefault();
      e.stopPropagation();
      acceptHighlightedMention();
      return;
    }

    // If type autocomplete is showing, accept it on Enter
    if (typeAutocomplete.suggestion && typeAutocomplete.match) {
      e.preventDefault();
      e.stopPropagation();
      acceptTypeAutocomplete();
      // Don't return - let the normal Enter flow continue to select the active item
    }

    // Prevent Lexical newline
    e.preventDefault();
    e.stopPropagation();

    // The explicitly-selected item; when nothing is highlighted (e.g. the empty resting state,
    // which shows no highlight) fall back to the first row so Enter still opens the first result.
    const activeItem = commandRef.current?.querySelector(
      '[cmdk-item][aria-selected="true"]',
    ) as HTMLElement | null;
    const enterTarget =
      activeItem ??
      (commandRef.current?.querySelector(
        // In the popup the pinned "Expand to full-page search" row is the first item in the DOM,
        // so exclude it here — the resting Enter target is still the first real result.
        isScreenPalette
          ? '[cmdk-item]:not([aria-disabled="true"])'
          : '[cmdk-item]:not([aria-disabled="true"]):not([data-show-results-item])',
      ) as HTMLElement | null) ??
      // Zero results leave the pinned row as the only item — then it IS the Enter target,
      // or Enter would go dead with an actionable row on screen.
      (commandRef.current?.querySelector(
        '[cmdk-item][data-show-results-item]',
      ) as HTMLElement | null);

    // Screen-mode popup: Enter navigates to search screen only when no result item is selected
    // (or when the "show results for" item is selected). If a regular result is selected, click it.
    if (isScreenPalette) {
      const isShowResultsItem = enterTarget?.getAttribute('data-show-results-item') === 'true';
      if (enterTarget && !isShowResultsItem) {
        lastModifierRef.current = e.metaKey || e.ctrlKey;
        enterTarget.click();
        return;
      }
      goToSearchResults('keyboard');
      return;
    }

    // The row is invoked directly, not via a synthetic .click() — that path would fire its
    // onClick and log this keyboard activation as a click.
    if (enterTarget?.getAttribute('data-show-results-item') === 'true') {
      goToSearchResults('keyboard');
      return;
    }

    // Prime modifier ref before the synthetic .click() — a synthetic click
    // loses modifier state, so downstream selection handlers read this ref
    // instead of checking event.metaKey.
    lastModifierRef.current = e.metaKey || e.ctrlKey;
    enterTarget?.click();
  };

  // Word a chip via its own helpers + live lookups, so this row and the pill in the box above
  // can't render the same filter differently.
  const resolveChipDisplayName = (chip: ChipData): string =>
    resolveChipName(chip, {
      userName: id => getUserDisplayName(usersById.get(id) ?? { displayName: id, email: '' }),
      channelName: id => {
        const found = allChannels.find(c => c.channel.id === id);
        return found ? resolveChannelLabel(found.channel, currentUserID, allUsers) : undefined;
      },
    });

  // "Expand to full-page search: <chips> <query>" — the row that leaves the palette for the
  // full-screen results page. Rendered in both palettes; where it sits in the list is
  // decided at the call sites below. Never in the inline/context-selection palettes
  // (Ask AI context picker, thread-panel context) — navigating away would hijack the
  // picking flow. The old screen-only gate excluded those implicitly.
  const showResultsForRow =
    !overPageDialog &&
    !inline &&
    !contextSelectionMode &&
    !isInTicketView &&
    !mentionSearchType &&
    (searchText.trim() || selectedMentions.length > 0) ? (
      <div className='mb-4'>
        <Command.Item
          value='__show-results-for__'
          data-show-results-item='true'
          onPointerDown={() => {
            showResultsTriggerRef.current = 'click';
          }}
          // Both paths are wired on purpose: cmdk's onSelect covers keyboard activation,
          // and the plain onClick covers the mouse without depending on cmdk's selection
          // state. goToSearchResults de-dupes when a click fires both.
          onClick={() => goToSearchResults('click')}
          onSelect={() => goToSearchResults(showResultsTriggerRef.current)}
          className={`flex items-center gap-2 px-2 py-2 rounded-md cursor-pointer text-sm text-foreground ${!isMobile && 'hover:bg-muted'} aria-selected:bg-muted`}
          data-track-category='SEARCH'
          data-track-name='SHOW_RESULTS_FOR'
        >
          <ExpandIcon
            size={14}
            className={cn('text-muted-foreground shrink-0', expandIsSlow && 'animate-spin')}
          />
          <span className='flex items-center flex-wrap gap-1'>
            <span className='text-sm'>Expand to full-page search:</span>
            <QueryFilterChips
              mentions={selectedMentions as ChipData[]}
              currentUserID={currentUserID}
              resolveName={resolveChipDisplayName}
            />
            {searchText.trim() && (
              <span className='font-semibold text-sm'>{searchText.trim()}</span>
            )}
          </span>
        </Command.Item>
      </div>
    ) : null;

  // Leave the feedback view and put focus back in the search box, so typing and arrow keys
  // work straight away. Next frame, same as the Actions menu: the editor is still hidden
  // when this runs.
  const closeFeedback = (): void => {
    setFeedbackOpen(false);
    requestAnimationFrame(() => {
      (
        commandRef.current?.querySelector('[contenteditable="true"]') as HTMLElement | null
      )?.focus();
    });
  };

  // Where the palette can grow into full page from: the app-level search, not the pickers built on
  // it, not a ticket-view search, not mid-mention, and not on mobile (already full screen).
  const canExpandToFullPage =
    fullPageSearch &&
    !overPageDialog &&
    !feedbackOpen &&
    !inline &&
    !contextSelectionMode &&
    !isInTicketView &&
    !mentionSearchType &&
    !isMobile;

  // On a quick return to Cmd+K the banner takes the row's place (never both): while it is offered
  // for this open, not dismissed, and the restored query still has results.
  const showReturnBanner =
    returnBanner && !returnBannerDismissed && showResultsForRow !== null && hasResults;

  const expandEntry = showReturnBanner ? (
    <ReturnBanner
      chips={
        <QueryFilterChips
          mentions={selectedMentions as ChipData[]}
          currentUserID={currentUserID}
          resolveName={resolveChipDisplayName}
        />
      }
      queryText={searchText.trim()}
      onShown={() => {
        // Counted once per open, even if it hides and comes back as results change.
        if (returnBannerCountedRef.current || !workspaceId) return;
        returnBannerCountedRef.current = true;
        recordReturnBanner(
          { workspaceId, userId: currentUserID, searchSessionId },
          'shown',
          policyOptions,
        );
      }}
      onExpand={goToSearchResults}
      onDismiss={() => {
        setReturnBannerDismissed(true);
        if (workspaceId) {
          recordReturnBanner(
            { workspaceId, userId: currentUserID, searchSessionId },
            'dismissed',
            policyOptions,
          );
        }
      }}
    />
  ) : (
    showResultsForRow
  );

  const commandBody = (
    <>
      {/* Search Input — hidden (but kept mounted) during `/chat` compose so its
          `/chat <query>` text survives for the "back" button. Stays visible during the
          `/call` channel-confirm so the modal overlays the picker. */}
      <div className={cn('flex items-center shrink-0', (isComposing || feedbackOpen) && 'hidden')}>
        <div className='relative flex-1 flex items-center gap-2 p-3'>
          <button
            onClick={() => onOpenChange(false)}
            className='p-1 rounded-md text-foreground hover:text-muted-foreground hover:bg-accent transition-colors duration-200 sm:hidden focus-visible:outline-hidden focus-visible:ring-0'
            aria-label='Go back'
            data-track-category='CHANNEL_SEARCH'
            data-track-name='CLOSE_SEARCH_MENU`'
          >
            <ArrowLeft size={20} />
          </button>
          <LexicalSearchInput
            value={searchText}
            placeholder={
              openTargetLabel
                ? `${openTargetLabel} – Open`
                : isInTicketView
                  ? 'Search tickets...'
                  : hideTabs || activeTab === TabType.ALL
                    ? 'Type / for quick commands, or search'
                    : `Search ${activeTab}...`
            }
            onChange={handleEditorChange}
            currentUserID={currentUserID}
            hideSearchIcon
            onUserSearch={handleUserSearch}
            onChannelSearch={handleChannelSearch}
            onPrioritySearch={handlePrioritySearch}
            onDateSearch={handleDateSearch}
            onBoardSearch={handleBoardSearch}
            onMentionsSearch={handleMentionsSearch}
            enableToTrigger={isDeskContext}
            availableUsers={availableUsers}
            availableChannels={availableChannels.map(({ channel, displayName }) => ({
              id: channel.id,
              name: displayName,
            }))}
            availablePriorities={availablePriorities}
            availableDates={availableDates}
            availableBoards={availableBoards}
            availableMentionTargets={availableMentionTargets}
            availableUserMentionItems={atMentionItems}
            className='flex-1 px-1.5'
            open={open}
            mentionSearchType={mentionSearchType}
            selectedMentionIndex={selectedMentionIndex}
            setSelectedMentionIndex={setSelectedMentionIndex}
            onNavigate={markNavigated}
            hasNavigated={hasNavigated}
            onCommitEntityReady={handleCommitEntityReady}
            onInsertMentionReady={handleInsertMentionReady}
            onReplaceTriggerChipsReady={fn => {
              replaceTriggerChipsRef.current = fn;
            }}
            onPasteDetected={onPasteDetected}
            onManualKeystroke={onManualKeystroke}
            autocompleteSuffix={autocompleteSuffix ?? ''}
            onInsertTextReady={insertText => {
              insertTextRef.current = insertText;
            }}
            onSetTextReady={onSetTextReady}
            onToggleQuotesReady={fn => {
              toggleQuotesRef.current = fn;
            }}
            initialMention={initialMention}
            initialQuery={effectiveInitialQuery}
          />
          {/* Search/Close Icon */}
          {isMobile && (
            <button
              onClick={() => {
                if (search.trim() || searchText.trim() || selectedMentions.length > 0) {
                  setSearch('');
                  setSearchText('');
                  setSelectedMentions([]);
                  prevSearchTextRef.current = '';
                  if (inputRef.current) {
                    inputRef.current.blur();
                  }
                }
              }}
              className='p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors shrink-0 flex items-center justify-center focus-visible:outline-hidden focus-visible:ring-0'
              aria-label={search.trim() || searchText.trim() ? 'Clear search' : 'Search'}
              data-track-category='CHANNEL_SEARCH'
              data-track-name={search.trim() || searchText.trim() ? 'ClearSearch' : 'OpenSearch'}
              data-track-metadata={JSON.stringify({
                // Length, never the query itself — contextMetadata is stored
                // verbatim and is not covered by the session-replay masking.
                queryLength: searchText.trim().length,
                hasQuery: searchText.trim().length > 0,
              })}
            >
              {search.trim() || searchText.trim() ? (
                <X className='w-4 h-4' />
              ) : (
                <SearchDefault className='w-4 h-4' />
              )}
            </button>
          )}
          {/* Three inline toggles instead of a filters popover (design 5a): every other
              filter is reachable by typing its prefix, and these three have no syntax —
              they're modes, so they need a control. Active = filled, per the design. */}
          <div className='flex items-center gap-1 shrink-0'>
            {/* Channel and bot scoping only shape message results; a ticket search keeps
                just exact match. */}
            {(isInTicketView
              ? SEARCH_MODE_TOGGLES.filter(toggle => toggle.id === 'exact')
              : SEARCH_MODE_TOGGLES
            ).map(({ id, label, tooltip, isOn, toggle }) => (
              <div key={id} className='relative group/modetip'>
                <button
                  type='button'
                  onMouseDown={event => event.preventDefault()}
                  onClick={toggle}
                  aria-pressed={isOn}
                  className={cn(
                    'rounded-md border px-1.5 py-0.5 text-xs font-semibold transition-colors focus-visible:outline-hidden focus-visible:ring-0',
                    isOn
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-transparent text-muted-foreground hover:border-border',
                  )}
                  data-track-category='SEARCH'
                  data-track-name={`TOGGLE_${id.toUpperCase()}`}
                >
                  {label}
                </button>
                {/* Right-aligned, not centred: these sit at the panel's right edge, so a
                    centred tooltip runs off it and gets clipped. */}
                <div className='pointer-events-none absolute top-full right-0 mt-1.5 px-2 py-1 rounded text-xs bg-foreground text-background whitespace-nowrap opacity-0 group-hover/modetip:opacity-100 transition-opacity z-10001'>
                  {tooltip}
                </div>
              </div>
            ))}
          </div>
          {canExpandToFullPage && (
            <>
              <span className='w-px h-5 bg-border mx-1 shrink-0' />
              <div className='relative group/expandtip shrink-0'>
                <button
                  type='button'
                  aria-label='Expand to full page'
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => goToSearchResults('click', 'header')}
                  className='size-8 grid place-items-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors focus-visible:outline-hidden focus-visible:ring-0'
                  data-track-category='SEARCH'
                  data-track-name='EXPAND_TO_FULL_PAGE'
                >
                  <ExpandIcon size={16} className={cn(expandIsSlow && 'animate-spin')} />
                </button>
                <div className='pointer-events-none absolute top-full right-0 mt-1.5 px-2 py-1 rounded text-xs bg-foreground text-background whitespace-nowrap opacity-0 group-hover/expandtip:opacity-100 transition-opacity z-10001'>
                  Expand to full page
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Body: results panel + optional context panel side-by-side */}
      <div className='flex flex-1 min-h-0 overflow-hidden rounded-b-2xl'>
        {/* `/chat` compose: the real message composer (mentions, formatting, attachments).
            Stop keys from bubbling to cmdk (which wraps this) so cmdk can't steal focus
            or hijack Enter/arrows — the editor and its mention dropdown handle them.
            Radix (Escape) and ProseMirror listen at document/editor level, so they still
            work. */}
        {/* Feedback view. The search input, results and footer are hidden while it's open. */}
        {feedbackOpen && (
          <div className='flex-1 min-h-0'>
            <CmdkFeedbackView
              query={searchText}
              filters={feedbackFilters}
              onBack={closeFeedback}
              onPosted={() => {
                setFeedbackOpen(false);
                onOpenChange(false);
              }}
            />
          </div>
        )}
        {isComposing && commandTarget && (
          <div
            role='presentation'
            className='flex-1 min-h-0 overflow-y-auto focus:outline-hidden focus-visible:outline-hidden'
            onKeyDown={e => e.stopPropagation()}
          >
            <QuickDmComposer
              target={commandTarget}
              onSent={() => {
                // Metrics: sending is what completes `/chat` — mark the session invoked so its
                // end reason is 'invoke'. Escaping the composer without sending stays 'abandon'.
                slashInvokedRef.current = true;
                onOpenChange(false);
              }}
              onBack={clearTarget}
            />
          </div>
        )}
        {/* Tabs, Results, Footer Container - modal overlays everything below search input */}
        <div
          className={cn(
            'relative flex-1 flex flex-col min-h-0 overflow-x-hidden rounded-b-2xl',
            (isComposing || feedbackOpen) && 'hidden',
          )}
          role='presentation'
          data-track-category='CHANNEL_SEARCH'
          data-track-name='ClickSearchResultsArea'
          data-track-metadata={JSON.stringify({ hasResults })}
          onClick={() => {
            // Blur input when clicking anywhere in this container
            if (inputRef.current) {
              inputRef.current.blur();
            }
          }}
          onKeyDown={e => {
            // Blur input when pressing Enter or Space in this container
            if ((e.key === 'Enter' || e.key === ' ') && inputRef.current) {
              inputRef.current.blur();
            }
          }}
        >
          {/* The view a ticket screen's search bar opened the palette in, as a heading.
              Removing it drops that screen's filters and leaves a plain search. */}
          {ticketViewName && activeTab === TabType.TICKETS && (
            <div className='flex shrink-0 items-center gap-1.5 px-6 pt-2 text-xs'>
              <span className='truncate'>
                <span className='text-muted-foreground'>View · </span>
                <span className='font-medium text-foreground'>{ticketViewName}</span>
              </span>
              <button
                type='button'
                onMouseDown={event => event.preventDefault()}
                onClick={onRemoveTicketView}
                aria-label='Remove view'
                title='Remove view'
                className='flex size-4 shrink-0 items-center justify-center rounded-full bg-muted-foreground/15 text-muted-foreground transition-colors hover:bg-muted-foreground/30 hover:text-foreground'
                data-track-category='SEARCH'
                data-track-name='REMOVE_TICKET_VIEW'
              >
                <X size={10} strokeWidth={2.5} />
              </button>
            </div>
          )}
          {/* Tabs - hidden when bot is selected or hideTabs is true */}
          <div
            data-tab-strip
            className={`shrink-0 overflow-x-auto no-scrollbar px-4 py-1.5 focus:outline-hidden focus-visible:outline-hidden ${isMobile ? 'mx-1' : ''} ${hideTabs ? 'hidden' : ''}`}
          >
            <Tabs.Root value={activeTab}>
              <Tabs.List
                // `min-w-max` is what makes the strip a *scroller* rather than a
                // squeezer. Without it the row is a plain flex line that shrinks
                // its children to fit the 378px a column gives it: the active
                // tab's label gets clipped mid-word and the 14px icons are
                // squashed narrower to make room. Overflowing and scrolling is
                // the correct failure — the tab keeps its size and the strip
                // carries it. Only for compact hosts: everywhere else the row has
                // the room it always had, and squeezing never happens.
                className={cn(
                  'flex items-center justify-start',
                  // Tighter where six tabs share a column's width and 8px gaps are
                  // 40px of the budget. A dialog has room for both.
                  compactTabs ? 'min-w-max gap-1' : 'gap-2',
                )}
                onKeyDownCapture={e => {
                  // Capture arrow keys before Radix UI's internal handler
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                    e.preventDefault();
                    e.stopPropagation();
                  }
                }}
              >
                {tabs.map(tab => {
                  /* Compact, only the active tab spells itself out.
     
                     Six icon+label tabs need 633px and the Streams palette gives
                     the strip 378, so half of them used to sit off the right edge
                     of a scroller with no affordance — reachable only by knowing
                     they were there. Collapsed to icons the six fit in ~300px with
                     room to spare, and the one that still needs words is the one
                     saying what you are filtered to.
     
                     Same treatment as the Activity tab strip, including the way it
                     is done: the label is a grid track animated from 1fr to 0fr, so
                     it slides shut instead of vanishing. Every other host keeps all
                     its labels — none of them is short of width. */
                  const showLabel = !compactTabs || activeTab === tab.id;
                  const trigger = (
                    <Tabs.Trigger
                      key={tab.id}
                      value={tab.id}
                      onKeyDown={e => {
                        // Disable left/right arrow key navigation between tabs
                        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                          e.preventDefault();
                        }
                      }}
                      asChild
                    >
                      <button
                        aria-label={tab.label}
                        onClick={e => {
                          if (activeTab === tab.id) {
                            // Clicking the active tab clears the filter — but only
                            // where ALL is somewhere to land. Inline callers that
                            // omit it from `enabledTabs` have no unfiltered state,
                            // so for them this stays a no-op, as it always was.
                            if (
                              !isInTicketView &&
                              (!inline || activeEnabledTabs.includes(TabType.ALL))
                            ) {
                              setActiveTab(TabType.ALL);
                              onTabChange?.(TabType.ALL);
                            }
                          } else {
                            setActiveTab(tab.id);
                            onTabChange?.(tab.id);
                          }
                          // Blur input when clicking tabs
                          if (inputRef.current) {
                            inputRef.current.blur();
                          }
                          centreTabInStrip(e.currentTarget);
                        }}
                        className={cn(
                          // No focus ring: Tab is bound to tab-cycling here, so a click-focused
                          // trigger would paint a ring on the next Tab press. The active tab's
                          // bg-accent treatment already communicates position.
                          'flex items-center justify-center px-3 py-1.5 text-sm whitespace-nowrap rounded-md transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-0',
                          // Paired with the strip's `min-w-max` — together they make
                          // the row overflow instead of squeezing its tabs.
                          compactTabs ? 'shrink-0' : null,
                          activeTab === tab.id
                            ? 'bg-accent text-foreground'
                            : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                          isMobile && 'text-base w-fit h-9 px-3',
                        )}
                        data-track-category='CHANNEL_SEARCH'
                        data-track-name='SELECT_SEARCH_TAB'
                        data-track-metadata={JSON.stringify({ tab: tab.id })}
                      >
                        {tab.icon && (
                          <span className='flex size-4 shrink-0 items-center justify-center'>
                            {tab.icon}
                          </span>
                        )}
                        <span
                          className={cn(
                            'grid overflow-hidden transition-[grid-template-columns,opacity,margin] duration-300 ease-in-out motion-reduce:transition-none',
                            tab.icon ? 'ml-2' : null,
                            showLabel
                              ? 'grid-cols-[1fr] opacity-100'
                              : 'ml-0 grid-cols-[0fr] opacity-0',
                          )}
                        >
                          <span className='min-w-0 overflow-hidden whitespace-nowrap'>
                            {tab.label}
                          </span>
                        </span>
                      </button>
                    </Tabs.Trigger>
                  );
                  // Wrapped unconditionally, even when the label is already
                  // showing and the tooltip would repeat it. Swapping the wrapper
                  // in and out on selection changes the element type at this
                  // position, so React unmounts the old button and mounts a new
                  // one — and a freshly mounted element has no previous value to
                  // transition from, which is why the label used to snap open
                  // instead of sliding. The Activity strip wraps unconditionally
                  // for the same reason.
                  //
                  // Held shut rather than removed where the labels are already on
                  // screen: a tooltip that repeats the word beside it is noise, and
                  // every host but the compact one shows every label.
                  return (
                    <Tooltip
                      key={tab.id}
                      content={tab.label}
                      side='top'
                      delayDuration={500}
                      {...(compactTabs ? {} : { open: false })}
                    >
                      {trigger}
                    </Tooltip>
                  );
                })}
              </Tabs.List>
            </Tabs.Root>
          </div>

          {/* Results */}
          <Command.List
            className={cn(
              // flex-1 only — the shell owns the height (md:h-[72vh]); a second cap here
              // would leave the footer floating short of the bottom on tall viewports.
              // cmdk gives the list tabIndex={-1} + role="listbox", and it's a scroll
              // container (Chrome can keyboard-focus scrollers) — both outline. Row
              // position is communicated by aria-selected, never by a ring here.
              'flex-1 overflow-y-auto px-4 pt-3 pb-6 focus:outline-hidden focus-visible:outline-hidden',
              '**:[[cmdk-item]]:scroll-mb-[30px]',
              // The pinned "Expand to full-page search" row is exempt: it sits where the cursor
              // rests when the palette opens, and its first click must land even before
              // any mousemove clears suppressHover. Result rows keep the guard.
              suppressHover && '[&_[cmdk-item]:not([data-show-results-item])]:pointer-events-none',
              // Opening on a carried search: hidden until it shows it, then faded in. Not for a
              // collapse, which keeps the whole palette unseen until then.
              !deferHistory && 'transition-opacity duration-150',
              holdingCarriedList && 'opacity-0',
            )}
            ref={el => {
              if (el) {
                setScrollContainer(el);
              }
            }}
          >
            {commandActive || seedCommandMode ? (
              <SlashCommandPalette command={slash} onItemMouseDown={handleItemMouseDown} />
            ) : (
              <>
                {/* AI answer above the current tab's results when the query needs AI
                    (Google "AI Overview" style). Not a cmdk item, so the results below
                    keep arrow keys and the Enter target. */}
                {aiOverview && !isInTicketView && (
                  <AiAnswerCard
                    query={searchText}
                    tab={activeTab}
                    active={isAiQuery && !mentionSearchType}
                    onSourceOpen={() => onOpenChange(false)}
                  />
                )}

                {/* Popup palette: the row is pinned here, directly under the tabs, so it
                    sits in the same place no matter what matched. It is skipped by the
                    first-row auto-select, so the top result keeps the Enter target. */}
                {!isScreenPalette && expandEntry}

                {/* Best local matches pinned to the top of the list — both popup and
                    screen. Starred leads; the strong-matched user/channel then becomes
                    the default Enter target (Slack-style). In screen mode these sit
                    above the "Expand to full-page search" row below. */}

                {/* Screen palette: the row stays below the hoisted best matches, which
                    own the Enter target there. */}
                {isScreenPalette && expandEntry}

                {/* Mention Suggestions - Show when mention search is active */}
                {mentionSearchType && (
                  <>
                    {/* 'in:' trigger - Show Channels + DMs (NO Users) */}
                    {channelTrigger === 'in:' && (
                      <>
                        {/* 1. Channels Section */}
                        {availableRegularChannels.length > 0 && (
                          <Command.Group
                            heading='Channels'
                            className='**:[[cmdk-group-heading]]:px-2  **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-["Geist_Mono"]'
                          >
                            {availableRegularChannels.map(({ channel, displayName }, index) => {
                              return (
                                <Command.Item
                                  key={channel.id}
                                  value={`mention-channel-${channel.id}`}
                                  onSelect={() => {
                                    void handleMentionSelect({
                                      id: channel.id,
                                      name: displayName,
                                      type: ChipType.CHANNEL,
                                    });
                                  }}
                                  onMouseEnter={() => {
                                    selectMention(index);
                                  }}
                                  className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-all duration-150 mt-1.5 ${
                                    index === selectedMentionIndex ? 'cmdk-active-row' : ''
                                  } ${!isMobile && 'active:bg-muted active:scale-[0.98]'}`}
                                  style={{ WebkitTapHighlightColor: 'transparent' }}
                                >
                                  <div className='flex items-center justify-center h-4 w-5 shrink-0 text-muted-foreground'>
                                    {getChannelIcon(channel)}
                                  </div>
                                  <div className='flex-1 min-w-0'>
                                    <div className='text-[15px] leading-[1.2] tracking-[-0.1px] text-foreground truncate'>
                                      {displayName}
                                    </div>
                                  </div>
                                </Command.Item>
                              );
                            })}
                          </Command.Group>
                        )}
                        {/* 2. DMs Section (includes Group DMs) */}
                        {availableDMs.length > 0 && (
                          <Command.Group
                            heading='DMs'
                            className='**:[[cmdk-group-heading]]:px-2  **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-["Geist_Mono"]'
                          >
                            {availableDMs.map(({ channel, displayName }, index) => {
                              // Calculate index offset for keyboard navigation
                              const channelCount = availableRegularChannels.length;
                              const adjustedIndex = channelCount + index;
                              return (
                                <Command.Item
                                  key={channel.id}
                                  value={`mention-dm-${channel.id}`}
                                  onSelect={() => {
                                    void handleMentionSelect({
                                      id: channel.id,
                                      name: displayName,
                                      type: ChipType.CHANNEL,
                                    });
                                  }}
                                  onMouseEnter={() => {
                                    selectMention(adjustedIndex);
                                  }}
                                  className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-all duration-150 mt-1.5 ${
                                    adjustedIndex === selectedMentionIndex ? 'cmdk-active-row' : ''
                                  } ${!isMobile && 'active:bg-muted active:scale-[0.98]'}`}
                                  style={{ WebkitTapHighlightColor: 'transparent' }}
                                >
                                  <div className='flex items-center justify-center h-4 w-5 shrink-0 text-muted-foreground'>
                                    {getChannelIcon(channel)}
                                  </div>
                                  <div className='flex-1 min-w-0'>
                                    <div className='text-[15px] leading-[1.2] tracking-[-0.1px] text-foreground truncate'>
                                      {displayName}
                                    </div>
                                  </div>
                                </Command.Item>
                              );
                            })}
                          </Command.Group>
                        )}
                        {/* Empty state for in: when nothing matches */}
                        {availableRegularChannels.length === 0 &&
                          availableDMs.length === 0 &&
                          mentionSearchQuery && (
                            <Command.Empty className='py-6 text-center text-sm text-muted-foreground'>
                              No results found for &quot;{mentionSearchQuery}&quot;
                            </Command.Empty>
                          )}
                      </>
                    )}

                    {/* 'in:#' trigger - Show Channels only (NO DMs, NO Users) */}
                    {channelTrigger === 'in:#' && (
                      <>
                        {/* Channels Section */}
                        {availableRegularChannels.length > 0 && (
                          <Command.Group
                            heading='Channels'
                            className='**:[[cmdk-group-heading]]:px-2  **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-["Geist_Mono"]'
                          >
                            {availableRegularChannels.map(({ channel, displayName }, index) => {
                              return (
                                <Command.Item
                                  key={channel.id}
                                  value={`mention-channel-${channel.id}`}
                                  onSelect={() => {
                                    void handleMentionSelect({
                                      id: channel.id,
                                      name: displayName,
                                      type: ChipType.CHANNEL,
                                    });
                                  }}
                                  onMouseEnter={() => {
                                    selectMention(index);
                                  }}
                                  className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-all duration-150 mt-1.5 ${
                                    index === selectedMentionIndex ? 'cmdk-active-row' : ''
                                  } ${!isMobile && 'active:bg-muted active:scale-[0.98]'}`}
                                  style={{ WebkitTapHighlightColor: 'transparent' }}
                                >
                                  <div className='flex items-center justify-center h-4 w-5 shrink-0 text-muted-foreground'>
                                    {getChannelIcon(channel)}
                                  </div>
                                  <div className='flex-1 min-w-0'>
                                    <div className='text-[15px] leading-[1.2] tracking-[-0.1px] text-foreground truncate'>
                                      {displayName}
                                    </div>
                                  </div>
                                </Command.Item>
                              );
                            })}
                          </Command.Group>
                        )}
                        {/* Empty state */}
                        {availableRegularChannels.length === 0 && mentionSearchQuery && (
                          <Command.Empty className='py-6 text-center text-sm text-muted-foreground'>
                            No channels found for &quot;{mentionSearchQuery}&quot;
                          </Command.Empty>
                        )}
                      </>
                    )}

                    {/* 'in:@' trigger - Show DMs only (NOT Users!) */}
                    {channelTrigger === 'in:@' && availableDMs.length > 0 && (
                      <Command.Group
                        heading='DMs'
                        className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-["Geist_Mono"]'
                      >
                        {availableDMs.map(({ channel, displayName }, index) => (
                          <Command.Item
                            key={channel.id}
                            value={`mention-dm-${channel.id}`}
                            onSelect={() => {
                              void handleMentionSelect({
                                id: channel.id,
                                name: displayName,
                                type: ChipType.CHANNEL,
                              });
                            }}
                            onMouseEnter={() => {
                              selectMention(index);
                            }}
                            className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-all duration-150 mt-1.5 ${
                              index === selectedMentionIndex ? 'cmdk-active-row' : ''
                            } ${!isMobile && 'active:bg-muted active:scale-[0.98]'}`}
                            style={{ WebkitTapHighlightColor: 'transparent' }}
                          >
                            <div className='flex items-center justify-center h-4 w-5 shrink-0 text-muted-foreground'>
                              {getChannelIcon(channel)}
                            </div>
                            <div className='flex-1 min-w-0'>
                              <div className='text-[15px] leading-[1.2] tracking-[-0.1px] text-foreground truncate'>
                                {displayName}
                              </div>
                            </div>
                          </Command.Item>
                        ))}
                      </Command.Group>
                    )}
                    {channelTrigger === 'in:@' &&
                      availableDMs.length === 0 &&
                      mentionSearchQuery && (
                        <Command.Empty className='py-6 text-center text-sm text-muted-foreground'>
                          No DMs found for &quot;{mentionSearchQuery}&quot;
                        </Command.Empty>
                      )}

                    {/* '#' trigger - Show only Channels (Slack-style quick switcher) */}
                    {channelTrigger === '#' && availableChannels.length > 0 && (
                      <Command.Group
                        heading='Channels'
                        className='**:[[cmdk-group-heading]]:px-2  **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-["Geist_Mono"]'
                      >
                        {availableChannels.map(({ channel, displayName }, index) => {
                          return (
                            <Command.Item
                              key={channel.id}
                              value={`mention-channel-${channel.id}`}
                              onSelect={() => {
                                void handleMentionSelect({
                                  id: channel.id,
                                  name: displayName,
                                  type: ChipType.CHANNEL,
                                });
                              }}
                              onMouseEnter={() => {
                                selectMention(index);
                              }}
                              className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-all duration-150 mt-1.5 ${
                                index === selectedMentionIndex ? 'cmdk-active-row' : ''
                              } ${!isMobile && 'active:bg-muted active:scale-[0.98]'}`}
                              style={{ WebkitTapHighlightColor: 'transparent' }}
                            >
                              <div className='flex items-center justify-center h-4 w-5 shrink-0 text-muted-foreground'>
                                {getChannelIcon(channel)}
                              </div>
                              <div className='flex-1 min-w-0'>
                                <div className='text-[15px] leading-[1.2] tracking-[-0.1px] text-foreground truncate'>
                                  {displayName}
                                </div>
                              </div>
                            </Command.Item>
                          );
                        })}
                      </Command.Group>
                    )}
                    {channelTrigger === '#' &&
                      availableChannels.length === 0 &&
                      mentionSearchQuery && (
                        <Command.Empty className='py-6 text-center text-sm text-muted-foreground'>
                          No channels found for &quot;{mentionSearchQuery}&quot;
                        </Command.Empty>
                      )}

                    {/* USER typeahead — people (all USER triggers), then user-groups under `@`.
                        Both sections share one render; only the descriptor fields differ. */}
                    {mentionSearchType === ChipType.USER &&
                      (userTrigger === '@' ||
                        userTrigger === 'from:' ||
                        userTrigger === 'to:' ||
                        userTrigger === 'with:' ||
                        userTrigger === 'assignee:') &&
                      atMentionItems.length > 0 &&
                      [
                        {
                          type: ChipType.USER,
                          heading: userTrigger === '@' ? 'People' : 'Users',
                          stateKey: 'people' as const,
                          total: availableUsers.length,
                          trackName: 'AT_MENTION_SHOW_MORE_PEOPLE',
                        },
                        {
                          type: ChipType.USER_GROUP,
                          heading: 'User Groups',
                          stateKey: 'userGroups' as const,
                          total: availableUserGroups.length,
                          trackName: 'AT_MENTION_SHOW_MORE_USER_GROUPS',
                        },
                      ]
                        .filter(section => atMentionItems.some(item => item.type === section.type))
                        .map(section => (
                          <Command.Group
                            key={section.stateKey}
                            heading={section.heading}
                            className='mb-4 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
                          >
                            {atMentionItems
                              .map((item, index) => ({ item, index }))
                              .filter(({ item }) => item.type === section.type)
                              .map(({ item, index }) => (
                                <AtMentionRow
                                  key={`${item.type}-${item.id}`}
                                  item={item}
                                  index={index}
                                  selectedMentionIndex={selectedMentionIndex}
                                  onSelect={handleAtMentionSelect}
                                  onHover={selectMention}
                                  isMobile={isMobile}
                                />
                              ))}
                            {userTrigger === '@' &&
                              !expandedMentionGroups[section.stateKey] &&
                              section.total > MENTION_GROUP_PAGE && (
                                <MentionShowMoreButton
                                  onExpand={() => {
                                    setExpandedMentionGroups(prev => ({
                                      ...prev,
                                      [section.stateKey]: true,
                                    }));
                                    // Expanding shifts later rows' indices, so reset to the top.
                                    setSelectedMentionIndex(0);
                                  }}
                                  trackName={section.trackName}
                                />
                              )}
                          </Command.Group>
                        ))}
                    {mentionSearchType === ChipType.USER &&
                      (userTrigger === '@' ||
                        userTrigger === 'from:' ||
                        userTrigger === 'to:' ||
                        userTrigger === 'with:' ||
                        userTrigger === 'assignee:') &&
                      atMentionItems.length === 0 &&
                      mentionSearchQuery && (
                        <Command.Empty className='py-6 text-center text-sm text-muted-foreground'>
                          No users found for &quot;{mentionSearchQuery}&quot;
                        </Command.Empty>
                      )}

                    {/* 'priority:' trigger — the closed TicketPriority value list */}
                    {mentionSearchType === ChipType.BOARD && availableBoards.length > 0 && (
                      <Command.Group
                        heading='Board'
                        className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
                      >
                        {availableBoards.map((board, index) => (
                          <Command.Item
                            key={board.id}
                            value={`mention-board-${board.id}`}
                            onSelect={() => {
                              void handleMentionSelect({
                                id: board.id,
                                name: board.name,
                                type: ChipType.BOARD,
                              });
                            }}
                            onMouseEnter={() => {
                              selectMention(index);
                            }}
                            className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-all duration-150 mt-1.5 ${
                              index === selectedMentionIndex
                                ? hasNavigated
                                  ? 'cmdk-active-row'
                                  : 'bg-muted'
                                : ''
                            } ${!isMobile && 'active:bg-muted active:scale-[0.98]'}`}
                            style={{ WebkitTapHighlightColor: 'transparent' }}
                          >
                            <div className='flex items-center justify-center h-4 w-5 shrink-0 text-muted-foreground'>
                              <LayoutGrid size={16} />
                            </div>
                            <div className='flex-1 min-w-0'>
                              <div className='text-[15px] leading-[1.2] tracking-[-0.1px] text-foreground truncate'>
                                {board.name}
                              </div>
                            </div>
                          </Command.Item>
                        ))}
                      </Command.Group>
                    )}

                    {/* 'mentions:' — people and channels are two separate lists with their
                        own headings, but one shared index: `availableMentionTargets` is
                        people-then-channels, so a channel row's index is offset by the
                        number of people above it. Enter and the arrow keys read that flat
                        array, so what's highlighted can't disagree with what's selected. */}
                    {mentionSearchType === ChipType.MENTIONS &&
                      MENTION_GROUPS.map(group => {
                        const rows = availableMentionTargets
                          .map((target, index) => ({ target, index }))
                          .filter(({ target }) => target.type === group.type);
                        if (rows.length === 0) return null;
                        return (
                          <Command.Group
                            key={group.type}
                            heading={group.heading}
                            className='mb-4 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
                          >
                            {rows.map(({ target, index }) => (
                              <Command.Item
                                key={`${target.type}-${target.id}`}
                                value={`mention-target-${target.type}-${target.id}`}
                                onSelect={() => {
                                  void handleMentionSelect({
                                    id: target.id,
                                    name: target.name,
                                    type: target.type,
                                  });
                                }}
                                onMouseEnter={() => {
                                  selectMention(index);
                                }}
                                className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-all duration-150 mt-1.5 ${
                                  index === selectedMentionIndex
                                    ? hasNavigated
                                      ? 'cmdk-active-row'
                                      : 'bg-muted'
                                    : ''
                                } ${!isMobile && 'active:bg-muted active:scale-[0.98]'}`}
                                style={{ WebkitTapHighlightColor: 'transparent' }}
                              >
                                <div className='flex items-center justify-center h-4 w-5 shrink-0 text-muted-foreground'>
                                  {target.type === ChipType.USER ? (
                                    <Avatar userId={target.id} size='xs' />
                                  ) : target.type === ChipType.USER_GROUP ? (
                                    <UserGroupGlyph />
                                  ) : (
                                    <ChannelChipIcon id={target.id} size={16} />
                                  )}
                                </div>
                                <div className='flex-1 min-w-0'>
                                  <div className='text-[15px] leading-[1.2] tracking-[-0.1px] text-foreground truncate'>
                                    {target.name}
                                  </div>
                                </div>
                              </Command.Item>
                            ))}
                            {!expandedMentionGroups[group.key] &&
                              mentionCandidates[group.key].length > MENTION_GROUP_PAGE && (
                                <MentionShowMoreButton
                                  onExpand={() => {
                                    setExpandedMentionGroups(prev => ({
                                      ...prev,
                                      [group.key]: true,
                                    }));
                                    // Expanding shifts later rows' indices, so reset to the top.
                                    setSelectedMentionIndex(0);
                                  }}
                                  trackName={`MENTIONS_SHOW_MORE_${group.key.toUpperCase()}`}
                                />
                              )}
                          </Command.Group>
                        );
                      })}

                    {mentionSearchType === ChipType.DATE && availableDates.length > 0 && (
                      <Command.Group
                        heading='Date'
                        className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
                      >
                        {availableDates.map((option, index) => (
                          <Command.Item
                            key={`${option.id}-${option.name}`}
                            value={`mention-date-${option.id}-${option.name}`}
                            onSelect={() => selectDate(option)}
                            onMouseEnter={() => {
                              selectMention(index);
                            }}
                            className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-all duration-150 mt-1.5 ${
                              index === selectedMentionIndex
                                ? hasNavigated
                                  ? 'cmdk-active-row'
                                  : 'bg-muted'
                                : ''
                            } ${!isMobile && 'active:bg-muted active:scale-[0.98]'}`}
                            style={{ WebkitTapHighlightColor: 'transparent' }}
                          >
                            <div className='flex items-center justify-center h-4 w-5 shrink-0 text-muted-foreground'>
                              <CalendarDays size={16} />
                            </div>
                            <div className='flex-1 min-w-0'>
                              <div className='text-[15px] leading-[1.2] tracking-[-0.1px] text-foreground truncate'>
                                {option.name}
                              </div>
                            </div>
                            {dateOptionHint(option.id) !== null && (
                              <div className='text-xs text-muted-foreground shrink-0'>
                                {dateOptionHint(option.id)}
                              </div>
                            )}
                          </Command.Item>
                        ))}
                      </Command.Group>
                    )}

                    {mentionSearchType === ChipType.PRIORITY && availablePriorities.length > 0 && (
                      <Command.Group
                        heading='Priority'
                        className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
                      >
                        {availablePriorities.map((priority, index) => (
                          <Command.Item
                            key={priority.id}
                            value={`mention-priority-${priority.id}`}
                            onSelect={() => {
                              void handleMentionSelect({
                                id: priority.id,
                                name: priority.name,
                                type: ChipType.PRIORITY,
                              });
                            }}
                            onMouseEnter={() => {
                              selectMention(index);
                            }}
                            className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-all duration-150 mt-1.5 ${
                              index === selectedMentionIndex ? 'cmdk-active-row' : ''
                            } ${!isMobile && 'active:bg-muted active:scale-[0.98]'}`}
                            style={{ WebkitTapHighlightColor: 'transparent' }}
                          >
                            <div
                              className={`flex items-center justify-center h-4 w-5 shrink-0 ${
                                PRIORITY_ICON_COLOR[priority.id] ?? 'text-muted-foreground'
                              }`}
                            >
                              <SignalHigh size={16} />
                            </div>
                            <div className='flex-1 min-w-0'>
                              <div className='text-[15px] leading-[1.2] tracking-[-0.1px] text-foreground truncate'>
                                {priority.name}
                              </div>
                            </div>
                          </Command.Item>
                        ))}
                      </Command.Group>
                    )}
                  </>
                )}

                {/* ─── Inline context picker: locked + recent sections ─────────────────── */}
                {inline &&
                  contextSelectionMode &&
                  !mentionSearchType &&
                  activeTab !== TabType.ALL && (
                    <>
                      {/* Recent items — shown when search box is empty, read directly from localStorage */}
                      {!searchText.trim() && loadRecents(activeTab).length > 0 && (
                        <Command.Group
                          heading='Recent'
                          className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
                        >
                          {loadRecents(activeTab).map(item => {
                            const isChannelTab = activeTab === TabType.CHANNELS;
                            const subApp =
                              activeTab === TabType.CANVAS
                                ? 'canvas'
                                : activeTab === TabType.CALL || activeTab === TabType.RECORDING
                                  ? 'transcript'
                                  : undefined;
                            const resultType: 'channel' | 'ticket' | 'attachment' = isChannelTab
                              ? 'channel'
                              : activeTab === TabType.TICKETS
                                ? 'ticket'
                                : 'attachment';
                            const compositeId = `${resultType}-${item.id}`;
                            const isSelected = contextItems.some(c => c.id === compositeId);
                            return (
                              <Command.Item
                                key={item.id}
                                value={`recent-${activeTab}-${item.id}`}
                                onSelect={() => {
                                  if (!onContextItemToggle) return;
                                  onContextItemToggle({
                                    id: compositeId,
                                    title: item.title,
                                    type: resultType,
                                    url: isChannelTab ? `/chat/dir/${item.id}` : '#',
                                    searchResult: {
                                      id: item.id,
                                      type: resultType,
                                      title: item.title,
                                      subtitle: '',
                                      relevanceScore: 0,
                                      metadata: {},
                                      ...(subApp
                                        ? { searchContext: { subApp, attachmentId: item.id } }
                                        : {}),
                                    } as DisplaySearchResult,
                                  });
                                }}
                                className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer mt-1.5 aria-selected:bg-accent ${!isMobile && 'hover:bg-accent'}`}
                                style={{ WebkitTapHighlightColor: 'transparent' }}
                              >
                                {isChannelTab &&
                                  (item.isPrivate ? (
                                    <Lock02Close
                                      size={16}
                                      className='text-muted-foreground shrink-0'
                                    />
                                  ) : (
                                    <Hashtag size={16} className='text-muted-foreground shrink-0' />
                                  ))}
                                <span className='flex-1 min-w-0 text-left text-[15px] leading-[1.2] tracking-[-0.1px] text-foreground truncate'>
                                  {stripDlpTokens(item.title)}
                                </span>
                                {isSelected && (
                                  <span className={selectionTickClass(selectionVariant)}>
                                    <CheckTickSingle size={10} />
                                  </span>
                                )}
                              </Command.Item>
                            );
                          })}
                        </Command.Group>
                      )}
                    </>
                  )}

                {showEmptyState && !mentionSearchType && (
                  <Command.Empty className='py-6 text-center text-sm text-muted-foreground'>
                    No results found for &quot;{search}&quot;
                  </Command.Empty>
                )}

                {/* Local results (channels, users, DMs) are computed client-side and
                    don't depend on the backend search — keep rendering them even
                    when Vespa fails. The backend-results section below is the part
                    that gracefully degrades to empty when there's an error. The
                    error notice itself is rendered after the local results below. */}
                {error && <div className='p-3 text-sm text-destructive'>{error}</div>}

                {!showEmptyState && !mentionSearchType && (
                  <>
                    {/* When searching, ordered results: Starred, Users, Group DMs, Channels, Messages, Tickets */}
                    {/* When a from:/in: chip is active, backend results appear first. Local sections
                        self-suppress via showGroupedUsers/showGroupedLocalResults when a filter makes
                        their category irrelevant (e.g. with:/from: → nothing renders). */}
                    {/* A chip-only search has no free text — `parseSearchFilters` strips
                        `after:`/`before:`/`status:`… out of it — so the results branch has to
                        test the chips too, or a filters-only search runs and renders the
                        browse list instead of its results. */}
                    {/* A ticket view lists its tickets before anything is typed. */}
                    {searchText.trim() ||
                    typeFilter ||
                    selectedMentions.length > 0 ||
                    isInTicketView ? (
                      <>
                        {/* Under the same heading the results arrive under, so they land in place. */}
                        {showTicketViewSkeleton && (
                          <div className='mb-4'>
                            <Command.Group
                              heading={getGroupLabel('ticket')}
                              className='**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:font-mono'
                            >
                              <SearchSectionSkeleton rows={4} variant='ticket' />
                            </Command.Group>
                          </div>
                        )}
                        {hasFromOrInFilter ? (
                          <>
                            {(backendResults.length > 0 || isSearchPending) &&
                              renderSearchBackendResults()}
                            {/* Flat ALL view replaces the per-category sections with ONE merged
                                people/DM/channel list — rendering both would repeat every row.
                                It renders unconditionally: it is local, so it must survive a
                                Vespa failure or an empty backend response. */}
                            {renderSearchLocalSections()}
                          </>
                        ) : (
                          <>
                            {/* A section pinned to the top (above) is skipped here to
                            avoid a double-render. */}
                            {renderSearchLocalSections()}
                            {(backendResults.length > 0 || isSearchPending) &&
                              renderSearchBackendResults()}
                          </>
                        )}
                      </>
                    ) : (
                      <>
                        {hasFromOrInFilter ? (
                          <>
                            {activeTab !== TabType.CHANNELS &&
                              backendResults.length > 0 &&
                              renderDefaultBackendResults()}
                            {renderBrowseChannels([
                              ChannelCategory.STARRED,
                              ...NON_STARRED_CATEGORIES,
                            ])}
                          </>
                        ) : (
                          <>
                            {activeTab === TabType.ALL ? (
                              <>
                                {/* ALL-tab empty state, in order: Starred (capped while recents
                                    show), then recents, then the merged People & channels list. */}
                                {canShowLocalBrowse &&
                                  renderBrowseCategoryGroup(ChannelCategory.STARRED)}
                                {recentSearches.isVisible && (
                                  <RecentSearches
                                    recents={recentSearches.recents}
                                    currentUserID={currentUserID}
                                    getTabLabel={resolveTabLabel}
                                    onSelect={handleRecentSearchSelect}
                                    onRemove={recentSearches.remove}
                                    onItemMouseDown={handleItemMouseDown}
                                  />
                                )}
                                {renderMergedLocalResults()}
                              </>
                            ) : (
                              renderBrowseChannels([
                                ChannelCategory.STARRED,
                                ...NON_STARRED_CATEGORIES,
                              ])
                            )}
                            {/* People tab browse: rank by affinity (rankUsersWithMfu) like the
                                search branch, instead of the raw, unranked backend user list. */}
                            {activeTab === TabType.USERS
                              ? renderSearchUsersSection()
                              : activeTab !== TabType.CHANNELS &&
                                backendResults.length > 0 &&
                                renderDefaultBackendResults()}
                          </>
                        )}
                      </>
                    )}
                  </>
                )}

                {error && !mentionSearchType && (
                  <div className='px-3 py-2 text-sm text-red-600'>
                    Search is unavailable. Only People and Channels are accessible.
                  </div>
                )}
              </>
            )}
          </Command.List>

          {/* Desk merge action bar */}
          {deskMergeMode && (
            <div className='shrink-0 border-t border-border/40 bg-muted/30 px-4 py-3 flex items-center justify-between'>
              {selectedMergeTickets.size === 0 ? (
                <>
                  <span className='text-sm text-muted-foreground'>
                    Click tickets to select them for merging
                  </span>
                  <Button
                    variant='secondary'
                    size='sm'
                    onClick={toggleDeskMergeMode}
                    data-track-category='SEARCH'
                    data-track-name='TOGGLE_DESK_MERGE_MODE'
                    className={MERGE_BAR_BUTTON_NO_RING}
                  >
                    Cancel
                  </Button>
                </>
              ) : (
                <>
                  <span className='text-sm font-medium'>
                    {selectedMergeTickets.size} ticket{selectedMergeTickets.size !== 1 ? 's' : ''}{' '}
                    selected
                  </span>
                  <div className='flex items-center gap-2'>
                    <Button
                      variant='ghost'
                      size='sm'
                      onClick={clearDeskMergeSelection}
                      data-track-category='SEARCH'
                      data-track-name='CLEAR_DESK_MERGE_SELECTION'
                      className={MERGE_BAR_BUTTON_NO_RING}
                    >
                      Clear
                    </Button>
                    <Button
                      variant='secondary'
                      size='sm'
                      onClick={toggleDeskMergeMode}
                      data-track-category='SEARCH'
                      data-track-name='TOGGLE_DESK_MERGE_MODE'
                      className={MERGE_BAR_BUTTON_NO_RING}
                    >
                      Cancel
                    </Button>
                    <Button
                      size='sm'
                      disabled={selectedMergeTickets.size < 2}
                      onClick={() => setShowMergeDialog(true)}
                      data-track-category='SEARCH'
                      data-track-name='OPEN_MERGE_DIALOG'
                      className={MERGE_BAR_BUTTON_NO_RING}
                    >
                      Merge {selectedMergeTickets.size > 0 ? `(${selectedMergeTickets.size})` : ''}
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* Context Panel - shown on right side in context selection mode */}
        {!inline && contextSelectionMode && (
          <ThreadContextPanel
            items={contextItems}
            onRemove={id => {
              const item = contextItems.find(c => c.id === id);
              if (item && onContextItemToggle) onContextItemToggle(item);
            }}
            onConfirm={() => onContextSelectionConfirm?.()}
          />
        )}

        {!inline && previewTicket && (
          <TicketPreviewPanel ticket={previewTicket} onClose={() => setPreviewTicket(null)} />
        )}
      </div>
      {/* end body flex row */}

      {/* Footer - outside body flex so TicketPreviewPanel only spans results area. Hidden while the
          `/chat` composer is open (isComposing): its hints (Open/Navigate/Actions/Ask AI) are about
          the results list, which the composer replaces — you're typing a message, not navigating. */}
      {!inline && !isMobile && !isComposing && !feedbackOpen && (
        <div className='relative px-6 py-4 text-sm font-medium text-muted-foreground flex items-center justify-between shrink-0 rounded-b-2xl'>
          {/* Fade the scrolling results into the footer (replaces the hard top border) */}
          <div className='pointer-events-none absolute inset-x-0 bottom-full h-[30px] bg-linear-to-t from-card to-transparent' />
          {/* Left: Ask AI hint and the Feedback button */}
          <span className='flex items-center gap-5'>
            <span className='flex items-center gap-2.5'>
              <span className='flex items-center justify-center px-1.5 py-1 bg-muted rounded-lg leading-none'>
                /
              </span>
              <span>Ask AI</span>
            </span>
            {canPostFeedback && (
              <button
                type='button'
                onClick={() => setFeedbackOpen(true)}
                title='Tell the search team about these results'
                data-track-category='COMMAND_MENU'
                data-track-name='OPEN_SEARCH_FEEDBACK'
                className='flex items-center gap-2.5 text-muted-foreground hover:text-foreground transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-0'
              >
                <MessageSquare size={14} />
                <span>Feedback</span>
              </button>
            )}
          </span>
          <div className='flex items-center gap-6'>
            {deskMergeEnabled &&
              activeTab === TabType.DESK &&
              !deskMergeMode &&
              hasDeskChannelFilter && (
                <button
                  onClick={toggleDeskMergeMode}
                  className='flex gap-2 items-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-0'
                  data-track-category='COMMAND_MENU'
                  data-track-name='TOGGLE_DESK_MERGE_MODE'
                >
                  <span>Select & Merge</span>
                </button>
              )}
            <span className='flex gap-2.5 items-center'>
              <span>Open</span>
              <span className='p-1 bg-muted rounded-lg'>
                <ArrowTurnDownLeft size={10} />
              </span>
            </span>
            {/* Navigate hint (↑↓). Shown when the selected row isn't ⌥↵-actionable — a message/
                ticket/file/desk row, or nothing selected — so the footer always offers a next step.
                Mutually exclusive with the Actions hint below (which covers user/channel rows). */}
            {!activeItemActionable && (
              <span className='flex gap-2.5 items-center'>
                <span>Navigate</span>
                <span className='flex items-center gap-1'>
                  <span className='p-1 bg-muted rounded-lg'>
                    <ArrowUp size={10} />
                  </span>
                  <span className='p-1 bg-muted rounded-lg'>
                    <ArrowDown size={10} />
                  </span>
                </span>
              </span>
            )}
            {/* Actions menu hint (⌥↵). Shown whenever the selected row is a user/channel — whether
                auto-selected on search or arrowed/hovered — since ⌥↵ acts on it. Non-actionable rows
                (messages/tickets/files/desk) fall to the Navigate hint above. */}
            {activeItemActionable && (
              <span className='flex gap-2.5 items-center'>
                <span>Actions</span>
                <span className='flex items-center gap-1 px-1.5 py-1 bg-muted rounded-lg leading-none'>
                  <span>⌥</span>
                  <ArrowTurnDownLeft size={10} />
                </span>
              </span>
            )}
            {previewTicket ? (
              <span className='flex gap-2.5 items-center'>
                <span className='flex gap-1'>
                  <span className='p-1 bg-muted rounded-lg'>
                    <ArrowLeft size={12} />
                  </span>
                </span>
                <span>Close</span>
              </span>
            ) : activeTab === TabType.TICKETS ||
              activeTab === TabType.DESK ||
              (activeTab === TabType.ALL &&
                (isPreviewableTicketResult(hoveredResult) ||
                  isPreviewableTicketResult(keyboardSelectedResult))) ? (
              <span className='flex gap-2.5 items-center'>
                <span className='flex gap-1'>
                  <span className='p-1 bg-muted rounded-lg'>
                    <ArrowRight size={12} />
                  </span>
                </span>
                <span>Quick look</span>
              </span>
            ) : null}
          </div>
        </div>
      )}

      {/* Desk Ticket Merge Dialog */}
      <MergeTicketsDialog
        open={showMergeDialog}
        onOpenChange={setShowMergeDialog}
        tickets={Array.from(selectedMergeTickets.entries()).map(([ticketId, result]) => ({
          id: ticketId,
          title: result.title,
          xyneId: result.searchContext?.xyneId ?? null,
          createdAt: result.metadata?.timestamp
            ? new Date(result.metadata.timestamp).getTime()
            : null,
        }))}
        onMerge={async (parentTicketId, ticketIds) => {
          try {
            // ticketIds comes pre-filtered from the dialog (archived tickets excluded).
            const ticketsToMerge = ticketIds.filter(id => id !== parentTicketId);
            await Promise.all(
              ticketsToMerge.map(ticketId =>
                apiInstance.post(`/tickets/${ticketId}/merge`, { targetTicketId: parentTicketId }),
              ),
            );

            setShowMergeDialog(false);
            setDeskMergeMode(false);
            setSelectedMergeTickets(new Map());

            const parentResult = selectedMergeTickets.get(parentTicketId);
            if (parentResult) {
              await navigateToSearchResult(parentResult, navigate, channelData || []);
            }
            onOpenChange(false);

            toast.success(`${ticketsToMerge.length + 1} tickets merged successfully`);
          } catch (err) {
            logger.error(LogEvent.FRONTEND_ERROR, {
              type: 'migrated_console_error',
              message: String('Merge failed:'),
              error: err,
            });
            toast.error('Failed to merge tickets. Please try again.');
          }
        }}
      />
    </>
  );

  if (inline) {
    return (
      <Command
        ref={attachCommandRef}
        // Selection is managed imperatively (aria-selected via setAttribute) because cmdk's
        // arrow-nav needs a Command.Input we don't use. Pin cmdk's value to a sentinel that
        // matches no item so it never marks one selected too — otherwise it latches a result row
        // and a SECOND highlight appears alongside the manually-selected one.
        value='__none__'
        onValueChange={() => undefined}
        data-nav-active={hasNavigated ? 'true' : undefined}
        data-mention-active={mentionSearchType ? 'true' : undefined}
        shouldFilter={false}
        // cmdk renders its root with tabIndex={-1}, so it can take programmatic focus
        // and paint an outline around the whole palette — suppress it (container, not
        // a control). Same on the dialog branch below and on Command.List.
        className='w-full h-full flex flex-col focus:outline-hidden focus-visible:outline-hidden'
        onMouseMove={() => {
          if (suppressHover) {
            commandRef.current
              ?.querySelectorAll('[cmdk-item][aria-selected="true"]')
              .forEach(item => {
                item.setAttribute('aria-selected', 'false');
              });
            setSuppressHover(false);
          }
          reconcileHoverSelection();
        }}
        onKeyDownCapture={handleCommandKeyDown}
      >
        {commandConfirmations}
        {commandBody}
      </Command>
    );
  }

  // Manual composition of cmdk's Command.Dialog (Radix Dialog > Command): cmdk
  // doesn't forward onCloseAutoFocus to Dialog.Content, which we need so that a
  // selection that navigated (e.g. cmd+K → DM) leaves focus with the
  // destination screen instead of restoring it to the pre-open element.
  return (
    <>
      <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay />
          <DialogPrimitive.Content
            // Radix gives Content tabIndex={-1} and focuses it on open; opening via
            // Cmd+K means the browser treats that as keyboard focus and outlines the
            // whole palette. It's a container, never a navigation position.
            className='focus:outline-hidden focus-visible:outline-hidden'
            onInteractOutside={event => {
              // Growing into full page: the hand-off closes the palette itself. Collapsing from it,
              // not on screen yet: a click is still for full page (a double click on collapse).
              if (growingToFullPageRef.current || isPaletteHeldUnseen()) {
                event.preventDefault();
                return;
              }
              // Keep the palette open when the interaction comes from a composer
              // overlay portaled to <body> (canvas/emoji modals). They live
              // outside this dialog's DOM subtree, so Radix would otherwise read
              // the click as "outside" and dismiss everything. Mirrors the
              // sonner-toast guard in Dialog.tsx.
              const target = (event.detail?.originalEvent?.target ?? null) as Element | null;
              if (target?.closest?.('[data-overlay-portal]')) {
                event.preventDefault();
              }
            }}
            onEscapeKeyDown={event => {
              if (growingToFullPageRef.current) {
                event.preventDefault();
                return;
              }
              // Esc in the feedback view goes back to the results instead of closing the palette.
              if (feedbackOpen) {
                event.preventDefault();
                closeFeedback();
                return;
              }
              // While the ⌥↵ Actions menu is open, Escape closes only it — never the palette.
              if (actionsMenuTarget !== null) {
                event.preventDefault();
                setActionsMenuTarget(null);
                return;
              }
              // While focus is inside such an overlay, Escape should close only
              // the overlay (it owns that via OverlayPortal), not the palette.
              // Scoped to the focused target — not a global query — so the
              // palette's own Escape is unchanged when no overlay is focused.
              const target = event.target as Element | null;
              if (target?.closest?.('[data-overlay-portal]')) {
                event.preventDefault();
              }
            }}
            onCloseAutoFocus={e => {
              const href = window.location.pathname + window.location.search;
              if (href !== openedAtHrefRef.current) e.preventDefault();
            }}
          >
            <Command
              ref={attachCommandRef}
              // See inline <Command> above: pin cmdk's value to a sentinel ('__none__') that matches no
              // item so it never adds a second highlighted row next to the imperatively-managed one.
              value='__none__'
              onValueChange={() => undefined}
              data-nav-active={hasNavigated ? 'true' : undefined}
              data-mention-active={mentionSearchType ? 'true' : undefined}
              shouldFilter={false}
              onMouseMove={() => {
                if (suppressHover) {
                  commandRef.current
                    ?.querySelectorAll('[cmdk-item][aria-selected="true"]')
                    .forEach(item => {
                      item.setAttribute('aria-selected', 'false');
                    });
                  setSuppressHover(false);
                }
                reconcileHoverSelection();
              }}
              className={cn(
                // cmdk root carries tabIndex={-1} — see the inline branch above.
                'fixed left-0 md:left-1/2 top-0 md:top-[14vh] translate-x-0 md:-translate-x-1/2 md:translate-y-0 w-full flex flex-col focus:outline-hidden focus-visible:outline-hidden',
                isMobile ? 'h-dvh' : 'h-screen',
                contextSelectionMode ? 'md:max-w-4xl' : 'md:max-w-3xl',
                // Fixed height (not max-height) so the shell doesn't grow/shrink as results
                // come and go. Header + footer are shrink-0; Command.List is flex-1 and
                // absorbs the remainder, so a wrapped filter-chip row or a hidden tab bar
                // changes the list height, never the total. Mobile keeps h-[100dvh]/h-screen.
                //
                // The feedback view is shorter, so the height shrinks to fit it while open.
                // Full page opens out of the 549px box and this shadow, with no palette to measure when
                // it is the default (cmdkFullPage's modalBox and MODAL_SHADOW): restyle them
                // together.
                feedbackOpen ? 'md:h-auto' : 'md:h-[549px]',
                'md:w-full md:overflow-hidden bg-card md:rounded-2xl shadow-[0px_7px_15px_0px_#0000000D,0px_28px_28px_0px_#00000017,0px_62px_37px_0px_#0000000D,0px_111px_44px_0px_#00000003,0px_173px_48px_0px_#00000000] border border-border',
                showMergeDialog ? 'z-40' : 'z-9999',
                growingToFullPage && 'pointer-events-none',
              )}
              onKeyDownCapture={handleCommandKeyDown}
            >
              {commandBody}
            </Command>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      {/* Siblings of the Cmd+K dialog (NOT children) so closing Cmd+K can't tear them down; the
          `/call` channel confirmation and the `/record` conflict dialog render after Cmd+K is
          dismissed, clear of z-[9999]. */}
      {commandConfirmations}
    </>
  );
};

/**
 * Always-mounted shell for the command palette. It keeps the parts that must work while the
 * palette is closed — the global shortcuts that open it and the history entry that restores
 * it on back-navigation — and mounts the palette itself on its first open (inline palettes
 * mount immediately), keeping it mounted afterwards. The palette is rendered closed in the
 * sidebar and the global command host; mounted eagerly, it subscribed to every channel and
 * user and re-rendered on every navigation for a dialog that was rarely open.
 */
const ChannelCommandMenu = (props: ChannelCommandMenuProps): ReactElement | null => {
  const {
    open,
    onOpenChange,
    inline = false,
    contextSelectionMode = false,
    globalShortcuts = true,
    initialQuery,
    restoreFromLastSearch,
    onRestoreTicketView,
    deferHistory = false,
  } = props;

  const [mounted, setMounted] = useState(open || inline);
  if (!mounted && (open || inline)) setMounted(true);

  // When opened via the `mod+/` shortcut, seed the search box with `/` so it lands in command
  // mode. Set in the same update as the open so the palette renders in command mode on its
  // first frame; the screen overlay is mounted fresh with a `/` initialQuery, so seed from that.
  const [seedCommandMode, setSeedCommandMode] = useState(
    () => initialQuery?.text === '/' && initialQuery?.mentions.length === 0,
  );
  // A query to re-seed the palette with: its text + chips are replayed into the Lexical editor
  // through the initial-query seed pipeline. Set when back-navigation restores the search the
  // palette sent to the results page, and when replaying a recent; null when nothing is being
  // restored.
  const [restoredQuery, setRestoredQuery] = useState<InitialQueryData | null>(null);
  // Toggles restored from the history entry; `initialToggles` (URL-derived) is the fallback for
  // opens that aren't a back-navigation.
  const [restoredToggles, setRestoredToggles] = useState<SearchScopeToggles | null>(null);
  // Held in a ref so `onRestore` (registered once) always calls the current closure.
  const restoreFromLastSearchRef = useRef(restoreFromLastSearch);
  restoreFromLastSearchRef.current = restoreFromLastSearch;
  const onRestoreTicketViewRef = useRef(onRestoreTicketView);
  onRestoreTicketViewRef.current = onRestoreTicketView;

  const [shortcutRequest, setShortcutRequest] = useState<ShortcutRequest | null>(null);
  const requestShortcut = (): void =>
    setShortcutRequest(prev => ({ nonce: (prev?.nonce ?? 0) + 1, startSession: !open }));

  useShortcutById(
    'global.search',
    () => {
      // Cmd+K opens this palette in both search modes. Screen-mode behavior (2-item previews +
      // "See more" that routes to `/search-results`) comes from the `searchMode === 'screen'`
      // checks in the palette. A press that opened nothing (it went to full page) has no session
      // to start.
      if (open) {
        onOpenChange(false);
        return;
      }
      if (onOpenChange(true, 'shortcut') !== false) requestShortcut();
    },
    { enabled: !contextSelectionMode && (globalShortcuts || open) },
  );

  // `mod+/` opens the menu straight into command mode (seeds `/` for slash-command discovery)
  // in both search modes.
  useShortcutById(
    'global.openCommandMode',
    () => {
      if (onOpenChange(true) === false) return;
      requestShortcut();
      setSeedCommandMode(true);
    },
    { enabled: !contextSelectionMode && (globalShortcuts || open) },
  );

  // Cmd+K joins the URL history stack: opening pushes an entry, so the top-bar back arrow
  // (and the browser back gesture) closes the palette instead of leaving the page. When a
  // row sends the user to the results page, that entry keeps the search — so back from the
  // results page reopens the palette with it rather than landing on a bare page.
  const { markNavigating, setPayload } = useHistoryBackedOverlay<PalettePayload>({
    open,
    onClose: () => onOpenChange(false),
    onRestore: restored => {
      // Back restores the search as it was launched from here, not as the results page
      // left it. Parked state is still dropped so it can't leak into a later restore.
      if (restoreFromLastSearchRef.current?.()) clearLastSearchState();
      const source = restored ?? null;
      setRestoredQuery(source ? { text: source.text, mentions: source.mentions } : null);
      setRestoredToggles(source?.toggles ?? null);
      if (source?.ticketView) onRestoreTicketViewRef.current?.(source.ticketView);
      // Read from history: only a recognised Cmd+F origin stays one.
      const sessionOrigin = source?.sessionOrigin === 'findInChannel' ? 'findInChannel' : 'search';
      onOpenChange(true, { restore: sessionOrigin });
    },
    id: 'command-menu',
    // Deferred while a collapse from full page is still navigating back: an entry pushed now
    // would land on the results page and cancel that navigation.
    enabled: !inline && !contextSelectionMode && !deferHistory,
  });

  // A restore only seeds the open it triggered — the next plain cmd+K starts empty.
  useEffect(() => {
    if (!open) {
      setRestoredQuery(null);
      setRestoredToggles(null);
    }
  }, [open]);

  if (!mounted) return null;
  return (
    <ChannelCommandMenuContent
      {...props}
      seedCommandMode={seedCommandMode}
      setSeedCommandMode={setSeedCommandMode}
      restoredQuery={restoredQuery}
      setRestoredQuery={setRestoredQuery}
      restoredToggles={restoredToggles}
      markNavigating={markNavigating}
      setPayload={setPayload}
      shortcutRequest={shortcutRequest}
    />
  );
};

export default ChannelCommandMenu;
