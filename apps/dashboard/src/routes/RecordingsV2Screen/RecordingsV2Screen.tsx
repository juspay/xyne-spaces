import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Virtuoso } from 'react-virtuoso';
import {
  // Disabled (LLM)
  // GridDashboardBento,
  Spinner,
} from '@xyne/icons';
import { CallStatus, TagMethod } from '@xyne/shared';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import axios from 'axios';
import { toast } from 'sonner';
import AppNavigator from '../../components/AppNavigator/AppNavigator';
import { XyneAIStar } from '../../components/icons/xyne-ai';
import { Button } from '../../components/ui/Button/Button';
import { Dialog } from '../../components/ui/Dialog';
import {
  refreshOatsRecordings,
  usePaginatedOatsRecordings,
  type OatsRecordingEntry,
} from '../../hooks/usePaginatedOatsRecordings';
import { recordingService } from '../../services/Recording/recordingService';
import { logRecordingError } from '../../utils/recordingUtils';
import { getApiErrorMessage } from '../../utils/apiError';
import { RecordingShareModal } from '../RecordingDetailV2Screen/components/RecordingShareModal';
// Disabled (LLM)
// import {
//   SummaryTemplatesModal,
//   SUMMARY_TEMPLATES_DIALOG_CLASS,
// } from '../RecordingDetailV2Screen/components/SummaryTemplatesModal';
import { useLeaveRecording } from '../../hooks/useLeaveRecording';
import { useUnreadRecordingSummaryCallIds } from '../../hooks/useHasUnreadRecordingSummaries';
import { useSummaryTemplates } from '../../hooks/useSummaryTemplates';
import { usePlatform } from '../../hooks/usePlatform';
import { getRecordingDefaultLayout } from '../../hooks/useRecordingDefaultLayout';
import { sendRecordingEvent, useRecordingStore } from '../../hooks/useRecordingStore';
import { useSelf, useUsers } from '../../hooks/useUsers';
import { xyneAIActor } from '../../machines/xyneAIMachine';
import { cn } from '../../utils/classNames';
// Disabled (LLM)
// import { getUserDisplayName } from '../../utils/userDisplayName';
import { RecordingsEmptyStateIllustration } from './components/RecordingsEmptyStateIllustration';
import { RecordingDateFilter } from './components/RecordingDateFilter';
import RecordingControlsOverlay from './components/RecordingControlsOverlay';
import { RecordingLabelFilter } from './components/RecordingLabelFilter';
import { RecordingSharedWithMeTab } from './components/RecordingSharedWithMeTab';
import RecordingAskAIModal from './components/RecordingAskAIModal';
import RecordingsV2Pill, {
  RecordingsV2LivePill,
  type RecordingsV2PillRecording,
} from './components/RecordingsV2Pill';
import { RecordingsV2Skeleton } from './components/RecordingsV2Skeleton';
import { RecordingDeleteDialog } from './components/RecordingDeleteDialog';
import { useResolvedRecordingLabels } from '../../hooks/useResolvedRecordingLabels';
import {
  useAutoLoadFilteredOutSearchPage,
  useRecordingSearch,
} from '../../hooks/useRecordingSearch';
import { RecordingSearchInput } from './components/RecordingSearchInput';
import {
  filterRecordingsByLabels,
  filterRecordingsByOwnership,
  formatRecordingParticipants,
  getRecordingDatePresetLabel,
  isRecordingInDatePreset,
  LIST_TAB_CLASS_NAME,
  type RecordingDatePreset,
  type RecordingOwnershipTab,
} from './utils/RecordingsV2.utils';
import { buildDateGroupedRowsFromItems, findNearestVisibleItem } from '../../utils/dateGroupedList';
import {
  resolveSummaryTemplateLink,
  SUMMARY_TEMPLATE_ID_PARAM,
  SUMMARY_TEMPLATES_PARAM,
} from './utils/summaryTemplateLink';
import { getRecordingParticipantIds, normalizeRecordingTags } from '../../utils/recordingUtils';
import {
  DEFAULT_RECORDING_TITLE,
  isOatsRecordingRow,
  readRecordingCanvasIds,
} from '@/utils/recordingUtils';

const RecordingsV2Screen = (): ReactElement => {
  const { isMobile } = usePlatform();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const shouldReduceMotion = useReducedMotion();
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(null);
  const listTabParam = searchParams.get('tab');
  // "Created by me" is the default tab; "All" and "Shared" are explicit `?tab=` values.
  const activeListTab: RecordingOwnershipTab =
    listTabParam === 'all' || listTabParam === 'shared' ? listTabParam : 'created';
  const [selectedDatePreset, setSelectedDatePreset] = useState<RecordingDatePreset>('all-time');
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);
  const [selectedSharerIds, setSelectedSharerIds] = useState<string[]>([]);
  const [showAskAIContextModal, setShowAskAIContextModal] = useState(false);
  const [shareRecording, setShareRecording] = useState<RecordingsV2PillRecording | null>(null);
  const [deleteRecording, setDeleteRecording] = useState<RecordingsV2PillRecording | null>(null);
  const {
    recordings,
    hasMoreRecordings,
    loadMoreRecordings,
    onVisibleRangeChanged,
    isLoading,
    error,
    refreshRecordings,
  } = usePaginatedOatsRecordings(activeListTab, null);
  const currentUser = useSelf();
  const search = useRecordingSearch(activeListTab);
  const { isSearchActive } = search;

  // The recordings list is the source of truth for the search results, so if the search
  const visibleSourceRecordings = useMemo(
    () =>
      (isSearchActive ? search.recordings : recordings).filter(
        recording => !isOatsRecordingRow(recording.metadata),
      ),
    [isSearchActive, recordings, search.recordings],
  );
  const { requestLeave, ConfirmDialog } = useLeaveRecording();
  const users = useUsers();
  const usersById = useMemo(() => new Map(users.map(user => [user.id, user])), [users]);
  const recordingStatus = useRecordingStore(context => context.status);
  const recordingStartTime = useRecordingStore(context => context.startTime);
  const recordingCallId = useRecordingStore(context => context.externalId);
  const recordingTitle = useRecordingStore(context => context.title);
  const recordingPauseStartedAt = useRecordingStore(context => context.pauseStartedAt);
  const recordingAccumulatedPausedMs = useRecordingStore(context => context.accumulatedPausedMs);
  const pendingAutoStart = useRecordingStore(context => context.pendingAutoStart);
  const unreadSummaryCallIds = useUnreadRecordingSummaryCallIds();
  const handleStartRecording = useCallback((): void => {
    if (recordingStatus !== 'idle' && recordingStatus !== 'error') return;

    sendRecordingEvent({ type: 'clearTranscripts' });
    sendRecordingEvent({
      type: 'startRecording',
      defaultLayout: getRecordingDefaultLayout(),
    });
  }, [recordingStatus]);

  useEffect(() => {
    if (pendingAutoStart && (recordingStatus === 'idle' || recordingStatus === 'error')) {
      handleStartRecording();
    }
  }, [handleStartRecording, pendingAutoStart, recordingStatus]);

  const availableCreators = useMemo(() => {
    const creatorIds = new Set(recordings.map(recording => recording.createdByUserId));
    return users.filter(user => creatorIds.has(user.id));
  }, [recordings, users]);

  const availableLabels = useMemo(
    () =>
      normalizeRecordingTags(
        [...recordings, ...search.matches].flatMap(recording => recording.labels),
      ).sort((left, right) => left.localeCompare(right)),
    [recordings, search.matches],
  );
  // recording.labels stores Tag ids (no FK), not display text — resolve them
  // to their actual value once here so both the filter dropdown and the
  // per-row chips show real label names instead of raw ids. Every id is passed
  // in, including generated ones, since resolving is also what reveals the method.
  const { resolveLabel, resolveMethod, isResolved } = useResolvedRecordingLabels(availableLabels);

  const isManualLabel = useCallback(
    (label: string): boolean => resolveMethod(label) === TagMethod.MANUAL,
    [resolveMethod],
  );
  const manualLabels = useMemo(
    () => availableLabels.filter(isResolved).filter(isManualLabel),
    [availableLabels, isResolved, isManualLabel],
  );
  // `#label` suggestions: the confirmed label slugs seen so far. A label is its own Tag row on
  // every recording, so the search filters on the slug, never the Tag id.
  const searchLabelOptions = useMemo(() => {
    const slugs = new Set(manualLabels.map(resolveLabel));
    return [...slugs]
      .sort((left, right) => left.localeCompare(right))
      .map(slug => ({
        id: slug,
        name: slug,
      }));
  }, [manualLabels, resolveLabel]);

  const ownershipFilteredRecordings = useMemo(
    () => filterRecordingsByOwnership(visibleSourceRecordings, selectedSharerIds),
    [visibleSourceRecordings, selectedSharerIds],
  );

  const liveRecording = useMemo(() => {
    const activeRecordings = ownershipFilteredRecordings.filter(
      recording => recording.status === CallStatus.ACTIVE,
    );
    if (recordingCallId) {
      return activeRecordings.find(recording => recording.externalId === recordingCallId) ?? null;
    }
    return activeRecordings[0] ?? null;
  }, [ownershipFilteredRecordings, recordingCallId]);
  const isLocalRecordingActive = recordingStatus === 'recording' || recordingStatus === 'paused';
  const showRecordingLauncher = !isLocalRecordingActive;
  const liveRecordingStartedAt =
    liveRecording?.startedAt ?? (isLocalRecordingActive ? recordingStartTime : null);
  const liveRecordingTitle = liveRecording?.title ?? recordingTitle ?? DEFAULT_RECORDING_TITLE;
  const showLiveRecording =
    activeListTab !== 'shared' && liveRecordingStartedAt !== null && isLocalRecordingActive;
  const hiddenLiveRecordingId =
    recordingCallId ?? (recordingStatus === 'starting' ? liveRecording?.externalId : null);

  const filteredRecordings = useMemo(
    () =>
      filterRecordingsByLabels(
        ownershipFilteredRecordings.filter(
          // Hide the local live row
          recording =>
            recording.externalId !== hiddenLiveRecordingId &&
            isRecordingInDatePreset(recording.startedAt, selectedDatePreset),
        ),
        selectedLabels,
      ),
    [ownershipFilteredRecordings, hiddenLiveRecordingId, selectedDatePreset, selectedLabels],
  );
  const recordingsCapturedThisWeek = useMemo(
    () =>
      ownershipFilteredRecordings.filter(recording =>
        isRecordingInDatePreset(recording.startedAt, 'this-week'),
      ).length,
    [ownershipFilteredRecordings],
  );

  const rows = useMemo(
    () => buildDateGroupedRowsFromItems(filteredRecordings),
    [filteredRecordings],
  );
  const sourceIndexByRecordingId = useMemo(
    () => new Map(recordings.map((recording, index) => [recording.id, index])),
    [recordings],
  );

  const setActiveListTab = useCallback(
    (tab: RecordingOwnershipTab): void => {
      setSearchParams(
        prev => {
          const next = new URLSearchParams(prev);
          if (tab === 'created') next.delete('tab');
          else next.set('tab', tab);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // URL-driven so the share notification can open the dialog on one template.
  const isTemplatesOpen = searchParams.get(SUMMARY_TEMPLATES_PARAM) === '1';
  const linkedTemplateId = isTemplatesOpen ? searchParams.get(SUMMARY_TEMPLATE_ID_PARAM) : null;
  const {
    templates: summaryTemplates,
    // Disabled (LLM)
    // isLoading: summaryTemplatesLoading,
    isComplete: summaryTemplatesComplete,
  } = useSummaryTemplates(isTemplatesOpen);
  const templateLinkState = useMemo(
    () =>
      resolveSummaryTemplateLink({
        linkedTemplateId,
        templateIds: summaryTemplates.map(template => template.id),
        isComplete: summaryTemplatesComplete,
      }),
    [linkedTemplateId, summaryTemplates, summaryTemplatesComplete],
  );

  // Disabled (LLM)
  // const setTemplatesOpen = useCallback(
  //   (open: boolean): void => {
  //     setSearchParams(
  //       prev => {
  //         const next = new URLSearchParams(prev);
  //         if (open) next.set(SUMMARY_TEMPLATES_PARAM, '1');
  //         else next.delete(SUMMARY_TEMPLATES_PARAM);
  //         next.delete(SUMMARY_TEMPLATE_ID_PARAM);
  //         return next;
  //       },
  //       { replace: true },
  //     );
  //   },
  //   [setSearchParams],
  // );

  // The linked template is gone or no longer shared: say so and show the list.
  useEffect(() => {
    if (templateLinkState !== 'unavailable') return;

    toast.info('That template is not available', {
      id: 'summary-template-link-unavailable',
      description: 'It may have been deleted, or your access to it was removed.',
    });
    setSearchParams(
      prev => {
        const next = new URLSearchParams(prev);
        next.delete(SUMMARY_TEMPLATE_ID_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams, templateLinkState]);

  const handleTabChange = useCallback(
    (tab: RecordingOwnershipTab): void => {
      if (tab === activeListTab) return;

      setActiveListTab(tab);
      setSelectedLabels([]);
      setSelectedSharerIds([]);
    },
    [activeListTab, setActiveListTab],
  );

  const handleOpenRecording = useCallback(
    (recordingId: string): void => {
      void navigate(`/recordings/${recordingId}`, {
        state: {
          recordingIds: filteredRecordings.map(recording => recording.externalId),
          // The labels on screen right now double as the detail picker's
          // suggestions — same rows this screen's label filter is built from.
          labelSuggestions: availableLabels,
          from: `${location.pathname}${location.search}`,
        },
      });
    },
    [availableLabels, filteredRecordings, location.pathname, location.search, navigate],
  );

  const handleOpenLiveRecordingWindow = useCallback(
    (recordingId: string): void => {
      void navigate(`/recordings/${recordingId}`, {
        state: {
          recordingIds: filteredRecordings.map(recording => recording.externalId),
          // The labels on screen right now double as the detail picker's
          // suggestions — same rows this screen's label filter is built from.
          labelSuggestions: availableLabels,
          from: `${location.pathname}${location.search}`,
        },
      });
    },
    [availableLabels, filteredRecordings, location.pathname, location.search, navigate],
  );

  const handleShareRecording = useCallback((recording: RecordingsV2PillRecording): void => {
    setShareRecording(recording);
  }, []);

  const handleRequestDeleteRecording = useCallback((recording: RecordingsV2PillRecording): void => {
    setDeleteRecording(recording);
  }, []);

  // Leaving revokes your own grant. Access that arrives through a group or
  // channel has no grant of your own to drop, so the menu offers no Leave there.
  const handleLeaveRecording = useCallback(
    async (recording: RecordingsV2PillRecording): Promise<void> => {
      await requestLeave(async target => {
        try {
          await recordingService.revokeRecordingAccess(recording.externalId, [target]);
          refreshOatsRecordings();
          toast.success('You left the recording');
        } catch (err) {
          logRecordingError('RecordingsV2Screen.leaveRecording', err);
          toast.error('Failed to leave recording', {
            description: getApiErrorMessage(err, 'Unable to remove your access'),
          });
        }
      });
    },
    [requestLeave],
  );

  const handleConfirmDeleteRecording = useCallback(async (): Promise<void> => {
    if (!deleteRecording) return;

    const target = deleteRecording;
    setDeleteRecording(null);
    try {
      await recordingService.deleteRecording(target.externalId);
      refreshOatsRecordings();
      toast.success('Recording deleted');
    } catch (err) {
      logRecordingError('RecordingsV2Screen.deleteRecording', err);
      // 409: the recording is still in progress. The server's message says what to do.
      const serverMessage =
        axios.isAxiosError(err) && err.response?.status === 409
          ? (err.response.data as { error?: string } | undefined)?.error
          : undefined;
      toast.error(serverMessage ?? 'Failed to delete recording');
    }
  }, [deleteRecording]);

  const handleOpenAskAI = useCallback((): void => {
    setShowAskAIContextModal(true);
  }, []);

  const handleConfirmAskAIContext = useCallback((selected: OatsRecordingEntry[]): void => {
    // Attach each recording's documents alongside the recording itself, the same
    // way the detail screen does — otherwise Ask AI opened from the list gets only
    // the call and has to rediscover the summary and the user's notes. Each canvas
    // carries its role, because from the row alone the machine-written summary and
    // the human's notes are indistinguishable.
    const canvases = selected.flatMap(recording => {
      const title = recording.title || DEFAULT_RECORDING_TITLE;
      const { summaryCanvasId, notesCanvasId } = readRecordingCanvasIds(recording.metadata);
      return [
        ...(summaryCanvasId
          ? [
              {
                id: summaryCanvasId,
                canvasId: summaryCanvasId,
                title: `${title} summary`,
                canvasRole: 'call-summary' as const,
              },
            ]
          : []),
        ...(notesCanvasId && notesCanvasId !== summaryCanvasId
          ? [
              {
                id: notesCanvasId,
                canvasId: notesCanvasId,
                title: `${title} notes`,
                canvasRole: 'call-notes' as const,
              },
            ]
          : []),
      ];
    });

    xyneAIActor.send({
      type: 'OPEN',
      trackSource: 'recordings',
      contextType: 'general',
      threadInfo: null,
      startFreshChat: true,
      initialContextSelections: {
        canvases,
        recordings: selected.map(recording => ({
          id: recording.id,
          title: recording.title || DEFAULT_RECORDING_TITLE,
          externalId: recording.externalId,
          ...(recording.channelId ? { channelId: recording.channelId } : {}),
        })),
      },
    });
  }, []);

  const handleVisibleRangeChanged = useCallback(
    (startIndex: number): void => {
      if (isSearchActive) return;
      const firstVisibleRecording = findNearestVisibleItem(rows, startIndex);
      if (!firstVisibleRecording) return;

      const sourceIndex = sourceIndexByRecordingId.get(firstVisibleRecording.id);
      if (sourceIndex !== undefined) {
        onVisibleRangeChanged(sourceIndex);
      }
    },
    [isSearchActive, onVisibleRangeChanged, rows, sourceIndexByRecordingId],
  );

  const isInitialLoading = isLoading && recordings.length === 0;
  const isAutoLoadingSearchPage = useAutoLoadFilteredOutSearchPage(
    search,
    filteredRecordings.length,
  );
  const showInitialSkeleton = isSearchActive
    ? (search.isSearching && search.matches.length === 0) ||
      // Nothing to show yet, but another page is loading (or about to be).
      (filteredRecordings.length === 0 && (search.isLoadingMore || isAutoLoadingSearchPage))
    : isInitialLoading;
  const hasMoreVisibleRecordings = isSearchActive ? search.hasMore : hasMoreRecordings;
  // Only loaded matches are counted, so "+" when more pages match.
  const searchMatchLabel = `${filteredRecordings.length}${search.hasMore ? '+' : ''} matching ${
    filteredRecordings.length === 1 && !search.hasMore ? 'recording' : 'recordings'
  }`;
  const loadMoreVisibleRecordings = isSearchActive ? search.loadMore : loadMoreRecordings;

  return (
    <div
      data-testid='recordings-v2-page'
      className='relative flex h-full w-full flex-col overflow-hidden bg-background shadow-md md:rounded-2xl'
      aria-labelledby='xyne-scribe-heading'
    >
      {/* Floated rather than in-flow so the list keeps the full viewport height.
          `w-fit` gives the shrink-to-fit box a definite width for the navigator's
          own `w-full`; z-30 keeps it above the sticky header (z-20), which
          otherwise covers it once the centred column reaches the left edge. */}
      {!isMobile && (
        <div className='absolute left-0 top-0 z-30 hidden h-[52px] w-fit md:block'>
          <AppNavigator />
        </div>
      )}
      <div ref={setScrollContainer} className='h-full w-full overflow-y-scroll'>
        <div className='flex min-h-full w-full flex-col items-center px-4'>
          <header className='max-w-[852px] w-full sticky top-0 bg-background z-20 pt-6 pb-6 sm:pb-3'>
            <div className='grid grid-cols-[minmax(0,1fr)_auto] items-center gap-y-6'>
              <div className='col-start-1 row-start-1 min-w-0'>
                <h1 id='xyne-scribe-heading' className='text-3xl font-semibold text-foreground'>
                  Xyne Scribe
                </h1>
                <p className='mt-1 text-sm text-muted-foreground/70'>
                  {isSearchActive ? (
                    searchMatchLabel
                  ) : (
                    <>
                      {ownershipFilteredRecordings.length} recordings · {recordingsCapturedThisWeek}{' '}
                      captured this week
                    </>
                  )}
                </p>
              </div>

              <div className='col-span-2 row-start-2 w-full sm:w-1/2'>
                <RecordingSearchInput
                  onChange={search.onSearchChange}
                  labelOptions={searchLabelOptions}
                  isMobile={isMobile}
                  {...(currentUser?.id ? { currentUserId: currentUser.id } : {})}
                />
              </div>

              <div className='col-span-2 row-start-3 flex min-w-0 flex-wrap items-center gap-2 sm:col-span-1 sm:col-start-1 sm:gap-3'>
                <div
                  className='flex w-full items-center gap-1 rounded-xl bg-muted p-1 sm:w-auto'
                  role='group'
                  aria-label='Filter recordings by ownership'
                >
                  <button
                    type='button'
                    aria-pressed={activeListTab === 'all'}
                    onClick={() => handleTabChange('all')}
                    className={cn(
                      LIST_TAB_CLASS_NAME,
                      activeListTab === 'all'
                        ? 'bg-background text-foreground font-medium'
                        : 'text-muted-foreground/80 hover:text-foreground',
                    )}
                    data-track-category='RecordingsV2'
                    data-track-name='show_all_recordings'
                  >
                    All
                  </button>
                  <button
                    type='button'
                    aria-pressed={activeListTab === 'created'}
                    onClick={() => handleTabChange('created')}
                    className={cn(
                      LIST_TAB_CLASS_NAME,
                      activeListTab === 'created'
                        ? 'bg-background text-foreground font-medium'
                        : 'text-muted-foreground/80 hover:text-foreground',
                    )}
                    data-track-category='RecordingsV2'
                    data-track-name='show_created_by_me'
                  >
                    Created by me
                  </button>
                  <RecordingSharedWithMeTab
                    isActive={activeListTab === 'shared'}
                    onActivate={() => handleTabChange('shared')}
                    sharers={activeListTab === 'shared' ? availableCreators : []}
                    selectedSharerIds={selectedSharerIds}
                    onSelectedSharerIdsChange={setSelectedSharerIds}
                  />
                </div>

                <RecordingDateFilter value={selectedDatePreset} onChange={setSelectedDatePreset} />

                <RecordingLabelFilter
                  labels={manualLabels}
                  selectedLabels={selectedLabels}
                  onSelectedLabelsChange={setSelectedLabels}
                  resolveLabel={resolveLabel}
                />
              </div>

              <div className='col-start-2 row-start-1 flex items-center gap-2 sm:row-start-3'>
                {/* Disabled (LLM) */}
                {
                  // {/* Icon-only below `sm`, where this row shares a line with the title. */}
                  // <Button
                  //   type='button'
                  //   variant='outline'
                  //   onClick={() => setTemplatesOpen(true)}
                  //   className='h-9 gap-1.5 whitespace-nowrap rounded-xl border-border px-3 font-semibold hover:bg-muted/70 sm:px-4'
                  //   aria-label='Summary templates'
                  //   data-track-category='RecordingsV2'
                  //   data-track-name='open_summary_templates'
                  // >
                  //   <GridDashboardBento strokeWidth={2} className='size-4' />
                  //   <span className='hidden sm:inline'>Templates</span>
                  // </Button>
                }
                <Button
                  type='button'
                  variant='outline'
                  onClick={handleOpenAskAI}
                  className='h-9 gap-1.5 whitespace-nowrap rounded-xl border-border px-4 font-semibold hover:bg-muted/70'
                  data-track-category='RecordingsV2'
                  data-track-name='open_ask_ai'
                >
                  <XyneAIStar size={15} />
                  Ask AI
                </Button>
              </div>
            </div>
          </header>

          <AnimatePresence initial={false}>
            {showLiveRecording && (
              <motion.div
                key='live-recording-pill'
                className='w-full max-w-[852px]'
                initial={shouldReduceMotion ? { opacity: 1 } : { height: 0, opacity: 0 }}
                animate={shouldReduceMotion ? { opacity: 1 } : { height: 'auto', opacity: 1 }}
                exit={shouldReduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
                transition={
                  shouldReduceMotion
                    ? { duration: 0 }
                    : {
                        height: { duration: 0.42, ease: [0.22, 1, 0.36, 1] },
                        opacity: { duration: 0.2, ease: 'easeOut' },
                      }
                }
              >
                <motion.div
                  className='pb-4 pt-2'
                  initial={
                    shouldReduceMotion ? { opacity: 1 } : { y: -14, scale: 0.99, opacity: 0 }
                  }
                  animate={{ y: 0, scale: 1, opacity: 1 }}
                  exit={shouldReduceMotion ? { opacity: 0 } : { y: -8, scale: 0.995, opacity: 0 }}
                  transition={
                    shouldReduceMotion
                      ? { duration: 0 }
                      : { duration: 0.34, delay: 0.04, ease: [0.22, 1, 0.36, 1] }
                  }
                >
                  <RecordingsV2LivePill
                    title={liveRecordingTitle}
                    startedAt={liveRecordingStartedAt}
                    isPaused={recordingStatus === 'paused'}
                    pauseStartedAt={recordingPauseStartedAt}
                    accumulatedPausedMs={recordingAccumulatedPausedMs}
                    onOpenWindow={() => {
                      const openId = recordingCallId ?? liveRecording?.externalId;
                      if (openId) handleOpenLiveRecordingWindow(openId);
                    }}
                  />
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

          <main className='flex w-full max-w-[852px] flex-1 flex-col'>
            {showInitialSkeleton ? (
              <RecordingsV2Skeleton />
            ) : !isSearchActive && error && recordings.length === 0 ? (
              <div
                className='flex flex-1 flex-col items-center justify-center px-6 pb-28 text-center'
                role='alert'
              >
                <RecordingsEmptyStateIllustration />
                <h2 className='text-base font-semibold text-foreground'>
                  Couldn’t load recordings
                </h2>
                <p className='mt-1 max-w-md text-sm leading-6 text-muted-foreground'>
                  Something went wrong while loading recordings.
                </p>
                <Button
                  type='button'
                  onClick={refreshRecordings}
                  className='mt-5 rounded-3xl px-4 font-semibold shadow-xs'
                  data-track-category='RecordingsV2'
                  data-track-name='retry_load_recordings'
                >
                  Try again
                </Button>
              </div>
            ) : filteredRecordings.length === 0 && !showLiveRecording ? (
              <div className='flex flex-1 flex-col items-center justify-center px-6 pb-28 text-center'>
                <RecordingsEmptyStateIllustration />
                <h2 className='text-base font-semibold text-foreground'>
                  {isSearchActive ||
                  selectedSharerIds.length > 0 ||
                  selectedLabels.length > 0 ||
                  ownershipFilteredRecordings.length > 0
                    ? 'No matching recordings'
                    : activeListTab === 'shared'
                      ? 'No shared recordings yet'
                      : 'Start your first recording'}
                </h2>
                <p className='mt-1 min-h-10 max-w-sm text-sm text-muted-foreground'>
                  {isSearchActive
                    ? search.error
                      ? 'Search is unavailable right now. Try again in a moment.'
                      : 'No recordings match your search.'
                    : selectedLabels.length > 0
                      ? 'No recordings match the selected labels.'
                      : ownershipFilteredRecordings.length > 0
                        ? `No recordings found for ${getRecordingDatePresetLabel(selectedDatePreset).toLowerCase()}.`
                        : activeListTab === 'shared'
                          ? 'Recordings shared with you by others will appear here.'
                          : 'Capture a conversation and explore it with Ask AI.'}
                </p>
              </div>
            ) : filteredRecordings.length > 0 && scrollContainer ? (
              <Virtuoso
                customScrollParent={scrollContainer}
                data={rows}
                useWindowScroll={false}
                atBottomThreshold={100}
                endReached={loadMoreVisibleRecordings}
                rangeChanged={range => handleVisibleRangeChanged(range.startIndex)}
                computeItemKey={(_, row) => row.id}
                components={{
                  Footer: () => (
                    <div className='pb-24'>
                      {hasMoreVisibleRecordings && (
                        <div
                          className='flex items-center justify-center py-5 text-muted-foreground'
                          role='status'
                          aria-label='Loading more recordings'
                        >
                          <Spinner size={20} className='animate-spin' />
                        </div>
                      )}
                    </div>
                  ),
                }}
                itemContent={(_, row) =>
                  row.type === 'group' ? (
                    <div className='sticky top-24 z-10 py-2 text-sm font-medium text-muted-foreground/70'>
                      {row.label}
                    </div>
                  ) : (
                    <div className='pb-2'>
                      <RecordingsV2Pill
                        recording={row.item}
                        creator={usersById.get(row.item.createdByUserId) ?? null}
                        participantsLabel={formatRecordingParticipants(
                          getRecordingParticipantIds(
                            row.item.createdByUserId,
                            row.item.recordingParticipants,
                          ),
                          usersById,
                          currentUser?.id,
                        )}
                        tags={row.item.labels.filter(isResolved).filter(isManualLabel)}
                        suggestedTags={row.item.labels.filter(
                          label =>
                            isResolved(label) && resolveMethod(label) === TagMethod.AUTOMATED,
                        )}
                        pendingLabelCount={
                          row.item.labels.filter(label => !isResolved(label)).length
                        }
                        resolveLabel={resolveLabel}
                        hasNewSummary={unreadSummaryCallIds.has(row.item.id)}
                        onOpen={handleOpenRecording}
                        onShare={handleShareRecording}
                        onLeave={recording => void handleLeaveRecording(recording)}
                        onDelete={handleRequestDeleteRecording}
                      />
                    </div>
                  )
                }
              />
            ) : null}
          </main>
        </div>
      </div>

      <AnimatePresence initial={false} mode='sync'>
        {showRecordingLauncher && (
          <RecordingControlsOverlay
            key='recording-launcher'
            status={recordingStatus}
            onStart={handleStartRecording}
          />
        )}
      </AnimatePresence>

      {showAskAIContextModal && (
        <RecordingAskAIModal
          open={showAskAIContextModal}
          recordings={ownershipFilteredRecordings}
          users={users}
          currentUserId={currentUser?.id}
          resolveLabel={resolveLabel}
          onOpenChange={setShowAskAIContextModal}
          onConfirm={handleConfirmAskAIContext}
        />
      )}

      {shareRecording && (
        <Dialog
          open
          onOpenChange={open => !open && setShareRecording(null)}
          title='Share recording'
          testId='recordings-v2-share-dialog'
        >
          <RecordingShareModal recording={shareRecording} onClose={() => setShareRecording(null)} />
        </Dialog>
      )}

      {/* Disabled (LLM) */}
      {
        // {isTemplatesOpen && currentUser && (
        //   <Dialog
        //     open
        //     onOpenChange={open => !open && setTemplatesOpen(false)}
        //     title='Summary Templates'
        //     description='Create, edit, and share recording summary templates.'
        //     className={SUMMARY_TEMPLATES_DIALOG_CLASS}
        //     testId='recordings-v2-summary-templates-dialog'
        //   >
        //     {/* The list is held back while the linked template syncs. */}
        //     <SummaryTemplatesModal
        //       key={linkedTemplateId ?? 'browse'}
        //       templates={templateLinkState === 'resolving' ? [] : summaryTemplates}
        //       loading={summaryTemplatesLoading || templateLinkState === 'resolving'}
        //       selectedTemplateId={templateLinkState === 'found' ? linkedTemplateId : null}
        //       currentUserId={currentUser.id}
        //       currentUserName={getUserDisplayName(currentUser)}
        //       onClose={() => setTemplatesOpen(false)}
        //     />
        //   </Dialog>
        // )}
      }

      <RecordingDeleteDialog
        recording={deleteRecording}
        onOpenChange={open => !open && setDeleteRecording(null)}
        onConfirm={() => void handleConfirmDeleteRecording()}
      />
      <ConfirmDialog />
    </div>
  );
};

export default RecordingsV2Screen;
