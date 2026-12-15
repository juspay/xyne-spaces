import { ReactElement, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useSelector } from '@xstate/react';
import { useNavigate, useLocation, useParams } from 'react-router-dom';
import { AnimatePresence } from 'framer-motion';
import {
  ChevronLeft,
  ChevronRight,
  // Disabled (LLM)
  // ChevronDown,
  Loader2,
  FileText,
  MessageSquare,
} from 'lucide-react';
import {
  ORIGINAL_TRANSCRIPT_LANGUAGE,
  // Disabled (LLM)
  // SUPPORTED_TRANSCRIPT_LANGUAGES,
} from '@xyne/shared';
import {
  SidebarRightClose,
  SidebarRightOpen,
  // Disabled (LLM)
  // Hashtag,
  // EnvelopeDefault,
  // File02Text,
} from '@xyne/icons';
import { toast } from 'sonner';
import { recordingService } from '../../services/Recording/recordingService';
import { useCallPRD } from '../../hooks/useCallPRD';
import { useAskAiTicketContext } from '../../hooks/useAskAiTicketContext';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { queries } from '../../zero/queries';
import { cn } from '../../utils/classNames';
import {
  hasSealedTranscript,
  meetChatCount,
  meetNotetakerFallbackTitle,
} from '../../utils/meetNotetaker';
import Tooltip from '../../components/ui/Tooltip/Tooltip';
import { hasCallEnded, type Call } from '../CallHistoryScreen/callHistoryItem.utils';
import { xyneAIActor } from '../../machines/xyneAIMachine';
import { usePlatform } from '../../hooks/usePlatform';
import { useTranscriptTranslation } from '../../hooks/useTranscriptTranslation';
import {
  TranscriptSidePanel,
  type TranscriptPanelTarget,
} from '../../components/Chat/TranscriptCitationModal/TranscriptSidePanel';
import { DetailedSummaryCanvasTab } from './DetailedSummaryCanvasTab';
import { MeetChatTab } from './MeetChatTab/MeetChatTab';
import { PrdCanvasTab } from './PrdCanvasTab';
import { CallParticipantsPopover } from './CallParticipantsPopover';
import { CallSummaryTemplatePicker } from './CallSummaryTemplatePicker';
import { useCallSummaryGeneration } from './useCallSummaryGeneration';
import { useAuth } from '../../hooks/useAuth';
import { useAllChannels, useAllVisibleChannels } from '../../hooks/useChannels';
import { useChannelDisplayName } from '../../hooks/useChannelDisplayName';
import { callSummaryFormat, formatCallHeldOn, formatCallLength } from './CallDetailScreen.utils';
import { CallLabelPicker } from './CallLabelPicker';
import { callService } from '../../services/Call/callService';
import { Dialog } from '../../components/ui/Dialog/Dialog';
import { CallShareModal } from './CallShareModal';
import { Button } from '../../components/ui/Button/Button';
// Disabled (LLM)
// import {
//   DropdownMenu,
//   DropdownMenuTrigger,
//   DropdownMenuContent,
//   DropdownMenuItem,
// } from '../../components/ui/dropdown-menu';
import { PostRecordingToEmailModal } from '../RecordingDetailV2Screen/components/PostRecordingToEmailModal';
import { GoogleDocPreviewModal } from '../RecordingDetailV2Screen/components/GoogleDocPreviewModal';
import { useCallGoogleDocExport } from './useCallGoogleDocExport';
import { globalClickTracker } from '../../services/Analytics/globalClickTracker';
import { CallTimelineBar } from '../../components/CallTimeline/CallTimelineBar';
import { buildParticipantEvents } from '../../components/CallTimeline/participantEvents';
import { buildRecordedSpans } from '../../components/CallTimeline/recordingSpans';
import { useCallRecordingSessions } from './useCallRecordingSessions';
import { useCallParticipantRoster } from '../../hooks/useCallParticipantRoster';
import { parseMarkedItems, type MarkedItem } from '../../components/CallTimeline/markedItems';
import { transcriptCitationStore } from '../../components/Chat/TranscriptCitationModal';

// Disabled (LLM)
// /** Matches the recording detail header's post button (POST_SPLIT_BUTTON_CLASS). */
// const POST_BUTTON_CLASS =
//   'text-background hover:bg-foreground/90 hover:text-background dark:hover:bg-foreground/90 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-background';

let _userClosedAIForCallId: string | null = null;

const getCanvasIdFromUrl = (url: unknown): string | null => {
  if (typeof url !== 'string') return null;
  return url.split('/').filter(Boolean).pop() ?? null;
};

const EMPTY_LABEL_SUGGESTIONS: string[] = [];

export default function CallDetailScreen(): ReactElement {
  const navigate = useNavigate();
  const location = useLocation();
  const { callId: callIdParam } = useParams<{ callId: string }>();
  const navState = location.state as { call: Call; labelSuggestions?: string[] } | null;
  // The labels the history screen had loaded when this call was opened. Only the
  // picker's suggestion list — a deep link arrives without them and just offers
  // whatever is already on the call.
  const labelSuggestions = navState?.labelSuggestions ?? EMPTY_LABEL_SUGGESTIONS;
  const { isMobile } = usePlatform();

  // Calls Home hands the row over in navigation state. A call reached by link —
  // from a share posted to a channel, or a pasted URL — has none, so fall back to
  // resolving it by the id in the route.
  const navigationCall = navState?.call;
  const [fetchedCall, fetchedCallDetails] = useCachedQuery(
    queries.callByExternalId({ callId: callIdParam ?? '' }),
    { enabled: Boolean(callIdParam) },
  );
  const call: Call | undefined = navigationCall ?? fetchedCall ?? undefined;
  const isResolvingCall =
    !navigationCall && Boolean(callIdParam) && fetchedCallDetails.type !== 'complete';

  // Hoist derived values so they're available to all hooks below
  const callConversationId =
    (call?.metadata as { conversationId?: string } | null)?.conversationId ?? null;

  // `null` until the user picks a tab. The active tab is derived below, because
  // Zero has not resolved on first paint and the tab list is not known yet.
  const [selectedTab, setSelectedTab] = useState<string | null>(null);
  const tabScrollRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const { user } = useAuth();

  const isAIOpen = useSelector(xyneAIActor, state => !state.matches('closed'));
  const allChannels = useAllChannels();
  const visibleChannels = useAllVisibleChannels();
  // Both lists run to hundreds of channels, and this screen re-renders on every
  // Zero update, so keep the scans off the render path.
  // The call's conversation is created in `callUpdatesChannel` when that override
  // is set, falling back to the call's own channel (callRepository.ts:1209). Label,
  // membership check and navigation all key off this one id so they cannot diverge.
  const callMessageChannelId = call?.callUpdatesChannel ?? call?.channelId ?? null;
  const isChannelMember = useMemo(
    () => visibleChannels.some(c => c.id === callMessageChannelId),
    [visibleChannels, callMessageChannelId],
  );
  const channel = useMemo(
    () => allChannels.find(c => c.id === callMessageChannelId),
    [allChannels, callMessageChannelId],
  );
  const { displayName: channelDisplayName, isLoading: isChannelNameLoading } =
    useChannelDisplayName(channel, user?.id ?? '');

  // Set call context on the AI sidebar so it's scoped to this call when opened
  useAskAiTicketContext({
    channelId: call?.channelId ?? null,
    conversationId: callConversationId,
    previewText: call?.title ?? 'Call',
  });

  const [conversationMessages, conversationMessagesDetails] = useCachedQuery(
    queries.conversationMessages({ conversationId: callConversationId ?? '' }),
    { enabled: !!callConversationId },
  );
  const persistedPrdCanvasIds = useMemo<string[]>(() => {
    if (!conversationMessages || !call?.externalId) return [];
    return conversationMessages.flatMap(m => {
      const meta = m.metadata as Record<string, unknown> | null;
      if (meta?.['messageSubtype'] !== 'call_prd') return [];
      if (meta?.['callId'] !== call.externalId) return [];
      const url = typeof meta['canvasUrl'] === 'string' ? meta['canvasUrl'] : null;
      const id = url ? (url.split('/').pop() ?? null) : null;
      return id ? [id] : [];
    });
  }, [conversationMessages, call?.externalId]);

  const callMessage = useMemo(() => {
    if (!conversationMessages || !call?.externalId) return null;
    return (
      conversationMessages.find(msg => {
        const meta = msg.metadata as Record<string, unknown> | null;
        return meta?.['isCallMessage'] === true && meta?.['callId'] === call.externalId;
      }) ?? null
    );
  }, [conversationMessages, call?.externalId]);

  const callMessageId = callMessage?.messageId ?? null;
  const detailedSummaryCanvasId = useMemo<string | null>(() => {
    const meta = callMessage?.metadata as Record<string, unknown> | null | undefined;
    const fromMessage = getCanvasIdFromUrl(meta?.['detailedSummaryCanvasUrl']);
    if (fromMessage) return fromMessage;
    const callMeta = call?.metadata as Record<string, unknown> | null | undefined;
    const stamped = callMeta?.['detailedSummaryCanvasId'];
    return typeof stamped === 'string' && stamped.length > 0 ? stamped : null;
  }, [callMessage, call?.metadata]);

  const hasDetailedSummaryTab = Boolean(detailedSummaryCanvasId);
  const summaryFormat = callSummaryFormat(call?.aiSummary);
  const isOwner = Boolean(user?.id && call?.createdByUserId === user.id);

  const durationMs =
    call?.startedAt && call?.endedAt
      ? new Date(call.endedAt).getTime() - new Date(call.startedAt).getTime()
      : null;

  // Drawn as dividers in the transcript panel, matching the timeline's flags.
  // Memoised because the panel keys its own memos off this array.
  const markedMomentSeconds = useMemo(
    () =>
      parseMarkedItems(call?.markedItems)
        .filter(item => item.type === 'moment')
        .map(item => item.timestampSeconds),
    [call?.markedItems],
  );

  // Owned here, not in the popover: the timeline needs the same rows and draws them
  // unprompted, so the roster resolves with the screen rather than on open.
  const { participants: rosterParticipants, isLoading: isRosterLoading } = useCallParticipantRoster(
    call,
    true,
    user?.id,
  );

  // The timeline's origin is the call's start. Joins and leaves are wall-clock, so
  // they are measured onto it here.
  const callStartedAtMs = call?.startedAt ?? null;

  const participantEvents = useMemo(() => {
    if (callStartedAtMs === null) return [];
    return buildParticipantEvents(
      rosterParticipants.map(participant => ({
        name: participant.name,
        joinedAt: participant.joinedAtMs,
        leftAt: participant.leftAtMs,
      })),
      callStartedAtMs,
    );
  }, [rosterParticipants, callStartedAtMs]);

  // Null while the call is live: its length and roster are still moving, so a bar
  // drawn now would span nothing but the viewer's own arrival.
  const timelineSpanMs =
    call && hasCallEnded(call) ? new Date(call.endedAt).getTime() - call.startedAt : null;

  // Not in Zero, so fetched — and only once the call has settled, which is also the
  // only time the bar is drawn.
  const recordingSessions = useCallRecordingSessions(call?.externalId, timelineSpanMs !== null);

  // Fetched per recording, on the first press of play.
  const handleLoadRecording = useCallback(
    (recordingId: string, signal: AbortSignal): Promise<Blob> =>
      recordingService.downloadCallRecordingBlob(call?.externalId ?? '', recordingId, signal),
    [call?.externalId],
  );

  const recordedSpans = useMemo(
    () => (callStartedAtMs === null ? [] : buildRecordedSpans(recordingSessions, callStartedAtMs)),
    [recordingSessions, callStartedAtMs],
  );

  // Same side panel a summary citation opens. A moment already has a divider there,
  // so only decisions and actions need the highlight to be findable.
  const handleMarkerSelect = useCallback(
    (item: MarkedItem): void => {
      if (!call?.externalId) return;
      transcriptCitationStore.open({
        callId: call.externalId,
        timestampSeconds: item.timestampSeconds,
        markedTimestampsSeconds: markedMomentSeconds,
        ...(item.type === 'moment' ? {} : { highlight: 'marker' as const }),
      });
    },
    [call?.externalId, markedMomentSeconds],
  );

  // Transcript side panel
  const [showTranscriptPanel, setShowTranscriptPanel] = useState(false);
  const [
    selectedTranscriptLanguage,
    // Disabled (LLM)
    // setSelectedTranscriptLanguage,
  ] = useState(ORIGINAL_TRANSCRIPT_LANGUAGE);
  const [citationNonce, setCitationNonce] = useState(0);
  const [citationRef, setCitationRef] = useState<TranscriptPanelTarget | null>(null);
  // A sealed transcript leaves `transcript` empty (the backend never stores its text or a path to
  // it on the call); the panel opens it in this browser all the same.
  const hasTranscript = Boolean(call?.transcript) || hasSealedTranscript(call?.metadata);
  const transcript = useTranscriptTranslation({
    externalId: call?.externalId,
    language: selectedTranscriptLanguage,
    enabled: showTranscriptPanel,
  });

  // Deep link `?lang=…` opens the transcript panel on arrival
  useEffect(() => {
    const lang = new URLSearchParams(location.search).get('lang');
    if (!lang) return;
    // Disabled (LLM)
    // const isValid =
    //   lang === ORIGINAL_TRANSCRIPT_LANGUAGE ||
    //   SUPPORTED_TRANSCRIPT_LANGUAGES.some(language => language.code === lang);
    setShowTranscriptPanel(true);
    // Disabled (LLM)
    // setSelectedTranscriptLanguage(isValid ? lang : ORIGINAL_TRANSCRIPT_LANGUAGE);
  }, [location.search]);

  // Route canvas citations (detailed-summary pills carry callId = externalId) into this
  // screen's own panel instead of the global TranscriptCitationModal.
  const callExternalId = call?.externalId;
  useEffect(() => {
    if (!callExternalId) return;
    return transcriptCitationStore.setHandler(ref => {
      if (ref.callId !== callExternalId) return false;
      setCitationRef({
        ...(ref.timestamp ? { timestamp: ref.timestamp } : {}),
        ...(ref.speaker ? { speaker: ref.speaker } : {}),
        ...(ref.segment ? { segment: ref.segment } : {}),
      });
      setCitationNonce(value => value + 1);
      setShowTranscriptPanel(true);
      return true;
    });
  }, [callExternalId]);

  const { prdEntries } = useCallPRD({
    externalId: call?.externalId ?? '',
    messageId: callMessageId,
    persistedPrdCanvasIds,
    onTabCreate: setSelectedTab,
  });

  // The Google Meet chat Xyne Automatic captured: a tab of its own once it was delivered here.
  const chatMessageCount = meetChatCount(call?.metadata);
  const hasMeetChatTab = chatMessageCount > 0;

  const availableTabIds = useMemo<string[]>(
    () => [
      ...(hasDetailedSummaryTab ? ['detailed-summary'] : []),
      ...(hasMeetChatTab ? ['meet-chat'] : []),
      ...prdEntries.map(prd => prd.id),
    ],
    [hasDetailedSummaryTab, hasMeetChatTab, prdEntries],
  );

  // Honour the user's pick while that tab still exists, otherwise fall back to the
  // first tab there is. On first paint that list is empty, so nothing is active
  // until Zero resolves and the real tabs appear.
  const activeTab =
    selectedTab && availableTabIds.includes(selectedTab)
      ? selectedTab
      : (availableTabIds[0] ?? null);

  // "Someone actually read the summary" is the payoff signal for the whole
  // transcription pipeline, and it is the one call event with no click behind it
  // — the detailed summary is the default tab and renders unprompted. Emit it
  // once per call per mount, when the summary is genuinely on screen.
  const summaryViewLogged = useRef<string | null>(null);
  useEffect(() => {
    const callExternalId = call?.externalId;
    if (activeTab !== 'detailed-summary' || !detailedSummaryCanvasId || !callExternalId) return;
    if (summaryViewLogged.current === callExternalId) return;
    summaryViewLogged.current = callExternalId;
    globalClickTracker.trackManualEvent('CALLS', 'VIEW_CALL_DETAILED_SUMMARY', undefined, {
      callId: callExternalId,
      hoursSinceCallEnded: call?.endedAt
        ? Math.round((Date.now() - new Date(call.endedAt).getTime()) / 3600000)
        : null,
    });
  }, [activeTab, detailedSummaryCanvasId, call?.externalId, call?.endedAt]);

  // Tabs come out of the call's conversation messages, so an unresolved query means
  // "not known yet" rather than "this call has nothing".
  const isTabContentLoading =
    availableTabIds.length === 0 &&
    Boolean(callConversationId) &&
    conversationMessagesDetails.type !== 'complete';

  const updateScrollButtons = (): void => {
    const el = tabScrollRef.current;
    if (!el) return;
    const maxScrollLeft = el.scrollWidth - el.clientWidth;
    const hasOverflow = maxScrollLeft > 1;
    setCanScrollLeft(hasOverflow && el.scrollLeft > 1);
    setCanScrollRight(hasOverflow && el.scrollLeft < maxScrollLeft - 1);
  };

  useEffect(() => {
    const frame = window.requestAnimationFrame(updateScrollButtons);
    return () => window.cancelAnimationFrame(frame);
  }, [hasDetailedSummaryTab, prdEntries.length]);

  const aiOpenedRef = useRef(false);

  // Single source of truth for opening the AI sidebar — used by both the mount
  // effect and the "Ask AI" button so the payload isn't duplicated.
  const openAI = useCallback((): void => {
    if (!call) return;
    _userClosedAIForCallId = null;
    xyneAIActor.send({
      type: 'OPEN',
      trackSource: 'call_detail_auto',
      ...(call.channelId ? { channelId: call.channelId } : {}),
      threadInfo: callConversationId
        ? { conversationId: callConversationId, previewText: call.title ?? 'Call' }
        : null,
      startFreshChat: true,
    });
    aiOpenedRef.current = true;
  }, [call, callConversationId]);

  const callId = call?.id;

  useEffect(() => {
    if (!callId || isMobile) return;
    if (_userClosedAIForCallId === callId) {
      _userClosedAIForCallId = null;
      return;
    }
    const subscription = xyneAIActor.subscribe(state => {
      if (state.matches('closed') && aiOpenedRef.current) {
        _userClosedAIForCallId = callId;
        aiOpenedRef.current = false;
      }
    });
    return (): void => {
      subscription.unsubscribe();
      if (aiOpenedRef.current) {
        xyneAIActor.send({ type: 'CLOSE' });
        aiOpenedRef.current = false;
      }
    };
  }, [callId, isMobile]);

  // The call's host, anyone who took part, or a member of the channel it happened
  // in. Mirrors isCallAudience on the backend, which gates the same two actions.
  const isCallAudience = Boolean(
    user?.id &&
    call &&
    (call.createdByUserId === user.id ||
      call.participants?.some(p => p.userId === user.id) ||
      (call.channelId && visibleChannels.some(c => c.id === call.channelId))),
  );
  // Labels are editable by that same audience.
  const canEditLabels = isCallAudience;

  // `call` usually comes off navigation state, which never re-resolves from Zero,
  // so labels are held here and reseeded when a different call is opened.
  const [labels, setLabels] = useState<string[]>(call?.labels ?? []);
  const labelsUpdateSeqRef = useRef(0);
  useEffect(() => {
    setLabels(call?.labels ?? []);
    // Keyed on the call alone: re-running on the labels array would undo an
    // optimistic edit, since navigation state keeps the pre-edit value forever.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call?.id]);

  /** Labels apply optimistically and roll back if the call rejects the write. */
  const handleLabelsChange = async (next: string[]): Promise<void> => {
    if (!call) return;
    const previousLabels = labels;
    const seq = ++labelsUpdateSeqRef.current;
    setLabels(next);

    try {
      // Raw text typed in the picker becomes a real Tag server-side, so swap in
      // the ids the response returns rather than keeping the optimistic strings.
      const resolved = await callService.updateCallLabels(call.externalId, next);
      if (labelsUpdateSeqRef.current === seq) setLabels(resolved);
    } catch {
      toast.error('Failed to update labels');
      if (labelsUpdateSeqRef.current === seq) setLabels(previousLabels);
    }
  };

  const summary = useCallSummaryGeneration(call, fetchedCall);

  const [showShareModal, setShowShareModal] = useState(false);
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [showGoogleDocModal, setShowGoogleDocModal] = useState(false);
  const [emailModalNonce, setEmailModalNonce] = useState(0);
  const [googleDocModalNonce, setGoogleDocModalNonce] = useState(0);
  const closeGoogleDocModal = useCallback(() => setShowGoogleDocModal(false), []);
  const googleDocExport = useCallGoogleDocExport(
    call?.externalId ?? '',
    call?.metadata,
    closeGoogleDocModal,
  );

  // Connecting Google sends the browser away and back with these params. Reopen
  // the modal it came from, remounted so it refetches what it can now do.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const email = params.get('recordingEmailConnected') === 'true';
    const emailError = params.get('recordingEmailError');
    const doc = params.get('recordingGoogleDocConnected') === 'true';
    const docError = params.get('recordingGoogleDocError');
    if (!email && !emailError && !doc && !docError) return;

    if (email || emailError) {
      if (email) toast.success('Google email connected');
      else toast.error(emailError as string);
      setEmailModalNonce(nonce => nonce + 1);
      setShowEmailModal(true);
    }
    if (doc || docError) {
      if (doc) toast.success('Google Docs connected');
      else toast.error('Google Docs connection failed. Please try again.');
      setGoogleDocModalNonce(nonce => nonce + 1);
      setShowGoogleDocModal(true);
    }

    for (const key of [
      'recordingEmailConnected',
      'recordingEmailError',
      'recordingGoogleDocConnected',
      'recordingGoogleDocError',
    ]) {
      params.delete(key);
    }
    const search = params.toString();
    void navigate(
      { pathname: location.pathname, ...(search ? { search: `?${search}` } : {}) },
      { replace: true, state: (location.state as { call: Call } | null) ?? null },
    );
  }, [location.pathname, location.search, location.state, navigate]);

  const title = call?.title ?? meetNotetakerFallbackTitle(call) ?? 'Untitled Call';
  const heldOn = formatCallHeldOn(call?.startedAt);
  const callLength = formatCallLength(durationMs);

  if (!call) {
    return (
      <div className='flex items-center justify-center h-full'>
        {isResolvingCall ? (
          <Loader2 className='size-5 animate-spin text-muted-foreground' />
        ) : (
          <p className='text-sm text-muted-foreground'>
            Call not found, or you do not have access to it.
          </p>
        )}
      </div>
    );
  }
  const hasCallMessageLink = Boolean(callMessageChannelId && callConversationId);
  // While a DM's participants are still loading the hook reports "Unknown User",
  // so fall back to the neutral label rather than flashing a wrong name.
  const postedInLabel =
    channel && channelDisplayName && !isChannelNameLoading
      ? `Posted in #${channelDisplayName}`
      : 'Go to message';

  const handleGotoCallMessage = (): void => {
    if (!callMessageChannelId || !callConversationId) return;
    void navigate(
      `/chat/dir/${callMessageChannelId}/${callConversationId}#origin=${callConversationId}`,
    );
  };

  const pillClassName = (isActive: boolean): string =>
    cn(
      'flex items-center gap-1.5 shrink-0 h-8 rounded-full border px-3 text-[12.5px] font-medium transition-colors',
      isActive
        ? 'border-border bg-accent text-foreground'
        : cn(
            'border-transparent text-muted-foreground',
            !isMobile && 'hover:bg-accent/60 hover:text-foreground',
          ),
    );

  return (
    // `relative` scopes the canvas table-of-contents rail, which positions itself
    // `absolute left-0`, to this screen instead of letting it escape onto the app
    // sidebar. Mirrors the recording detail screen's root.
    <div className='relative flex h-full overflow-hidden bg-background rounded-2xl'>
      <div className='flex-1 flex flex-col overflow-hidden min-w-0'>
        <div
          className={cn(
            'flex-1 overflow-y-auto transition-[padding] duration-300',
            showTranscriptPanel && 'md:pr-[560px]',
          )}
        >
          <div className='mx-auto w-full max-w-[884px] px-4 pt-6 pb-24'>
            {/* Breadcrumb + Ask AI */}
            <div className='flex items-center gap-[7px] mb-[18px]'>
              <button
                onClick={() => void navigate('..')}
                data-track-category='CallDetail'
                data-track-name='breadcrumb-calls'
                className='text-[13px] text-muted-foreground hover:text-foreground transition-colors shrink-0'
              >
                Calls Home
              </button>
              <span className='text-[13px] text-muted-foreground/60 shrink-0'>/</span>
              <Tooltip content={title} delayDuration={500}>
                <span className='min-w-0 truncate text-[13px] font-medium text-foreground/85'>
                  {title}
                </span>
              </Tooltip>
              <div className='flex-1' />
              {!isAIOpen && !isMobile && (
                <Tooltip content='Ask AI' delayDuration={300}>
                  <button
                    onClick={openAI}
                    data-track-category='CallDetail'
                    data-track-name='open-ask-ai'
                    className='size-8 shrink-0 flex items-center justify-center rounded-lg transition-colors hover:bg-accent'
                  >
                    <img
                      alt='Ask AI'
                      width='18'
                      height='18'
                      src='/svgs/icons/ai-bot-gradient-star.svg'
                    />
                  </button>
                </Tooltip>
              )}
            </div>

            {/* Title */}
            <h1 className='text-[31px] font-semibold leading-[1.15] tracking-[-0.5px] text-foreground'>
              {title}
            </h1>

            {/* Meta line: date · time · length · posted in */}
            <div className='mt-2 flex flex-wrap items-center gap-x-[9px] gap-y-1 text-[13.5px] text-muted-foreground'>
              {heldOn && <span>{heldOn}</span>}
              {heldOn && callLength && <span className='text-muted-foreground/60'>·</span>}
              {callLength && <span>{callLength}</span>}
              {hasCallMessageLink && (heldOn || callLength) && (
                <span className='text-muted-foreground/60'>·</span>
              )}
              {hasCallMessageLink && (
                <Tooltip
                  content={
                    isChannelMember
                      ? 'Open the call message'
                      : 'You are not a member of this channel'
                  }
                  delayDuration={300}
                >
                  <span className='inline-flex min-w-0 max-w-full'>
                    <button
                      onClick={handleGotoCallMessage}
                      disabled={!isChannelMember}
                      data-track-category='CallDetail'
                      data-track-name='goto-call-message'
                      className='truncate underline decoration-muted-foreground/40 underline-offset-2 transition-colors hover:text-foreground hover:decoration-muted-foreground disabled:pointer-events-none disabled:no-underline disabled:opacity-60'
                    >
                      {postedInLabel}
                    </button>
                  </span>
                </Tooltip>
              )}
            </div>

            {/* Participants + labels — one row, as on the recording detail header */}
            <div className='mt-3.5 flex flex-wrap items-center gap-2'>
              <CallParticipantsPopover
                call={call}
                participants={rosterParticipants}
                isLoading={isRosterLoading}
              />
              {(canEditLabels || labels.length > 0) && (
                <CallLabelPicker
                  labels={labels}
                  canEdit={canEditLabels}
                  suggestions={labelSuggestions}
                  onChange={next => void handleLabelsChange(next)}
                />
              )}
            </div>

            {/* Decisions, actions and marked moments across the call */}
            {timelineSpanMs !== null && (
              <CallTimelineBar
                markedItems={call.markedItems}
                spanMs={timelineSpanMs}
                participantEvents={participantEvents}
                recordedSpans={recordedSpans}
                onLoadRecording={handleLoadRecording}
                onMarkerSelect={handleMarkerSelect}
                className='mt-3.5'
              />
            )}

            {/* Tabs + primary action */}
            <div className='mt-3.5 flex items-center gap-2.5 border-b border-border pb-3'>
              {canScrollLeft && (
                <button
                  aria-label='Scroll tabs left'
                  onClick={() => {
                    tabScrollRef.current?.scrollBy({ left: -120, behavior: 'smooth' });
                    updateScrollButtons();
                  }}
                  data-track-category='CallDetail'
                  data-track-name='tabs-scroll-left'
                  className='shrink-0 size-5 flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors'
                >
                  <ChevronLeft className='size-3.5' />
                </button>
              )}
              <div
                ref={tabScrollRef}
                onScroll={updateScrollButtons}
                className='flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto no-scrollbar'
              >
                {hasDetailedSummaryTab && (
                  <CallSummaryTemplatePicker
                    selectedTemplateId={summary.selectedTemplateId}
                    isActive={activeTab === 'detailed-summary'}
                    onSelect={() => setSelectedTab('detailed-summary')}
                    {...(isCallAudience ? { onRegenerate: summary.regenerate } : {})}
                    isRegenerating={summary.isGenerating}
                    regeneratingTemplateId={summary.request?.templateId}
                    regeneratingTemplateName={summary.request?.templateName}
                    className={pillClassName(activeTab === 'detailed-summary')}
                  />
                )}
                {hasMeetChatTab && (
                  <button
                    onClick={() => setSelectedTab('meet-chat')}
                    data-track-category='CallDetail'
                    data-track-name='tab-meet-chat'
                    className={pillClassName(activeTab === 'meet-chat')}
                  >
                    <MessageSquare className='size-3.5 shrink-0' />
                    <span>Meet chat</span>
                    <span className='text-muted-foreground'>{chatMessageCount}</span>
                  </button>
                )}
                {prdEntries.map(prd => (
                  <button
                    key={prd.id}
                    onClick={() => setSelectedTab(prd.id)}
                    data-track-category='CallDetail'
                    data-track-name='tab-prd'
                    className={cn(pillClassName(activeTab === prd.id), 'max-w-[160px]')}
                  >
                    {prd.canvasId === null ? (
                      <Loader2 className='size-3.5 shrink-0 animate-spin' />
                    ) : (
                      <FileText className='size-3.5 shrink-0' />
                    )}
                    <span className='truncate'>{prd.title}</span>
                  </button>
                ))}
              </div>
              {canScrollRight && (
                <button
                  aria-label='Scroll tabs right'
                  onClick={() => {
                    tabScrollRef.current?.scrollBy({ left: 120, behavior: 'smooth' });
                    updateScrollButtons();
                  }}
                  data-track-category='CallDetail'
                  data-track-name='tabs-scroll-right'
                  className='shrink-0 size-5 flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors'
                >
                  <ChevronRight className='size-3.5' />
                </button>
              )}
              {/* Disabled (LLM) */}
              {/*
              {isCallAudience && hasDetailedSummaryTab && (
                <DropdownMenu>
                  <div className='inline-flex h-8 shrink-0 items-stretch overflow-hidden rounded-lg bg-foreground text-background shadow-xs'>
                    <Button
                      type='button'
                      variant='ghost'
                      size='sm'
                      onClick={() => setShowShareModal(true)}
                      className={cn(POST_BUTTON_CLASS, 'text-xs font-semibold rounded-2xl!')}
                      data-track-category='CallDetail'
                      data-track-name='open_post_to_channel_modal'
                    >
                      <Hashtag className='size-3.5' />
                      Post to channel
                    </Button>
                    {isOwner && (
                      <>
                        <span className='my-1.5 w-px bg-muted-foreground/50' aria-hidden='true' />
                        <DropdownMenuTrigger asChild>
                          <Button
                            type='button'
                            variant='ghost'
                            size='iconSm'
                            aria-label='More actions'
                            className={POST_BUTTON_CLASS}
                            data-track-category='CallDetail'
                            data-track-name='open_call_actions_menu'
                          >
                            <ChevronDown className='size-3.5' />
                          </Button>
                        </DropdownMenuTrigger>
                      </>
                    )}
                  </div>
                  <DropdownMenuContent
                    align='end'
                    sideOffset={6}
                    className='w-60 rounded-xl p-1.5 shadow-xl'
                  >
                    <p className='px-2.5 pb-1 pt-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
                      Send this summary to
                    </p>
                    <DropdownMenuItem
                      onSelect={() => setShowShareModal(true)}
                      className='rounded-lg px-2.5 py-2'
                      data-track-category='CallDetail'
                      data-track-name='open_post_to_channel_from_menu'
                    >
                      <Hashtag className='size-4 text-muted-foreground' />
                      Post to channel
                      <span className='ml-auto rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground'>
                        Default
                      </span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => setShowEmailModal(true)}
                      className='rounded-lg px-2.5 py-2'
                      data-track-category='CallDetail'
                      data-track-name='open_post_to_email_modal'
                    >
                      <EnvelopeDefault className='size-4 text-muted-foreground' />
                      Draft follow-up email
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => setShowGoogleDocModal(true)}
                      disabled={googleDocExport.isExporting}
                      className='rounded-lg px-2.5 py-2'
                      data-track-category='CallDetail'
                      data-track-name='export_call_google_doc'
                    >
                      <File02Text className='size-4 text-muted-foreground' />
                      {googleDocExport.isExporting
                        ? 'Creating Google Doc…'
                        : 'Export to Google Docs'}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              */}
              {hasTranscript && (
                <Tooltip
                  content={!showTranscriptPanel ? 'Open transcript' : 'Close transcript'}
                  side='left'
                >
                  <Button
                    onClick={(): void => {
                      setShowTranscriptPanel(open => !open);
                      setCitationRef(null);
                    }}
                    variant='ghost'
                    className={cn(
                      'inline-flex size-8 items-center justify-center rounded-xl border border-border/70 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
                      showTranscriptPanel ? 'text-foreground' : 'text-muted-foreground',
                    )}
                    aria-label={!showTranscriptPanel ? 'Open transcript' : 'Close transcript'}
                    data-track-category='CallDetail'
                    data-track-name='open_transcript_panel'
                  >
                    {showTranscriptPanel ? (
                      <SidebarRightClose className='size-4' aria-hidden='true' variant='Solid' />
                    ) : (
                      <SidebarRightOpen className='size-4' aria-hidden='true' variant='Solid' />
                    )}
                  </Button>
                </Tooltip>
              )}
            </div>

            {/* Tab content */}
            <div className='w-full pt-6'>
              {isTabContentLoading ? (
                <div className='flex items-center gap-2 text-sm text-muted-foreground'>
                  <Loader2 className='size-4 animate-spin' />
                  Loading...
                </div>
              ) : activeTab === 'meet-chat' && call?.externalId ? (
                <MeetChatTab externalId={call.externalId} messageCount={chatMessageCount} />
              ) : activeTab === 'detailed-summary' && detailedSummaryCanvasId ? (
                <DetailedSummaryCanvasTab
                  key={`${detailedSummaryCanvasId}:${summary.canvasNonce}`}
                  canvasId={detailedSummaryCanvasId}
                />
              ) : (
                (() => {
                  const prd = prdEntries.find(e => e.id === activeTab);
                  if (!prd) {
                    return (
                      <p className='text-sm text-muted-foreground'>
                        No detailed summary available for this call.
                      </p>
                    );
                  }
                  if (prd.canvasId === null) {
                    return (
                      <div className='flex flex-col gap-1.5'>
                        <p className='text-sm font-medium text-foreground'>Generating PRD...</p>
                        <p className='text-xs text-muted-foreground'>
                          Analyzing meeting transcript and extracting requirements
                        </p>
                      </div>
                    );
                  }
                  return <PrdCanvasTab canvasId={prd.canvasId} />;
                })()
              )}
            </div>
          </div>
        </div>
      </div>

      {showShareModal && (
        <Dialog
          open={showShareModal}
          onOpenChange={open => !open && setShowShareModal(false)}
          title='Post to channel'
          data-testid='post-call-to-channel-modal'
          onOpenAutoFocus={event => event.preventDefault()}
        >
          <CallShareModal
            externalId={call.externalId}
            createdByUserId={call.createdByUserId}
            onClose={() => setShowShareModal(false)}
          />
        </Dialog>
      )}

      {isOwner && showEmailModal && hasDetailedSummaryTab && (
        <Dialog
          open={showEmailModal}
          onOpenChange={open => !open && setShowEmailModal(false)}
          title='Review draft email'
          description='Review the call recap before sending it by email.'
          className='max-w-[1120px] overflow-hidden rounded-xl p-0'
          testId='post-call-to-email-dialog'
        >
          <PostRecordingToEmailModal
            key={emailModalNonce}
            recording={{
              externalId: call.externalId,
              title: call.title ?? '',
              aiSummary: call.aiSummary,
              aiSummaryFormat: summaryFormat,
            }}
            onClose={() => setShowEmailModal(false)}
            isRecording={false}
            trackCategory='CallDetail'
          />
        </Dialog>
      )}

      {isOwner && showGoogleDocModal && hasDetailedSummaryTab && (
        <Dialog
          open={showGoogleDocModal}
          onOpenChange={open => !open && setShowGoogleDocModal(false)}
          title='Preview Google Doc'
          description='Review the call summary before creating a Google Doc.'
          className='max-w-[720px] overflow-hidden rounded-[18px] p-0'
          testId='call-google-doc-preview-dialog'
        >
          <GoogleDocPreviewModal
            key={googleDocModalNonce}
            recording={{
              externalId: call.externalId,
              title: call.title ?? '',
              googleDocs: googleDocExport.documents,
            }}
            onClose={() => setShowGoogleDocModal(false)}
            onExport={googleDocExport.exportDoc}
            isExporting={googleDocExport.isExporting}
            isRecording={false}
            trackCategory='CallDetail'
          />
        </Dialog>
      )}

      {/* Transcript side panel */}
      <AnimatePresence>
        {showTranscriptPanel && (
          <TranscriptSidePanel
            transcript={transcript.text ?? ''}
            // A call is a meeting: name the speaker on every line, even when only one
            // person spoke. (Recordings open elsewhere and keep the panel's default.)
            showSpeakers
            isLoading={transcript.isLoading}
            error={transcript.error ?? null}
            onRetry={transcript.retry}
            target={citationRef}
            openNonce={citationNonce}
            title={title}
            selectedLanguage={selectedTranscriptLanguage}
            // Disabled (LLM)
            // onLanguageChange={setSelectedTranscriptLanguage}
            isTranslating={transcript.isTranslating}
            onClose={(): void => {
              setShowTranscriptPanel(false);
              setCitationRef(null);
            }}
            className='absolute inset-y-0 right-0 z-30 w-full md:w-[560px]'
          />
        )}
      </AnimatePresence>
    </div>
  );
}
