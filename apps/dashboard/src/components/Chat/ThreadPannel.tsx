import { ReactElement, useMemo, useState, useEffect, useRef, useCallback, useContext } from 'react';
import { createPortal } from 'react-dom';
import { activitySkipMarkAsReadThreadRef } from '../Activity/activitySkipMarkAsRead';
import { useEphemeralThreadMessages } from '../../hooks/useEphemeralMessages';
import {
  useParams,
  useNavigate,
  useLocation,
  useSearchParams,
  useOutletContext,
} from 'react-router-dom';
import { Button } from '../ui/Button';
import { queries } from '../../zero/queries';
import { mutators } from '../../zero/mutators';
import { useChannel, useChannelParticipation } from '../../hooks/useChannels';
import { useChannelHasBoards } from '../../hooks/useChannelBoards';
import { useIsDmReadOnly } from '../../hooks/useIsDmReadOnly';
import { useRouteContext } from '../../hooks/useRouteContext';
import { usePlatform } from '../../hooks/usePlatform';
import { useIsInPanelWebview } from '../../hooks/useIsInPanelWebview';
import {
  X,
  FileText,
  Download,
  ClipboardCheck,
  Hash,
  Lock,
  PanelRightClose,
  PanelRightOpen,
  // Disabled (LLM)
  // Tag as TagIcon,
  // Disabled (LLM)
  // ChevronRight,
} from 'lucide-react';
import {
  ArrowLeft,
  ArrowTurnDownRight,
  MaximizeTwoArrow,
  MinimizeTwoArrow,
  LinkHorizontal,
  ExternalLinkSquare,
  LinkSlant,
  MultipleCrossCancelDefault,
  ChatDefault,
  TicketToken,
  FolderDefault,
  ClipboardCheck as ClipboardCheckIcon,
  ThreeDotsMenuVertical,
  GitBranch,
} from '@xyne/icons';
import { useChannelDisplayName } from '../../hooks/useChannelDisplayName';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  // Disabled (LLM)
  // DropdownMenuSub,
  // DropdownMenuSubContent,
  // DropdownMenuSubTrigger,
} from '../ui/dropdown-menu';
import { AddToStreamMenuItem } from '../Streams/components/AddToStreamMenu/AddToStreamMenu';
import { ChatInput } from './ChatInput';
import { discussionTitleOf } from './ChatInput/ChatInput.utils';
import { useThreadArtifacts } from '../../hooks/useThreadArtifacts';
import {
  consumeThreadPanelRequest,
  useThreadArtifactsPane,
} from '../../hooks/useThreadArtifactsPane';
import { ThreadTitle } from './ThreadTitle/ThreadTitle';
import { isUndecryptableMessage } from '../../utils/undecryptableMessage';
import ThreadList from './ThreadList/ThreadList';
import { useDragAndDropAreaRef } from '../../hooks/useDragAndDropAreaRef';
import { DragAndDropOverlay } from './DragAndDropOverlay';
import { ConversationSubscription } from './ConversationSubscription';
import { useChannelSubscription } from '../../hooks/useChannelSubscription';
import { insertDateSeparatorsForThreadMessages } from '../../utils/chatUtils';
import { htmlToPlainText } from '../../utils/sanitizer';
import { QueryResultType } from '@rocicorp/zero';
import * as Tabs from '@radix-ui/react-tabs';
import { cn } from '../../utils/classNames';
import JoinChannel from './JoinChannel/JoinChannel';
// Disabled (LLM)
// import { ThreadTags, parseThreadTypes, useSetThreadTypes } from '../tags/ThreadTags';
// Disabled (LLM)
// import { ThreadTagMenuItems } from '../tags/ThreadTagMenuItems';
// Disabled (LLM)
// import { useShowThreadTags } from '../../hooks/useShowThreadTags';
import { useAskAIAvailable } from '../../contexts/AskAIAvailabilityContext';
import { toast } from 'sonner';
import { TicketDetails } from '../Tickets/TicketDetails/TicketDetails';
import { FileBubble } from '../ui/FileBubble/FileBubble';
import {
  MessageType,
  ChannelScopeType,
  ChannelType,
  ChannelVisibility,
  BaseTicketType,
  parseTicketMd,
} from '@xyne/shared';
import { usePendingForThread, buildPendingThreadMessage } from '@xyne/shared/messages';
import { RCAPanelView } from '../Tickets/RCAPanelView';
import { ReleasePanelView } from '../Tickets/ReleasePanelView';
import Tooltip from '../ui/Tooltip';
import { ShortcutTooltip } from '../ui/ShortcutTooltip';
import { useScope } from '../../shortcuts';
import { useShareableOrigin } from '../../hooks/useShareableOrigin';
import GlobalCommandMenu from '../GlobalCommandMenu/GlobalCommandMenu';
import type { ContextItem } from './ThreadContextPanel/ThreadContextPanel.types';
import {
  isElectronApp,
  isStandaloneWindow,
  standaloneNavigate,
  APP_DRAG_STYLE,
  APP_NO_DRAG_STYLE,
} from '../../utils/electronApp';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { useReleaseForDevTicket } from '../../hooks/useReleaseForDevTicket';
import { useZero } from '../../hooks/useZero';
import { markWhenLeft, usePageCoverage } from '../../hooks/usePageCoverage';
import { logger, Event } from '../../utils/logger';
import { XyneAIStar } from '../icons/xyne-ai';
import { dataLoadDuration, safeRecordMetric } from '../../services/otel';
import { ThreadAssistDock, type TwinSourceInfo } from './TwinReplyDraft/ThreadAssistDock';
import { useThreadAssist } from './TwinReplyDraft/useThreadAssist';
import type {
  PostedTarget,
  TwinReplyDraftView,
  TwinEditSession,
} from './TwinReplyDraft/twinReplyDraftApi';
import { getDraft } from '../../hooks/useDraft';
import { v4 as uuidv4 } from 'uuid';
import { xyneAIActor, type ThreadInfo } from '../../machines/xyneAIMachine';
import { setThreadLastRead } from '../../machines/stateMachine';
import {
  downloadThreadMarkdown,
  formatThreadMarkdown,
  getThreadExportTitle,
  resolveThreadSenderNames,
} from '../../utils/threadExport';
import { useSelf, useUser, useUsersById } from '../../hooks/useUsers';
import { CallParticipantsSelectionModal } from '../Call/CallParticipantsSelectionModal';
import { ScheduleCallModal } from '../Call/ScheduleCallModal/ScheduleCallModal';
import { ThreadCallButton } from '../Call/ThreadCallButton/ThreadCallButton';
import { ThreadRecordingButton } from '../Call/ThreadRecordingButton/ThreadRecordingButton';
import { sendRecordingEvent, useRecordingStore } from '../../hooks/useRecordingStore';
import { getRecordingDefaultLayout } from '../../hooks/useRecordingDefaultLayout';
import { ConversationTabContext } from './ConversationTabContext';
import { ThreadNavigationContext } from './ThreadNavigationContext';

const VALID_TABS = ['thread', 'details', 'files', 'rca', 'relationships', 'release'] as const;
type TabType = (typeof VALID_TABS)[number];
type UnderTicketTabType = 'replies' | 'rca';

interface ThreadMessagesProps {
  channelId?: string;
  conversationId?: string;
  ticketId?: string | null;
  onClose?: () => void;
  showHeader?: boolean;
  underTicketView?: boolean;
  simpleView?: boolean;
  hideHeader?: boolean;
  onSummaryClick?: () => void;
  threadMessages?: QueryResultType<typeof queries.conversationMessagesV2>;
  disableAskAI?: boolean;
  previewCardMode?: boolean;
  conversationParticipant?: { lastReadAt?: number | null };
  hideTabBar?: boolean;
  /** Scroll to and highlight this specific message on mount. Used by search screen sidebar to bypass URL-hash navigation. */
  matchedMessageId?: string | null;
  /** Show a clickable channel name badge next to the heading. Used by the search results sidebar. */
  showChannelLink?: boolean;
  /** Custom click handler for the channel name badge. Defaults to opening the thread in-channel. */
  onChannelLinkClick?: () => void;
  skipInputAutoFocus?: boolean;
  /** Overrides what the header's Ask AI button does. Defaults to opening the
   *  panel on this thread; hosts with their own agent session (e.g. Desk's
   *  draft agent) pass their own opener. */
  onAskAI?: (threadInfo?: ThreadInfo) => void;
  /** Overrides the bubbles' default profile navigation (pass a noop to disable it, e.g. SDLC panels). */
  onUserClick?: ((userId: string) => void) | undefined;
  /** Forces the initial active tab, overriding the ?selectedTab URL param. Used by modal hosts to avoid inheriting the outer page's tab state. */
  defaultTab?: TabType;
  headerActionsContainer?: HTMLElement | null;
  tabbedView?: boolean;
  /** Opened from a Channels desk ticket: messages and details only, no thread actions, composer at the bottom. */
  deskView?: boolean;
}

export const ThreadMessages = ({
  channelId: propChannelId,
  conversationId: propConversationId,
  ticketId: propTicketId,
  onClose,
  showHeader = false,
  underTicketView = false,
  simpleView = false,
  hideHeader = false,
  threadMessages: propThreadMessages,
  disableAskAI,
  previewCardMode = false,
  conversationParticipant: propConversationParticipant,
  hideTabBar = false,
  matchedMessageId,
  showChannelLink = false,
  onChannelLinkClick,
  skipInputAutoFocus: propSkipInputAutoFocus = false,
  onAskAI,
  onUserClick,
  defaultTab,
  headerActionsContainer,
  tabbedView = false,
  deskView = false,
}: ThreadMessagesProps = {}): ReactElement => {
  const {
    channelId: paramChannelId,
    conversationId: paramConversationId,
    ticketId: paramTicketId,
  } = useParams<{
    channelId?: string;
    conversationId?: string;
    ticketId?: string;
  }>();

  const { isMobile } = usePlatform();
  const isInPanelWebview = useIsInPanelWebview();
  const { baseRoute, buildChannelRoute } = useRouteContext();

  const currentUser = useSelf();
  const shareableOrigin = useShareableOrigin();

  const outletContext = useOutletContext<{ onClose?: () => void } | null>();
  const threadNavigation = useContext(ThreadNavigationContext);
  const resolvedOnClose = onClose ?? outletContext?.onClose;

  // Restore Electron window dragging on the thread header — but ONLY when this is the
  // real thread panel (route-mounted or ChatView split view). Those sites pass no
  // `onClose` prop (they derive it from the outlet context), whereas the search/call
  // sidebars pass an explicit `onClose` and preview cards pass `previewCardMode`; those
  // must never move the OS window. Attachment/citation/ticket modals suppress this
  // header entirely (hideHeader / underTicketView), so they are excluded already.
  const isDraggableThreadPanel = onClose === undefined && !previewCardMode;

  const channelId = propChannelId || paramChannelId;
  const conversationId = propConversationId || paramConversationId;
  const ticketId = propTicketId !== undefined ? propTicketId || undefined : paramTicketId;
  const messageLoadStartTimeRef = useRef<number | null>(null);

  // Track derived values from ticket
  const [derivedConversationId, setDerivedConversationId] = useState(conversationId || '');
  const [derivedChannelId, setDerivedChannelId] = useState(channelId || '');

  const [searchParams, setSearchParams] = useSearchParams();
  const selectedTabParam = searchParams.get('selectedTab');
  const selectedTab: TabType =
    defaultTab ??
    (VALID_TABS.includes(selectedTabParam as TabType) ? (selectedTabParam as TabType) : 'thread');

  const isFocusedThread = searchParams.get('focusThread') === '1';
  const skipInputAutoFocus = propSkipInputAutoFocus || searchParams.get('nofocus') === '1';

  // The initial visible-channel cache excludes closed DMs. Query the specific
  // channel as a fallback so a subscribed thread in a closed DM is not treated
  // as proof that the user is a non-member.
  const participationStatus = useChannelParticipation(derivedChannelId);
  const isMember = !!participationStatus;

  // Single enriched query: replaces getConversationById + ticketById + conversationMessagesV2
  // (4 pipelines → 1 pipeline, 178ms → 44ms hydration)
  const threadConversationQuery = useMemo(
    () =>
      queries.threadConversationV2({
        conversationId: derivedConversationId || ' ',
        // While membership is unresolved, omit isMember instead of passing
        // false. The general ACL can then check channel_participants directly;
        // passing false would reject a private DM before status hydration.
        ...(derivedChannelId
          ? {
              channelId: derivedChannelId,
              ...(isMember ? { isMember: true } : {}),
            }
          : {}),
      }),
    [derivedConversationId, derivedChannelId, isMember],
  );
  const [conversation, conversationDetails] = useCachedQuery(threadConversationQuery, {
    enabled: !!derivedConversationId,
  });

  // Participant comes from the combined threadConversation query or from prop (batch fetch in UserThreads)
  const conversationParticipant = useMemo(() => {
    const source =
      propConversationParticipant !== undefined
        ? propConversationParticipant
        : conversation?.participants;

    if (!source) {
      return { lastReadAt: 0 };
    }

    if (source.lastReadAt === null || source.lastReadAt === undefined) {
      return { ...source, lastReadAt: 0 };
    }

    return source;
  }, [propConversationParticipant, conversation?.participants]);

  const isThreadParticipant = useMemo(() => {
    const source =
      propConversationParticipant !== undefined
        ? propConversationParticipant
        : conversation?.participants;
    return !!source;
  }, [propConversationParticipant, conversation?.participants]);

  const ticket = useMemo(() => parseTicketMd(conversation?.ticket_md), [conversation?.ticket_md]);
  const derivedTicketId = ticketId || conversation?.ticketId || '';

  const [threadSubTicketMappings] = useCachedQuery(
    queries.subTicketsForTicket({ ticketId: derivedTicketId }),
    { enabled: !!derivedTicketId },
  );
  const spawnedTicketMessageIds = useMemo(() => {
    const ids = new Set<string>();
    for (const mapping of threadSubTicketMappings ?? []) {
      const sourceMessageId = mapping.subTicket?.mappedTicket?.messageId;
      if (sourceMessageId) ids.add(sourceMessageId);
    }
    return ids;
  }, [threadSubTicketMappings]);

  // Update derived values when props/params change OR when conversation loads
  useEffect(() => {
    if (conversationId) {
      setDerivedConversationId(conversationId);
    } else if (conversation?.conversationId) {
      setDerivedConversationId(conversation.conversationId);
    }

    if (channelId) {
      setDerivedChannelId(channelId);
    } else if (conversation?.channelId) {
      setDerivedChannelId(conversation.channelId);
    }
  }, [conversationId, channelId, conversation]);

  // Messages come from the enriched conversation query; initialMessage = messages[0]
  // Spread to mutable array since ThreadList expects mutable type
  const queriedMessages = useMemo(
    () => (conversation?.messages ? [...conversation.messages] : undefined),
    [conversation?.messages],
  );
  const queryDetails = conversationDetails;

  // Ephemeral cards (chat.postEphemeral) posted into this thread. They are real
  // messages to render but have no Zero row behind them and never will — nothing
  // is stored, so they disappear on reload.
  const ephemeralThreadMessages = useEphemeralThreadMessages(derivedConversationId);

  // Replies the server has not confirmed yet. A failed send has had its
  // optimistic Zero row rolled back, so the pending entry is the only thing
  // keeping the message on screen — mirrors useThreadMessagesImpl in
  // @xyne/shared and ChatListV4's channel-side overlay.
  const pendingReplies = usePendingForThread(derivedConversationId ?? '');

  // Use pre-fetched messages if provided, otherwise use queried
  const messages = useMemo(() => {
    const base = propThreadMessages ?? queriedMessages ?? [];
    // Appended, not merged by timestamp: they arrive live, so they are always the
    // newest thing in the thread at the moment they show up.
    const withEphemeral =
      ephemeralThreadMessages.length === 0
        ? base
        : [...base, ...(ephemeralThreadMessages as typeof base)];
    if (pendingReplies.length === 0) return withEphemeral;
    // A pending row SHADOWS its Zero counterpart by messageId rather than
    // appending, so an in-flight reply is not rendered twice.
    const pendingIds = new Set(pendingReplies.map(entry => entry.messageId));
    const confirmed = withEphemeral.filter(m => !pendingIds.has(m.messageId));
    const pendingRows = [...pendingReplies]
      .sort((a, b) => a.timestamp - b.timestamp)
      .map(buildPendingThreadMessage);
    return [...confirmed, ...(pendingRows as unknown as typeof withEphemeral)];
  }, [propThreadMessages, queriedMessages, ephemeralThreadMessages, pendingReplies]);
  const messagesDetails = propThreadMessages ? { type: 'complete' as const } : queryDetails;
  const isMessagesLoaded = messagesDetails.type === 'complete' || messagesDetails.type === 'error';

  const threadParticipantIds = useMemo(() => {
    const set = new Set<string>();
    for (const m of messages) {
      if (m.senderId) set.add(m.senderId);
    }
    return set;
  }, [messages]);
  const assist = useThreadAssist(
    derivedConversationId,
    currentUser?.id,
    messages,
    conversationParticipant.lastReadAt ?? 0,
    isMessagesLoaded,
    isThreadParticipant,
  );
  const [isScheduleCallModalOpen, setIsScheduleCallModalOpen] = useState(false);
  const channel = useChannel(derivedChannelId);
  const { hasBoards: channelHasBoards } = useChannelHasBoards(
    channel?.scopeType === ChannelScopeType.DEFAULT ? derivedChannelId : undefined,
  );
  const { displayName: channelDisplayName } = useChannelDisplayName(channel, currentUser?.id ?? '');
  const isDmThread =
    channel?.scopeType === ChannelScopeType.DM || channel?.scopeType === ChannelScopeType.GROUP_DM;
  const isPrivateChannel = !isDmThread && channel?.visibility === ChannelVisibility.PRIVATE;

  // Tab state - default to 'details' when opening from a ticket card
  const [activeTab, setActiveTab] = useState<TabType>(selectedTab);
  // On a desk ticket, the thread's ticket card opens its Details tab here.
  const deskNavigation = useMemo(
    () => ({ ...threadNavigation, openTicket: () => setActiveTab('details') }),
    [threadNavigation],
  );

  // Sync activeTab with URL query param when it changes
  useEffect(() => {
    setActiveTab(selectedTab);
  }, [selectedTab]);

  // Tab state for underTicketView mode
  const [underTicketActiveTab, setUnderTicketActiveTab] = useState<UnderTicketTabType>('replies');

  // Context selection state
  const [isContextMenuOpen, setIsContextMenuOpen] = useState(false);
  const [contextItems, setContextItems] = useState<ContextItem[]>([]);

  const handleAddContextClick = (): void => {
    logger.info(Event.THREAD_CONTEXT_BUTTON_CLICKED, {
      conversationId: derivedConversationId,
      userId: currentUser?.id,
    });
    setIsContextMenuOpen(true);
  };

  const handleContextItemToggle = (item: ContextItem): void => {
    setContextItems(prev =>
      prev.some(c => c.id === item.id) ? prev.filter(c => c.id !== item.id) : [...prev, item],
    );
  };

  const buildContextMessage = (): string => {
    const typeLabels: Record<string, string> = {
      channel: 'Channels',
      conversation: 'Messages',
      ticket: 'Tickets',
      attachment: 'Attachments',
      user: 'Users',
    };

    const groups = new Map<string, ContextItem[]>();
    for (const item of contextItems) {
      const list = groups.get(item.type) ?? [];
      list.push(item);
      groups.set(item.type, list);
    }

    const parts: string[] = ['<strong>Relevant Contexts:</strong>'];
    for (const [type, items] of groups) {
      const label = typeLabels[type] ?? type;
      const links = items
        .map(
          (item, i) => `&nbsp;&nbsp;&nbsp;&nbsp;${i + 1}. <a href="${item.url}">${item.title}</a>`,
        )
        .join('<br>');
      parts.push(`<strong>${label}:</strong><br>${links}`);
    }

    return parts.join('<br>');
  };
  // Call participants modal state
  const [showParticipantsModal, setShowParticipantsModal] = useState(false);

  // Global recording status — used to guard the thread "Take notes" button
  // against starting a second recording while one is already in progress.
  const recordingStatus = useRecordingStore(ctx => ctx.status);

  // Navigation for thread summary
  const navigate = useNavigate();
  const location = useLocation();

  const handleTwinPosted = useCallback(
    (target: PostedTarget | null) => {
      if (!target?.channelId) return;
      const sameThread =
        target.channelId === derivedChannelId &&
        (target.conversationId ?? '') === (derivedConversationId ?? '');
      if (sameThread) return;
      const path = target.conversationId
        ? `${baseRoute}/${target.channelId}/${target.conversationId}#origin=${target.conversationId}`
        : `${baseRoute}/${target.channelId}`;
      void navigate(path);
    },
    [navigate, baseRoute, derivedChannelId, derivedConversationId],
  );

  const [reasoningDraft, setReasoningDraft] = useState<TwinReplyDraftView | undefined>(undefined);

  const [twinEditDraftId, setTwinEditDraftId] = useState<string | null>(null);
  const editingTwinDraft = useMemo(
    () => assist.reply.drafts.find(d => d.id === twinEditDraftId) ?? null,
    [assist.reply.drafts, twinEditDraftId],
  );
  useEffect(() => {
    if (twinEditDraftId && !editingTwinDraft) setTwinEditDraftId(null);
  }, [twinEditDraftId, editingTwinDraft]);

  const exitTwinEdit = (): void => {
    setTwinEditDraftId(null);
  };

  const twinEditSession: TwinEditSession | undefined = editingTwinDraft
    ? {
        draftId: editingTwinDraft.id,
        message: editingTwinDraft.message ?? '',
        ...(editingTwinDraft.senderName ? { senderName: editingTwinDraft.senderName } : {}),
        onApprove: (editedText: string) => {
          void (async () => {
            try {
              const posted = await assist.reply.approve(
                editingTwinDraft.id,
                editedText || undefined,
              );
              exitTwinEdit();
              handleTwinPosted(posted);
            } catch {
              toast.error('Failed to send reply', {
                description: 'Your edit was kept — please try again.',
              });
            }
          })();
        },
      }
    : undefined;

  const messagesById = useMemo(() => {
    const map = new Map<string, { content?: unknown }>();
    for (const m of messages) map.set(m.messageId, m);
    return map;
  }, [messages]);

  const resolveTwinSource = useCallback(
    (draft: TwinReplyDraftView): TwinSourceInfo => {
      const srcId = draft.sourceMessageId;
      const srcMsg = srcId ? messagesById.get(srcId) : undefined;
      const rawContent = srcMsg && typeof srcMsg.content === 'string' ? srcMsg.content : undefined;
      let text: string | undefined;
      if (rawContent && typeof DOMParser !== 'undefined') {
        try {
          text =
            (
              new DOMParser().parseFromString(rawContent, 'text/html').body.textContent || ''
            ).trim() || undefined;
        } catch {
          text = undefined;
        }
      }
      const onJump =
        srcId && derivedConversationId
          ? () => {
              const el = document.getElementById(
                `thread-message-${derivedConversationId}-${srcId}`,
              );
              if (!el) return;
              el.scrollIntoView({ behavior: 'smooth', block: 'center' });
              el.animate(
                [{ backgroundColor: 'rgba(99,102,241,0.14)' }, { backgroundColor: 'transparent' }],
                { duration: 1400, easing: 'ease-out' },
              );
            }
          : undefined;
      return {
        ...(draft.senderId ? { userId: draft.senderId } : {}),
        ...(draft.senderName ? { name: draft.senderName } : {}),
        ...(text ? { text } : {}),
        ...(onJump ? { onJump } : {}),
      };
    },
    [messagesById, derivedConversationId],
  );

  const renderTwinDock = (attached: boolean) =>
    assist.available ? (
      <ThreadAssistDock
        key='twin-dock'
        hasRecap={assist.hasRecap}
        hasReply={assist.hasReply}
        tab={assist.tab}
        onTabChange={assist.setTab}
        collapsed={assist.collapsed}
        onToggleCollapse={assist.toggleCollapse}
        recap={assist.recap}
        reply={assist.reply}
        onPosted={handleTwinPosted}
        onReasoningOpenChange={(d: TwinReplyDraftView, open: boolean) =>
          setReasoningDraft(open ? d : undefined)
        }
        reasoningOpen={!!reasoningDraft}
        conversationId={derivedConversationId ?? ''}
        resolveSource={resolveTwinSource}
        attached={attached}
        {...(attached && { onBeginEdit: (d: TwinReplyDraftView) => setTwinEditDraftId(d.id) })}
        {...(attached && editingTwinDraft && { onEditBack: exitTwinEdit })}
      />
    ) : null;
  const twinDock = renderTwinDock(true);
  const twinDockCard = renderTwinDock(false);

  // Check if the route is /threads (with optional workspace prefix)
  const isThreadsRoute = location.pathname.endsWith('/chat/dir/threads');

  // Check if thread summary is currently active
  const isThreadSummaryActive = location.hash.startsWith('#thread-summary');

  // Drag and drop functionality
  const { dragAndDropAreaRef, inputRef, isDragging } = useDragAndDropAreaRef(derivedConversationId);

  useChannelSubscription(derivedChannelId, derivedConversationId ? [derivedConversationId] : []);
  useScope('thread', Boolean(derivedConversationId && derivedChannelId));

  useEffect(() => {
    // eslint-disable-next-line react-hooks/exhaustive-deps -- skipInputAutoFocus intentionally not in deps; the param can be stripped from the URL without re-firing
    if (previewCardMode || isMobile || skipInputAutoFocus || !derivedConversationId) return;

    const rafId = requestAnimationFrame(() => {
      const activeEl = document.activeElement;
      if (activeEl && activeEl.closest('input, textarea, [contenteditable="true"]')) return;
      inputRef.current?.focus();
    });

    return () => cancelAnimationFrame(rafId);
  }, [derivedConversationId, isMobile, previewCardMode]);

  // Track thread message loading performance
  useEffect(() => {
    if (messagesDetails.type === 'unknown') {
      messageLoadStartTimeRef.current = Date.now();
    } else if (messagesDetails.type === 'complete') {
      if (messageLoadStartTimeRef.current !== null) {
        const duration = Date.now() - messageLoadStartTimeRef.current;
        logger.info(Event.THREAD_MESSAGES_LOADED, {
          source: 'ThreadPannel',
          message: 'Thread messages loaded',
          durationMs: duration,
          url: window.location.href,
        });

        safeRecordMetric(() => {
          dataLoadDuration.record(duration, {
            source: 'ThreadPannel',
            event: Event.THREAD_MESSAGES_LOADED,
            platform: logger.platformName,
          });
        });

        messageLoadStartTimeRef.current = null;
      }
    } else if (messagesDetails.type === 'error') {
      if (messageLoadStartTimeRef.current !== null) {
        const duration = Date.now() - messageLoadStartTimeRef.current;
        logger.info(Event.THREAD_MESSAGES_LOADED, {
          source: 'ThreadPannel',
          message: 'Thread messages load failed',
          durationMs: duration,
          url: window.location.href,
        });

        safeRecordMetric(() => {
          dataLoadDuration.record(duration, {
            source: 'ThreadPannel',
            event: Event.THREAD_MESSAGES_LOADED,
            platform: logger.platformName,
          });
        });

        messageLoadStartTimeRef.current = null;
      }
    } else {
      messageLoadStartTimeRef.current = null;
    }
  }, [messagesDetails.type, derivedConversationId, messages]);

  const isUserMember = isMember;
  const isDmReadOnly = useIsDmReadOnly(derivedChannelId);

  const zero = useZero();
  const exportUsers = useUsersById();
  const [isExportingMarkdown, setIsExportingMarkdown] = useState(false);
  const handleDownloadMarkdown = async (): Promise<void> => {
    if (!derivedConversationId || isExportingMarkdown) return;
    setIsExportingMarkdown(true);
    try {
      // Preview props can contain a subset; export a complete authorized snapshot.
      const thread = await zero.run(threadConversationQuery, { type: 'complete' });
      if (!thread) throw new Error('Thread unavailable');
      const initialMessage = thread.messages.find(
        message =>
          message.messageId === thread.initialMessageId && message.isSent && !message.isDeleted,
      );
      const title = getThreadExportTitle(
        initialMessage,
        channelDisplayName,
        discussionTitleOf(initialMessage?.content ?? ''),
      );
      const senderNames = await resolveThreadSenderNames({
        messages: thread.messages,
        cachedUsers: exportUsers,
        lookupUser: userId => zero.run(queries.getUserById({ userId }), { type: 'complete' }),
        maskEmailForOthers: zero.context.role === 'COMMUNITY_MEMBER',
        selfId: zero.userID ?? '',
      });
      const markdown = formatThreadMarkdown({
        title,
        channel: channelDisplayName || 'Channel',
        url: `${shareableOrigin}/chat/dir/${thread.channelId}/${thread.conversationId}`,
        messages: thread.messages,
        senderName: id => senderNames.get(id) ?? 'Unknown',
      });
      await downloadThreadMarkdown(title, markdown);
    } catch {
      toast.error('Failed to download thread', { description: 'Please try again.' });
    } finally {
      setIsExportingMarkdown(false);
    }
  };
  const markdownExportMenuItem = (
    <DropdownMenuItem
      className='gap-2'
      disabled={!conversation || conversationDetails.type !== 'complete' || isExportingMarkdown}
      onSelect={() => {
        void handleDownloadMarkdown();
      }}
      data-testid='thread-download-markdown'
    >
      <Download size={16} className='shrink-0' />
      <span>{isExportingMarkdown ? 'Downloading…' : 'Download as Markdown'}</span>
    </DropdownMenuItem>
  );

  // Own skipMarkAsRead ref for thread — independent of channel's skipMarkAsRead in ConversationPanelV2
  const skipMarkAsReadThreadRef = useRef(false);
  const setSkipMarkAsReadThread = useCallback((skip: boolean) => {
    skipMarkAsReadThreadRef.current = skip;
  }, []);

  const conversationTabContextValue = useMemo(
    () => ({
      setActiveTab: (): void => undefined,
      setSkipMarkAsRead: setSkipMarkAsReadThread,
      skipMarkAsReadRef: skipMarkAsReadThreadRef,
      // Read by the thread's first message, which can be turned into a ticket.
      channelHasBoards,
    }),
    [setSkipMarkAsReadThread, channelHasBoards],
  );

  // Full-page search covering the thread counts as leaving it (markWhenLeft), so replies that
  // arrive while the user searches stay unread. The skip flags hold until unmount: a cover is not
  // the end of the thread's skip. The Activity flag is app-wide and goes to the first thread that
  // reads it, so this one takes it as it leaves — a thread opened meanwhile (full page's side
  // panel) neither sees nor uses it up.
  const coverage = usePageCoverage();
  const activitySkipRef = useRef(false);
  useEffect(() => {
    const stopWatching = markWhenLeft(coverage, () => {
      if (activitySkipMarkAsReadThreadRef.current) {
        activitySkipMarkAsReadThreadRef.current = false;
        activitySkipRef.current = true;
      }
      if (skipMarkAsReadThreadRef?.current || activitySkipRef.current) return;
      if (derivedConversationId) {
        const draft = getDraft(derivedChannelId, derivedConversationId);
        void zero.mutate(
          mutators.activities.markThreadActivitiesAsReadV2({
            conversationId: derivedConversationId,
            draftMessage: draft || '',
            draftMessageId: uuidv4(),
            timestamp: Date.now(),
            participantId: uuidv4(),
          }),
        );
      }
    });
    return () => {
      stopWatching();
      skipMarkAsReadThreadRef.current = false;
      activitySkipRef.current = false;
    };
  }, [derivedConversationId, coverage]);

  // Check if this is a ticket thread
  const isTicketThread = useMemo(() => {
    if (!conversation?.metadata) return false;
    const metadata = conversation.metadata as { ticketId?: string };
    return metadata.ticketId !== undefined;
  }, [conversation]);

  const handleContextConfirm = (): void => {
    if (contextItems.length === 0 || !derivedConversationId) return;
    const content = buildContextMessage();
    logger.info(Event.THREAD_CONTEXT_SUBMITTED, {
      conversationId: derivedConversationId,
      itemCount: contextItems.length,
      types: [...new Set(contextItems.map(i => i.type))],
      userId: currentUser?.id,
    });
    const ts = Date.now();
    void zero.mutate(
      mutators.messages.send({
        conversationId: derivedConversationId,
        // Trimmed here: the server stores the content as received (it may be encrypted).
        content: content.trim(),
        type: MessageType.USER,
        showInChannel: false,
        timestamp: ts,
        messageId: uuidv4(),
        // Explicitly none. Omitting this drops the mutator into its legacy
        // draft-scan, which would claim whatever the user has attached in this
        // thread's composer onto this context summary.
        attachmentIds: [],
      }),
    );
    // Sender has implicitly read up to their own message
    setThreadLastRead(derivedConversationId, ts);
    setContextItems([]);
    setIsContextMenuOpen(false);
  };

  const hasActiveCallForConversation = useMemo(() => {
    return !!conversation?.callId;
  }, [conversation?.callId]);

  // Create thread info for XyneAI context
  const initialMessage = conversation?.messages?.[0] ?? null;
  const initialMessageContent =
    typeof initialMessage?.content === 'string' ? initialMessage.content : '';
  const discussionTitle = useMemo(
    () => discussionTitleOf(initialMessageContent),
    [initialMessageContent],
  );
  const customTitle = useMemo(() => {
    const title = conversation?.title?.trim() ?? '';
    return title && !isUndecryptableMessage(title) ? title : '';
  }, [conversation?.title]);
  const canRenameThread = isMember && !!conversation && !conversation.ticketId && !isTicketThread;
  useThreadArtifacts(conversation?.conversationId, conversation?.lastAgentActivityAt);
  const threadArtifactsPane = useThreadArtifactsPane(conversation?.conversationId);
  const initialMessageSender = useUser(initialMessage?.senderId || '');
  // Disabled (LLM)
  // const setThreadTypes = useSetThreadTypes(derivedConversationId);
  // const { showThreadTags } = useShowThreadTags();
  const askAIAvailable = useAskAIAvailable();
  // Which tag's evidence is on screen. Owned here because this component renders both the
  // chips and the message list; cleared on thread change so it never leaks across threads.
  const [inspectedTag, setInspectedTag] = useState<string | null>(null);
  useEffect(() => setInspectedTag(null), [derivedConversationId]);

  const threadInfo: ThreadInfo | null = useMemo(() => {
    if (!derivedConversationId || !initialMessage) return null;

    const senderName: string = String(initialMessageSender?.name || 'Unknown');
    const contentStr: string =
      typeof initialMessage.content === 'string' ? initialMessage.content : '';
    // Message content is stored as HTML — slicing it raw leaks tags (and can cut
    // mid-tag) into the Ask AI context pill label.
    const previewText: string = htmlToPlainText(contentStr).slice(0, 100);

    return {
      conversationId: derivedConversationId,
      ...(derivedChannelId && { channelId: derivedChannelId }),
      senderName,
      previewText,
      ...(initialMessage.senderId && { senderId: initialMessage.senderId }),
      ...(initialMessage.messageId && { messageId: initialMessage.messageId }),
      // Opened from the thread panel header — the context is the thread itself,
      // so the pill should navigate back into it.
      isThreadMessage: true,
    };
  }, [derivedConversationId, derivedChannelId, initialMessage, initialMessageSender]);

  // Check if any message has a ticketId in metadata
  const hasTicketInMessages = useMemo(() => {
    if (!messages || messages.length === 0) return false;
    return messages.some(msg => {
      const metadata = msg.metadata as { ticketId?: string } | null;
      return metadata?.ticketId !== undefined;
    });
  }, [messages]);

  // Prepare messages with date separators for ticket threads
  const messagesWithSeparators = useMemo(() => {
    if (isTicketThread || ticketId) {
      return insertDateSeparatorsForThreadMessages(messages);
    }
    return undefined;
  }, [messages, isTicketThread, ticketId]);

  // Fetch ticket attachments if this is a ticket thread
  // Memoized query request — same per-render AST/hash churn as threadConversationQuery.
  const ticketAttachmentsQuery = useMemo(
    () => queries.attachmentsByTicket({ ticketId: derivedTicketId }),
    [derivedTicketId],
  );
  const [ticketAttachments] = useCachedQuery(ticketAttachmentsQuery, {
    enabled: !!derivedTicketId,
  });

  // Get all attachments with their parent messages
  // For tickets, use ticket attachments. For regular conversations, use message attachments
  const files = useMemo(() => {
    // If this is a ticket, use ticket attachments
    if (derivedTicketId && ticketAttachments) {
      return ticketAttachments.map(att => ({
        attachment: att,
        message: null, // Ticket attachments don't have an associated message
      }));
    }

    // Otherwise, use message attachments (for regular conversations)
    if (!messages) return [];
    return messages
      .flatMap(msg => {
        if (!msg.hasAttachment || !msg.attachments || msg.attachments.length === 0) {
          return [];
        }
        return msg.attachments.map(att => ({
          message: msg,
          attachment: att,
        }));
      })
      .filter(item => !!item.attachment);
  }, [messages, derivedTicketId, ticketAttachments]);

  const fileAttachments = useMemo(() => files.map(f => f.attachment), [files]);

  // Build tabs array - exclude Details tab when ticketId is present
  const isFixTicket = ticket?.ticketType === BaseTicketType.Fix;

  // A dev ticket picked up by a release has ART rows; that gates the Release tab.
  const { isReleaseDevTicket } = useReleaseForDevTicket(derivedTicketId);

  // Support URL-driven tab selection for the compact side panel mode as well.
  useEffect(() => {
    if (!underTicketView) return;
    if (hideTabBar) {
      setUnderTicketActiveTab('replies');
      return;
    }

    if (selectedTab === 'rca' && isFixTicket) {
      setUnderTicketActiveTab('rca');
      return;
    }
    setUnderTicketActiveTab('replies');
  }, [underTicketView, selectedTab, isFixTicket, hideTabBar]);

  const showRelationshipsTab = Boolean(derivedTicketId);
  // The panel is reused across threads, so this tab can vanish while still selected.
  // A tab can be selected and then vanish, because the panel is reused across
  // threads: subtickets when the channel type changes, release when the next
  // ticket isn't in a release, and details/rca when the next thread has no
  // ticket. All leave the strip with nothing selected and an empty body, so they
  // fall back to the one tab every thread has.
  const ticketOnlyTab = activeTab === 'details' || activeTab === 'rca' || activeTab === 'release';
  const currentTab =
    (!showRelationshipsTab && activeTab === 'relationships') ||
    (!isReleaseDevTicket && activeTab === 'release') ||
    (!derivedTicketId && ticketOnlyTab)
      ? 'thread'
      : activeTab;

  const tabs = useMemo(() => {
    const allTabs = [
      { value: 'thread' as const, label: 'Messages', icon: <ChatDefault size={14} /> },
      { value: 'details' as const, label: 'Details', icon: <TicketToken size={14} /> },
      {
        value: 'files' as const,
        label: 'Files',
        count: files.length,
        icon: <FolderDefault size={14} />,
      },
      ...(showRelationshipsTab
        ? [
            {
              value: 'relationships' as const,
              label: 'Relationships',
              icon: <GitBranch size={14} />,
            },
          ]
        : []),
      ...(isFixTicket
        ? [{ value: 'rca' as const, label: 'RCA', icon: <ClipboardCheckIcon size={14} /> }]
        : []),
      ...(isReleaseDevTicket
        ? [{ value: 'release' as const, label: 'Release', icon: <TicketToken size={14} /> }]
        : []),
    ];

    // Filter out Details tab when ticketId doesn't exist
    const visibleTabs = !derivedTicketId ? allTabs.filter(tab => tab.value !== 'details') : allTabs;
    return deskView
      ? visibleTabs.filter(tab => tab.value === 'thread' || tab.value === 'details')
      : visibleTabs;
  }, [
    deskView,
    files.length,
    ticketId,
    derivedTicketId,
    isFixTicket,
    showRelationshipsTab,
    isReleaseDevTicket,
  ]);

  const handleInitiateCall = (): void => {
    setShowParticipantsModal(true);
  };

  // Starts a headless (note-taker) recording anchored to this thread: posts
  // one anchor message into the thread now and connects the mic in the
  // background via the recording store directly (no navigation) — the user
  // stays in the thread and can open /recordings/:callId later from the
  // message that appears, or from the sidebar, whenever they want.
  const handleStartRecordingFromThread = (): void => {
    if (!derivedConversationId || !derivedChannelId) return;
    if (recordingStatus !== 'idle' && recordingStatus !== 'error') {
      toast.info('A recording is already in progress');
      return;
    }
    sendRecordingEvent({ type: 'clearTranscripts' });
    sendRecordingEvent({
      type: 'startRecording',
      defaultLayout: getRecordingDefaultLayout(),
      conversationId: derivedConversationId,
      channelId: derivedChannelId,
    });
    toast.success('Recording started', {
      description: 'Taking notes in the background \u2014 open Recordings anytime to view it live.',
    });
  };

  const handleCloseTicketDetailsThread = (): void => {
    if (isStandaloneWindow()) {
      window.close();
      return;
    }

    const navState = location.state as {
      fromMyTickets?: boolean;
      fromActivity?: boolean;
      fromTable?: boolean;
      returnToUrl?: string;
      activeTab?: string;
    } | null;

    // Check if user came from activity, tickets table, tickets tab, or has a return URL
    const fromActivity = navState?.fromActivity || location.pathname.startsWith('/chat/activity/');
    const fromTable = navState?.fromTable;
    const isFromTickets =
      location.search.includes('tab=tickets') && location.search.includes('ticketId');
    const returnToUrl = navState?.returnToUrl;

    if (isMobile) {
      if (returnToUrl) {
        // Use the return URL if provided
        void navigate(returnToUrl, { replace: true });
      } else if (fromActivity) {
        // Navigate back to activity tab
        void navigate('/chat/activity', { replace: true });
      } else if (fromTable || isFromTickets) {
        // Navigate to tickets tab if coming from tickets/table
        void navigate(buildChannelRoute(derivedChannelId, { tab: 'tickets' }), {
          replace: true,
        });
      } else {
        // Navigate to channel (messages tab)
        void navigate(`${baseRoute}/${derivedChannelId}`, { replace: true });
      }
    } else {
      // Navigate to channel (messages tab)
      void navigate(`${baseRoute}/${derivedChannelId}`, { replace: isMobile });
    }
  };

  // From a focused thread, load the full channel (with this thread still open).
  // Drops focusThread but preserves the origin/messageId hash so the channel list
  // anchors to the right message.
  const handleOpenInChannel = (): void => {
    const params = new URLSearchParams(location.search);
    params.delete('focusThread');
    const qs = params.toString();
    void navigate(
      `${baseRoute}/${derivedChannelId}/${derivedConversationId}${qs ? `?${qs}` : ''}${location.hash}`,
    );
  };

  const canToggleThreadLayout =
    !propConversationId &&
    !!paramChannelId &&
    !!paramConversationId &&
    !paramTicketId &&
    !simpleView &&
    !isMobile &&
    !isStandaloneWindow();

  const handleOpenFullWidth = (): void => {
    const params = new URLSearchParams(location.search);
    params.set('focusThread', '1');
    void navigate(`${location.pathname}?${params.toString()}${location.hash}`);
  };

  const panelRequest = threadArtifactsPane.panelRequest;
  const threadConversationId = conversation?.conversationId;
  useEffect(() => {
    if (panelRequest === null || !threadConversationId) return;
    consumeThreadPanelRequest(threadConversationId, panelRequest);
    if (!canToggleThreadLayout || isFocusedThread) return;
    const params = new URLSearchParams(location.search);
    params.set('focusThread', '1');
    void navigate(`${location.pathname}?${params.toString()}${location.hash}`);
  }, [
    panelRequest,
    threadConversationId,
    canToggleThreadLayout,
    isFocusedThread,
    location.pathname,
    location.search,
    location.hash,
    navigate,
  ]);

  const showArtifactsButton =
    canToggleThreadLayout &&
    (threadArtifactsPane.artifactCount > 0 ||
      threadArtifactsPane.hasLinks ||
      threadArtifactsPane.loadFailed);
  const artifactsCountLabel =
    threadArtifactsPane.loadFailed || threadArtifactsPane.artifactCount === 0
      ? ''
      : ` (${threadArtifactsPane.artifactCount})`;
  const artifactsPaneShown = isFocusedThread && threadArtifactsPane.isOpen;

  const handleArtifactsClick = (): void => {
    if (isFocusedThread) {
      threadArtifactsPane.toggle();
      return;
    }
    threadArtifactsPane.open();
    handleOpenFullWidth();
  };

  // Icon actions sit muted at rest and come up to full strength on hover —
  // matches ConversationHeader's action row.
  const actionIconClass = 'text-muted-foreground hover:text-foreground';

  const showBreadcrumb = (isFocusedThread || showChannelLink) && !isStandaloneWindow() && !!channel;
  const focusedChannelBreadcrumb = showBreadcrumb ? (
    <Tooltip content={`Open ${isDmThread || isPrivateChannel ? '' : '#'}${channelDisplayName}`}>
      <button
        type='button'
        onClick={onChannelLinkClick ?? handleOpenInChannel}
        aria-label={`Open ${channelDisplayName}`}
        data-track-category='THREAD_PANEL'
        data-track-name='OPEN_IN_CHANNEL_FROM_FOCUS'
        className='group/chan flex min-w-0 shrink-[4] items-center gap-1 max-w-[180px] rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
        style={APP_NO_DRAG_STYLE}
      >
        {!isDmThread &&
          (isPrivateChannel ? (
            <Lock
              data-testid='thread-breadcrumb-private-icon'
              className='size-3.5 shrink-0 opacity-60 transition-opacity group-hover/chan:opacity-100'
            />
          ) : (
            <Hash
              data-testid='thread-breadcrumb-public-icon'
              className='size-3.5 shrink-0 opacity-60 transition-opacity group-hover/chan:opacity-100'
            />
          ))}
        <span className='truncate text-sm font-medium group-hover/chan:underline'>
          {channelDisplayName}
        </span>
      </button>
    </Tooltip>
  ) : null;

  const openTicketDetailsExpandedView = (): void => {
    if (!ticket?.channelId || !ticket.conversationId) return;

    if (threadNavigation.openTicket) {
      threadNavigation.openTicket(ticket.id);
      return;
    }

    // An SDLC ticket has its own page under the hub, not a panel over the chat channel.
    if (channel?.type === ChannelType.SDLC) {
      standaloneNavigate(navigate, `/sdlc/${ticket.channelId}/tickets/${ticket.id}`, {
        state: { activeTab },
      });
      return;
    }

    standaloneNavigate(
      navigate,
      buildChannelRoute(ticket.channelId, {
        tab: 'tickets',
        ticketId: ticket.id,
        conversationId: ticket.conversationId,
      }),
      { state: { activeTab } },
    );
  };
  const openInNewWindow = (): void => {
    const newWindow = window.open(
      `/newWindow/chat/dir/${derivedChannelId}/${derivedConversationId}`,
      '_blank',
    );
    if (!newWindow) {
      logger.warn(Event.FRONTEND_ERROR, {
        type: 'migrated_console_warn',
        message: String('Failed to open new window - popup may be blocked'),
      });
    } else {
      newWindow.focus();
    }
  };

  const handleCopyTicketId = () => {
    if (!ticket?.xyneId) return;
    void navigator.clipboard.writeText(ticket.xyneId);
    toast.success('Copied', {
      description: 'Ticket ID copied to clipboard',
      duration: 2000,
    });
  };

  const handleCopyTicketViewLink = () => {
    if (!ticket?.channelId || !ticket.conversationId) return;

    // Use shareable origin from environment variable
    const minimizedTicketViewRoute = `${shareableOrigin}/chat/dir/${ticket.channelId}/${ticket.conversationId}/${ticket.id}?selectedTab=details`;
    void navigator.clipboard.writeText(minimizedTicketViewRoute);
    toast.success('Link copied', {
      description: 'Ticket link copied to clipboard',
      duration: 3000,
    });
  };

  // Early return for underTicketView mode - separate tab-based UI with Messages and RCA
  if (underTicketView) {
    return (
      <div
        className={`flex-1 h-full flex flex-col bg-background overflow-hidden relative ${
          isInPanelWebview ? '' : 'rounded-lg'
        }`}
        ref={dragAndDropAreaRef}
      >
        {/* Drag and Drop Overlay */}
        <DragAndDropOverlay isVisible={isDragging} />
        <Tabs.Root
          value={underTicketActiveTab}
          onValueChange={value => setUnderTicketActiveTab(value as UnderTicketTabType)}
          className='flex-1 flex flex-col h-full overflow-hidden'
        >
          {/* Tab Header */}
          {!hideTabBar && (
            <div className='w-full pl-2 pr-3 py-3 bg-background'>
              <div>
                <Tabs.List className='flex items-center justify-between'>
                  <div className='flex items-center gap-0.5 px-0.5'>
                    {/* Replies Tab */}
                    <Tabs.Trigger asChild value='replies'>
                      <button
                        className={cn(
                          'flex items-center justify-center gap-2 px-2.5 py-1.5 rounded-lg whitespace-nowrap transition-colors duration-100 cursor-pointer',
                          underTicketActiveTab === 'replies'
                            ? 'bg-muted text-foreground'
                            : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                        )}
                      >
                        <span className='shrink-0'>
                          <ChatDefault size={14} />
                        </span>
                        <span className='text-sm font-medium tracking-[-0.28px]'>Messages</span>
                      </button>
                    </Tabs.Trigger>

                    {/* RCA Tab */}
                    {isFixTicket && (
                      <Tabs.Trigger asChild value='rca'>
                        <button
                          className={cn(
                            'flex items-center justify-center gap-2 px-2.5 py-1.5 rounded-lg whitespace-nowrap transition-colors duration-100 cursor-pointer',
                            underTicketActiveTab === 'rca'
                              ? 'bg-muted text-foreground'
                              : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                          )}
                        >
                          <span className='shrink-0'>
                            <ClipboardCheckIcon size={14} />
                          </span>
                          <span className='text-sm font-medium tracking-[-0.28px]'>RCA</span>
                        </button>
                      </Tabs.Trigger>
                    )}
                  </div>
                  <div className='flex items-center gap-2'>
                    {!isDmReadOnly && (
                      <>
                        {/* Subscription Button */}
                        {derivedConversationId && (
                          <Tooltip content='Toggle notification subscription'>
                            <div className='flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-muted'>
                              <ConversationSubscription
                                conversationId={derivedConversationId}
                                {...(conversation && { conversation })}
                                variant='icon-only'
                                className='flex items-center justify-center'
                              />
                            </div>
                          </Tooltip>
                        )}
                        {/* Initiate Call Button */}
                        {derivedConversationId && (
                          <ThreadCallButton
                            onStartCall={handleInitiateCall}
                            onScheduleCall={() => setIsScheduleCallModalOpen(true)}
                            hasActiveCall={hasActiveCallForConversation}
                            trackCategory='THREAD_PANEL'
                            trackName='INITIATE_CALL_FROM_THREAD'
                            trackMetadata={{
                              channelId: channel?.id,
                              conversationId: derivedConversationId,
                            }}
                          />
                        )}
                        {/* Start Recording (Take Notes) Button */}
                        {derivedConversationId && (
                          <ThreadRecordingButton
                            onStartRecording={handleStartRecordingFromThread}
                            hasActiveRecording={
                              recordingStatus !== 'idle' && recordingStatus !== 'error'
                            }
                            trackCategory='THREAD_PANEL'
                            trackName='START_RECORDING_FROM_THREAD'
                            trackMetadata={{
                              channelId: channel?.id,
                              conversationId: derivedConversationId,
                            }}
                          />
                        )}
                      </>
                    )}
                  </div>
                </Tabs.List>
              </div>
            </div>
          )}

          {/* Replies Tab Content */}
          <Tabs.Content
            value='replies'
            className='flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden'
          >
            <ThreadList
              inspectedTag={inspectedTag}
              channelId={derivedChannelId || ''}
              conversationId={derivedConversationId || ''}
              threadMessages={messages}
              {...(onUserClick && { onUserClick })}
              initialScrollOffset={0}
              isTicketThread={false}
              channelScopeType={channel?.scopeType}
              conversation={conversation}
              enableCollapsing={previewCardMode}
              enableJumpFab={!previewCardMode}
              isMessagesLoaded={isMessagesLoaded}
              {...(disableAskAI !== undefined && { disableAskAI })}
              conversationParticipant={conversationParticipant}
            />

            {/* ChatInput at the bottom - only show if user is a member.
                Suppressed entirely in a deactivated 1:1 DM archive — the whole
                thread is read-only there. */}
            {isDmReadOnly ? null : isUserMember || channel?.isArchived ? (
              <div className='pb-3 bg-background shrink-0 px-(--composer-px) [--composer-px:0.75rem]'>
                <ChatInput
                  ref={inputRef}
                  channelId={derivedChannelId}
                  conversation={conversation ?? undefined}
                  placeholder='Reply to this thread...'
                  hasTicket={hasTicketInMessages}
                  threadParticipantIds={threadParticipantIds}
                  dockSlot={twinDock}
                  twinEdit={twinEditSession}
                />
              </div>
            ) : previewCardMode && assist.hasReply ? (
              <div className='px-4 pb-4 bg-background'>{twinDockCard}</div>
            ) : (
              <JoinChannel
                channelId={derivedChannelId}
                {...(channel?.name && { channelTitle: channel.name })}
              />
            )}
          </Tabs.Content>

          {/* RCA Tab Content */}
          {isFixTicket && (
            <Tabs.Content
              value='rca'
              className='flex-1 overflow-hidden bg-background data-[state=inactive]:hidden'
            >
              {derivedTicketId ? (
                <RCAPanelView ticketId={derivedTicketId} />
              ) : (
                <div className='flex flex-col items-center justify-center h-full text-muted-foreground'>
                  <ClipboardCheck size={48} className='mb-2 text-muted-foreground' />
                  <p>Ticket ID not found</p>
                </div>
              )}
            </Tabs.Content>
          )}
        </Tabs.Root>
        {/* Call Participants Selection Modal */}
        {derivedConversationId && (
          <CallParticipantsSelectionModal
            isOpen={showParticipantsModal}
            onClose={() => setShowParticipantsModal(false)}
            channelId={derivedChannelId}
            conversationId={derivedConversationId}
          />
        )}
      </div>
    );
  }

  const simpleViewHeaderActions = (
    <div className='flex items-center gap-1 shrink-0' style={APP_NO_DRAG_STYLE}>
      {/* Deactivated 1:1 DM archive: hide every header action (Ask AI, call,
          recording, create-ticket, three-dot menu). Only the Close (×) button
          below stays — it's navigation, not an action on the archive. */}
      {!isDmReadOnly && (
        <>
          {/* Ask AI */}
          {!isStandaloneWindow() && askAIAvailable && (
            <Tooltip content='Ask AI Conversation'>
              <Button
                aria-label='Ask AI Conversation'
                size='sm'
                variant='ghost'
                onClick={() => {
                  if (onAskAI) {
                    onAskAI(threadInfo ?? undefined);
                    return;
                  }
                  xyneAIActor.send({
                    type: 'OPEN',
                    trackSource: 'thread_panel',
                    channelId: derivedChannelId,
                    threadInfo,
                  });
                }}
                data-track-category='THREAD_PANEL'
                data-track-name='OPEN_XYNE_AI_FROM_THREAD'
                className='h-7 w-7 rounded-lg'
              >
                <XyneAIStar />
              </Button>
            </Tooltip>
          )}

          {/* Initiate Call Button */}
          {derivedConversationId && !channel?.isArchived && (
            <ThreadCallButton
              onStartCall={handleInitiateCall}
              onScheduleCall={() => setIsScheduleCallModalOpen(true)}
              hasActiveCall={hasActiveCallForConversation}
              trackCategory='THREAD_PANEL'
              trackName='INITIATE_CALL_FROM_THREAD'
              trackMetadata={{
                channelId: channel?.id,
                conversationId: derivedConversationId,
              }}
            />
          )}

          {/* Start Recording (Take Notes) Button */}
          {derivedConversationId && !channel?.isArchived && (
            <ThreadRecordingButton
              onStartRecording={handleStartRecordingFromThread}
              hasActiveRecording={recordingStatus !== 'idle' && recordingStatus !== 'error'}
              trackCategory='THREAD_PANEL'
              trackName='START_RECORDING_FROM_THREAD'
              trackMetadata={{
                channelId: channel?.id,
                conversationId: derivedConversationId,
              }}
            />
          )}

          {/* Overflow menu */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className={cn(
                  'flex items-center justify-center rounded-lg size-7 hover:bg-accent transition-colors shrink-0',
                  actionIconClass,
                )}
                title='More'
                aria-label='More'
                data-testid='thread-more-options-button'
              >
                <ThreeDotsMenuVertical size={16} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align='end'
              onCloseAutoFocus={e => e.preventDefault()}
              className='min-w-[180px]'
            >
              {markdownExportMenuItem}
              {/* A `thread` column, not a channel scrolled to a message — the same
              distinction Streams.types draws. Only offered once both ids are known,
              since a thread column is meaningless without the conversation it is a
              thread of. */}
              {derivedChannelId && derivedConversationId && (
                <AddToStreamMenuItem
                  source={{
                    kind: 'thread',
                    channelId: derivedChannelId,
                    conversationId: derivedConversationId,
                  }}
                />
              )}
              {derivedConversationId && (
                <DropdownMenuItem className='p-0' onSelect={e => e.preventDefault()}>
                  <ConversationSubscription
                    conversationId={derivedConversationId}
                    {...(conversation && { conversation })}
                    variant='dropdown'
                    menuOpen
                    className='px-2 py-1.5'
                  />
                </DropdownMenuItem>
              )}
              {/* Disabled (LLM) */}
              {/* {showThreadTags && !channel?.isArchived && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger
                    className='gap-2'
                    data-track-category='THREAD_PANEL'
                    data-track-name='OPEN_THREAD_TAG_MENU'
                  >
                    <TagIcon size={16} className='shrink-0' />
                    <span className='flex-1'>Thread tags</span>
                    <ChevronRight size={16} className='shrink-0 text-muted-foreground' />
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className='min-w-[220px]'>
                    <ThreadTagMenuItems
                      applied={parseThreadTypes(conversation?.threadType)}
                      onToggle={name => {
                        const applied = parseThreadTypes(conversation?.threadType);
                        void setThreadTypes(
                          applied.includes(name)
                            ? applied.filter(value => value !== name)
                            : [...applied, name],
                        );
                      }}
                    />
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )} */}
              {!isMobile && !channel?.isArchived && (
                <DropdownMenuItem
                  className='gap-2'
                  onClick={handleAddContextClick}
                  data-track-category='THREAD_PANEL'
                  data-track-name='OPEN_CONTEXT_MENU'
                  data-track-metadata={JSON.stringify({
                    conversationId: derivedConversationId,
                  })}
                >
                  <LinkHorizontal size={16} className='shrink-0' />
                  <span className='flex-1'>Add context to thread</span>
                </DropdownMenuItem>
              )}
              {isElectronApp() && !isStandaloneWindow() && (
                <DropdownMenuItem
                  className='gap-2'
                  onClick={openInNewWindow}
                  data-track-category='THREAD_PANEL'
                  data-track-name='OPEN_THREAD_IN_NEW_WINDOW'
                >
                  <ExternalLinkSquare size={16} className='shrink-0' />
                  <span className='flex-1'>Open in new window</span>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}

      {showArtifactsButton && (
        <Tooltip
          content={artifactsPaneShown ? `Hide artifacts${artifactsCountLabel}` : 'Show artifacts'}
        >
          <Button
            variant='ghost'
            size='sm'
            className={cn(
              'h-7 gap-1.5 rounded-lg text-xs',
              artifactsPaneShown
                ? 'w-7 px-0'
                : 'px-2 @max-[32rem]/threadhead:w-7 @max-[32rem]/threadhead:px-0',
              actionIconClass,
            )}
            onClick={handleArtifactsClick}
            aria-pressed={artifactsPaneShown}
            aria-label={`${artifactsPaneShown ? 'Hide' : 'Show'} artifacts${artifactsCountLabel}`}
            data-track-category='THREAD_PANEL'
            data-track-name={artifactsPaneShown ? 'HIDE_THREAD_ARTIFACTS' : 'SHOW_THREAD_ARTIFACTS'}
          >
            {artifactsPaneShown ? (
              <PanelRightClose size={16} />
            ) : (
              <>
                <PanelRightOpen size={16} />
                <span className='@max-[32rem]/threadhead:hidden'>
                  Artifacts{artifactsCountLabel}
                </span>
              </>
            )}
          </Button>
        </Tooltip>
      )}

      {canToggleThreadLayout && (
        <Tooltip content={isFocusedThread ? 'Show beside channel' : 'Open full width'}>
          <Button
            variant='ghost'
            size='sm'
            className={cn('h-7 w-7 rounded-lg', actionIconClass)}
            onClick={isFocusedThread ? handleOpenInChannel : handleOpenFullWidth}
            aria-label={isFocusedThread ? 'Show thread beside channel' : 'Open thread full width'}
            data-track-category='THREAD_PANEL'
            data-track-name={
              isFocusedThread ? 'SHOW_THREAD_BESIDE_CHANNEL' : 'OPEN_THREAD_FULL_WIDTH'
            }
          >
            {isFocusedThread ? <MinimizeTwoArrow size={16} /> : <MaximizeTwoArrow size={16} />}
          </Button>
        </Tooltip>
      )}

      {/* Close Button */}
      {(!simpleView || resolvedOnClose) && !headerActionsContainer && (
        <ShortcutTooltip label='Close' shortcut='global.toggleRightSidebar'>
          <Button
            variant='ghost'
            size='sm'
            className={cn('h-7 w-7 rounded-lg', actionIconClass)}
            onClick={resolvedOnClose ?? handleCloseTicketDetailsThread}
            aria-label='Close thread panel'
            data-track-category='THREAD_PANEL'
            data-track-name='CLOSE_THREAD_PANEL'
            data-track-metadata={JSON.stringify({ conversationId })}
          >
            <MultipleCrossCancelDefault size={16} />
          </Button>
        </ShortcutTooltip>
      )}
    </div>
  );

  const headerShowsTitle =
    !customTitle &&
    !!discussionTitle &&
    !(isTicketThread && ticket) &&
    (showHeader || (!simpleView && !derivedTicketId && !tabbedView && !hideHeader && !deskView));

  return (
    <ConversationTabContext.Provider value={conversationTabContextValue}>
      <div
        className={`flex-1 h-full flex flex-col bg-background overflow-hidden relative ${
          isInPanelWebview ? '' : 'rounded-lg'
        }`}
        ref={dragAndDropAreaRef}
        data-testid={previewCardMode ? 'thread-preview-card' : 'thread-panel'}
        data-titled-thread={headerShowsTitle || undefined}
        data-link-source={derivedConversationId || undefined}
      >
        {/* Drag and Drop Overlay */}
        <DragAndDropOverlay isVisible={isDragging} />
        {/* pt-3 only (not py-3): a second padded header always follows this one, and its
            own pt-3 supplies the 12px below — py-3 here would double it to 24px. */}
        {showHeader && (
          <div className='flex gap-2 items-center justify-between w-full pl-2 pr-3 pt-3'>
            <div className='flex gap-2 items-center min-w-0 px-0.5'>
              <ArrowTurnDownRight size={16} className='shrink-0' />
              <ThreadTitle
                conversationId={derivedConversationId}
                text={
                  isTicketThread && ticket
                    ? (ticket.title ?? '')
                    : customTitle || discussionTitle || 'Thread message'
                }
                customTitle={customTitle}
                placeholder={discussionTitle || 'Thread message'}
                multiline={headerShowsTitle}
                editable={canRenameThread && !!derivedConversationId}
                className='text-[17px] font-semibold overflow-hidden min-w-0'
              />
            </div>

            {derivedConversationId && (
              <Tooltip content='Toggle notification subscription'>
                <ConversationSubscription
                  conversationId={derivedConversationId}
                  {...(conversation && { conversation })}
                  variant='icon-only'
                  className={cn(
                    'h-7 w-7 rounded-lg flex items-center justify-center transition-colors hover:bg-accent dark:hover:bg-accent/50',
                    actionIconClass,
                  )}
                />
              </Tooltip>
            )}
          </div>
        )}
        {/* pt-3 only — the tabs header below supplies the 12px gap. See note above. */}
        {derivedTicketId && ticket && !simpleView && !headerActionsContainer && (
          <div className='flex justify-between items-center w-full pl-2 pr-3 pt-3 gap-4'>
            <div className='flex gap-2 items-center min-w-0 flex-1'>
              <Tooltip content='Copy ticket ID'>
                <button
                  type='button'
                  onClick={handleCopyTicketId}
                  aria-label={`Copy ticket ID ${ticket.xyneId}`}
                  data-track-category='THREAD_PANEL'
                  data-track-name='COPY_TICKET_ID'
                  className='text-xs font-medium text-muted-foreground bg-muted hover:bg-muted/70 px-2 py-0.5 rounded shrink-0 cursor-pointer select-text transition-colors'
                >
                  {ticket.xyneId}
                </button>
              </Tooltip>
              <h3 className='text-[17px] font-semibold whitespace-nowrap overflow-hidden text-ellipsis min-w-0 text-foreground'>
                {ticket.title}
              </h3>
              {focusedChannelBreadcrumb}
            </div>
            <div className={cn('flex gap-x-2 shrink-0', deskView && 'hidden')}>
              {/* Ask AI */}
              {!isStandaloneWindow() && askAIAvailable && (
                <Tooltip content='Ask AI Conversation'>
                  <Button
                    aria-label='Ask AI Conversation'
                    size='sm'
                    variant='ghost'
                    onClick={() => {
                      if (onAskAI) {
                        onAskAI(threadInfo ?? undefined);
                        return;
                      }
                      xyneAIActor.send({
                        type: 'OPEN',
                        trackSource: 'thread_panel',
                        channelId: derivedChannelId,
                        threadInfo,
                      });
                    }}
                    data-track-category='THREAD_PANEL'
                    data-track-name='OPEN_XYNE_AI_FROM_THREAD'
                    className='h-7 w-7 rounded-lg'
                  >
                    <XyneAIStar />
                  </Button>
                </Tooltip>
              )}
              {/* Initiate Call Button */}
              {derivedConversationId && (
                <ThreadCallButton
                  onStartCall={handleInitiateCall}
                  onScheduleCall={() => setIsScheduleCallModalOpen(true)}
                  hasActiveCall={hasActiveCallForConversation}
                  trackCategory='THREAD_PANEL'
                  trackName='INITIATE_CALL_FROM_THREAD'
                  trackMetadata={{ channelId: channel?.id, conversationId: derivedConversationId }}
                />
              )}
              {/* Start Recording (Take Notes) Button */}
              {derivedConversationId && (
                <ThreadRecordingButton
                  onStartRecording={handleStartRecordingFromThread}
                  hasActiveRecording={recordingStatus !== 'idle' && recordingStatus !== 'error'}
                  trackCategory='THREAD_PANEL'
                  trackName='START_RECORDING_FROM_THREAD'
                  trackMetadata={{ channelId: channel?.id, conversationId: derivedConversationId }}
                />
              )}
              {/* Overflow menu */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    className={cn(
                      'flex items-center justify-center rounded-lg size-7 hover:bg-accent transition-colors shrink-0',
                      actionIconClass,
                    )}
                    title='More'
                    aria-label='More'
                    data-testid='thread-more-options-button'
                  >
                    <ThreeDotsMenuVertical size={16} />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align='end'
                  onCloseAutoFocus={e => e.preventDefault()}
                  className='min-w-[180px]'
                >
                  {markdownExportMenuItem}
                  {derivedConversationId && (
                    <DropdownMenuItem className='p-0' onSelect={e => e.preventDefault()}>
                      <ConversationSubscription
                        conversationId={derivedConversationId}
                        {...(conversation && { conversation })}
                        variant='dropdown'
                        menuOpen
                        className='px-2 py-1.5'
                      />
                    </DropdownMenuItem>
                  )}
                  {!isMobile && (
                    <DropdownMenuItem
                      className='gap-2'
                      onClick={openTicketDetailsExpandedView}
                      data-track-category='THREAD_PANEL'
                      data-track-name='OPEN_TICKET_EXPANDED_VIEW'
                    >
                      <MaximizeTwoArrow size={16} className='shrink-0' />
                      <span className='flex-1'>Expand view</span>
                    </DropdownMenuItem>
                  )}
                  {/* A `thread` column, not a channel scrolled to a message —
                      the same distinction Streams.types draws. Only offered once
                      both ids are known, since a thread column is meaningless
                      without the conversation it is a thread of. */}
                  {derivedChannelId && derivedConversationId && (
                    <AddToStreamMenuItem
                      source={{
                        kind: 'thread',
                        channelId: derivedChannelId,
                        conversationId: derivedConversationId,
                      }}
                    />
                  )}
                  {/* Disabled (LLM) */}
                  {/* {showThreadTags && !channel?.isArchived && (
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger
                        className='gap-2'
                        data-track-category='THREAD_PANEL'
                        data-track-name='OPEN_THREAD_TAG_MENU'
                      >
                        <TagIcon size={16} className='shrink-0' />
                        <span className='flex-1'>Thread tags</span>
                        <ChevronRight size={16} className='shrink-0 text-muted-foreground' />
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent className='min-w-[220px]'>
                        <ThreadTagMenuItems
                          applied={parseThreadTypes(conversation?.threadType)}
                          onToggle={name => {
                            const applied = parseThreadTypes(conversation?.threadType);
                            void setThreadTypes(
                              applied.includes(name)
                                ? applied.filter(value => value !== name)
                                : [...applied, name],
                            );
                          }}
                        />
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  )} */}
                  {!isMobile && !channel?.isArchived && (
                    <DropdownMenuItem
                      className='gap-2'
                      onClick={handleAddContextClick}
                      data-track-category='THREAD_PANEL'
                      data-track-name='OPEN_CONTEXT_MENU'
                      data-track-metadata={JSON.stringify({
                        conversationId: derivedConversationId,
                      })}
                    >
                      <LinkHorizontal size={16} className='shrink-0' />
                      <span className='flex-1'>Add context to thread</span>
                    </DropdownMenuItem>
                  )}
                  {isElectronApp() && !isStandaloneWindow() && (
                    <DropdownMenuItem
                      className='gap-2'
                      onClick={openInNewWindow}
                      data-track-category='THREAD_PANEL'
                      data-track-name='OPEN_THREAD_IN_NEW_WINDOW'
                    >
                      <ExternalLinkSquare size={16} className='shrink-0' />
                      <span className='flex-1'>Open in new window</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    className='gap-2'
                    onClick={handleCopyTicketViewLink}
                    data-track-category='THREAD_PANEL'
                    data-track-name='COPY_TICKET_LINK'
                  >
                    <LinkSlant size={16} className='shrink-0' />
                    <span className='flex-1'>Copy ticket link</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {!isThreadsRoute && (
                <Tooltip content='Close'>
                  <Button
                    onClick={resolvedOnClose ?? handleCloseTicketDetailsThread}
                    data-track-category='THREAD_PANEL'
                    data-track-name='CLOSE_TICKET_DETAILS_THREAD'
                    className={cn('h-7 w-7 rounded-lg', actionIconClass)}
                    variant='ghost'
                    size='sm'
                    aria-label='Close Thread Panel'
                  >
                    <MultipleCrossCancelDefault size={16} />
                  </Button>
                </Tooltip>
              )}
            </div>
          </div>
        )}
        {/* Tabbed thread. A ticket brings Details and RCA with it; without one
            the same layout still carries Messages and Files. */}
        {!simpleView && (derivedTicketId || tabbedView) ? (
          /* Ticket Thread: Header with Tabs */
          <Tabs.Root
            value={currentTab}
            onValueChange={value => {
              setActiveTab(value as TabType);
              // Mirror it back, or re-opening the same tab from outside is a no-op.
              // Not on a desk ticket: the URL's tab belongs to the desk's own panel.
              if (deskView || !searchParams.has('selectedTab')) return;
              const next = new URLSearchParams(searchParams);
              next.set('selectedTab', value);
              setSearchParams(next, { replace: true });
            }}
            className='flex-1 flex flex-col h-full overflow-hidden'
          >
            {headerActionsContainer
              ? createPortal(simpleViewHeaderActions, headerActionsContainer)
              : null}
            {/* Header with title, close button, and tabs. When the host draws its
                own bar above this one, the generous padding reads as a gap
                between the tabs and the first message rather than as breathing
                room, so it tightens. */}
            <div className={cn('w-full pl-2 pr-3', hideHeader ? 'pb-1 pt-1.5' : 'py-3')}>
              <div className='relative flex justify-between w-full'>
                {/* Tabs List */}
                <div className='overflow-x-auto no-scrollbar'>
                  <Tabs.List className='flex items-center justify-start gap-0.5 px-0.5'>
                    {tabs.map(tab => (
                      <Tabs.Trigger asChild key={tab.value} value={tab.value}>
                        <button
                          className={cn(
                            'flex items-center justify-center gap-2 px-2.5 py-1.5 rounded-lg whitespace-nowrap transition-colors duration-100 cursor-pointer',
                            currentTab === tab.value
                              ? 'bg-muted text-foreground'
                              : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                          )}
                        >
                          {tab.icon && <span className='shrink-0'>{tab.icon}</span>}
                          <span className='text-sm font-medium tracking-[-0.28px]'>
                            {tab.label}
                          </span>
                          {tab.count !== undefined && tab.count > 0 && (
                            <span className='text-xs bg-muted text-muted-foreground px-2 py-0.5 rounded-full'>
                              {tab.count}
                            </span>
                          )}
                        </button>
                      </Tabs.Trigger>
                    ))}
                  </Tabs.List>
                </div>
                {/* Action Buttons */}
                <div className='flex items-center justify-end gap-1'>
                  {/* Close Button */}
                  {!isThreadsRoute &&
                    !headerActionsContainer &&
                    isTicketThread &&
                    !deskView &&
                    (resolvedOnClose ? (
                      <Button
                        variant='ghost'
                        size='sm'
                        onClick={resolvedOnClose}
                        data-track-category='THREAD_PANEL'
                        data-track-name='CLOSE_THREAD_PANEL'
                        aria-label='Close thread panel'
                      >
                        <X size={20} />
                      </Button>
                    ) : (
                      <button
                        onClick={handleCloseTicketDetailsThread}
                        className='p-1 rounded-md text-muted-foreground hover:text-muted-foreground hover:bg-accent transition-colors duration-200'
                        aria-label='Close thread panel'
                        data-track-category='THREAD_PANEL'
                        data-track-name='CLOSE_THREAD_PANEL'
                        data-track-metadata={JSON.stringify({ conversationId })}
                      >
                        <X size={20} />
                      </button>
                    ))}
                </div>
              </div>
            </div>

            {/* Thread Tab Content */}
            <Tabs.Content
              value='thread'
              className='flex-1 flex flex-col h-full overflow-hidden data-[state=inactive]:hidden'
            >
              {isMessagesLoaded && !conversation && !!derivedConversationId ? (
                <div className='flex flex-col items-center justify-center flex-1 text-muted-foreground'>
                  <ChatDefault size={48} className='mb-2 opacity-40' />
                  <p className='text-sm'>No thread messages</p>
                </div>
              ) : (
                <>
                  <ThreadNavigationContext.Provider
                    value={deskView ? deskNavigation : threadNavigation}
                  >
                    <ThreadList
                      inspectedTag={inspectedTag}
                      channelId={derivedChannelId || ''}
                      conversationId={derivedConversationId || ''}
                      threadMessages={messages}
                      {...(onUserClick && { onUserClick })}
                      messagesWithSeparators={messagesWithSeparators}
                      initialScrollOffset={0}
                      isTicketThread={true}
                      spawnedTicketMessageIds={spawnedTicketMessageIds}
                      channelScopeType={channel?.scopeType}
                      conversation={conversation}
                      enableCollapsing={previewCardMode}
                      enableJumpFab={!previewCardMode}
                      isMessagesLoaded={isMessagesLoaded}
                      {...(disableAskAI !== undefined && { disableAskAI })}
                      conversationParticipant={conversationParticipant}
                    />
                  </ThreadNavigationContext.Provider>

                  {/* ChatInput at the bottom - only show if user is a member.
                      Suppressed entirely in a deactivated 1:1 DM archive. */}
                  {isDmReadOnly ? null : isUserMember || channel?.isArchived ? (
                    <div
                      className={cn(
                        'pb-3 bg-background shrink-0 px-(--composer-px) [--composer-px:0.75rem]',
                        deskView && 'mt-auto',
                      )}
                    >
                      <ChatInput
                        ref={inputRef}
                        channelId={derivedChannelId}
                        conversation={conversation ?? undefined}
                        placeholder='Reply to this thread...'
                        allowSendToChannel={!deskView}
                        hasTicket={hasTicketInMessages}
                        threadParticipantIds={threadParticipantIds}
                        dockSlot={twinDock}
                        twinEdit={twinEditSession}
                      />
                    </div>
                  ) : previewCardMode && assist.hasReply ? (
                    <div className='px-4 pb-4 bg-background'>{twinDockCard}</div>
                  ) : (
                    <JoinChannel
                      channelId={derivedChannelId}
                      {...(channel?.name && { channelTitle: channel.name })}
                    />
                  )}
                </>
              )}
            </Tabs.Content>

            {/* Details Tab Content */}
            {derivedTicketId && (
              <Tabs.Content
                value='details'
                className='flex-1 min-h-0 bg-background overflow-hidden data-[state=inactive]:hidden'
              >
                <TicketDetails ticketId={derivedTicketId} onFillRCA={() => setActiveTab('rca')} />
              </Tabs.Content>
            )}

            {/* Relationships Tab Content */}
            {showRelationshipsTab && (
              <Tabs.Content
                value='relationships'
                className='flex-1 min-h-0 bg-background overflow-hidden data-[state=inactive]:hidden'
              >
                <TicketDetails ticketId={derivedTicketId} relationshipsOnly />
              </Tabs.Content>
            )}

            {/* RCA Tab Content */}
            {isFixTicket && (
              <Tabs.Content
                value='rca'
                className='flex-1 overflow-hidden bg-background data-[state=inactive]:hidden'
              >
                <RCAPanelView ticketId={derivedTicketId} />
              </Tabs.Content>
            )}

            {/* Release Tab Content */}
            {isReleaseDevTicket && (
              <Tabs.Content
                value='release'
                className='flex-1 overflow-hidden bg-background data-[state=inactive]:hidden'
              >
                <ReleasePanelView ticketId={derivedTicketId} />
              </Tabs.Content>
            )}

            {/* Files Tab Content */}
            <Tabs.Content
              value='files'
              className='flex-1 overflow-auto bg-background p-4 data-[state=inactive]:hidden'
            >
              {files.length === 0 ? (
                <div className='flex flex-col items-center justify-center h-full text-muted-foreground'>
                  <FileText size={48} className='mb-2 text-muted-foreground' />
                  <p>No files in this thread</p>
                </div>
              ) : (
                <div className='space-y-3'>
                  {files.map((file, idx) => (
                    <FileBubble
                      key={`${file.attachment.id}-${idx}`}
                      createdBy={file.attachment.createdBy}
                      createdAt={file.attachment.createdAt}
                      attachment={file.attachment}
                      siblings={fileAttachments}
                    />
                  ))}
                </div>
              )}
            </Tabs.Content>
          </Tabs.Root>
        ) : (
          /* Regular Thread or Simple View */
          <>
            {/* Header with tabs for simpleView, or simple header for regular view */}
            {!hideHeader && !deskView && (
              <div
                className='@container/threadhead flex justify-between items-center w-full pl-2 pr-3 pt-3 gap-4'
                style={isDraggableThreadPanel ? APP_DRAG_STYLE : undefined}
              >
                {/* Title */}
                <div className='flex items-center gap-2 min-w-0 flex-1 px-0.5'>
                  {isStandaloneWindow() && (
                    <Tooltip content='Back to channel'>
                      <Button
                        variant='ghost'
                        size='sm'
                        className={cn('h-7 w-7 rounded-lg shrink-0', actionIconClass)}
                        style={APP_NO_DRAG_STYLE}
                        onClick={() => void navigate(`/newWindow/chat/dir/${derivedChannelId}`)}
                        data-track-category='THREAD_PANEL'
                        data-track-name='BACK_TO_CHANNEL'
                        aria-label='Back to channel'
                      >
                        <ArrowLeft size={16} />
                      </Button>
                    </Tooltip>
                  )}
                  {/* Thread indicator — shown when summarizing, or in focused mode so the
                      header reads like Slack's "↳ Thread #channel". */}
                  {!simpleView && (isThreadSummaryActive || isFocusedThread) && (
                    <ArrowTurnDownRight
                      size={16}
                      className='text-muted-foreground shrink-0 first:ml-1.5'
                    />
                  )}
                  <ThreadTitle
                    conversationId={derivedConversationId}
                    text={
                      simpleView
                        ? 'Thread'
                        : isTicketThread && ticket
                          ? (ticket.title ?? '')
                          : customTitle || discussionTitle || 'Thread message'
                    }
                    customTitle={customTitle}
                    placeholder={discussionTitle || 'Thread message'}
                    multiline={!simpleView && headerShowsTitle}
                    editable={canRenameThread && !simpleView && !!derivedConversationId}
                    className='text-[17px] font-semibold overflow-hidden min-w-0 text-foreground first:ml-1.5'
                  />
                  {/* Disabled (LLM) */}
                  {
                    // {/* Classifies the whole thread, so it belongs beside the title rather
                    //     than against any one message. */}
                    // {!simpleView && (
                    //   <ThreadTags
                    //     conversationId={derivedConversationId}
                    //     threadType={conversation?.threadType}
                    //     canEdit
                    //     inspectedTag={inspectedTag}
                    //     onInspect={setInspectedTag}
                    //   />
                    // )}
                  }
                  {!simpleView && focusedChannelBreadcrumb}
                </div>

                {/* Actions */}
                {!headerActionsContainer && simpleViewHeaderActions}
              </div>
            )}
            {headerActionsContainer
              ? createPortal(simpleViewHeaderActions, headerActionsContainer)
              : null}
            {isMessagesLoaded && !conversation && !!derivedConversationId ? (
              <div className='flex flex-col items-center justify-center flex-1 text-muted-foreground'>
                <ChatDefault size={48} className='mb-2 opacity-40' />
                <p className='text-sm'>No thread messages</p>
              </div>
            ) : (
              <>
                <ThreadList
                  inspectedTag={inspectedTag}
                  channelId={derivedChannelId || ''}
                  conversationId={derivedConversationId || ''}
                  threadMessages={messages}
                  {...(onUserClick && { onUserClick })}
                  initialScrollOffset={0}
                  isTicketThread={false}
                  channelScopeType={channel?.scopeType}
                  conversation={conversation}
                  enableCollapsing={previewCardMode}
                  enableJumpFab={!previewCardMode}
                  isMessagesLoaded={isMessagesLoaded}
                  {...(disableAskAI !== undefined && { disableAskAI })}
                  conversationParticipant={conversationParticipant}
                  matchedMessageId={matchedMessageId ?? null}
                />

                {/* ChatInput at the bottom - only show if user is a member.
                    Suppressed entirely in a deactivated 1:1 DM archive. */}
                {isDmReadOnly ? null : isUserMember || channel?.isArchived ? (
                  <div
                    className={cn(
                      'pb-3 bg-background shrink-0 px-(--composer-px) [--composer-px:0.75rem]',
                      deskView && 'mt-auto',
                    )}
                  >
                    <ChatInput
                      // eslint-disable-next-line jsx-a11y/no-autofocus
                      autoFocus={previewCardMode || skipInputAutoFocus ? null : 'end'}
                      ref={inputRef}
                      channelId={derivedChannelId}
                      conversation={conversation ?? undefined}
                      placeholder='Reply to this thread...'
                      allowSendToChannel={!deskView}
                      hasTicket={hasTicketInMessages}
                      threadParticipantIds={threadParticipantIds}
                      dockSlot={twinDock}
                      twinEdit={twinEditSession}
                    />
                  </div>
                ) : previewCardMode && assist.hasReply ? (
                  <div className='px-4 pb-4 bg-background'>{twinDockCard}</div>
                ) : (
                  <JoinChannel
                    channelId={derivedChannelId}
                    {...(channel?.name && { channelTitle: channel.name })}
                  />
                )}
              </>
            )}
          </>
        )}
        {/* Context Search Menu */}
        {setIsContextMenuOpen && (
          <GlobalCommandMenu
            open={isContextMenuOpen}
            onOpenChange={setIsContextMenuOpen}
            contextSelectionMode
            contextItems={contextItems}
            onContextItemToggle={handleContextItemToggle}
            onContextSelectionConfirm={handleContextConfirm}
          />
        )}

        {/* Schedule Call Modal */}
        <ScheduleCallModal
          isOpen={isScheduleCallModalOpen}
          onClose={() => setIsScheduleCallModalOpen(false)}
          {...(derivedChannelId ? { channelId: derivedChannelId } : {})}
          {...(derivedConversationId ? { conversationId: derivedConversationId } : {})}
        />
        {/* Call Participants Selection Modal */}
        {derivedConversationId && (
          <CallParticipantsSelectionModal
            isOpen={showParticipantsModal}
            onClose={() => setShowParticipantsModal(false)}
            channelId={derivedChannelId}
            conversationId={derivedConversationId}
          />
        )}
      </div>
    </ConversationTabContext.Provider>
  );
};

export default ThreadMessages;
