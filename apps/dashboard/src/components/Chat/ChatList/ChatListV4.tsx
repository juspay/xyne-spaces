import { ChannelScopeType, MessageType } from '@xyne/shared';
import { Conversation } from '../../../machines/stateMachine';
import { activitySkipMarkAsReadChannelRef } from '../../Activity/activitySkipMarkAsRead';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  startTransition,
  useState,
  useContext,
} from 'react';
import { useChannelParticipation, useVisibleChannel } from '../../../hooks/useChannels';
import { useZero } from '../../../hooks/useZero';
import { queries } from '../../../zero/queries';
import { useQuery } from '../../../hooks/useQuery';
import { messageInteractionModality } from '../ChatBubble/hoveredMessageRef';
import { ChatListItem } from '../ChatListItem/ChatListItem';
import { DatePill } from '../DatePill';
import { useVirtualizer } from '@tanstack/react-virtual';
import { findLastEditableMessage, isEventFromEmptyInput } from '../../../utils/chatUtils';
import { useShortcutById } from '../../../shortcuts';
import { useAuth } from '../../../hooks/useAuth';
import { useMessageEdit, withEditSurface } from '../../../providers/EditProvider';
import { useCombinedMesseges } from './ChatListV2.utils';
import { usePlatform } from '../../../hooks/usePlatform';
import { formatDatePill } from '../../../utils/dateUtils';
import { standaloneNavigate } from '../../../utils/electronApp';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useRouteContext } from '../../../hooks/useRouteContext';
import { ArrowDown, MessagesSquare } from 'lucide-react';
import {
  DiscussionListContext,
  type DiscussionScope,
} from '../ConversationPannel/DiscussionListContext';
import { mutators } from '../../../zero/mutators';
import { queryCacheActor, flushQueryCachePersistence } from '../../../machines/queryCacheMachine';
import { browserPanelActor } from '../../../machines/browserPanelMachine';
import LoadingAnimation from '../Loader/Loader';
import { getDraft } from '../../../hooks/useDraft';
import { v4 as uuidv4 } from 'uuid';
import { withProfiler } from '../../../utils/withProfiler';
import { getInitialMessageFromConversation } from '../../../utils/conversationMessageHelpers';
import { usePendingForChannel, buildPendingChannelConversation } from '@xyne/shared/messages';
import { useEphemeralChannelConversations } from '../../../hooks/useEphemeralMessages';
import { MessageHoverToolbar } from '../HoverActionsToolbar/MessageHoverToolbar';
import { afterReturn, markWhenLeft, usePageCoverage } from '../../../hooks/usePageCoverage';

export type ChatListProps = {
  channelId: string;
  projectId?: string | undefined;
  cachedConversations: Conversation[];
  conversationIds?: string[] | undefined;
  /** Scopes the list to SDLC discussions, joined in the query; paged as ever. */
  discussionScope?: DiscussionScope | undefined;
  onOpenThread?: ((conversationId: string, e?: React.MouseEvent) => void) | undefined;
  linkedItemCreatedAt?: Anchor;
  linkedCutoffCreatedAt?: Anchor;
  linkedConversationId?: string | null;
  channelScopeType?: ChannelScopeType | undefined;
  skipMarkAsReadRef: React.RefObject<boolean>;
  unreadsOnly?: boolean;
  onThreadClick?: (channelId: string, conversationId: string) => void;
  /**
   * What to show instead of the centred spinner while the first page loads.
   *
   * For hosts that already showed a placeholder before this mounted. The default
   * overlay is opaque and full-bleed, so it replaces whatever the host had with a
   * different loading language and then cuts to content — three states where the
   * host only ever meant to show one. Handing the host's own placeholder down
   * makes the middle state indistinguishable from the first.
   */
  loadingFallback?: React.ReactNode;
  // Reports the virtualizer's real total content height (px) whenever it changes.
  onTotalHeightChange?: (height: number) => void;
  /**
   * Called when a deep link inside this already-open list points at a conversation
   * that isn't loaded. The host recreates the list (new key) so it opens at the
   * target like a fresh deep link instead of jumping into freshly fetched rows.
   */
  onLinkedTargetNotLoaded?: () => void;
  /**
   * True while the host remounts this list for onLinkedTargetNotLoaded. That
   * unmount/mount isn't the user leaving or opening the channel, so neither marks
   * it as read nor consumes the skip-mark-as-read flags.
   */
  isReopeningForLinkedTargetRef?: React.RefObject<boolean>;
};

type Anchor = {
  createdAt: number;
};

type UpdatedConveresationsAnchor = {
  direction: 'forward' | 'backward';
  conversationId: string;
  createdAt: number;
};

const PAGE_SIZE = 50;
// Unreads inbox: how many of the channel's latest messages a card shows when it
// has nothing new to show.
const UNREADS_FALLBACK_COUNT = 3;

type DeepLinkTarget = { conversationId: string; createdAt: number };

/**
 * The deep-link target itself, or a row strictly newer than it. Rows sharing the
 * target's timestamp are excluded: the list sorts by createdAt only, so they could
 * land above the target. They arrive later with the older rows.
 */
function isDeepLinkTargetOrNewer(conversation: Conversation, target: DeepLinkTarget): boolean {
  return (
    conversation.conversationId === target.conversationId ||
    conversation.createdAt > target.createdAt
  );
}

/**
 * `lastAmongTiesId` sorts that conversation after any rows sharing its createdAt, so
 * ties loaded above a deep-link target insert above it rather than below (a row
 * landing below it would make the end-anchor push the target up).
 */
function dedupeAndSort(
  a: Conversation[],
  b: Conversation[],
  lastAmongTiesId?: string,
): Conversation[] {
  const map = new Map<string, Conversation>();
  for (const c of a) map.set(c.conversationId, c);
  for (const c of b) map.set(c.conversationId, c);
  return Array.from(map.values()).sort(
    (x, y) =>
      x.createdAt - y.createdAt ||
      (x.conversationId === lastAmongTiesId ? 1 : y.conversationId === lastAmongTiesId ? -1 : 0),
  );
}

function mergeWithCached(
  cachedConversations: Conversation[],
  fetchedConversations: Conversation[],
): Conversation[] {
  if (fetchedConversations.length === 0) {
    return cachedConversations;
  }

  const sorted = [...cachedConversations].sort((a, b) => a.createdAt - b.createdAt);
  const sortedFetched = [...fetchedConversations].sort((a, b) => a.createdAt - b.createdAt);
  const fetchedConversationIds = new Set(sortedFetched.map(l => l.conversationId));
  const overlapIndex = sorted.findIndex(f => fetchedConversationIds.has(f.conversationId));

  if (overlapIndex !== -1) {
    const overlapId = sorted[overlapIndex]!.conversationId;
    const fetchedOverlapIndex = sortedFetched.findIndex(f => f.conversationId === overlapId);
    const isFetchedNewer = fetchedOverlapIndex === 0;

    if (isFetchedNewer) {
      const trimmed = sorted.slice(0, overlapIndex);
      return dedupeAndSort(trimmed, sortedFetched);
    }
    const trimmed = sorted.slice(overlapIndex + 1);
    return dedupeAndSort(sortedFetched, trimmed);
  }

  return sortedFetched;
}

function mergeWithLatest(
  fetchedConversations: Conversation[],
  latestList: Conversation[],
  isInitialLoadComplete: boolean,
): { merged: Conversation[]; latestClear: boolean } {
  if (latestList.length === 0) {
    return { merged: dedupeAndSort(fetchedConversations, []), latestClear: false };
  }

  if (fetchedConversations.length === 0 && latestList.length > 0) {
    if (!isInitialLoadComplete) {
      return { merged: [], latestClear: false };
    }
    return { merged: dedupeAndSort(latestList, []), latestClear: true };
  }

  const sorted = [...fetchedConversations].sort((a, b) => a.createdAt - b.createdAt);
  const latestIds = new Set(latestList.map(l => l.conversationId));
  const overlapIndex = sorted.findIndex(f => latestIds.has(f.conversationId));

  if (overlapIndex !== -1) {
    const trimmed = sorted.slice(0, overlapIndex);
    return { merged: dedupeAndSort(trimmed, latestList), latestClear: true };
  }

  return { merged: dedupeAndSort(fetchedConversations, []), latestClear: false };
}

function isSameConversationList(a: Conversation[], b: Conversation[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (item, index) => item.conversationId === b[index]?.conversationId && item === b[index],
  );
}

function reconcileConversationWindow(
  current: Conversation[],
  incomingWindow: Conversation[],
  lowerBound?: number,
): Conversation[] {
  if (incomingWindow.length === 0) return current;

  const incoming = [...incomingWindow].sort((a, b) => a.createdAt - b.createdAt);
  const incomingById = new Map(incoming.map(item => [item.conversationId, item]));
  const fromMessage = incoming[0];
  const tillMessage = incoming[incoming.length - 1];
  const itemsToDelete = new Set<string>();

  if (fromMessage && tillMessage) {
    let insideWindow = false;
    for (const conv of current) {
      if (
        !insideWindow &&
        (lowerBound !== undefined
          ? conv.createdAt >= lowerBound && conv.createdAt <= tillMessage.createdAt
          : fromMessage.conversationId === conv.conversationId)
      ) {
        insideWindow = true;
      }
      if (insideWindow && !incomingById.has(conv.conversationId)) {
        itemsToDelete.add(conv.conversationId);
      }
      if (tillMessage.conversationId === conv.conversationId) {
        insideWindow = false;
      }
    }
  }

  const replaced = current
    .filter(conv => !itemsToDelete.has(conv.conversationId))
    .map(conv => incomingById.get(conv.conversationId) ?? conv);

  return dedupeAndSort(replaced, incoming);
}

type CombinedMessage = ReturnType<typeof useCombinedMesseges>['combinedMessages'][number];
const VISIBLE_CONVERSATION_EPSILON_PX = 1;
/** Breathing room at both edges before a keyboard-selected row counts as visible. */
const SELECTION_VIEWPORT_PADDING = 8;
/**
 * Where a selection that had to scroll comes to rest, measured from the top of
 * the list: clear of the sticky date pill (its wrapper's py-2, the pill's own
 * py-2, and the badge) rather than tucked behind it.
 */
const SELECTION_SCROLL_TOP_OFFSET = 56;

function computeNewConvIdx(
  messages: CombinedMessage[],
  lastViewedAt: number | null | undefined,
  userId: string | null | undefined,
): number {
  if (!lastViewedAt) return -1;
  return messages.findIndex(item => {
    if (item.type !== 'conversation') return false;
    if (item.createdAt.getTime() <= lastViewedAt) return false;
    if (item.data.createdBy === userId) return false;
    const initMsg = getInitialMessageFromConversation(item.data);
    if (initMsg?.senderId === userId) return false;
    if (initMsg?.msgType === MessageType.SYSTEM && item.data.ticketId === null) return false;
    return true;
  });
}
const ChatListV4: React.FC<ChatListProps> = ({
  channelId,
  projectId,
  cachedConversations,
  conversationIds: conversationIdsFilter,
  discussionScope,
  onOpenThread: onOpenThreadOverride,
  linkedItemCreatedAt,
  linkedCutoffCreatedAt,
  linkedConversationId,
  channelScopeType,
  skipMarkAsReadRef,
  unreadsOnly,
  onThreadClick,
  loadingFallback,
  onTotalHeightChange,
  onLinkedTargetNotLoaded,
  isReopeningForLinkedTargetRef,
}) => {
  // Set where these conversations are shown as discussions (the SDLC panel).
  const discussionList = useContext(DiscussionListContext);
  // Save scroll position when unmounting due to /browser fullscreen navigation.
  useEffect(() => {
    return () => {
      const pathname = window.location.pathname;
      const convId = topVisibleConvIdRef.current;
      if (pathname.endsWith('/browser') && !virtualizer.isAtEnd() && convId !== undefined) {
        browserPanelActor.send({ type: 'SAVE_SCROLL_POSITION', channelId, conversationId: convId });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId]);
  const zero = useZero();
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const activityNavigationNonce =
    (location.state as { activityNavigationNonce?: number } | null)?.activityNavigationNonce ?? 0;
  const { baseRoute } = useRouteContext();
  const { isEditingMessage, requestEdit } = useMessageEdit();
  const channelParticipation = useChannelParticipation(channelId);
  // lastViewedAt as it was when this channel opened. The list marks what is on
  // screen as read while open, which moves the live value — the "New Messages"
  // divider and unread scroll must keep pointing at where the user left off.
  const lastViewedAtOnOpenRef = useRef<{ value: number | null } | null>(null);
  if (!lastViewedAtOnOpenRef.current && channelParticipation) {
    lastViewedAtOnOpenRef.current = { value: channelParticipation.lastViewedAt ?? null };
  }
  const lastViewedAtOnOpen = lastViewedAtOnOpenRef.current
    ? lastViewedAtOnOpenRef.current.value
    : channelParticipation?.lastViewedAt;
  const isDmScope =
    channelScopeType === ChannelScopeType.DM || channelScopeType === ChannelScopeType.GROUP_DM;
  // A closed DM isn't in the seeded status map at mount, so participation is briefly undefined;
  // treat an opened DM/group-DM as a member so ConversationsACL loads messages (its participant
  // check still re-verifies real membership — a non-participant gets nothing, not a leak).
  const isMember = !!channelParticipation || isDmScope;
  const channel = useVisibleChannel(channelId);

  const [newConversationsAnchor, setNewConversationsAnchor] = useState<Anchor | null>(
    linkedItemCreatedAt ||
      (channelParticipation?.lastViewedAt &&
      (!channel?.channelStats?.lastActivityAt ||
        channelParticipation.lastViewedAt < channel?.channelStats?.lastActivityAt)
        ? { createdAt: channelParticipation?.lastViewedAt }
        : null),
  );
  const oldConversationsAnchorRef = useRef<Anchor>(
    linkedItemCreatedAt || {
      createdAt:
        channelParticipation?.lastViewedAt || channel?.channelStats?.lastActivityAt || Date.now(),
    },
  );
  const [inViewAnchor, setInViewAnchor] = useState<UpdatedConveresationsAnchor | null>(null);
  // Deep link opened at mount: the linked conversation becomes the FIRST row and
  // only newer rows load below it. With nothing above the target its offset is 0,
  // so the jump needs no height estimates and nothing above can resize and push
  // it. Older rows are held until the target has landed, then preloaded in the
  // background (see isDeepLinkLandingRef). Decided once at mount: a link clicked
  // inside an already-open list doesn't switch modes.
  const [openedFromDeepLink] = useState(
    () =>
      !!linkedConversationId &&
      !!linkedItemCreatedAt &&
      !unreadsOnly &&
      !discussionScope &&
      (!conversationIdsFilter || conversationIdsFilter.includes(linkedConversationId)),
  );
  // The linked conversation, or null when this list didn't open from a deep link.
  // Its createdAt must be the conversation's own: linkedItemCreatedAt can be a reply's
  // time (copied thread-reply links, slash-command banners), and using that as the
  // boundary skips every conversation started between the root and the reply. So it
  // comes from the cached row, else from the row fetched by id in the initial load;
  // linkedItemCreatedAt is only the fallback when the target can't be read.
  const deepLinkTargetRef = useRef<DeepLinkTarget | null>(null);
  if (deepLinkTargetRef.current === null && openedFromDeepLink && linkedConversationId) {
    const cachedTarget = cachedConversations.find(c => c.conversationId === linkedConversationId);
    const createdAt = cachedTarget?.createdAt ?? linkedItemCreatedAt?.createdAt;
    if (createdAt !== undefined) {
      deepLinkTargetRef.current = { conversationId: linkedConversationId, createdAt };
    }
  }
  const [initialConversations] = useState<Conversation[]>(() => {
    const deepLinkTarget = deepLinkTargetRef.current;
    // Normal opening: start from the cached rows as they are.
    if (!deepLinkTarget) return cachedConversations;

    // Target not cached yet: start empty (loader) rather than painting the cached
    // newer rows — the list would scroll to their bottom, queue size corrections
    // there, and those would land after the jump to the target at offset 0.
    const isTargetCached = cachedConversations.some(
      c => c.conversationId === deepLinkTarget.conversationId,
    );
    if (!isTargetCached) return [];

    return cachedConversations.filter(c => isDeepLinkTargetOrNewer(c, deepLinkTarget));
  });
  // True while a deep link's target is being placed: older rows are held and kept
  // out of the list. Goes false once the first load has placed it (when the older
  // rows are preloaded) and stays false — from then on this is a normal list.
  const isDeepLinkLandingRef = useRef(openedFromDeepLink);
  const [conversations, setConversations] = useState<Conversation[]>(initialConversations);
  const conversationsRef = useRef<Conversation[]>(initialConversations);
  // The cache snapshot we hydrated from — used to skip echoing identical
  // data back into the query cache at mount (would dirty the IndexedDB
  // persist key for no reason).
  const hydratedFromCacheRef = useRef<Conversation[]>(initialConversations);
  // While the deep link is landing, the target must stay the first row: every write
  // (cache, newer fetch, the real-time "latest" tail — which can contain rows older
  // than a target near the end of the channel) drops rows before it. Returns the
  // same array when nothing is dropped, so an unchanged list doesn't re-render.
  const dropRowsBeforeDeepLinkTarget = useCallback((list: Conversation[]): Conversation[] => {
    const deepLinkTarget = deepLinkTargetRef.current;
    if (!deepLinkTarget || !isDeepLinkLandingRef.current) return list;
    const kept = list.filter(c => isDeepLinkTargetOrNewer(c, deepLinkTarget));
    return kept.length === list.length ? list : kept;
  }, []);
  const setConversationsState = useCallback(
    (next: Conversation[] | ((prev: Conversation[]) => Conversation[])): void => {
      if (typeof next !== 'function') {
        const kept = dropRowsBeforeDeepLinkTarget(next);
        conversationsRef.current = kept;
        setConversations(kept);
        return;
      }

      setConversations(prev => {
        const resolved = dropRowsBeforeDeepLinkTarget(next(prev));
        conversationsRef.current = resolved;
        return resolved;
      });
    },
    [dropRowsBeforeDeepLinkTarget],
  );
  const [latestConversationsList, setLatestConversationsList] = useState<Conversation[]>([]);
  const latestConversationsListRef = useRef<Conversation[]>([]);
  const [stickyDate, setStickyDate] = useState<string | null>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const [keyboardSelectedMessageId, setKeyboardSelectedMessageId] = useState<string | null>(null);
  const [isFirstItemScrolledOff, setIsFirstItemScrolledOff] = useState(false);

  const scrollStopTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  type NewConversationBoundary = { index: number; seenConvId: string | null };
  const [newConversationBoundary, setNewConversationBoundary] =
    useState<NewConversationBoundary | null>(null);

  const lifecycleRef = useRef<{
    hasSkippedInitialCutoffRange: boolean;
    initialPositionSet: boolean;
    initialLoadComplete: boolean;
    didInitialScrollAlign: 'none' | 'end' | 'center' | 'start';
    // True once the single deferred scroll correction (bottom → unread
    // boundary / deep link) has run. Prevents prepends from re-triggering it.
    didDeferredScrollCorrection: boolean;
  }>({
    hasSkippedInitialCutoffRange: false,
    initialPositionSet: false,
    initialLoadComplete: false,
    didInitialScrollAlign: 'none',
    didDeferredScrollCorrection: false,
  });
  const initialLinkedIdRef = useRef<string | null>(null);
  const requestedFetchKeyRef = useRef<string | null>(null);
  const lastAutoScrollKeyRef = useRef<string | undefined>(undefined);

  // ── Scroll container ──────────────────────────────────────────────────────────
  const parentRef = useRef<HTMLDivElement>(null);
  const messageListFocusRef = useRef<HTMLButtonElement>(null);
  const dateObserverRef = useRef<IntersectionObserver | null>(null);
  const stickyDateRef = useRef<HTMLDivElement>(null);
  const visibleDatesRef = useRef<
    Map<Element, { timestamp: number; conversationId: string; rect: DOMRect }>
  >(new Map());
  const topVisibleConvIdRef = useRef<string | undefined>(undefined);
  const { isMobile } = usePlatform();

  // Merge durable pending sends (queued while offline, awaiting server
  // confirmation, or failed) into the render list. Any conversation whose
  // initial message is still pending is dropped first so Zero's optimistic row
  // and the pending row never collide on the same key; the pending rows carry
  // the newest timestamps, so appending sorts them to the tail.
  const pendingForChannel = usePendingForChannel(channelId);
  const conversationsWithPending = useMemo(() => {
    if (pendingForChannel.length === 0) return conversations;
    const pendingIds = new Set(pendingForChannel.map(p => p.messageId));
    const base = conversations.filter(
      c => !c.initialMessageId || !pendingIds.has(c.initialMessageId),
    );
    const pendingRows = pendingForChannel.map(
      p => buildPendingChannelConversation(p) as unknown as Conversation,
    );
    return [...base, ...pendingRows];
  }, [conversations, pendingForChannel]);

  // In unreads-only mode (the Unreads inbox), hide everything the user has
  // already seen; pending rows carry the newest timestamps so they survive.
  // When nothing new is visible (the channel was bumped by a thread reply, a ticket
  // made from an existing message, a join merged into an older message…), the card
  // shows the channel's latest messages instead of an empty body.
  const filteredConversations = useMemo(() => {
    if (!unreadsOnly || !lastViewedAtOnOpen) return conversationsWithPending;
    const isVisible = (conv: Conversation): boolean =>
      getInitialMessageFromConversation(conv, user?.id) !== null;
    const unread = conversationsWithPending.filter(conv => conv.createdAt > lastViewedAtOnOpen);
    if (unread.some(isVisible)) return unread;
    return conversationsWithPending.filter(isVisible).slice(-UNREADS_FALLBACK_COUNT);
  }, [conversationsWithPending, unreadsOnly, lastViewedAtOnOpen, user?.id]);

  const ephemeralConversations = useEphemeralChannelConversations(channelId);
  const conversationsWithEphemeral = useMemo(() => {
    if (ephemeralConversations.length === 0) return filteredConversations;
    return [...filteredConversations, ...ephemeralConversations];
  }, [filteredConversations, ephemeralConversations]);

  const { combinedMessages, itemHeights } = useCombinedMesseges(
    conversationsWithEphemeral,
    isMobile,
    newConversationBoundary?.index ?? -1,
  );

  const lastConversationAutoScrollKey = useMemo(() => {
    const lastConversation = conversations[conversations.length - 1];
    if (!lastConversation) return '';
    return `${lastConversation.conversationId}:${lastConversation.initial_message_md ?? ''}`;
  }, [conversations]);

  const [isInitialLoadComplete, setIsInitialLoadComplete] = useState(false);
  const isFetchingRef = useRef(false);
  const isFetchingOlderRef = useRef(false);
  // Set true when Zero returns older.length=0 (no items exist before the anchor).
  // Prevents infinite fetch loops after reaching the true start of the channel.
  const hasReachedChannelStartRef = useRef(false);
  // Container for the shared hover toolbar overlay (Slack pattern): one
  // toolbar for the whole list, positioned over the hovered row.
  const hoverToolbarContainerRef = useRef<HTMLDivElement>(null);
  // Require resolved participation: while it's undefined, `?.conversationSeenCutoffAt !== null`
  // is spuriously true and — now that DMs default isMember to true — would route to the cutoff
  // path with a null anchor, skipping both load paths and leaving the list stuck empty.
  const shouldUseCutoffQuery =
    !!channelParticipation &&
    channelParticipation.conversationSeenCutoffAt !== null &&
    isMember &&
    !linkedConversationId;

  // Deep link landed on a conversation that isn't the newest: keep IT fixed rather than
  // the bottom. If the rows below it don't fill the screen the list sits at the end,
  // and every "stick to bottom" behaviour (followOnAppend, TanStack's at-end resize
  // adjustment, the near-bottom rule, the last-message auto-scroll) would scroll each
  // new message into view and push the target up. Released when the target leaves the
  // screen, or on explicit user intent (see releaseDeepLinkHold); state because the
  // virtualizer options read it.
  const [isHoldingDeepLink, setIsHoldingDeepLink] = useState(false);
  const isHoldingDeepLinkRef = useRef(false);
  // The held conversation, so the scroll check can tell when it leaves the screen.
  const heldDeepLinkIdRef = useRef<string | null>(null);
  /** Holds `conversationId` in place, or releases the hold when null. */
  const setDeepLinkHold = useCallback((conversationId: string | null): void => {
    heldDeepLinkIdRef.current = conversationId;
    const hold = conversationId !== null;
    if (isHoldingDeepLinkRef.current === hold) return;
    isHoldingDeepLinkRef.current = hold;
    setIsHoldingDeepLink(hold);
  }, []);

  // ── TanStack Virtualizer ──────────────────────────────────────────────────────
  // anchorTo: 'end' replaces Virtuoso's firstItemIndex trick and alignToBottom.
  // Prepends are scroll-stable natively as long as getItemKey returns stable conversationIds.
  const virtualizer = useVirtualizer({
    count: combinedMessages.length,
    getScrollElement: () => parentRef.current,
    estimateSize: useCallback((i: number) => itemHeights[i] ?? 60, [itemHeights]),
    getItemKey: useCallback(
      (i: number) => combinedMessages[i]?.data.conversationId ?? i,
      [combinedMessages],
    ),
    overscan: 8,
    // Reserve space below the last item for the typing/agent activity bar that
    // overlays the bottom of the list (h-5 chip above the input, translated up).
    // paddingEnd is baked into getTotalSize(), so scrollToEnd()/isAtEnd() and the
    // anchorTo:'end' prepend adjustment all account for it — no per-frame cost,
    // it's a constant added to the sized container.
    // Discussion cards carry their own spacing, so the list ends close to the composer.
    paddingEnd: discussionList ? 12 : 16,
    anchorTo: 'end',
    // While a deep link is held: don't follow appends, and a threshold below 0 means the
    // list is never "at end", which turns off TanStack's at-end resize adjustment.
    followOnAppend: isHoldingDeepLink ? false : 'auto',
    scrollEndThreshold: isHoldingDeepLink ? -1 : 80,
    // directDomUpdates: positions are written directly to DOM nodes via TanStack,
    // bypassing React entirely. React only re-renders when the visible index range
    // changes (not on every scroll pixel or measurement).
    directDomUpdates: true,
    // React 19 changed flushSync semantics. The default true causes extra
    // synchronous layout/paint cycles during scroll events, producing jitter.
    useFlushSync: false,
  });

  // During initial load: auto-correct scroll position as items measure so the
  // viewport stays anchored (prevents flicker from estimate→measure drift).
  // After initial load: adjust when scrolling up, or when idle at bottom AND
  // the changed item is among the last few (prevents drift from async loads).
  const shouldAdjustOnSizeChange = (
    item: { index: number; key: React.Key; start: number; size: number },
    instance: { options: { count: number } },
  ): boolean => {
    if (!lifecycleRef.current.initialPositionSet) return false;
    if (!lifecycleRef.current.initialLoadComplete) {
      // Only keep the viewport pinned while we intentionally anchored to bottom.
      // This prevents "almost at bottom" drift on initial load as tall rows measure.
      return lifecycleRef.current.didInitialScrollAlign === 'end';
    }
    // A row above the viewport measured for the first time (e.g. older rows just
    // prepended) replaces its estimate with its real height; compensate so the
    // rows on screen don't get pushed down. TanStack's own default for first
    // measurements. Needed even without a 'backward' scroll: a wheel-up at
    // scrollTop 0 fires no scroll event, so scrollDirection never turns backward.
    // The virtualizer's own offset, not the DOM's: right after an insert above, the
    // end-anchor has already moved its offset (e.g. 0 → 17096) but hasn't written it
    // to scrollTop yet, so the DOM would still say 0 and every row would look
    // "below" the viewport. Same basis TanStack's default rule uses.
    const scrollTop = (virtualizer.scrollOffset ?? 0) + virtualizer.scrollAdjustments;
    const isFirstMeasure = !virtualizer.itemSizeCache.has(item.key);
    if (isFirstMeasure && item.start < scrollTop) return true;
    // A row entirely above the viewport can't be seen, so shifting the viewport by
    // its size change is always invisible — compensate regardless of scroll
    // direction (at scrollTop ~0 a wheel-up fires no scroll event, so the
    // 'backward' check below never sees the user scrolling up).
    const previousSize = virtualizer.itemSizeCache.get(item.key) ?? item.size;
    if (item.start + previousSize <= scrollTop) return true;
    // Holding a deep link: rows below it grow downward instead of pinning the bottom.
    if (isHoldingDeepLinkRef.current) return false;
    const isNearBottom = virtualizer.isAtEnd(80);
    const isLastFewItems = item.index >= instance.options.count - 5;
    return (isNearBottom && isLastFewItems) || virtualizer.scrollDirection === 'backward';
  };
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) =>
    shouldAdjustOnSizeChange(item, instance);

  const lastReportedTotalHeightRef = useRef<number | null>(null);
  useEffect(() => {
    if (!onTotalHeightChange) return;
    // Mirrors the loading-overlay guard at the bottom of this component: while
    // there's no cached or loaded content yet, getTotalSize() reflects an empty
    // list, not the row's real height. Reporting that would be indistinguishable
    // from "genuinely short" to a caller sizing a collapsed row (UnreadsInbox),
    // so hold off until there's something real to measure.
    if (!isInitialLoadComplete && cachedConversations.length === 0) return;
    const totalHeight = virtualizer.getTotalSize();
    if (lastReportedTotalHeightRef.current === totalHeight) return;
    lastReportedTotalHeightRef.current = totalHeight;
    onTotalHeightChange(totalHeight);
  });

  const virtualItems = virtualizer.getVirtualItems();
  const isConversationFullyVisible = useCallback(
    (conversationId: string, index: number): boolean => {
      if (!virtualizer.getVirtualItems().some(item => item.index === index)) return false;

      const scrollElement = parentRef.current;
      if (!scrollElement) return false;

      // Scoped to this list: the same conversation can also be rendered elsewhere in the document
      // (a page kept mounted, hidden, under full-page search).
      const conversationElement = scrollElement.querySelector(
        `#${CSS.escape(`conv-${conversationId}`)}`,
      );
      if (!conversationElement) return false;

      const scrollRect = scrollElement.getBoundingClientRect();
      const conversationRect = conversationElement.getBoundingClientRect();

      return (
        conversationRect.top >= scrollRect.top - VISIBLE_CONVERSATION_EPSILON_PX &&
        conversationRect.bottom <= scrollRect.bottom + VISIBLE_CONVERSATION_EPSILON_PX
      );
    },
    [virtualizer],
  );

  // Deep links land with the linked row exactly at the top edge: rows below it can
  // then grow or shrink without moving it, and every row above it sits entirely above
  // the viewport, so their first measurements and later resizes (e.g. media loading)
  // are compensated by shouldAdjustOnSizeChange. A gap above the target would leave
  // a row straddling the edge, which isn't compensated. The newest row aligns to the
  // end instead, so the list isn't left with empty space below it.
  const scrollLinkedConversationIntoView = useCallback(
    (index: number, isLast: boolean): void => {
      // The newest row is the latest message: keep following new ones as usual.
      setDeepLinkHold(isLast ? null : String(virtualizer.options.getItemKey(index)));
      if (isLast) {
        virtualizer.scrollToIndex(index, { align: 'end', behavior: 'auto' });
        return;
      }
      const offsetInfo = virtualizer.getOffsetForIndex(index, 'start');
      if (!offsetInfo) {
        virtualizer.scrollToIndex(index, { align: 'start', behavior: 'auto' });
        return;
      }
      virtualizer.scrollToOffset(offsetInfo[0]);
    },
    [setDeepLinkHold, virtualizer],
  );

  // Explicit "I'm moving on" input: wheel/trackpad and touch on the list, and sending.
  // These release even while the target is still visible — e.g. at the end of the
  // list the user can't scroll it off screen, but still expects new messages to follow.
  const releaseDeepLinkHold = useCallback((): void => {
    setDeepLinkHold(null);
  }, [setDeepLinkHold]);

  // Catch-all release: once the held target is off screen, whatever moved it
  // (keyboard, jump buttons, find-in-page…), there's nothing left to hold. Runs a
  // frame after the scroll event so the virtualizer has read the new offset, and
  // uses its range (recomputed, from its own offset and measurements) rather than the
  // DOM: right after rows are inserted above, the DOM scrollTop lags the virtualizer
  // and the target would look off screen.
  const holdCheckFrameRef = useRef<number | null>(null);
  const scheduleHeldTargetCheck = useCallback((): void => {
    if (!heldDeepLinkIdRef.current || holdCheckFrameRef.current !== null) return;
    holdCheckFrameRef.current = requestAnimationFrame(() => {
      holdCheckFrameRef.current = null;
      const heldId = heldDeepLinkIdRef.current;
      if (!heldId) return;
      const range = virtualizer.calculateRange();
      if (!range) return;
      const { getItemKey } = virtualizer.options;
      for (let i = range.startIndex; i <= range.endIndex; i++) {
        if (getItemKey(i) === heldId) return;
      }
      setDeepLinkHold(null);
    });
  }, [setDeepLinkHold, virtualizer]);
  useEffect(
    () => (): void => {
      if (holdCheckFrameRef.current !== null) cancelAnimationFrame(holdCheckFrameRef.current);
    },
    [],
  );

  // ── Queries ───────────────────────────────────────────────────────────────────
  const conversationFilterEnabled =
    conversationIdsFilter === undefined || conversationIdsFilter.length > 0;
  useEffect(() => {
    if (!conversationFilterEnabled) setIsInitialLoadComplete(true);
  }, [conversationFilterEnabled]);
  const [updatedConversations, updatedConversationsDetails] = useQuery(
    queries.channelConversationsPaginatedV3({
      channelId,
      isMember,
      ...(conversationIdsFilter && { conversationIds: conversationIdsFilter }),
      ...(discussionScope && { discussionScope }),
      start: inViewAnchor ? { createdAt: inViewAnchor.createdAt } : null,
      direction: inViewAnchor ? inViewAnchor.direction : 'forward',
      limit: PAGE_SIZE,
    }),
    {
      enabled: !shouldUseCutoffQuery && inViewAnchor !== null && conversationFilterEnabled,
    },
  );

  const activityCutoffCreatedAt = linkedCutoffCreatedAt?.createdAt ?? null;
  const channelSeenCutoffCreatedAt = !linkedConversationId
    ? (channelParticipation?.conversationSeenCutoffAt ?? null)
    : null;
  const initialCutoffCreatedAt = activityCutoffCreatedAt ?? channelSeenCutoffCreatedAt;
  const [cutoffAnchor, setCutoffAnchor] = useState<Anchor | null>(
    initialCutoffCreatedAt !== null ? { createdAt: initialCutoffCreatedAt } : null,
  );

  const [cutoffConversations, cutoffConversationsDetails] = useQuery(
    queries.channelConversationsPaginatedV3({
      channelId,
      isMember,
      ...(conversationIdsFilter && { conversationIds: conversationIdsFilter }),
      ...(discussionScope && { discussionScope }),
      start: cutoffAnchor,
      direction: 'backward',
      limit: PAGE_SIZE,
    }),
    {
      enabled: shouldUseCutoffQuery && cutoffAnchor !== null && conversationFilterEnabled,
    },
  );

  const [latestConversations, latestConversationsDetails] = useQuery(
    queries.channelLatestMultipleConversationsV3({
      channelId,
      isMember,
      ...(conversationIdsFilter && { conversationIds: conversationIdsFilter }),
      ...(discussionScope && { discussionScope }),
      limit: PAGE_SIZE / 2,
    }),
    { enabled: conversationFilterEnabled },
  );

  // ── Initial load (normal path) ────────────────────────────────────────────────
  useEffect(() => {
    if (shouldUseCutoffQuery) {
      return;
    }

    const loadOlder = (): Promise<Conversation[]> =>
      !unreadsOnly
        ? zero.run(
            queries.channelConversationsPaginatedV3({
              channelId,
              isMember,
              // Deep link at top: fetch only the linked conversation itself, not the
              // page of older rows before it.
              ...(openedFromDeepLink && linkedConversationId
                ? { conversationIds: [linkedConversationId] }
                : conversationIdsFilter && { conversationIds: conversationIdsFilter }),
              ...(discussionScope && { discussionScope }),
              start: openedFromDeepLink ? null : oldConversationsAnchorRef.current,
              direction: 'forward',
              limit: openedFromDeepLink ? 1 : PAGE_SIZE,
            }),
            { type: 'complete' },
          )
        : Promise.resolve([]);
    const loadNewer = (start: Anchor | null): Promise<Conversation[]> | null =>
      start &&
      zero.run(
        queries.channelConversationsPaginatedV3({
          channelId,
          isMember,
          ...(discussionScope && { discussionScope }),
          start,
          direction: 'backward',
          limit: openedFromDeepLink ? PAGE_SIZE : PAGE_SIZE / 2,
        }),
        { type: 'complete' },
      );
    // Deep link at top: read the target first, then load newer rows from its own
    // createdAt (see deepLinkTargetRef) — not from linkedItemCreatedAt.
    const initialLoad: Promise<[Conversation[], Conversation[] | null]> = openedFromDeepLink
      ? loadOlder().then(older => {
          const target = older.find(c => c.conversationId === linkedConversationId);
          if (target && deepLinkTargetRef.current) {
            deepLinkTargetRef.current = {
              ...deepLinkTargetRef.current,
              createdAt: target.createdAt,
            };
          }
          const newerStart = deepLinkTargetRef.current
            ? { createdAt: deepLinkTargetRef.current.createdAt }
            : newConversationsAnchor;
          return Promise.all([Promise.resolve(older), loadNewer(newerStart)]);
        })
      : Promise.all([loadOlder(), loadNewer(newConversationsAnchor)]);

    initialLoad
      .then(([older, newerNullable]) => {
        // Deep link at top: same rule as the cached rows — only rows strictly newer
        // than the target go below it; same-timestamp rows load with the older ones.
        const deepLinkTarget = deepLinkTargetRef.current;
        const newer = (newerNullable ?? []).filter(
          c => !deepLinkTarget || isDeepLinkTargetOrNewer(c, deepLinkTarget),
        );
        const fetched = dedupeAndSort(older, newer);
        const mergedWithCached = mergeWithCached(conversations, fetched);
        const { merged, latestClear } = mergeWithLatest(
          mergedWithCached,
          latestConversationsListRef.current,
          true,
        );

        if (merged[0]) {
          oldConversationsAnchorRef.current = { createdAt: merged[0].createdAt };
        }

        if (latestClear) {
          setLatestConversationsList([]);
          latestConversationsListRef.current = [];
          setNewConversationsAnchor(null);
        } else if (merged.length > 0) {
          setNewConversationsAnchor({ createdAt: merged[merged.length - 1]!.createdAt });
        }

        // No firstItemIndex — anchorTo: 'end' handles prepend scroll stability natively.
        setConversationsState(merged);
        setIsInitialLoadComplete(true);
        lifecycleRef.current.initialLoadComplete = true;
      })
      .catch(() => {
        // Deep link load failed: release the hold and fall back to the full cache, as
        // a normal opening would show — otherwise the list stays empty (or trimmed to
        // the target) and older rows never load.
        if (!isDeepLinkLandingRef.current) return;
        isDeepLinkLandingRef.current = false;
        setConversationsState(prev => dedupeAndSort(prev, cachedConversations));
      });
  }, []);

  // ── Initial load (cutoff path) ────────────────────────────────────────────────
  useEffect(() => {
    if (
      !shouldUseCutoffQuery ||
      cutoffConversationsDetails.type !== 'complete' ||
      isInitialLoadComplete
    ) {
      return;
    }

    const sortedCutoffConversations = [...cutoffConversations].sort(
      (a, b) => a.createdAt - b.createdAt,
    );
    const { merged, latestClear } = mergeWithLatest(
      sortedCutoffConversations,
      latestConversationsListRef.current,
      true,
    );

    if (merged[0]) {
      oldConversationsAnchorRef.current = { createdAt: merged[0].createdAt };
    }

    if (latestClear) {
      setLatestConversationsList([]);
      latestConversationsListRef.current = [];
      setNewConversationsAnchor(null);
    } else if (merged.length > 0) {
      setNewConversationsAnchor({ createdAt: merged[merged.length - 1]!.createdAt });
    }

    setConversationsState(merged);
    setIsInitialLoadComplete(true);
    lifecycleRef.current.initialLoadComplete = true;
  }, [
    shouldUseCutoffQuery,
    cutoffConversations,
    cutoffConversationsDetails.type,
    isInitialLoadComplete,
  ]);

  // ── Subsequent cutoff window reconciliation ───────────────────────────────────
  useEffect(() => {
    if (
      !shouldUseCutoffQuery ||
      cutoffConversationsDetails.type !== 'complete' ||
      !isInitialLoadComplete
    ) {
      return;
    }

    const sortedCutoffConversations = [...cutoffConversations].sort(
      (a, b) => a.createdAt - b.createdAt,
    );

    setConversationsState(prev => {
      const merged = reconcileConversationWindow(
        prev,
        sortedCutoffConversations,
        cutoffAnchor?.createdAt,
      );
      if (isSameConversationList(prev, merged)) {
        return prev;
      }
      // No firstItemIndex to update — anchorTo: 'end' handles prepend scroll stability.
      return merged;
    });
  }, [
    shouldUseCutoffQuery,
    cutoffConversations,
    cutoffConversationsDetails.type,
    isInitialLoadComplete,
  ]);

  const fetchOlderMessages = useCallback(() => {
    // Deep link at top: nothing loads above the target until it has landed.
    if (isDeepLinkLandingRef.current) return;
    // isFetchingOlder=true → suppressed (previous fetch in flight).
    if (isFetchingOlderRef.current || hasReachedChannelStartRef.current || unreadsOnly) return;
    isFetchingOlderRef.current = true;
    zero
      .run(
        queries.channelConversationsPaginatedV3({
          channelId,
          isMember,
          ...(conversationIdsFilter && { conversationIds: conversationIdsFilter }),
          ...(discussionScope && { discussionScope }),
          start: oldConversationsAnchorRef.current,
          direction: 'forward',
          limit: PAGE_SIZE,
        }),
        { type: 'complete' },
      )
      .then(older => {
        isFetchingOlderRef.current = false;
        if (older.length === 0) {
          // Zero returned nothing — true start of channel, stop retrying.
          hasReachedChannelStartRef.current = true;
          return;
        }
        setConversationsState(prev => {
          const newItems = older.filter(
            c => !prev.some(v => v.conversationId === c.conversationId),
          );
          // newItems=0 → items already loaded (cold cache) — no-op, retry on next scroll.
          if (newItems.length === 0) return prev;

          const fetched = dedupeAndSort(older, prev, deepLinkTargetRef.current?.conversationId);
          const { merged, latestClear } = mergeWithLatest(
            fetched,
            latestConversationsListRef.current,
            true,
          );
          if (latestClear) {
            setLatestConversationsList([]);
            latestConversationsListRef.current = [];
            setNewConversationsAnchor(null);
          }
          if (merged[0]) {
            oldConversationsAnchorRef.current = { createdAt: merged[0].createdAt };
          }
          return merged;
        });
      })
      .catch(() => {
        isFetchingOlderRef.current = false;
      });
  }, [channelId, isInitialLoadComplete, shouldUseCutoffQuery, zero]);

  const fetchNewerMessages = useCallback(() => {
    if (!newConversationsAnchor || isFetchingRef.current || !isInitialLoadComplete) return;
    isFetchingRef.current = true;
    zero
      .run(
        queries.channelConversationsPaginatedV3({
          channelId,
          isMember,
          ...(conversationIdsFilter && { conversationIds: conversationIdsFilter }),
          ...(discussionScope && { discussionScope }),
          start: newConversationsAnchor,
          direction: 'backward',
          limit: PAGE_SIZE,
        }),
        { type: 'complete' },
      )
      .then(newer => {
        isFetchingRef.current = false;

        setConversationsState(prev => {
          const newItems = newer.filter(
            c => !prev.some(v => v.conversationId === c.conversationId),
          );
          if (newItems.length === 0) return prev;

          const fetched = dedupeAndSort(prev, newer);
          const { merged, latestClear } = mergeWithLatest(
            fetched,
            latestConversationsListRef.current,
            true,
          );

          if (latestClear) {
            setLatestConversationsList([]);
            latestConversationsListRef.current = [];
            setNewConversationsAnchor(null);
          } else if (newer.length > 0) {
            setNewConversationsAnchor({ createdAt: newer[newer.length - 1]!.createdAt });
          }

          return merged;
        });
      })
      .catch(() => {
        isFetchingRef.current = false;
      });
  }, [channelId, newConversationsAnchor, isInitialLoadComplete, zero]);

  // ── Deep link at top: load older rows once the target has landed ─────────────
  // Once the first load has placed the target (the jump runs in the initial-scroll
  // layout effect, before this), release the hold and fetch the older rows, so they
  // are already there when the user scrolls up. They are inserted above the target:
  // the end-anchor keeps it in place and their size changes are compensated (see
  // shouldAdjustOnSizeChange), both from the virtualizer's own offset.
  useEffect(() => {
    if (!isInitialLoadComplete || !isDeepLinkLandingRef.current) return;
    isDeepLinkLandingRef.current = false;
    // Start just past the target's createdAt so rows sharing it load too: a start
    // cursor with no conversationId resolves to `createdAt < T`, which would skip
    // them, and the newer fetch excluded them on purpose (see isDeepLinkTargetOrNewer).
    const target = deepLinkTargetRef.current;
    if (target && conversationsRef.current[0]?.conversationId === target.conversationId) {
      oldConversationsAnchorRef.current = { createdAt: target.createdAt + 1 };
    }
    fetchOlderMessages();
  }, [isInitialLoadComplete, fetchOlderMessages]);

  // ── New message boundary ──────────────────────────────────────────────────────
  // Skipped in unreads-only mode: every row there is already past lastViewedAt,
  // so the divider and pill would just sit on top of the first message.
  useEffect(() => {
    if (unreadsOnly || !lastViewedAtOnOpen || !isInitialLoadComplete) {
      setNewConversationBoundary(null);
      return;
    }
    const idx = computeNewConvIdx(combinedMessages, lastViewedAtOnOpen, user?.id);
    setNewConversationBoundary(prev => {
      if (idx === -1) {
        return null;
      }
      const boundaryConvId = combinedMessages[idx]?.data.conversationId;
      if (prev?.seenConvId && prev.seenConvId === boundaryConvId) {
        return { index: idx, seenConvId: prev.seenConvId };
      }
      if (prev !== null && prev.index === idx) return prev;
      return { index: idx, seenConvId: null };
    });
  }, [combinedMessages, isInitialLoadComplete, lastViewedAtOnOpen, unreadsOnly, user?.id]);

  // ── Initial scroll ────────────────────────────────────────────────────────────
  // Fires as soon as there is data to render (cache or fresh fetch). Runs before
  // the first browser paint so the user never sees the wrong scroll position.
  // Priority: 1) browser panel restore, 2) deep link in cache, 3) unread boundary,
  // 4) bottom (also covers deep link NOT in cache — activity re-scroll corrects later).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (combinedMessages.length === 0) return;

    const hasDoneInitialScroll = lifecycleRef.current.didInitialScrollAlign !== 'none';
    const isDeferredUnreadScroll =
      hasDoneInitialScroll &&
      lifecycleRef.current.didInitialScrollAlign === 'end' &&
      !lifecycleRef.current.didDeferredScrollCorrection &&
      isInitialLoadComplete;

    if (hasDoneInitialScroll && !isDeferredUnreadScroll) {
      return;
    }

    // ── Compute all priority candidates upfront ──
    const pathname = window.location.pathname;
    const p1SavedConvId = browserPanelActor
      .getSnapshot()
      .context.channelScrollPositions.get(channelId);
    const p1Idx =
      p1SavedConvId && !pathname.endsWith('/browser')
        ? combinedMessages.findIndex(m => m.data.conversationId === p1SavedConvId)
        : -1;

    const p2Idx = linkedConversationId
      ? combinedMessages.findIndex(m => m.data.conversationId === linkedConversationId)
      : -1;

    const p3Idx = computeNewConvIdx(combinedMessages, lastViewedAtOnOpen, user?.id);

    // ── Select winner by priority order ──
    let doScroll: () => void;

    if (p1Idx !== -1) {
      browserPanelActor.send({ type: 'CLEAR_SCROLL_POSITION', channelId });
      doScroll = () => {
        lifecycleRef.current.didInitialScrollAlign = 'end';
        virtualizer.scrollToIndex(p1Idx, { align: 'end', behavior: 'auto' });
      };
    } else if (p2Idx !== -1) {
      const isLast = p2Idx === combinedMessages.length - 1;
      const p2Align = isLast ? 'end' : 'start';
      initialLinkedIdRef.current = `${linkedConversationId}:${location.key}:${activityNavigationNonce}`;
      doScroll = () => {
        lifecycleRef.current.didInitialScrollAlign = p2Align;
        scrollLinkedConversationIntoView(p2Idx, isLast);
      };
    } else if (p3Idx !== -1) {
      const p3Align = 'start';
      doScroll = () => {
        lifecycleRef.current.didInitialScrollAlign = p3Align;
        virtualizer.scrollToIndex(p3Idx, { align: p3Align, behavior: 'auto' });
      };
    } else {
      doScroll = () => {
        lifecycleRef.current.didInitialScrollAlign = 'end';
        virtualizer.scrollToEnd({ behavior: 'auto' });
      };
    }

    lifecycleRef.current.initialPositionSet = true;
    if (isDeferredUnreadScroll) {
      lifecycleRef.current.didDeferredScrollCorrection = true;
    }
    doScroll();

    // With directDomUpdates, item positions are written to DOM directly by TanStack
    // (not via React JSX), so the first doScroll() call is already pixel-accurate.
    // No double-rAF re-snap needed.
  }, [combinedMessages.length, isInitialLoadComplete]);

  // ── Activity re-scroll (subsequent navigations + deep links not yet loaded) ──────────
  // Re-runs on combinedMessages so a deep link whose target is not in the initial
  // window still scrolls once the fetch below lands it. initialLinkedIdRef is
  // consumed ONLY after the target is actually found — consuming it up front (the
  // old bug) latched the navigation as handled while the target was still absent,
  // so the corrective scroll never ran when the data arrived.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!linkedItemCreatedAt || !linkedConversationId || !isInitialLoadComplete) return;
    const navigationKey = `${linkedConversationId}:${location.key}:${activityNavigationNonce}`;
    if (navigationKey === initialLinkedIdRef.current) return;

    const idx = combinedMessages.findIndex(
      item => item.data.conversationId === linkedConversationId,
    );
    if (idx !== -1) {
      initialLinkedIdRef.current = navigationKey;
      const isLast = idx === combinedMessages.length - 1;

      requestAnimationFrame(() => {
        const scrollToLinkedConversation = (): boolean => {
          if (isConversationFullyVisible(linkedConversationId, idx)) {
            // Already on screen, so no scroll — but still hold it like any deep-link
            // landing, so new messages don't push it up.
            setDeepLinkHold(isLast ? null : linkedConversationId);
            return false;
          }
          scrollLinkedConversationIntoView(idx, isLast);
          return true;
        };
        if (scrollToLinkedConversation()) {
          window.setTimeout(scrollToLinkedConversation, 80);
        }
      });
      return;
    }

    // Target not in the current window: fetch it ONCE per navigation (do not
    // consume initialLinkedIdRef) so this effect re-runs on the resulting
    // combinedMessages change and scrolls to the target above.
    if (requestedFetchKeyRef.current === navigationKey) return;
    requestedFetchKeyRef.current = navigationKey;

    // Ask the host to recreate the list so it opens at the target. Not when this list
    // was already created for this target (e.g. the target no longer exists) — that
    // would loop — and only where deep-link opening applies (see openedFromDeepLink).
    const canOpenAtTarget =
      !unreadsOnly &&
      !discussionScope &&
      (!conversationIdsFilter || conversationIdsFilter.includes(linkedConversationId));
    const listWasCreatedForTarget =
      deepLinkTargetRef.current?.conversationId === linkedConversationId;
    if (onLinkedTargetNotLoaded && canOpenAtTarget && !listWasCreatedForTarget) {
      onLinkedTargetNotLoaded();
      return;
    }
    oldConversationsAnchorRef.current = linkedItemCreatedAt;
    setNewConversationsAnchor(linkedItemCreatedAt);
    window.setTimeout(() => {
      fetchNewerMessages();
      fetchOlderMessages();
    }, 0);
  }, [
    linkedConversationId,
    activityNavigationNonce,
    combinedMessages,
    isInitialLoadComplete,
    isConversationFullyVisible,
  ]);

  // ── Auto-scroll when the last conversation changes in-place (streaming,
  // edits, unfurls) — followOnAppend only fires on append, not on in-place
  // growth of the last item.
  useEffect(() => {
    if (!isInitialLoadComplete) return;
    const lastConversation = conversations[conversations.length - 1];
    if (!lastConversation) return;

    if (lastAutoScrollKeyRef.current === undefined) {
      lastAutoScrollKeyRef.current = lastConversationAutoScrollKey;
      return;
    }

    if (lastConversationAutoScrollKey === lastAutoScrollKeyRef.current) return;
    lastAutoScrollKeyRef.current = lastConversationAutoScrollKey;

    if (
      !isHoldingDeepLinkRef.current &&
      virtualizer.isAtEnd(80) &&
      latestConversationsListRef.current.length === 0
    ) {
      window.setTimeout(() => {
        virtualizer.scrollToEnd();
      }, 80);
    }
  }, [channelId, conversations, isInitialLoadComplete, lastConversationAutoScrollKey, user?.id]);

  // ── Auto-scroll when the user sends a message ─────────────────────────────────
  // For own messages, we always scroll to bottom regardless of position, but ONLY when
  // the user actually pressed send in this session (not on page load).
  useEffect(() => {
    const handler = (e: Event): void => {
      if ((e as CustomEvent<{ channelId: string }>).detail?.channelId !== channelId) return;
      // Sending is "take me to the latest": stop holding a deep-link target.
      releaseDeepLinkHold();
      const latest = latestConversationsListRef.current;
      if (latest.length > 0) {
        const first = latest[0];
        if (first) {
          setConversationsState(latest);
          oldConversationsAnchorRef.current = first;
          setNewConversationsAnchor(null);
          setLatestConversationsList([]);
          latestConversationsListRef.current = [];
        }
      }
      setTimeout(() => {
        virtualizer.scrollToEnd({ behavior: 'auto' });
      }, 80);
    };
    // ChatInput dispatches 'xyne:chat-message-sent'
    window.addEventListener('xyne:chat-message-sent', handler);
    return () => window.removeEventListener('xyne:chat-message-sent', handler);
  }, [channelId, releaseDeepLinkHold, virtualizer]);

  // ── In-window mutation reconciliation ────────────────────────────────────────
  useEffect(() => {
    if (shouldUseCutoffQuery) return;

    if (updatedConversationsDetails.type === 'complete' && isInitialLoadComplete) {
      const itemsToDelete: Conversation[] = [];
      let fromMessage = updatedConversations[0];
      let tillMessage = updatedConversations[updatedConversations.length - 1];
      if (fromMessage && tillMessage) {
        const tempMessage = { ...fromMessage };
        fromMessage = fromMessage.createdAt < tillMessage.createdAt ? fromMessage : tillMessage;
        tillMessage = tillMessage.createdAt > tempMessage.createdAt ? tillMessage : tempMessage;
        let flag = 0;
        for (const conv of conversations) {
          if (fromMessage?.conversationId === conv.conversationId) {
            flag = 1;
          }
          if (
            flag === 1 &&
            updatedConversations.find(v => v.conversationId === conv.conversationId) === undefined
          ) {
            itemsToDelete.push(conv);
          }
          if (tillMessage.conversationId === conv.conversationId) {
            flag = inViewAnchor === null ? 1 : 0;
          }
        }
      } else {
        if (updatedConversations.length === 0) {
          itemsToDelete.push(...conversations);
        }
      }
      const anchorConversation =
        inViewAnchor?.conversationId &&
        updatedConversations.find(v => v.conversationId === inViewAnchor.conversationId);
      if (inViewAnchor?.conversationId && !anchorConversation) {
        itemsToDelete.push(
          conversations.find(v => v.conversationId === inViewAnchor.conversationId)!,
        );
      }
      const updated = conversations
        .filter(conv => !itemsToDelete.some(v => v.conversationId === conv.conversationId))
        .map(conv => {
          const item = updatedConversations.find(v => v.conversationId === conv.conversationId);
          if (item) return item;
          return conv;
        });
      setConversationsState(updated);
    }
  }, [channelId, updatedConversations, isInitialLoadComplete, shouldUseCutoffQuery]);

  // ── Latest conversations (real-time tail) ─────────────────────────────────────
  useEffect(() => {
    if (latestConversationsDetails.type !== 'complete') return;
    if (latestConversations.length === 0) {
      // All conversations were deleted (e.g. deleting the only message in a DM).
      if (isInitialLoadComplete) {
        setConversations(prev => (prev.length > 0 ? [] : prev));
      }
      return;
    }
    const sortedLatest = [...latestConversations].sort((a, b) => a.createdAt - b.createdAt);

    // Use functional update so `prev` is always the latest committed conversations —
    // not the stale closure value. This prevents a race where the cutoff-reconciliation
    // effect (same React commit cycle) removes a deleted message via functional update,
    // and this direct `setConversations(merged)` call — computed from the stale closure —
    // overwrites it back (last direct write wins over any earlier functional update).
    setConversationsState(prev => {
      const { merged, latestClear } = mergeWithLatest(prev, sortedLatest, isInitialLoadComplete);

      if (latestClear) {
        // MERGED-INTO-MAIN: latest items overlapped with fetched window → merged directly.
        // If this fires while QUEUED items still exist, or immediately before a
        // handleLatestMessagesScroll flush, you get a double-scroll / bounce.
        // Side-effect state (pill queue + anchor) is scheduled outside the setter below.
        return isSameConversationList(prev, merged) ? prev : merged;
      }
      return prev; // no change to the main list
    });

    // Compute latestClear again (using the closure value of conversations) purely to
    // drive the pill-queue side effects. A slight staleness here is acceptable — these
    // are cosmetic UI states (the "Latest messages" pill and its anchor), not the main
    // conversation list, and they self-correct on the next subscription tick.
    const { latestClear: latestClearForSideEffects } = mergeWithLatest(
      conversations,
      sortedLatest,
      isInitialLoadComplete,
    );

    if (latestClearForSideEffects) {
      setLatestConversationsList([]);
      latestConversationsListRef.current = [];
      setNewConversationsAnchor(null);
    } else {
      setLatestConversationsList(sortedLatest);
      latestConversationsListRef.current = sortedLatest;
    }
  }, [channelId, latestConversations, latestConversationsDetails.type, isInitialLoadComplete]);

  // ── Mark as read on unmount ────────────────────────────────────────────────────
  // Full-page search covering the channel counts as leaving it (markWhenLeft), so what arrives
  // while the user searches stays unread; the route coming back to it marks it read again, as
  // reopening it would. The skip flags hold until unmount: a cover is not the end of the page's
  // skip. The Activity flag is app-wide and goes to the first list that reads it, so this one takes
  // it as it leaves — a list opened meanwhile (full page's side panel) neither sees nor uses it up.
  const coverage = usePageCoverage();
  const activitySkipRef = useRef(false);
  useEffect(() => {
    if (!channelId) return;

    const skipped = (): boolean => {
      if (activitySkipMarkAsReadChannelRef.current) {
        activitySkipMarkAsReadChannelRef.current = false;
        activitySkipRef.current = true;
      }
      return !!skipMarkAsReadRef?.current || activitySkipRef.current;
    };
    const stopWatching = markWhenLeft(coverage, () => {
      // Remounting for a linked target: not a real leave.
      if (isReopeningForLinkedTargetRef?.current) return;
      if (skipped()) return;

      const draft = getDraft(channelId, null);
      const payload = {
        channelId,
        timestamp: Date.now(),
        draftMessageId: uuidv4(),
        draftMessage: draft || '',
      };
      void zero.mutate(mutators.channel.markChannelAsViewed(payload));
    });
    // No draft args, as on open: the composer's draft is saved when the channel is left. Once the
    // collapse is over and the browser idle: the re-renders the write sets off must not land in it.
    // Covered again by then (expanded straight back), that cover has marked it.
    const stopReturning = afterReturn(coverage, () => {
      if (skipped()) return;
      void zero.mutate(mutators.channel.markChannelAsViewed({ channelId, timestamp: Date.now() }));
    });

    return () => {
      stopWatching();
      stopReturning();
      // Remounting for a linked target: not a real leave, so the skips carry over to the list that
      // takes this one's place — the Activity flag this one took is handed back for it.
      if (isReopeningForLinkedTargetRef?.current) {
        if (activitySkipRef.current) activitySkipMarkAsReadChannelRef.current = true;
        return;
      }
      skipMarkAsReadRef.current = false;
      activitySkipRef.current = false;
    };
  }, [channelId, coverage]);

  // ── Mark as read once the list has loaded ─────────────────────────────────────
  // Without this the channel only counts as read on unmount, so the sidebar badge
  // keeps showing unread for a channel the user is looking at. The divider and
  // unread scroll read lastViewedAtOnOpen, so moving lastViewedAt here is safe.
  const hasMarkedOnOpenRef = useRef(false);
  // Created by a remount for a linked target: the channel was already marked when it
  // first opened, and the user may have marked it unread since — don't mark it again.
  const [reopenedForLinkedTarget] = useState(() => !!isReopeningForLinkedTargetRef?.current);
  useEffect(() => {
    if (isReopeningForLinkedTargetRef) isReopeningForLinkedTargetRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!channelId || !isInitialLoadComplete || hasMarkedOnOpenRef.current) return;
    if (reopenedForLinkedTarget) return;
    if (skipMarkAsReadRef?.current || activitySkipMarkAsReadChannelRef.current) return;

    hasMarkedOnOpenRef.current = true;
    // No draft args: the composer may not have loaded the draft yet, and sending
    // '' would delete it. The unmount call above still saves the draft on leave.
    void zero.mutate(mutators.channel.markChannelAsViewed({ channelId, timestamp: Date.now() }));
  }, [channelId, isInitialLoadComplete, reopenedForLinkedTarget, skipMarkAsReadRef, zero]);

  // ── Persist conversations to query cache ──────────────────────────────────────
  useEffect(() => {
    // A filtered list isn't the channel's, so it never stands in for it in the cache.
    if (!channelId || conversationIdsFilter || discussionScope) return;

    const flushToCache = (): void => {
      const latest = conversationsRef.current;
      if (latest === hydratedFromCacheRef.current || latest.length === 0) return;
      hydratedFromCacheRef.current = latest;
      queryCacheActor.send({
        type: 'SET_CONVERSATIONS',
        channelId,
        conversations: latest,
      });
    };

    const handlePageHide = (): void => {
      flushToCache();
      flushQueryCachePersistence();
    };

    const handleVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') handlePageHide();
    };

    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      flushToCache();
    };
  }, [channelId, conversationIdsFilter, discussionScope]);

  // ── Thread opening scroll ──────────────────────────────────────────────────────
  const { conversationId: activeThreadConversationId } = useParams<{ conversationId?: string }>();
  const prevActiveThreadRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    // Reset when no thread is open so reopening the same thread scrolls again.
    if (!activeThreadConversationId) {
      prevActiveThreadRef.current = undefined;
      return;
    }
    if (!isInitialLoadComplete) return;
    if (activeThreadConversationId === prevActiveThreadRef.current) return;

    const idx = combinedMessages.findIndex(
      item => item.data.conversationId === activeThreadConversationId,
    );
    // Target not loaded into the window yet — do NOT consume the ref; this effect
    // re-runs on combinedMessages and scrolls once the conversation lands.
    if (idx === -1) return;

    const timer = setTimeout(() => {
      // Consume only once the scroll actually runs. Consuming before the timer
      // fires loses it: a `conversations` change inside the 100ms window clears
      // the timer through this effect's cleanup, and the re-run then early-returns
      // on the already-consumed ref. Leaving it unconsumed lets the re-run
      // recompute `idx` against the new list and reschedule.
      prevActiveThreadRef.current = activeThreadConversationId;
      requestAnimationFrame(() => {
        if (isConversationFullyVisible(activeThreadConversationId, idx)) return;
        virtualizer.scrollToIndex(idx, { align: 'center' });
      });
    }, 100);

    return () => clearTimeout(timer);
  }, [
    activeThreadConversationId,
    combinedMessages,
    isInitialLoadComplete,
    isConversationFullyVisible,
  ]);

  const handleOpenThread = useCallback(
    (conversationId: string, e?: React.MouseEvent): void => {
      if (onOpenThreadOverride) {
        onOpenThreadOverride(conversationId, e);
        return;
      }
      if (onThreadClick) {
        onThreadClick(channelId, conversationId);
        return;
      }
      const conversation = conversations.find(c => c.conversationId === conversationId);
      const conversationMetadata = conversation?.metadata as { ticketId?: string } | null;
      const initMsg = conversation ? getInitialMessageFromConversation(conversation) : null;
      const messageMetadata = initMsg?.metadata as { ticketId?: string } | null;
      const ticketId = conversationMetadata?.ticketId || messageMetadata?.ticketId;

      if (ticketId) {
        standaloneNavigate(
          navigate,
          `${baseRoute}/${channelId}/${conversationId}/${ticketId}?selectedTab=thread`,
          { event: e },
        );
      } else {
        standaloneNavigate(navigate, `${baseRoute}/${channelId}/${conversationId}`, { event: e });
      }
    },
    [channelId, conversations, navigate, onOpenThreadOverride, onThreadClick],
  );

  const isEventFromChannelInput = useCallback(
    (event: KeyboardEvent): boolean => isEventFromEmptyInput(event, channelId),
    [channelId],
  );

  const handleEditLastMessage = useCallback(() => {
    const result = findLastEditableMessage(conversations, user?.id, conv =>
      getInitialMessageFromConversation(conv),
    );
    if (!result) return;

    const { item: conversation, index } = result;
    const message = getInitialMessageFromConversation(conversation);
    if (!message) return;

    const scrollToConversation = (): void => {
      virtualizer.scrollToIndex(index, { align: 'center' });
    };

    if (isEditingMessage(message.messageId)) {
      scrollToConversation();
      return;
    }
    requestEdit(message.messageId, scrollToConversation);
  }, [conversations, user?.id, isEditingMessage, requestEdit, virtualizer]);

  useShortcutById('composer.editLastMessage', handleEditLastMessage, {
    enabled: conversations.length > 0,
    when: isEventFromChannelInput,
  });

  const isMessageListNavigationEvent = useCallback((event: KeyboardEvent): boolean => {
    const focusTarget = messageListFocusRef.current;
    if (!focusTarget || event.target !== focusTarget) return false;
    return document.activeElement === focusTarget;
  }, []);

  /**
   * Where the next arrow press starts from. A ref, not state, because the
   * anchor must never paint anything: only keyboard navigation highlights a
   * row, while clicks and hovers just move the starting point. It outlives
   * blur too, so refocusing the list resumes from where the user left off
   * instead of jumping back to the newest message.
   */
  const navigationAnchorRef = useRef<string | null>(null);

  const findSelectedMessageIndex = useCallback((): number => {
    const anchorMessageId = keyboardSelectedMessageId ?? navigationAnchorRef.current;
    if (!anchorMessageId) return -1;
    return combinedMessages.findIndex(item => {
      const message = getInitialMessageFromConversation(item.data);
      return message?.messageId === anchorMessageId;
    });
  }, [combinedMessages, keyboardSelectedMessageId]);

  /** Keyboard navigation: moves the anchor AND highlights the row it lands on. */
  const selectMessage = useCallback((messageId: string): void => {
    navigationAnchorRef.current = messageId;
    setKeyboardSelectedMessageId(messageId);
  }, []);

  /**
   * Scrolls only when the row the selection lands on is not already readable,
   * then parks it at the top, just below the sticky date pill. Scrolling on
   * every arrow press makes the whole list lurch under a selection that was
   * perfectly visible where it was.
   *
   * A row taller than the viewport can never be "fully visible", so any
   * overlap counts for those — otherwise every press on a long message would
   * scroll.
   */
  const scrollSelectionIntoView = useCallback(
    (index: number): void => {
      const container = parentRef.current;
      const row = container?.querySelector<HTMLElement>(`[data-index="${index}"]`);
      if (container && row) {
        const containerRect = container.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        // Leaves room for the sticky date pill, so a row tucked under it is
        // treated as out of view rather than readable.
        const top = containerRect.top + SELECTION_VIEWPORT_PADDING;
        const bottom = containerRect.bottom - SELECTION_VIEWPORT_PADDING;
        const isReadable =
          rowRect.height >= containerRect.height
            ? rowRect.top < bottom && rowRect.bottom > top
            : rowRect.top >= top && rowRect.bottom <= bottom;
        if (isReadable) return;
      }
      const offsetInfo = virtualizer.getOffsetForIndex(index, 'start');
      if (!offsetInfo) return;
      virtualizer.scrollToOffset(offsetInfo[0] - SELECTION_SCROLL_TOP_OFFSET);
    },
    [virtualizer],
  );

  const selectMessageAtIndex = useCallback(
    (index: number, direction: -1 | 1): void => {
      for (let i = index; i >= 0 && i < combinedMessages.length; i += direction) {
        const item = combinedMessages[i];
        if (!item) continue;
        const message = getInitialMessageFromConversation(item.data);
        if (!message) continue;
        selectMessage(message.messageId);
        scrollSelectionIntoView(i);
        return;
      }
    },
    [combinedMessages, scrollSelectionIntoView, selectMessage],
  );

  const selectPreviousMessage = useCallback((): void => {
    // Claims the shortcuts back from a pointer the user has stopped moving.
    messageInteractionModality.current = 'keyboard';
    const selectedIndex = findSelectedMessageIndex();
    selectMessageAtIndex(
      selectedIndex === -1 ? combinedMessages.length - 1 : selectedIndex - 1,
      -1,
    );
  }, [combinedMessages.length, findSelectedMessageIndex, selectMessageAtIndex]);

  const selectNextMessage = useCallback((): void => {
    messageInteractionModality.current = 'keyboard';
    const selectedIndex = findSelectedMessageIndex();
    // -1 means the selected message is gone (deleted, or no longer loaded).
    // Both directions then fall back to the newest message, so neither key
    // goes dead after the anchor disappears.
    selectMessageAtIndex(selectedIndex === -1 ? combinedMessages.length - 1 : selectedIndex + 1, 1);
  }, [combinedMessages.length, findSelectedMessageIndex, selectMessageAtIndex]);

  useShortcutById('message.selectPrevious', selectPreviousMessage, {
    enabled: combinedMessages.length > 0,
    when: isMessageListNavigationEvent,
  });
  useShortcutById('message.selectNext', selectNextMessage, {
    enabled: combinedMessages.length > 0,
    // Down needs somewhere to start: a highlighted row, or a click anchor.
    when: event =>
      (keyboardSelectedMessageId !== null || navigationAnchorRef.current !== null) &&
      isMessageListNavigationEvent(event),
  });

  useEffect(() => {
    navigationAnchorRef.current = null;
    setKeyboardSelectedMessageId(null);
  }, [channelId]);

  const handleMessageListClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      // Mobile taps belong to the actions drawer, and there is no keyboard to
      // hand the selection to.
      if (isMobile) return;
      if (!(event.target instanceof Element)) return;
      if (!event.currentTarget.contains(event.target)) return;
      if (
        event.target.closest(
          'a, button, input, textarea, select, [contenteditable="true"], [role="button"], [role="menuitem"]',
        )
      ) {
        return;
      }
      // A click that ends a text drag must leave that text selected: moving
      // focus to the nav button would collapse it.
      const textSelection = window.getSelection();
      if (textSelection !== null && !textSelection.isCollapsed) return;

      // Move the anchor to the clicked row, so the next Up/Down continues from
      // the message the user just pointed at. Nothing is highlighted here —
      // the row keeps its ordinary hover treatment and loses it when the
      // pointer leaves. Clicks on empty space — a date pill, the gap between
      // rows, the padding under the last message — carry no row and leave the
      // anchor where it was.
      const row = event.target.closest<HTMLElement>('[data-conversation-id]');
      const conversationId = row?.getAttribute('data-conversation-id');
      if (conversationId !== null && conversationId !== undefined) {
        // Resolved through the conversation rather than the clicked bubble's
        // own id: a row can render more than one message, but only the
        // conversation's initial message is a navigation stop.
        const item = combinedMessages.find(entry => entry.data.conversationId === conversationId);
        const message = item ? getInitialMessageFromConversation(item.data) : null;
        if (message) {
          navigationAnchorRef.current = message.messageId;
          // A highlight left over from earlier arrow navigation would now be
          // somewhere else entirely, so drop it.
          setKeyboardSelectedMessageId(null);
        }
      }

      messageListFocusRef.current?.focus({ preventScroll: true });
    },
    [combinedMessages, isMobile],
  );

  const handleMessageListBlur = useCallback((): void => {
    setKeyboardSelectedMessageId(null);
  }, []);

  const syncStickyDateVisibility = useCallback(() => {
    const container = parentRef.current;
    const sticky = stickyDateRef.current;
    if (!container || !sticky) return;
    const stripTop = container.getBoundingClientRect().top;
    const stripBottom = stripTop + sticky.offsetHeight;
    const isDividerInStrip = Array.from(
      container.querySelectorAll<HTMLElement>('[data-date-divider="visible"]'),
    ).some(divider => {
      const rect = divider.getBoundingClientRect();
      return rect.bottom > stripTop && rect.top < stripBottom;
    });
    sticky.style.opacity = isDividerInStrip ? '0' : '';
  }, []);

  // ── onScroll (replaces Virtuoso rangeChanged + atTopStateChange + atBottomStateChange) ──
  const handleScroll = useCallback(() => {
    const el = parentRef.current;
    if (!el || combinedMessages.length === 0) return;

    syncStickyDateVisibility();

    lifecycleRef.current.initialPositionSet = true;
    scheduleHeldTargetCheck();

    const distanceFromEnd = Math.max(el.scrollHeight - el.clientHeight - el.scrollTop, 0);
    // Near-bottom: within ~300px of end (DOM-based, avoids virtualizer scroll lag)
    const isNearBottom = distanceFromEnd <= 1000;

    // Cosmetic updates — non-urgent, deferred by React's scheduler so they don't
    // block more important scroll work. Both drive purely visual elements.
    startTransition(() => {
      setIsFirstItemScrolledOff(el.scrollTop > 0);
      setShowScrollButton(latestConversationsListRef.current.length === 0 && !isNearBottom);
    });

    if (isNearBottom && isInitialLoadComplete) fetchNewerMessages();

    // Mark new-message boundary as seen once it scrolls into view
    setNewConversationBoundary(prev => {
      if (!prev || prev.seenConvId !== null) return prev;
      const boundaryConvId = combinedMessages[prev.index]?.data.conversationId;
      const items = virtualizer.getVirtualItems();
      const lastVisibleIdx = items[items.length - 1]?.index ?? -1;
      if (boundaryConvId && prev.index <= lastVisibleIdx) {
        return { index: prev.index, seenConvId: boundaryConvId };
      }
      return prev;
    });

    // Trigger older messages when near top.
    // Pattern mirrors the official TanStack chat example: call on every scroll event
    // when near top (no edge guard). isFetchingOlderRef inside fetchOlderMessages
    // prevents concurrent fetches. isAtEnd() blocks the init-time false trigger
    // (scrollToEnd() puts us at the bottom → isAtEnd()=true → skip fetch).
    if (
      !virtualizer.isAtEnd(80) &&
      el.scrollTop < 3000 &&
      lifecycleRef.current.initialPositionSet &&
      isInitialLoadComplete
    ) {
      fetchOlderMessages();
    }

    // Debounce: update inViewAnchor / cutoffAnchor after scroll stops
    if (scrollStopTimerRef.current !== undefined) {
      clearTimeout(scrollStopTimerRef.current);
    }
    scrollStopTimerRef.current = setTimeout(() => {
      scrollStopTimerRef.current = undefined;
      const items = virtualizer.getVirtualItems();
      if (items.length === 0) return;

      if (shouldUseCutoffQuery) {
        if (!lifecycleRef.current.hasSkippedInitialCutoffRange) {
          lifecycleRef.current.hasSkippedInitialCutoffRange = true;
          return;
        }
        const topItem = items[0];
        if (topItem) {
          const conv = conversations[topItem.index];
          if (conv) {
            setCutoffAnchor(prev =>
              prev?.createdAt === conv.createdAt ? prev : { createdAt: conv.createdAt },
            );
          }
        }
        return;
      }

      const bottomItem = items[items.length - 1];
      if (bottomItem) {
        const conv = conversations[bottomItem.index];
        if (conv) {
          const anchorArrayIdx = inViewAnchor
            ? conversations.findIndex(c => c.conversationId === inViewAnchor.conversationId)
            : -1;
          if (
            inViewAnchor === null ||
            anchorArrayIdx === -1 ||
            Math.abs(bottomItem.index - anchorArrayIdx) >= 20
          ) {
            setInViewAnchor({
              conversationId: conv.conversationId,
              createdAt: conv.createdAt,
              direction: 'forward',
            });
          }
        }
      }
    }, 1000);
  }, [
    combinedMessages,
    fetchNewerMessages,
    fetchOlderMessages,
    conversations,
    shouldUseCutoffQuery,
    inViewAnchor,
    scheduleHeldTargetCheck,
    syncStickyDateVisibility,
    virtualizer,
  ]);

  const handleLatestMessagesScroll = useCallback(() => {
    const latestConversation = latestConversationsList[latestConversationsList.length - 1];
    const oldLatestConversation = latestConversationsList[0];
    if (latestConversation && oldLatestConversation) {
      setConversationsState(latestConversationsList);
      oldConversationsAnchorRef.current = oldLatestConversation;
      setNewConversationsAnchor(null);
      setLatestConversationsList([]);
      latestConversationsListRef.current = [];
      virtualizer.scrollToEnd();
    }
  }, [latestConversationsList, virtualizer]);

  const handleNewMessagesScroll = useCallback(() => {
    if (!newConversationBoundary) return;
    const idx = newConversationBoundary.index;
    virtualizer.scrollToIndex(idx, { align: 'start' });
  }, [newConversationBoundary, virtualizer]);

  // ── IntersectionObserver for sticky date pill ──────────────────────────────────
  useEffect(() => {
    dateObserverRef.current = new IntersectionObserver(
      entries => {
        entries.forEach(entry => {
          const timestampStr = entry.target.getAttribute('data-item-timestamp');
          const conversationId = entry.target.getAttribute('data-conversation-id');
          if (timestampStr && conversationId) {
            if (entry.isIntersecting) {
              visibleDatesRef.current.set(entry.target, {
                timestamp: Number(timestampStr),
                conversationId,
                rect: entry.boundingClientRect,
              });
            } else {
              visibleDatesRef.current.delete(entry.target);
            }
          }
        });

        const sorted = Array.from(visibleDatesRef.current.entries()).sort(
          (a, b) => a[1].timestamp - b[1].timestamp,
        );
        if (sorted.length === 0) return;

        const oldestItem = sorted[0];
        if (oldestItem?.[1]) {
          setStickyDate(formatDatePill(oldestItem[1].timestamp));
        }

        const topmostItem = Array.from(visibleDatesRef.current.values())
          .filter(d => d.rect.top >= 0)
          .sort((a, b) => a.rect.top - b.rect.top)[0];
        if (topmostItem) {
          topVisibleConvIdRef.current = topmostItem.conversationId;
        }
      },
      { threshold: 0, rootMargin: '0px' },
    );

    return () => {
      dateObserverRef.current?.disconnect();
      dateObserverRef.current = null;
      visibleDatesRef.current.clear();
    };
  }, []);

  const itemRef = useCallback((el: HTMLDivElement | null) => {
    if (el && dateObserverRef.current) {
      dateObserverRef.current.observe(el);
    }
  }, []);

  const scrollToBottom = useCallback(() => {
    if (latestConversationsListRef.current.length > 0) {
      handleLatestMessagesScroll();
      return;
    }
    virtualizer.scrollToEnd();
    setShowScrollButton(false);
  }, [handleLatestMessagesScroll, virtualizer]);

  // ── Empty / loading states ─────────────────────────────────────────────────────
  if (conversations.length === 0 && isInitialLoadComplete)
    return discussionList ? (
      <div className='flex flex-1 flex-col items-center justify-start px-6 pt-[16vh] text-center'>
        <span className='mb-3 flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground'>
          <MessagesSquare className='size-5' />
        </span>
        <p className='max-w-[18rem] text-[14px] font-medium text-foreground'>
          No discussions about {discussionList.subject} yet
        </p>
      </div>
    ) : (
      <div className='text-center text-muted-foreground flex-1 flex items-center justify-center'>
        <p className='text-muted-foreground'>No conversations in this channel yet</p>
      </div>
    );

  // `conversations`, not the cache prop: a deep link whose target isn't cached
  // starts empty on purpose (see initialConversations) and should show the loader.
  if (!isInitialLoadComplete && conversations.length === 0)
    return loadingFallback !== undefined ? (
      <div className='absolute inset-0 bg-background z-50' data-testid='chat-list-loading'>
        {loadingFallback}
      </div>
    ) : (
      <div
        className='absolute inset-0 flex items-center justify-center bg-background z-50'
        data-testid='chat-list-loading'
      >
        <LoadingAnimation
          message='Loading conversations...'
          source='ChatListV6: getChannelConversations'
          url={location.pathname}
        />
      </div>
    );

  return (
    <div
      ref={hoverToolbarContainerRef}
      data-component='ChatListV11'
      data-testid='chat-message-list'
      className='flex-1 relative no-scrollbar min-h-0 isolate'
    >
      {/* Sticky date pill overlay */}
      {/* Over discussion cards it covers the top one, and each card has its date. */}
      {stickyDate && isFirstItemScrolledOff && !discussionList && (
        <div
          ref={stickyDateRef}
          className='absolute top-0 left-0 right-0 z-10 pointer-events-none transition-opacity duration-150'
        >
          <div className='relative flex justify-center py-2'>
            <DatePill dateText={stickyDate} />
          </div>
        </div>
      )}

      <button
        ref={messageListFocusRef}
        type='button'
        className='sr-only'
        aria-label='Navigate messages with the up and down arrow keys'
        data-track-category='CHAT_LIST'
        data-track-name='FOCUS_MESSAGE_NAVIGATION'
        onClick={selectPreviousMessage}
        onBlur={handleMessageListBlur}
      />

      {/* Scroll container — replaces <Virtuoso> */}
      <div
        ref={parentRef}
        onScroll={handleScroll}
        onWheel={releaseDeepLinkHold}
        onTouchMove={releaseDeepLinkHold}
        onClickCapture={handleMessageListClick}
        style={{ height: '100%', overflow: 'auto', zIndex: 0, overflowAnchor: 'none' }}
        className='no-scrollbar'
        data-virtuoso-scroller='true'
      >
        {/* Flex wrapper: when content is shorter than the viewport, justify-content: flex-end
               pushes it to the bottom. For full/overflowing lists it has no effect. This is a
               pure CSS solution — no state, no TanStack paddingStart — so item deletion and
               addition never interfere with anchorTo:'end' scroll adjustments. Discussions
               start at the top instead: a short list of them reads down from the first. */}
        <div
          style={{
            minHeight: '100%',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: discussionList ? 'flex-start' : 'flex-end',
          }}
        >
          <div
            ref={virtualizer.containerRef}
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              position: 'relative',
              width: '100%',
            }}
            data-testid='virtuoso-item-list'
          >
            {virtualItems.map(virtualItem => {
              const item = combinedMessages[virtualItem.index];
              if (!item) return null;

              const prevItem =
                virtualItem.index > 0 ? combinedMessages[virtualItem.index - 1] : null;
              const dateText = formatDatePill(item.createdAt);
              // Deep-link target: fixed shape (no inline pill, always the sender header) so
              // older rows loading above it can't shrink the row and jump it up.
              const isDeepLinkTarget =
                item.data.conversationId === deepLinkTargetRef.current?.conversationId;
              const showDatePill =
                !isDeepLinkTarget &&
                (!prevItem || item.createdAt.toDateString() !== prevItem.createdAt.toDateString());
              const shouldHideInlineDatePill =
                showDatePill &&
                dateText === stickyDate &&
                isFirstItemScrolledOff &&
                virtualItem.index > 0;
              const isNewMessageBoundary =
                newConversationBoundary !== null &&
                virtualItem.index === newConversationBoundary.index;

              return (
                <div
                  key={virtualItem.key}
                  data-index={virtualItem.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    // No transform here — directDomUpdates writes it directly to the DOM.
                  }}
                >
                  {/* Inner div for IntersectionObserver data attrs */}
                  <div
                    data-item-timestamp={item.createdAt.getTime()}
                    data-conversation-id={item.data.conversationId}
                    ref={itemRef}
                  >
                    {showDatePill && (
                      <div
                        data-date-divider={shouldHideInlineDatePill ? 'hidden' : 'visible'}
                        className={shouldHideInlineDatePill ? 'invisible' : 'block'}
                        aria-hidden={shouldHideInlineDatePill}
                      >
                        <DatePill dateText={dateText} />
                      </div>
                    )}
                    {isNewMessageBoundary && (
                      <div className='relative py-3'>
                        <div className='absolute left-0 right-0 top-1/2 h-px bg-destructive z-0'></div>
                        <div className='relative flex items-center justify-center'>
                          <span className='text-xs text-destructive bg-background px-2 font-medium'>
                            New Messages
                          </span>
                        </div>
                      </div>
                    )}
                    <ChatListItem
                      item={item}
                      index={virtualItem.index}
                      chatListItems={combinedMessages}
                      channelId={channelId}
                      projectId={projectId}
                      channelScopeType={channelScopeType}
                      handleOpenThread={handleOpenThread}
                      linkedConversationId={linkedConversationId ?? null}
                      forceShowAvatar={isDeepLinkTarget}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <MessageHoverToolbar
        containerRef={hoverToolbarContainerRef}
        keyboardSelectedMessageId={keyboardSelectedMessageId}
      />

      {/* New messages pill */}
      {newConversationBoundary !== null && newConversationBoundary.seenConvId === null && (
        <button
          data-track-category='CHAT_LIST'
          data-track-name='CLICK_NEW_MESSAGES_PILL'
          onClick={handleNewMessagesScroll}
          className='cursor-pointer absolute top-6 left-1/2 -translate-x-1/2 bg-primary text-primary-foreground px-2 py-2 rounded-full flex items-center gap-1 shadow-lg z-50'
        >
          <ArrowDown className='w-3 h-3' />
          <span className='text-xs font-medium'>
            {`New messages (${combinedMessages.length - newConversationBoundary.index})`}
          </span>
        </button>
      )}

      {/* Latest messages floating pill */}
      {latestConversationsList.length > 0 && (
        <button
          data-track-category='CHAT_LIST'
          data-track-name='CLICK_LATEST_MESSAGES_PILL'
          onClick={() => handleLatestMessagesScroll()}
          className='cursor-pointer absolute bottom-6 left-1/2 -translate-x-1/2 bg-primary text-primary-foreground px-2 py-2 rounded-full flex items-center gap-1 shadow-lg z-50'
        >
          <ArrowDown className='w-3 h-3' />
          <span className='text-xs font-medium'>Latest messages</span>
        </button>
      )}

      {/* Scroll to bottom button */}
      {showScrollButton && (
        <button
          onClick={scrollToBottom}
          className='absolute bottom-6 right-6 bg-background border border-border rounded-full p-3 shadow-lg hover:shadow-xl transition-all duration-200 hover:bg-accent z-50'
          aria-label='Scroll to bottom'
          data-track-category='CHAT_LIST'
          data-track-name='SCROLL_TO_BOTTOM'
        >
          <ArrowDown className='w-5 h-5 text-foreground' />
        </button>
      )}
    </div>
  );
};

export default withProfiler(withEditSurface(ChatListV4), 'ChatListV4');
