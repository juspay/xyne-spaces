import { readTrackSource } from '../../../services/Analytics/trackSource';
import { ReactElement, useRef, useEffect, useLayoutEffect } from 'react';
import { useIsNarrowerThan } from '../../../hooks/useIsNarrowerThan';
import { ResizableGroup, Panel, Separator } from '../../ui/Resizable/Resizable';
import {
  Navigate,
  Outlet,
  useNavigate,
  useParams,
  useLocation,
  useNavigationType,
  useOutletContext,
  useSearchParams,
} from 'react-router-dom';
import ConversationPanelV2 from '../ConversationPannel/ConversationPanelV2';
import CanvasScreen from '../../Canvas/CanvasScreen';
// Disabled (LLM)
// import { ChannelSummary, ThreadSummary } from '../Summary';
import { ThreadSummary } from '../Summary';
import { ThreadMessages } from '../ThreadPannel';
import ThreadArtifactsPane from '../ThreadArtifactsPane/ThreadArtifactsPane';
import {
  announceThreadCard,
  announceThreadFile,
  announceThreadLink,
  channelPanelKey,
  onThreadPanelShowRequest,
  setThreadArtifactsNarrowLayout,
  setThreadPanelsYieldToAskAI,
  useThreadArtifactsPane,
} from '../../../hooks/useThreadArtifactsPane';
import { modalIsOpen, registerArtifactLinkOpener } from '../../../utils/artifactOpenMode';
import { getAgentItemsOpenMode } from '../../../utils/agentItemsOpenMode';
import { agentFileForPanel } from '../../../utils/agentFileForPanel';
import type { PanelFile } from '../../SharedWorkspacePanel/SharedWorkspacePanel.types';
import { registerAttachmentOpenRouter } from '../../../machines/attachmentViewerMachine';
import { xyneAIActor } from '../../../machines/xyneAIMachine';
import { useSelector } from '@xstate/react';
import { registerPanelCardOpener } from '../../../utils/threadPanelCards';
import { isStandaloneWindow } from '../../../utils/electronApp';
import { useZero } from '../../../hooks/useZero';
import { ChannelScopeType, isDeskChannelType } from '@xyne/shared';
import { useAuthContextValues } from '../../../hooks/useAuth';
import { mutators } from '../../../zero/mutators';
import { usePreviousChannelId } from '../../../hooks/usePreviousChannelId';
import { useChannel, useChannelParticipation } from '../../../hooks/useChannels';
import { useUser } from '../../../hooks/useUsers';
import { isUserDeactivated } from '../../../utils/userDisplayName';
import { setLastVisitedChannel } from '../../../hooks/useLastVisitedChannel';
import { useRouteContext } from '../../../hooks/useRouteContext';
import { usePlatform } from '../../../hooks/usePlatform';
import { useIsInPanelWebview } from '../../../hooks/useIsInPanelWebview';
import { useChannelDisplayName } from '../../../hooks/useChannelDisplayName';
import { CallExternalChatPanel } from '../../Call/CallExternalChatPanel/CallExternalChatPanel';
import { globalClickTracker } from '../../../services/Analytics/globalClickTracker';
import { channelTrackingMetadata } from '../../../services/Analytics/channelTracking';

interface ChatScreenContext {
  shouldStackThread?: boolean;
}

const FOCUS_THREAD_ARTIFACTS_LAYOUT_ID = 'focus-thread-artifacts';
const FOCUS_THREAD_PANEL_ID = 'chat-focus-thread';
const THREAD_ARTIFACTS_PANEL_ID = 'chat-thread-artifacts';

const ChatView = (): ReactElement => {
  const chatViewContainerRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const location = useLocation();
  // POP = back/forward. Used to stop CHANNEL_VIEWED's `source` replaying a stale
  // origin from history state (see the effect below).
  const navigationType = useNavigationType();
  const { channelId, conversationId, workspaceId } = useParams<{
    channelId: string;
    conversationId?: string;
    workspaceId?: string;
  }>();
  const { userId } = useParams<{ userId?: string }>();
  const context = useAuthContextValues();
  const zero = useZero();
  const [searchParams] = useSearchParams();

  // Canvas fullscreen state from URL params
  const isCanvasFullscreen = searchParams.get('canvasFullscreen') === 'true';

  // Get stacking context from ChatScreen
  const outletContext = useOutletContext<ChatScreenContext>();
  const shouldStackThreadFromParent = outletContext?.shouldStackThread || false;

  // Last channel for which CHANNEL_VIEWED was recorded this mount.
  const viewedChannelIdRef = useRef<string | undefined>(undefined);

  // Track previous channelId for navigation back on leave
  const previousChannelId = usePreviousChannelId(channelId);

  // Query channel data to check if it's a DM and if user's participation is closed
  const channel = useChannel(channelId || '');
  const channelUserStatus = useChannelParticipation(channelId || '');
  const { baseRoute } = useRouteContext();
  const { isMobile } = usePlatform();
  const isInPanelWebview = useIsInPanelWebview();
  const isAskAIBeside = useSelector(xyneAIActor, state => state.matches('open')) && !isMobile;
  const isAskAIBesideRef = useRef(isAskAIBeside);
  isAskAIBesideRef.current = isAskAIBeside;

  useLayoutEffect(() => {
    setThreadPanelsYieldToAskAI(isAskAIBeside);
    return (): void => setThreadPanelsYieldToAskAI(false);
  }, [isAskAIBeside]);

  useEffect(
    () =>
      onThreadPanelShowRequest(() => {
        if (isAskAIBesideRef.current) {
          xyneAIActor.send({ type: 'CLOSE' });
        }
      }),
    [],
  );
  const { displayName: channelDisplayName } = useChannelDisplayName(
    channel ?? null,
    context.userID,
  );

  // When rendered inside the browser-panel webview, reflect the current
  // channel/DM name in `document.title`. The webview's host listens for
  // `page-title-updated` (see BrowserTabsScreen.tsx:196) and uses it as the
  // tab label. Scoped to the webview so the main Electron window's title
  // isn't touched.
  useEffect(() => {
    if (!isInPanelWebview) return;
    if (!channelDisplayName) return;
    const previous = document.title;
    document.title = channelDisplayName;
    return () => {
      document.title = previous;
    };
  }, [isInPanelWebview, channelDisplayName]);

  // Check for group panel from URL params
  const { groupId } = useParams<{ groupId?: string }>();
  const isGroupPanelOpen = !!groupId;

  // CHANNEL_VIEWED: one event per channel entry, whichever way the user got here
  // (sidebar, search, mention, notification, deep link). Waits for the channel
  // row so the name/scope can ride along, then latches on channelId so
  // re-renders and thread navigation inside the same channel don't refire.
  //
  // `source` is the attribution: the navigating surface sets `state.trackSource`
  // (see useWorkspaceNavigate, which forwards NavigateOptions untouched) and
  // readTrackSource applies the rules: POP after the first load is the back
  // button (history_pop) — React Router replays the ORIGINAL state on history
  // navigation, so without this a back button would re-report whichever surface
  // the user first arrived from; the router's `default` key marks the first
  // load itself (deep link, refresh), which is `direct`, not history.
  //
  // No event label: for a DM the display name is the other person's name, and
  // eventLabel is stored verbatim and unmasked. The channel dimensions below
  // already carry everything reportable (channelTrackingMetadata drops the name
  // for DM scopes on purpose).
  useEffect(() => {
    if (!channel || !channelId) return;
    if (viewedChannelIdRef.current === channelId) return;
    viewedChannelIdRef.current = channelId;

    const source = readTrackSource(location.state, navigationType, location.key);

    globalClickTracker.trackManualEvent('CHANNEL', 'CHANNEL_VIEWED', undefined, {
      ...channelTrackingMetadata(channel),
      openedInThread: !!conversationId,
      source,
    });
  }, [channel, channelId, conversationId, location.state, location.key, navigationType]);

  // Reopen a closed DM: its status loads async (absent from the channel-status map), so key on channelUserStatus with a per-channel ref rather than the single-shot navigation ref.
  const reopenAttemptedForRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!channel || !channelId) return;

    const isDM =
      channel.scopeType === ChannelScopeType.DM || channel.scopeType === ChannelScopeType.GROUP_DM;
    if (!isDM) return;

    // Already handled this channel this visit.
    if (reopenAttemptedForRef.current === channelId) return;

    // Status not resolved yet (closed DMs load via a fallback query); this effect re-runs when it changes.
    if (channelUserStatus === undefined) return;

    reopenAttemptedForRef.current = channelId;

    if (channelUserStatus.isClosed) {
      zero.mutate(mutators.channel.reopenDm({ channelId, updatedAt: Date.now() }));
    }
  }, [channel, channelId, channelUserStatus, zero]);

  // Save the current channelId as the last visited channel.
  useEffect(() => {
    if (!channelId || !channel) return;
    if (baseRoute !== '/chat/dir') return;
    if (isDeskChannelType(channel.type)) return;
    setLastVisitedChannel(channelId, workspaceId ?? '');
  }, [channelId, channel, baseRoute]);

  // Check for canvas in hash with validation
  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const canvasIdMatch = location.hash.match(/#canvas=([a-zA-Z0-9-]+)/);
  const potentialCanvasId = canvasIdMatch ? canvasIdMatch[1] : undefined;

  // Validate that the ID is a valid UUID before using it (defense-in-depth)
  const canvasId =
    potentialCanvasId && UUID_REGEX.test(potentialCanvasId) ? potentialCanvasId : undefined;
  const isCanvasActive = !!canvasId;

  // Check for channel summary in hash and extract date params
  const isChannelSummaryActive = location.hash.startsWith('#channel-summary');

  // Check for thread summary mode - when active, thread shows in left panel, summary in right
  const isThreadSummaryActive = location.hash.startsWith('#thread-summary');

  // Disabled (LLM)
  // // Parse date params from hash (format: #channel-summary?dateFrom=...&dateTo=...)
  // const channelSummaryParams = ((): {
  //   dateFrom: string | undefined;
  //   dateTo: string | undefined;
  // } => {
  //   if (!isChannelSummaryActive) return { dateFrom: undefined, dateTo: undefined };
  //   const hashParts = location.hash.split('?');
  //   if (hashParts.length < 2) return { dateFrom: undefined, dateTo: undefined };
  //   const params = new URLSearchParams(hashParts[1]);
  //   return {
  //     dateFrom: params.get('dateFrom') || undefined,
  //     dateTo: params.get('dateTo') || undefined,
  //   };
  // })();

  const externalChatCallId = searchParams.get('external-call-chat');
  const isExternalChatActive = !!externalChatCallId;

  const isThreadActive = !!conversationId;
  const isFocusThread = isThreadActive && searchParams.get('focusThread') === '1';
  const threadArtifactsPane = useThreadArtifactsPane(isFocusThread ? conversationId : null);
  const showThreadArtifacts = isFocusThread && threadArtifactsPane.isOpen && !!conversationId;
  const isProfileActive = !!userId;
  const channelPaneKey = channelId && !isThreadActive ? channelPanelKey(channelId) : null;
  const channelPane = useThreadArtifactsPane(channelPaneKey);
  const otherSecondaryActive =
    isCanvasActive || isProfileActive || isGroupPanelOpen || isExternalChatActive;
  const showChannelPane = !!channelPaneKey && channelPane.isOpen && !otherSecondaryActive;
  const isThreadProfileActive = isThreadActive && isProfileActive;
  // Deactivated-user profile: reached from Cmd+K's fallback when the target
  // has no prior DM. Render the profile route full-viewport (like the
  // focus-thread branch below), so the anchor channel behind is suppressed and
  // the Slack-style layout inside ProfileSidebar owns the screen.
  const deactivatedProfileUser = useUser(userId ?? '');
  const isDeactivatedProfileActive =
    isProfileActive &&
    !isThreadActive &&
    !!deactivatedProfileUser &&
    isUserDeactivated(deactivatedProfileUser);
  const showSecondaryPanel =
    isThreadActive ||
    isCanvasActive ||
    isProfileActive ||
    // Disabled (LLM)
    // isChannelSummaryActive ||
    isGroupPanelOpen ||
    isExternalChatActive ||
    showChannelPane;
  const { isNarrower: isNarrowView, isMeasured: isSecondaryPanelMeasured } = useIsNarrowerThan(
    chatViewContainerRef,
    900,
    showSecondaryPanel,
  );
  const showMeasuredSecondaryPanel = showSecondaryPanel && isSecondaryPanelMeasured;

  // Stack when either narrow view OR parent says to stack (XyneAI > 700px with thread).
  // NOTE: shouldStack can now flip freely at any width without causing a remount of
  // ConversationPanelV2, because the restructured render below always places
  // ConversationPanelV2 in the same PanelGroup > Panel position regardless of
  // shouldStack. The flag only controls how the *secondary* panel is shown
  // (overlay vs side-by-side).
  useEffect(() => {
    if (isFocusThread && isSecondaryPanelMeasured) {
      setThreadArtifactsNarrowLayout(isNarrowView);
    }
  }, [isFocusThread, isSecondaryPanelMeasured, isNarrowView]);

  const shouldStack = isNarrowView || shouldStackThreadFromParent;

  const canFocusThread =
    !isMobile &&
    !isStandaloneWindow() &&
    !shouldStackThreadFromParent &&
    !searchParams.get('ticketId');
  const mainPaneShowsThread =
    !!conversationId &&
    ((isThreadProfileActive && isFocusThread && !!channelId) || shouldStackThreadFromParent);
  const mainPaneLinkSource = mainPaneShowsThread ? conversationId : `channel:${channelId ?? ''}`;
  const linkTakesThread =
    !!conversationId &&
    !isThreadProfileActive &&
    !isThreadSummaryActive &&
    (isFocusThread || canFocusThread);
  useEffect(() => {
    if (!channelId) return undefined;
    return registerArtifactLinkOpener((url, source) => {
      if (conversationId) {
        if (!linkTakesThread) return false;
        if (source !== null && source !== conversationId) return false;
        if (!isFocusThread) {
          const params = new URLSearchParams(location.search);
          params.set('focusThread', '1');
          void navigate(`${location.pathname}?${params.toString()}${location.hash}`);
        }
        announceThreadLink(conversationId, url);
        return true;
      }
      if (!channelPaneKey || otherSecondaryActive) return false;
      announceThreadLink(channelPaneKey, url);
      return true;
    });
  }, [
    channelId,
    conversationId,
    channelPaneKey,
    linkTakesThread,
    isFocusThread,
    otherSecondaryActive,
    location.pathname,
    location.search,
    location.hash,
    navigate,
  ]);

  useEffect(() => {
    if (!conversationId || !linkTakesThread) return undefined;
    const fileFor = (
      attachments: Parameters<typeof agentFileForPanel>[0],
      startIndex: number,
    ): PanelFile | null =>
      getAgentItemsOpenMode() === 'side-panel' && !modalIsOpen()
        ? agentFileForPanel(attachments, startIndex, conversationId)
        : null;
    return registerAttachmentOpenRouter({
      accepts: (attachments, startIndex) => fileFor(attachments, startIndex) !== null,
      open: (attachments, startIndex) => {
        const file = fileFor(attachments, startIndex);
        if (!file) return;
        if (!isFocusThread) {
          const params = new URLSearchParams(location.search);
          params.set('focusThread', '1');
          void navigate(`${location.pathname}?${params.toString()}${location.hash}`);
        }
        announceThreadFile(conversationId, file);
      },
    });
  }, [
    conversationId,
    linkTakesThread,
    isFocusThread,
    location.pathname,
    location.search,
    location.hash,
    navigate,
  ]);

  useEffect(() => {
    if (!conversationId || !linkTakesThread) return undefined;
    return registerPanelCardOpener((cardConversationId, card) => {
      if (cardConversationId !== conversationId) return false;
      if (getAgentItemsOpenMode() !== 'side-panel' || modalIsOpen()) return false;
      if (!isFocusThread) {
        const params = new URLSearchParams(location.search);
        params.set('focusThread', '1');
        void navigate(`${location.pathname}?${params.toString()}${location.hash}`);
      }
      announceThreadCard(conversationId, card);
      return true;
    });
  }, [
    conversationId,
    linkTakesThread,
    isFocusThread,
    location.pathname,
    location.search,
    location.hash,
    navigate,
  ]);

  // Percentages — bare numbers are read as pixels by react-resizable-panels.
  const defaultConversationPannelSize = '50%';
  const minConversationPannelSize = '25%';
  const defaultSecondaryPanelSize = '50%';
  const minSecondaryPanelSize = '40%';
  const minArtifactsPanelSize = '30%';

  if (channelId === undefined) {
    void navigate('/chat', { replace: true });
  }

  if (isDeskChannelType(channel?.type) && channelId && workspaceId) {
    // Desk/email channels live in the support screen, not the chat view.
    // Preserve the conversation (and mail, if present) so SupportScreen's
    // deeplink resolver can land on the exact ticket + email instead of
    // dropping context at the channel root. conversationId may sit in the
    // route param (/chat/dir/:channelId/:conversationId) or in the
    // `#origin=` hash (/chat/dir/:channelId#origin=:conversationId).
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
    const deeplinkConversationId = conversationId || hashParams.get('origin') || undefined;
    const mailId = searchParams.get('mail');
    const params = new URLSearchParams();
    if (deeplinkConversationId) params.set('conversationId', deeplinkConversationId);
    if (mailId) params.set('mail', mailId);
    const qs = params.toString();
    return <Navigate to={`/${workspaceId}/support/${channelId}${qs ? `?${qs}` : ''}`} replace />;
  }

  // Check for the problematic URL pattern on mobile:
  // /chat/dir/${channelId}?tab=tickets&ticketId=${ticketId}&conversationId=${conversationId}
  // On mobile, render ThreadMessages directly instead of the normal ChatView
  const tab = searchParams.get('tab');
  const ticketId = searchParams.get('ticketId');
  const ticketConversationId = searchParams.get('conversationId');
  const isMobileTicketView =
    isMobile && tab === 'tickets' && ticketId && ticketConversationId && channelId;

  // Early return for mobile ticket view - render ThreadMessages directly
  if (isMobileTicketView) {
    // Navigate to add selectedTab=details to the URL
    const newSearchParams = new URLSearchParams(searchParams);
    if (!newSearchParams.has('selectedTab')) {
      newSearchParams.set('selectedTab', 'details');
      void navigate(`${location.pathname}?${newSearchParams.toString()}${location.hash}`, {
        replace: true,
      });
    }
    return (
      <ThreadMessages
        channelId={channelId}
        conversationId={ticketConversationId}
        ticketId={ticketId}
        showHeader={false}
      />
    );
  }

  const workspacePanelSeparator = (
    <Separator
      aria-label='Resize workspace panel'
      className='w-0 transition-colors cursor-col-resize items-center justify-center group z-10'
    >
      <div className='w-0 h-full bg-transparent group-hover:bg-primary group-active:bg-primary outline-solid outline-1 outline-transparent group-hover:outline-primary group-active:outline-primary'></div>
    </Separator>
  );

  if (isFocusThread && !isThreadProfileActive) {
    const showArtifactsBeside = showThreadArtifacts && !isNarrowView;
    return (
      <div
        ref={chatViewContainerRef}
        data-component='ChatView'
        className={`w-full h-full overflow-hidden relative ${isInPanelWebview ? '' : 'rounded-2xl'}`}
      >
        <ResizableGroup
          orientation='horizontal'
          className='h-full'
          autoSaveId={FOCUS_THREAD_ARTIFACTS_LAYOUT_ID}
          panelIds={[
            FOCUS_THREAD_PANEL_ID,
            ...(showArtifactsBeside ? [THREAD_ARTIFACTS_PANEL_ID] : []),
          ]}
        >
          <Panel
            id={FOCUS_THREAD_PANEL_ID}
            defaultSize={showArtifactsBeside ? defaultConversationPannelSize : '100%'}
            minSize={minConversationPannelSize}
          >
            <div className='h-full'>
              <Outlet />
            </div>
          </Panel>
          {showArtifactsBeside && conversationId && (
            <>
              {workspacePanelSeparator}
              <Panel
                id={THREAD_ARTIFACTS_PANEL_ID}
                defaultSize={defaultSecondaryPanelSize}
                minSize={minArtifactsPanelSize}
              >
                <ThreadArtifactsPane
                  paneKey={conversationId}
                  conversationId={conversationId}
                  onCollapse={threadArtifactsPane.close}
                />
              </Panel>
            </>
          )}
        </ResizableGroup>
        {showThreadArtifacts && isNarrowView && conversationId && (
          <div className='absolute inset-0 bg-background z-10 rounded-2xl animate-slide-in-from-right'>
            <ThreadArtifactsPane
              paneKey={conversationId}
              conversationId={conversationId}
              onCollapse={threadArtifactsPane.close}
              closeOnEscape
            />
          </div>
        )}
      </div>
    );
  }

  // Deactivated-user profile: render ProfileSidebar full-viewport (see
  // isDeactivatedProfileActive above) — the anchor channel behind it is
  // suppressed so the Slack-style layout inside ProfileSidebar owns the screen.
  if (isDeactivatedProfileActive) {
    return (
      <div
        ref={chatViewContainerRef}
        data-component='ChatView'
        className={`w-full h-full overflow-hidden relative ${isInPanelWebview ? '' : 'rounded-2xl'}`}
      >
        <Outlet />
      </div>
    );
  }

  // Disabled (LLM)
  // // Handler to close channel summary
  // const handleCloseChannelSummary = (): void => {
  //   void navigate(`${baseRoute}/${channelId}`);
  // };

  // Handler to close thread summary - removes hash and goes back to normal view
  const handleCloseThreadSummary = (): void => {
    void navigate(`${baseRoute}/${channelId}/${conversationId}`);
  };

  // Handler to toggle canvas fullscreen mode
  const toggleCanvasFullscreen = (): void => {
    const newSearchParams = new URLSearchParams(searchParams);
    if (isCanvasFullscreen) {
      newSearchParams.delete('canvasFullscreen');
    } else {
      newSearchParams.set('canvasFullscreen', 'true');
    }
    const searchString = newSearchParams.toString();
    const newUrl = `${location.pathname}${searchString ? `?${searchString}` : ''}${location.hash}`;
    void navigate(newUrl, { replace: true });
  };

  const handleCloseCanvas = (): void => {
    const newSearchParams = new URLSearchParams(searchParams);
    newSearchParams.delete('canvasFullscreen');
    const searchString = newSearchParams.toString();
    void navigate(`${location.pathname}${searchString ? `?${searchString}` : ''}`);
  };

  // Secondary panel content — defined once, reused for both overlay and
  // side-by-side layouts so there is no JSX duplication.
  const secondaryPanelContent =
    showChannelPane && channelPaneKey ? (
      <ThreadArtifactsPane
        paneKey={channelPaneKey}
        conversationId={null}
        channelId={channelId ?? null}
        onCollapse={channelPane.close}
        closeOnEscape={shouldStack}
      />
    ) : isExternalChatActive ? (
      <CallExternalChatPanel callExternalId={externalChatCallId} />
    ) : isCanvasActive ? (
      <CanvasScreen
        canvasId={canvasId}
        isFullscreen={isCanvasFullscreen}
        onToggleFullscreen={toggleCanvasFullscreen}
        onClose={handleCloseCanvas}
      />
    ) : (
      // Disabled (LLM)
      // ) : isChannelSummaryActive ? (
      //   <ChannelSummary
      //     channelId={channelId ?? ''}
      //     channelName={channel?.['name'] || 'channel'}
      //     {...(channel?.scopeType && { scopeType: channel.scopeType as string })}
      //     dateFrom={channelSummaryParams.dateFrom}
      //     dateTo={channelSummaryParams.dateTo}
      //     onClose={handleCloseChannelSummary}
      //   />
      <Outlet />
    );

  return (
    <div
      ref={chatViewContainerRef}
      data-component='ChatView'
      className={`w-full h-full overflow-hidden relative ${isInPanelWebview ? '' : 'rounded-2xl'}`}
    >
      {isThreadSummaryActive && conversationId && channelId ? (
        // Thread Summary Mode — unchanged; ConversationPanelV2 is not rendered
        // here so no remount risk from shouldStack flips.
        shouldStack ? (
          <>
            <ThreadMessages channelId={channelId} conversationId={conversationId} />
            <div className='absolute inset-0 bg-background z-10 rounded-2xl animate-slide-in-from-right'>
              <ThreadSummary
                conversationId={conversationId}
                channelName={channel?.['name'] || 'thread'}
                {...(channel?.scopeType && { scopeType: channel.scopeType as string })}
                onClose={handleCloseThreadSummary}
              />
            </div>
          </>
        ) : (
          <ResizableGroup
            orientation='horizontal'
            className='h-full'
            autoSaveId={`${channelId}-thread-summary`}
          >
            <Panel
              id='chat-thread'
              defaultSize={defaultConversationPannelSize}
              minSize={minConversationPannelSize}
            >
              <div className='h-full animate-slide-in-from-right'>
                <ThreadMessages channelId={channelId} conversationId={conversationId} />
              </div>
            </Panel>
            <Separator className='w-[2px] transition-colors cursor-col-resize flex items-center justify-center group'>
              <div
                id='panel-resize-divider'
                className='w-[2px] h-full bg-border group-hover:bg-primary group-active:bg-primary'
              ></div>
            </Separator>
            <Panel
              id='chat-thread-summary'
              defaultSize={defaultSecondaryPanelSize}
              minSize={minSecondaryPanelSize}
            >
              <div className='h-full bg-muted animate-slide-in-from-right'>
                <ThreadSummary
                  conversationId={conversationId}
                  channelName={channel?.['name'] || 'thread'}
                  {...(channel?.scopeType && { scopeType: channel.scopeType as string })}
                  onClose={handleCloseThreadSummary}
                />
              </div>
            </Panel>
          </ResizableGroup>
        )
      ) : (
        // Normal mode (including channel summary) — ConversationPanelV2 is ALWAYS
        // inside the same PanelGroup > Panel regardless of shouldStack. The
        // shouldStack flag only controls whether the secondary panel (thread,
        // canvas, profile, etc.) appears as a side-by-side resizable panel or as
        // an absolute overlay that slides in from the right. This means shouldStack
        // can flip at any width (panel resize, browser panel open/close, window
        // resize) without ever remounting ConversationPanelV2 or ChatListV3.
        <>
          <ResizableGroup
            orientation='horizontal'
            className='h-full'
            autoSaveId={
              isChannelSummaryActive && channelId
                ? `${channelId}-channel-summary`
                : channelId || null
            }
            panelIds={[
              ...(isCanvasFullscreen ? [] : ['chat-conv-panel']),
              ...(showMeasuredSecondaryPanel && !shouldStack && !shouldStackThreadFromParent
                ? ['chat-secondary-panel']
                : []),
            ]}
          >
            {/* Conversation Panel — stable position forever */}
            {!isCanvasFullscreen && (
              <Panel
                id='chat-conv-panel'
                defaultSize={
                  showMeasuredSecondaryPanel && !shouldStack
                    ? defaultConversationPannelSize
                    : '100%'
                }
                minSize={minConversationPannelSize}
              >
                <div className='h-full' data-link-source={mainPaneLinkSource}>
                  {isThreadProfileActive && isFocusThread && channelId && conversationId ? (
                    <ThreadMessages channelId={channelId} conversationId={conversationId} />
                  ) : shouldStackThreadFromParent && conversationId ? (
                    <Outlet />
                  ) : (
                    <ConversationPanelV2
                      channelId={channelId ?? ''}
                      previousChannelId={previousChannelId}
                    />
                  )}
                </div>
              </Panel>
            )}

            {/* Side-by-side secondary panel — only when wide enough */}
            {showMeasuredSecondaryPanel && !shouldStack && !shouldStackThreadFromParent && (
              <>
                {isCanvasFullscreen ? null : showChannelPane ? (
                  workspacePanelSeparator
                ) : (
                  <Separator className='w-[2px] transition-colors cursor-col-resize flex items-center justify-center group'>
                    <div
                      id='panel-resize-divider'
                      className='w-[2px] h-full bg-border group-hover:bg-primary group-active:bg-primary'
                    ></div>
                  </Separator>
                )}
                <Panel
                  id='chat-secondary-panel'
                  defaultSize={isCanvasFullscreen ? '100%' : defaultSecondaryPanelSize}
                  minSize={isCanvasFullscreen ? '100%' : minSecondaryPanelSize}
                >
                  <div className='h-full'>{secondaryPanelContent}</div>
                </Panel>
              </>
            )}
          </ResizableGroup>

          {/* Overlay secondary panel — slides over chat when viewport is narrow */}
          {showMeasuredSecondaryPanel && shouldStack && !shouldStackThreadFromParent && (
            <div className='absolute inset-0 bg-background z-10 rounded-2xl animate-slide-in-from-right'>
              {secondaryPanelContent}
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default ChatView;
