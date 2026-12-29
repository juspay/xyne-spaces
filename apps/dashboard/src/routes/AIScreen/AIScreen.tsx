import type { XyneAiSendTrigger } from '../../services/Analytics/xyneAiTracking';
import {
  type ReactElement,
  type ReactNode,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { useNavigate, useParams, useLocation, useNavigationType } from 'react-router-dom';
import { toast } from 'sonner';
import { Upload } from 'lucide-react';
import { SidebarLeftOpen } from '@xyne/icons';
import { AIShell, type WorkspacePanelControls } from '../../components/AIScreen/AIShell';
import { ArtifactAppPane } from '../../components/AIScreen/ReactArtifact/ArtifactAppPane';
import { AppCreationModeProvider } from '../../components/AIScreen/ReactArtifact/appCreationModeContext';
import { useAppModeCollapseSidebar } from '../../hooks/useAppModeCollapseSidebar';
import { useClawAgentDetail } from '../../hooks/useClawAgentDetail';
import { useAppCreationMode } from '../../components/AIScreen/ReactArtifact/useAppCreationMode';
import { AIEmptyState } from '../../components/AIScreen/AIEmptyState';
import {
  AIComposer,
  type AIComposerHandle,
  type AIComposerAttachment,
} from '../../components/AIScreen/AIComposer';
import type { ComposerContext } from '../../components/AIScreen/composerContext';
import { AIChatThread, type AIChatThreadHandle } from '../../components/AIScreen/AIChatThread';
import { CitationDocsProvider, useCitationDocs } from '../../components/AIScreen/citationDocs';
import {
  DesignStudioProvider,
  useDesignStudio,
  hasDesignHtml,
  PageSelectionProvider,
} from '../../components/AIScreen/Workspace';
import type { ConversationArtifact } from '../../services/XyneAI/XyneAIArtifactsService';
import { isLocalDiffArtifact } from '../../components/AIScreen/Workspace/LocalDiffView';
import {
  WorkspacePane,
  useConversationArtifacts,
  DeliveredArtifactsContext,
  indexDeliveredArtifacts,
  type DeliveredArtifacts,
  type WorkspaceAppMode,
  type WorkspaceOpenRequest,
} from '../../components/AIScreen/Workspace';
import { xyneAIStreamManager } from '../../services/XyneAI/XyneAIStreamManager';
import { globalClickTracker } from '../../services/Analytics/globalClickTracker';
import { readTrackSource } from '../../services/Analytics/trackSource';
import { useV2SessionInvalidator } from '../../hooks/useAskAISessionsV2';
import { moveV2ConversationToProject } from '../../services/XyneAI/XyneAISessionsV2Service';
import { useSelectedAgent } from '../../hooks/useSelectedAgent';
import { ASSISTANT_PANEL_ATTR } from '../../components/Assistant/buddy/constants';
import { useAssistantActions } from '../../components/Assistant/useAssistantActions';
import type { AssistantRouting } from '../../components/Assistant/useRoutedSubmit';
import { useUserPreference } from '../../machines/userPreferencesMachine';
import { AI_ACTIVE_SESSION_KEY, AI_SHOW_CHAT_VIEW_KEY } from './aiSessionStorage';

function CitationWorkspaceOpener({
  onOpenSources,
  onCloseAll,
}: {
  onOpenSources: () => void;
  onCloseAll: () => void;
}): null {
  const citations = useCitationDocs();
  const activeId = citations?.activeId ?? null;
  const docCount = citations?.docs.length ?? 0;
  useEffect(() => {
    if (!activeId) return;
    onOpenSources();
  }, [activeId, onOpenSources]);
  const hadDocs = useRef(false);
  useEffect(() => {
    const had = hadDocs.current;
    hadDocs.current = docCount > 0;
    if (had && docCount === 0) onCloseAll();
  }, [docCount, onCloseAll]);
  return null;
}

const AUTO_OPEN_SKIPPED_KINDS = new Set<ConversationArtifact['kind']>(['UPLOAD', 'LINK']);

function useSessionStreaming(conversationId: string | null): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => xyneAIStreamManager.subscribe(() => onChange()),
    [],
  );
  const getSnapshot = useCallback(
    () =>
      conversationId !== null &&
      xyneAIStreamManager.getStreamingSessionIds().includes(conversationId),
    [conversationId],
  );
  return useSyncExternalStore(subscribe, getSnapshot);
}

function WorkspaceAutoOpener({
  conversationKey,
  conversationId,
  artifacts,
  loaded,
  onOpen,
}: {
  conversationKey: number;
  conversationId: string | null;
  artifacts: ConversationArtifact[];
  loaded: boolean;
  onOpen: (tab: WorkspaceOpenRequest['tab'], artifactId?: string) => void;
}): null {
  const studio = useDesignStudio();
  const messages = studio?.messages ?? [];
  const streaming = useSessionStreaming(conversationId);
  const agentSlug = useMemo(
    () => [...messages].reverse().find(m => m.agentSlug)?.agentSlug,
    [messages],
  );
  const { data: agent } = useClawAgentDetail(agentSlug);
  const hideLivePreview = agent?.config?.['hideLivePreview'] === true;
  const designRunActive = useMemo(() => {
    const lastUser = [...messages].reverse().find(m => m.type === 'user');
    return /^\s*\/(design|dashboard)\b/i.test(lastUser?.content ?? '');
  }, [messages]);
  const draftMessageId = useMemo(() => {
    const last = [...messages].reverse().find(m => m.type === 'bot');
    if (!last) return null;
    return hasDesignHtml(last.content || last.streamingContent || '') ? last.id : null;
  }, [messages]);

  const ranIn = useRef<number | null>(null);
  useEffect(() => {
    if (streaming) ranIn.current = conversationKey;
  }, [streaming, conversationKey]);

  const openedForDraft = useRef<string | null>(null);
  useEffect(() => {
    if (!draftMessageId || openedForDraft.current === draftMessageId) return;
    openedForDraft.current = draftMessageId;
    if (ranIn.current !== conversationKey) return;
    onOpen('artifacts');
  }, [draftMessageId, onOpen, conversationKey]);

  const seenArtifacts = useRef<{ key: number; stamps: Map<string, string> } | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const previous = seenArtifacts.current;
    const sameConversation = previous?.key === conversationKey;
    const stamps = new Map(sameConversation ? previous.stamps : []);
    for (const a of artifacts) stamps.set(a.id, a.updatedAt);
    seenArtifacts.current = { key: conversationKey, stamps };
    if (!sameConversation || ranIn.current !== conversationKey) return;
    const seen = previous.stamps;
    const designVersionRefs = new Set(
      artifacts
        .filter(a => a.kind === 'DESIGN_HTML' && a.latestVersionRef)
        .map(a => a.latestVersionRef as string),
    );
    const fresh = artifacts.filter(
      a =>
        (!seen.has(a.id) || (a.kind === 'PAGE' && seen.get(a.id) !== a.updatedAt)) &&
        !AUTO_OPEN_SKIPPED_KINDS.has(a.kind) &&
        !(
          hideLivePreview &&
          (a.kind === 'PREVIEW' || a.kind === 'DIFF') &&
          !isLocalDiffArtifact(a)
        ) &&
        !(a.kind === 'FILE' && designVersionRefs.has(a.refId)),
    );
    if (fresh.length === 0) return;
    const rank = (kind: ConversationArtifact['kind']): number =>
      kind === 'DESIGN_HTML'
        ? 0
        : kind === 'REVIEW_ROOM'
          ? 1
          : kind === 'LESSON'
            ? 1
            : kind === 'CANVAS'
              ? 1
              : kind === 'REACT_APP'
                ? 2
                : kind === 'PREVIEW'
                  ? 3
                  : kind === 'DIFF'
                    ? 4
                    : kind === 'SPEC'
                      ? 5
                      : kind === 'FILE'
                        ? 6
                        : kind === 'LINK'
                          ? 7
                          : 8;
    const best = [...fresh].sort((a, b) => rank(a.kind) - rank(b.kind))[0]!;
    const tab =
      best.kind === 'PAGE'
        ? designRunActive
          ? 'artifacts'
          : 'sources'
        : best.kind === 'DIFF' || best.kind === 'PREVIEW'
          ? 'preview'
          : 'artifacts';
    onOpen(tab, best.id);
  }, [artifacts, loaded, conversationKey, onOpen, designRunActive, hideLivePreview]);
  return null;
}

interface AIScreenProps {
  basePath?: string;
  sidebar?: ReactNode;
  emptyState?: (send: (text: string) => void) => ReactNode;
}

const AIScreen = ({ basePath = 'ai', sidebar, emptyState }: AIScreenProps = {}): ReactElement => {
  const { workspaceId, sessionId: routeSessionId } = useParams<{
    workspaceId?: string;
    sessionId?: string;
  }>();
  const location = useLocation();
  const navigationType = useNavigationType();
  /** '' for the landing page — `chat/new` is the literal, not a session id. */
  const sessionFromUrl = routeSessionId && routeSessionId !== 'new' ? routeSessionId : '';

  // The URL is the source of truth for the thread. `/ai/chat/new` means a NEW
  // chat — full stop. The old sessionStorage restore is gone: it predates
  // threads having URLs, and once they did it turned "new" into "whatever you
  // had open last" (observed: navigating to chat/new landed on the most recent
  // thread). Reload-keeps-your-chat now comes from the thread being in the URL,
  // and the Library/daily-brief handoff navigates to the thread URL directly.
  const [activeSessionId, setActiveSessionId] = useState(() => sessionFromUrl);
  // The remembered chat view and session are /ai's (its handoffs read them). An embedding
  // screen (Xyne Oats) neither reads nor writes them, so its `chat/new` is always its landing.
  const ownsAIStorage = basePath === 'ai';
  const [showChatView, setShowChatView] = useState(() =>
    sessionFromUrl ? true : ownsAIStorage && sessionStorage.getItem(AI_SHOW_CHAT_VIEW_KEY) === '1',
  );
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [initialQuery, setInitialQuery] = useState<string>('');
  const [initialAttachments, setInitialAttachments] = useState<AIComposerAttachment[] | undefined>(
    undefined,
  );
  const [initialExtras, setInitialExtras] = useState<ComposerContext | undefined>(undefined);
  /** Which affordance on the landing composer sent `initialQuery` (analytics only). */
  const [initialTrigger, setInitialTrigger] = useState<XyneAiSendTrigger | undefined>(undefined);
  const [chatKey, setChatKey] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dropZoneRef = useRef<HTMLDivElement | null>(null);
  const landingComposerRef = useRef<AIComposerHandle | null>(null);
  const [landingVoiceHost, setLandingVoiceHost] = useState<HTMLElement | null>(null);
  const chatThreadRef = useRef<AIChatThreadHandle | null>(null);
  const dragCounterRef = useRef(0);
  const showChatViewRef = useRef(showChatView);
  // Latest composer context reported by whichever composer is mounted. Lets us
  // carry the user's selections (channels, KB, web search, …) into a recent
  // chat instead of clearing them — matching XyneAISidebar.
  const lastContextRef = useRef<ComposerContext | undefined>(undefined);
  const navigate = useNavigate();
  const { selectedAgentSlug, setSelectedAgentSlug } = useSelectedAgent();
  const isV2 = true;
  const effectiveAgentSlug = selectedAgentSlug;
  const { invalidateSessions: invalidateV2Sessions } = useV2SessionInvalidator();
  // Above the thread, whose remounts would otherwise drop the local turns.
  const assistant = useAssistantActions({ enabled: true });
  const { reset: resetAssistant } = assistant;

  useEffect(() => {
    showChatViewRef.current = showChatView;
  }, [showChatView]);

  // ── Thread ↔ URL, two-way ────────────────────────────────────────────────
  // Each direction fires only when ITS OWN source actually changed, tracked in
  // a ref. Dep-array firing is not enough: effects run in the commit where the
  // OTHER side is still stale. Concretely, clicking New Chat sets
  // activeSessionId='' while the URL param still holds the old thread — an
  // unguarded URL→state effect then "corrects" the state right back to the old
  // thread, which is exactly the bounce this replaced.

  // state → URL. `location.search` is carried so ?mode=create-app survives.
  const lastPushedSession = useRef(activeSessionId);
  useEffect(() => {
    if (lastPushedSession.current === activeSessionId) return;
    lastPushedSession.current = activeSessionId;
    const target = activeSessionId || 'new';
    if ((routeSessionId ?? 'new') === target) return;
    if (!workspaceId) return;
    void navigate(`/${workspaceId}/${basePath}/chat/${target}${location.search}`, {
      replace: true,
    });
  }, [activeSessionId, routeSessionId, workspaceId, basePath, location.search, navigate]);

  // URL → state, for Back/Forward and pasted links.
  const lastSeenUrlSession = useRef(sessionFromUrl);
  useEffect(() => {
    if (lastSeenUrlSession.current === sessionFromUrl) return;
    lastSeenUrlSession.current = sessionFromUrl;
    if (sessionFromUrl === activeSessionId) return;
    // Keep the other direction's ref in step, so this externally-driven change
    // is not then re-announced as a state change.
    lastPushedSession.current = sessionFromUrl;
    // Back, Forward or a pasted link opens a chat the user did not start from a
    // project row. Without this, the project they picked earlier would still be
    // pending and the next conversation id to arrive — this existing chat —
    // would be filed into it.
    setPendingProjectId(null);
    setActiveSessionId(sessionFromUrl);
    setShowChatView(Boolean(sessionFromUrl));
    setInitialQuery('');
    setInitialAttachments(undefined);
    setChatKey(prev => prev + 1);
    resetAssistant();
  }, [sessionFromUrl, activeSessionId, resetAssistant]);

  useEffect(() => {
    if (!ownsAIStorage) return;
    if (activeSessionId) {
      sessionStorage.setItem(AI_ACTIVE_SESSION_KEY, activeSessionId);
    } else {
      sessionStorage.removeItem(AI_ACTIVE_SESSION_KEY);
    }
  }, [activeSessionId, ownsAIStorage]);

  useEffect(() => {
    if (ownsAIStorage) sessionStorage.setItem(AI_SHOW_CHAT_VIEW_KEY, showChatView ? '1' : '0');
  }, [showChatView, ownsAIStorage]);

  // Prevent completion toast notifications when on the /ai page
  useEffect(() => {
    xyneAIStreamManager.setOnAIPage(true);
    return () => {
      xyneAIStreamManager.setOnAIPage(false);
    };
  }, []);

  // XYNE_AI_OPENED for the full page. Once per mount: switching threads inside
  // the page is SELECT_CONVERSATION / NEW_CHAT, not a new open. `source` comes
  // from the navigating surface's `state.trackSource`; back/forward reports
  // history_pop and a pasted link reports direct (see readTrackSource).
  // The open is a single moment, so the effect has no reactive inputs: it
  // reads the arrival attribution off a per-render snapshot ref instead of
  // depending on it, which would re-report an open on every thread switch.
  const pageOpenSnapshotRef = useRef({
    locationState: location.state as unknown,
    locationKey: location.key,
    navigationType,
    sessionFromUrl,
    effectiveAgentSlug,
  });
  pageOpenSnapshotRef.current = {
    locationState: location.state as unknown,
    locationKey: location.key,
    navigationType,
    sessionFromUrl,
    effectiveAgentSlug,
  };
  useEffect(() => {
    const snap = pageOpenSnapshotRef.current;
    const source = readTrackSource(snap.locationState, snap.navigationType, snap.locationKey);
    const openedAt = Date.now();
    globalClickTracker.trackManualEvent('XyneAI', 'XYNE_AI_OPENED', undefined, {
      surface: 'page',
      source,
      contextType: 'general',
      resumedConversation: !!snap.sessionFromUrl,
      agentSlug: snap.effectiveAgentSlug ?? 'ask-ai',
    });
    return () => {
      globalClickTracker.trackManualEvent('XyneAI', 'XYNE_AI_CLOSED', undefined, {
        surface: 'page',
        source,
        msOpen: Date.now() - openedAt,
      });
    };
  }, []);

  // Drag and drop on the main content area — routes dropped files into
  // whichever composer is currently visible (landing or chat thread).
  useEffect(() => {
    const el = dropZoneRef.current;
    if (!el) return;

    const hasFiles = (event: DragEvent): boolean =>
      Boolean(event.dataTransfer?.types?.includes('Files'));

    const handleDragEnter = (event: DragEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (!hasFiles(event)) return;
      dragCounterRef.current += 1;
      if (dragCounterRef.current === 1) {
        setIsDragging(true);
      }
    };
    const handleDragOver = (event: DragEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (!hasFiles(event)) return;
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy';
      }
    };
    const handleDragLeave = (event: DragEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (!hasFiles(event)) return;
      dragCounterRef.current -= 1;
      if (dragCounterRef.current <= 0) {
        dragCounterRef.current = 0;
        setIsDragging(false);
      }
    };
    const handleDrop = (event: DragEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      dragCounterRef.current = 0;
      setIsDragging(false);
      const files = event.dataTransfer?.files;
      if (!files || files.length === 0) return;
      const fileArray = Array.from(files).filter(f => f instanceof File);
      if (fileArray.length === 0) return;
      // AIChatThread has its own drop zone — only handle landing-view drops here.
      if (!showChatViewRef.current) {
        landingComposerRef.current?.addFiles(fileArray);
      } else {
        chatThreadRef.current?.addFiles(fileArray);
      }
    };

    el.addEventListener('dragenter', handleDragEnter);
    el.addEventListener('dragover', handleDragOver);
    el.addEventListener('dragleave', handleDragLeave);
    el.addEventListener('drop', handleDrop);
    return () => {
      el.removeEventListener('dragenter', handleDragEnter);
      el.removeEventListener('dragover', handleDragOver);
      el.removeEventListener('dragleave', handleDragLeave);
      el.removeEventListener('drop', handleDrop);
    };
  }, []);

  const [pendingProjectId, setPendingProjectId] = useState<string | null>(null);
  const attemptedFileIdsRef = useRef<Set<string>>(new Set());

  const handleCreateChat = useCallback(
    (projectId?: string): void => {
      setPendingProjectId(projectId ?? null);
      attemptedFileIdsRef.current = new Set();
      setActiveSessionId('');
      setInitialQuery('');
      setInitialAttachments(undefined);
      setInitialExtras(undefined);
      setChatKey(prev => prev + 1);
      setShowChatView(false); // Return to landing page
      resetAssistant();
    },
    [resetAssistant],
  );

  const handleSelectSession = useCallback(
    (sessionId: string): void => {
      if (sessionId === activeSessionId) return;
      setPendingProjectId(null);
      setActiveSessionId(sessionId);
      setInitialQuery('');
      setInitialAttachments(undefined);
      // Preserve the composer's current selections when opening a recent chat
      // (mirrors XyneAISidebar, where composer state lives in the parent and is
      // not reset on conversation load).
      setInitialExtras(lastContextRef.current);
      setChatKey(prev => prev + 1);
      setShowChatView(true);
      resetAssistant();
    },
    [activeSessionId, resetAssistant],
  );

  const handleContextChange = useCallback((context: ComposerContext): void => {
    lastContextRef.current = context;
  }, []);

  // The thread has fired the landing query — drop it so it can never be
  // auto-submitted twice. Without this the thread's `useRef` guard resets on any
  // remount and the same query is sent again as a NEW conversation.
  // `initialExtras` is deliberately kept: it seeds the chat composer's
  // toggles for the whole conversation (its context went out with the first
  // turn — see AIChatThread's composerSeed).
  const handleInitialQueryConsumed = useCallback((): void => {
    setInitialQuery('');
    setInitialAttachments(undefined);
    setInitialTrigger(undefined);
  }, []);

  // `trigger` rides along with the query: the thread's first turn is submitted
  // by the thread, but it is the landing composer's button or Enter that sent
  // it. Without this the thread reports `auto_send` and a button send counts
  // twice (the button's own click row plus the manual SEND_MESSAGE).
  const handleComposerSubmit = useCallback(
    (
      text: string,
      attachments?: AIComposerAttachment[],
      context?: ComposerContext,
      trigger?: XyneAiSendTrigger,
    ): void => {
      setInitialQuery(text);
      setInitialAttachments(attachments);
      setInitialTrigger(trigger);
      setInitialExtras(context);
      setActiveSessionId('');
      setChatKey(prev => prev + 1);
      setShowChatView(true);
    },
    [],
  );

  // Retry from the Agent Hub attention strip: pick the agent and send the task as the first turn.
  // The ref guards StrictMode's double effect; clearing the state stops a reload resending.
  const retryHandledRef = useRef(false);
  useEffect(() => {
    const retry = (location.state as { retry?: { agentSlug?: string; task?: string } } | null)
      ?.retry;
    if (!retry?.task) {
      retryHandledRef.current = false;
      return;
    }
    if (retryHandledRef.current) return;
    retryHandledRef.current = true;
    if (retry.agentSlug) setSelectedAgentSlug(retry.agentSlug);
    handleComposerSubmit(retry.task);
    void navigate(location.pathname + location.search, { replace: true, state: null });
  }, [location, navigate, handleComposerSubmit, setSelectedAgentSlug]);

  // Switching agents opens a fresh conversation scoped to that agent but
  // PRESERVES the user's composer selections (channels, KB, web search, …),
  // matching the XyneAISidebar behaviour. Seeding initialExtras carries the
  // selections into the remounted chat composer; the landing composer keeps its
  // own state (it isn't remounted).
  const handleAgentChange = useCallback(
    (_slug: string | null, context: ComposerContext): void => {
      setInitialQuery('');
      setInitialAttachments(undefined);
      setInitialTrigger(undefined);
      setInitialExtras(context);
      setActiveSessionId('');
      setChatKey(prev => prev + 1);
      resetAssistant();
    },
    [resetAssistant],
  );

  const showAssistantThread = useCallback((): void => {
    setInitialQuery('');
    setInitialAttachments(undefined);
    setInitialTrigger(undefined);
    setInitialExtras(lastContextRef.current);
    setActiveSessionId('');
    setChatKey(prev => prev + 1);
    setShowChatView(true);
  }, []);
  const landingAssistant: AssistantRouting | undefined =
    assistant.actions.length > 0
      ? {
          ask: async text => {
            const outcome = await assistant.ask(text);
            if (outcome.outcome === 'replied') showAssistantThread();
            return outcome;
          },
          answer: async text => {
            const reply = await assistant.answer(text);
            if (reply) showAssistantThread();
            return reply;
          },
          cancel: assistant.cancel,
        }
      : undefined;
  const handleConversationChange = useCallback(
    (sessionId: string): void => {
      setActiveSessionId(sessionId);
      if (pendingProjectId && !attemptedFileIdsRef.current.has(sessionId)) {
        attemptedFileIdsRef.current.add(sessionId);
        const projectId = pendingProjectId;
        void moveV2ConversationToProject(sessionId, projectId)
          .then(() => {
            setPendingProjectId(null);
            invalidateV2Sessions();
          })
          .catch((error: unknown) => {
            const status = (error as { response?: { status?: number } })?.response?.status;
            if (status !== 404) {
              toast.error('Chat created, but could not be added to the project');
            }
          });
      }
      // A new chat just acquired its server sessionId — refresh the recents
      // list so this conversation shows up immediately, without needing a
      // page reload or a navigate-away-and-back. No agent here on purpose:
      // the history spans every agent, and depending on the picked agent gave
      // this callback a new identity on every switch, which re-ran the
      // thread's session loader mid-conversation.
      invalidateV2Sessions();
    },
    [invalidateV2Sessions, pendingProjectId],
  );

  const handleAccount = useCallback((): void => {
    void navigate('./settings');
  }, [navigate]);

  // App Creation mode. The thread reports which app it is building; the mode
  // hook decides whether the split view is on and which version the pane shows.
  const [appId, setAppId] = useState<string | null>(null);
  const [latestVersionId, setLatestVersionId] = useState<string | null>(null);
  const appMode = useAppCreationMode(appId, activeSessionId || null, latestVersionId);
  const { appModeCollapseSidebar } = useAppModeCollapseSidebar();
  // Sidebar plumbing: the panel lives in AIShell; the toggle button lives in
  // the chat header. The ref carries the action up-and-over, the state carries
  // the panel's real collapsed-ness back for the button's icon.
  const sidebarToggleRef = useRef<(() => void) | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const handleToggleSidebar = useCallback(() => sidebarToggleRef.current?.(), []);
  // One collapse per APP, and only for an app generated live with the
  // preference on. A counter event, not state: state would re-assert itself on
  // every thread switch and undo a sidebar the user deliberately opened.
  const [collapseSignal, setCollapseSignal] = useState(0);
  const collapsedForApps = useRef(new Set<string>());

  // The thread reports its app, but only while it is MOUNTED. On the landing
  // page (showChatView false) and in the gap before a newly-selected thread has
  // loaded, nothing reports — so a stale appId from the previous chat would
  // keep the pane open over a thread that has no app. Clear it here instead of
  // relying on the thread to say "none".
  useEffect(() => {
    if (!showChatView) {
      setAppId(null);
      setLatestVersionId(null);
    }
  }, [showChatView]);
  // Clear on a real thread SWITCH only.
  //
  // A draft acquiring its server id ('' → 'chat-…') is not a switch — it is the
  // same thread being named, and it lands at roughly the same moment the first
  // artifact is reported. Clearing there wiped the appId the thread had just
  // surfaced, and because `displayMessages` does not change again after the
  // stream ends, the scan never re-ran: a newly created app never entered App
  // Creation mode, while an existing thread (id present from the start) did.
  const prevSession = useRef(activeSessionId);
  useEffect(() => {
    const from = prevSession.current;
    prevSession.current = activeSessionId;
    if (!from) return; // draft → named, or first mount: keep what we have
    if (from === activeSessionId) return;
    setAppId(null);
    setLatestVersionId(null);
  }, [activeSessionId]);
  const handleAppChange = useCallback(
    (id: string | null, versionId: string | null, generatedLive: boolean) => {
      setAppId(id);
      setLatestVersionId(versionId);
      if (generatedLive && id && appModeCollapseSidebar && !collapsedForApps.current.has(id)) {
        collapsedForApps.current.add(id);
        setCollapseSignal(n => n + 1);
      }
    },
    [appModeCollapseSidebar],
  );
  // Entry from a card. Sets the app and opens the mode together, so the pane
  // never depends on the message-list scan having reported the app first —
  // that chain (scan → onAppChange → state → hook effect) was the part that
  // made entry a coin flip. The scan still runs, for clearing on thread switch
  // and for the freshness signal, but it is no longer on the entry path.
  const { open: openAppMode } = appMode;
  const workspaceControlsRef = useRef<WorkspacePanelControls | null>(null);
  const [shownAppId, setShownAppId] = useState<string | null>(null);
  const chatKeyRef = useRef(chatKey);
  chatKeyRef.current = chatKey;
  const activeSessionRef = useRef(activeSessionId);
  activeSessionRef.current = activeSessionId;
  const [workspaceShownFor, setWorkspaceShownFor] = useState<number | null>(null);
  const dismissedWorkspaces = useRef(new Set<string>());
  const workspaceAutoOpen = useUserPreference('aiWorkspaceAutoOpen');
  const workspaceAutoOpenRef = useRef(workspaceAutoOpen);
  workspaceAutoOpenRef.current = workspaceAutoOpen;
  const { artifacts: conversationArtifacts, isLoading: conversationArtifactsLoading } =
    useConversationArtifacts(activeSessionId || null);
  const [workspaceRequest, setWorkspaceRequest] = useState<WorkspaceOpenRequest>({
    seq: 0,
    tab: 'artifacts',
  });
  const requestWorkspace = useCallback((request: Omit<WorkspaceOpenRequest, 'seq'>) => {
    setWorkspaceRequest(prev => ({ ...request, seq: prev.seq + 1 }));
    setWorkspaceShownFor(chatKeyRef.current);
    workspaceControlsRef.current?.expand();
  }, []);
  const enterForApp = useCallback(
    (id: string, versionId: string | null) => {
      setAppId(id);
      if (versionId) setLatestVersionId(versionId);
      openAppMode();
      requestWorkspace({ tab: 'artifacts', openAppId: id });
    },
    [openAppMode, requestWorkspace],
  );
  // Routed through the thread's handle rather than a composer ref of its own:
  // the thread owns submit (draft recovery, branch parenting), so a fix request
  // takes exactly the path a typed message does.
  const submitPrompt = useCallback(
    (text: string): boolean => chatThreadRef.current?.submitPrompt(text) ?? false,
    [],
  );
  // A fresh object here re-renders every context consumer — that is every
  // artifact card in the transcript — on each AIScreen render.
  const appModeSignal = useMemo(
    () => ({
      active: appMode.active,
      appId: appMode.appId,
      shownAppId,
      viewingVersionId: appMode.viewingVersionId,
      headVersionId: appMode.headVersionId,
      icon: appMode.icon,
      restores: appMode.restores,
      viewVersion: appMode.viewVersion,
      restoreVersion: appMode.restoreVersion,
      restoring: appMode.restoring,
      enterForApp,
      submitPrompt,
    }),
    [
      appMode.active,
      appMode.appId,
      shownAppId,
      appMode.viewingVersionId,
      appMode.headVersionId,
      appMode.icon,
      appMode.restores,
      appMode.viewVersion,
      appMode.restoreVersion,
      appMode.restoring,
      enterForApp,
      submitPrompt,
    ],
  );
  // Likewise a fresh element remounts the pane's subtree each render.
  const appPane = useMemo(() => <ArtifactAppPane mode={appMode} />, [appMode]);

  const openWorkspaceTab = useCallback(
    (tab: WorkspaceOpenRequest['tab'], artifactId?: string) =>
      requestWorkspace({ tab, ...(artifactId ? { openArtifactId: artifactId } : {}) }),
    [requestWorkspace],
  );
  const deliveredIndex = useMemo(
    () => indexDeliveredArtifacts(conversationArtifacts),
    [conversationArtifacts],
  );
  const openDeliveredArtifact = useCallback(
    (artifactId: string) => openWorkspaceTab('artifacts', artifactId),
    [openWorkspaceTab],
  );
  const deliveredArtifacts = useMemo<DeliveredArtifacts>(
    () => ({ ...deliveredIndex, open: openDeliveredArtifact }),
    [deliveredIndex, openDeliveredArtifact],
  );
  const autoOpenWorkspace = useCallback(
    (tab: WorkspaceOpenRequest['tab'], artifactId?: string) => {
      if (!workspaceAutoOpenRef.current) return;
      const dismissed = dismissedWorkspaces.current;
      if (dismissed.has(`chat:${chatKeyRef.current}`)) return;
      if (activeSessionRef.current && dismissed.has(activeSessionRef.current)) return;
      openWorkspaceTab(tab, artifactId);
    },
    [openWorkspaceTab],
  );
  const expandWorkspace = useCallback(() => setWorkspaceShownFor(chatKeyRef.current), []);
  const closeWorkspace = useCallback(() => {
    dismissedWorkspaces.current.add(`chat:${chatKeyRef.current}`);
    if (activeSessionRef.current) dismissedWorkspaces.current.add(activeSessionRef.current);
    setWorkspaceShownFor(null);
  }, []);
  const collapseWorkspace = useCallback(() => {
    closeWorkspace();
    workspaceControlsRef.current?.collapse();
  }, [closeWorkspace]);
  const openSourcesInWorkspace = useCallback(
    () => requestWorkspace({ tab: 'sources' }),
    [requestWorkspace],
  );
  const workspaceAppMode = useMemo<WorkspaceAppMode>(
    () => ({
      active: appMode.active,
      hasApp: appMode.hasApp,
      appId: appMode.appId,
      open: appMode.open,
      exit: appMode.exit,
    }),
    [appMode.active, appMode.hasApp, appMode.appId, appMode.open, appMode.exit],
  );

  const workspaceOpen = showChatView && workspaceShownFor === chatKey;
  const workspaceWasOpen = useRef(workspaceOpen);
  useEffect(() => {
    if (workspaceOpen && !workspaceWasOpen.current) {
      workspaceControlsRef.current?.expand();
    }
    workspaceWasOpen.current = workspaceOpen;
  }, [workspaceOpen]);
  const workspacePane = useMemo(
    () => (
      <WorkspacePane
        conversationId={activeSessionId || null}
        appPane={appPane}
        openRequest={workspaceRequest}
        appMode={workspaceAppMode}
        onCollapse={collapseWorkspace}
        onShownAppChange={setShownAppId}
      />
    ),
    [activeSessionId, appPane, workspaceRequest, workspaceAppMode, collapseWorkspace],
  );

  return (
    <CitationDocsProvider>
      <DesignStudioProvider>
        <PageSelectionProvider submitPrompt={submitPrompt}>
          <CitationWorkspaceOpener
            onOpenSources={openSourcesInWorkspace}
            onCloseAll={collapseWorkspace}
          />
          <WorkspaceAutoOpener
            conversationKey={chatKey}
            conversationId={activeSessionId || null}
            artifacts={conversationArtifacts}
            loaded={!conversationArtifactsLoading}
            onOpen={autoOpenWorkspace}
          />
          <AppCreationModeProvider value={appModeSignal}>
            <AIShell
              activeSessionId={activeSessionId}
              onCreateChat={handleCreateChat}
              onSelectSession={handleSelectSession}
              onAccount={handleAccount}
              mobileOpen={mobileSidebarOpen}
              onMobileOpenChange={setMobileSidebarOpen}
              mainRef={dropZoneRef}
              onToggleCollapse={handleToggleSidebar}
              collapseSignal={collapseSignal}
              onSidebarCollapsedChange={setSidebarCollapsed}
              sidebarToggleRef={sidebarToggleRef}
              workspacePanel={workspacePane}
              workspaceOpen={workspaceOpen}
              onExpandWorkspace={expandWorkspace}
              onCloseWorkspace={closeWorkspace}
              workspaceControlsRef={workspaceControlsRef}
              sidebar={sidebar}
            >
              {isDragging && !showChatView && (
                <div className='pointer-events-none absolute inset-0 z-50 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-primary/50 bg-background/95 backdrop-blur-xs'>
                  <div className='flex flex-col items-center gap-3'>
                    <div className='rounded-full bg-primary/10 p-4'>
                      <Upload className='h-8 w-8 text-primary' />
                    </div>
                    <div className='text-center'>
                      <p className='text-lg font-medium text-foreground'>Drop files to attach</p>
                      <p className='text-sm text-muted-foreground'>
                        Images, PDF, text, office documents, or data files
                      </p>
                    </div>
                  </div>
                </div>
              )}
              {showChatView ? (
                <DeliveredArtifactsContext.Provider value={deliveredArtifacts}>
                  <AIChatThread
                    ref={chatThreadRef}
                    key={chatKey}
                    sessionId={activeSessionId || undefined}
                    initialQuery={initialQuery}
                    initialAttachments={initialAttachments}
                    initialExtras={initialExtras}
                    initialTrigger={initialTrigger}
                    onSetMobileSidebarOpen={setMobileSidebarOpen}
                    onConversationChange={handleConversationChange}
                    onAppChange={handleAppChange}
                    onToggleSidebar={handleToggleSidebar}
                    sidebarCollapsed={sidebarCollapsed}
                    onAgentChange={handleAgentChange}
                    onContextChange={handleContextChange}
                    onInitialQueryConsumed={handleInitialQueryConsumed}
                    assistant={assistant}
                  />
                </DeliveredArtifactsContext.Provider>
              ) : (
                /* Landing page – centred greeting + composer. Context rises
                   into the gap between them and a longer message grows the
                   composer downward (see LandingComposerSlot), so neither
                   moves the greeting. */
                <main
                  ref={setLandingVoiceHost}
                  className='relative flex h-full flex-1 items-center justify-center px-6 py-8'
                >
                  {/* The landing page has no header, so without this the
                      sidebar's own collapse button would strand the user with
                      no way to bring it back. */}
                  {sidebarCollapsed && (
                    <button
                      type='button'
                      onClick={handleToggleSidebar}
                      aria-label='Expand sidebar'
                      aria-controls='ai-sidebar'
                      title='Expand sidebar'
                      className='absolute left-3 top-3 hidden size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground sm:left-4 md:grid'
                      data-track-category='XyneAI'
                      data-track-name='TOGGLE_DESKTOP_SIDEBAR'
                    >
                      <SidebarLeftOpen size={16} aria-hidden='true' />
                    </button>
                  )}
                  <div
                    {...{ [ASSISTANT_PANEL_ATTR]: '' }}
                    className='flex w-full max-w-3xl flex-col'
                  >
                    {emptyState ? (
                      emptyState(handleComposerSubmit)
                    ) : (
                      <>
                        <AIEmptyState />
                        <LandingComposerSlot className='mt-16'>
                          <AIComposer
                            ref={landingComposerRef}
                            autoFocus
                            onSubmit={handleComposerSubmit}
                            assistant={landingAssistant}
                            pending={assistant.isRouting}
                            onAgentChange={handleAgentChange}
                            showAgentSelector={isV2}
                            onContextChange={handleContextChange}
                            anchor='top'
                            hideDisclaimer
                            voiceStageHost={landingVoiceHost}
                          />
                        </LandingComposerSlot>
                      </>
                    )}
                  </div>
                </main>
              )}
            </AIShell>
          </AppCreationModeProvider>
        </PageSelectionProvider>
      </DesignStudioProvider>
    </CitationDocsProvider>
  );
};

/**
 * Keeps the landing composer's resting height in the layout and lets it grow
 * downward over the page: the greeting and composer stay centred where they
 * are while a long message makes the box taller.
 */
function LandingComposerSlot({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): ReactElement {
  const innerRef = useRef<HTMLDivElement>(null);
  const [restingHeight, setRestingHeight] = useState<number | null>(null);
  // Measured once, at rest (before anything is typed).
  useEffect(() => {
    const el = innerRef.current;
    if (!el) return undefined;
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      const height = entry?.borderBoxSize?.[0]?.blockSize ?? entry?.contentRect.height;
      if (!height) return;
      setRestingHeight(height);
      observer.disconnect();
    });
    observer.observe(el);
    return (): void => observer.disconnect();
  }, []);
  return (
    <div
      className={['relative', className].filter(Boolean).join(' ')}
      style={restingHeight === null ? undefined : { height: restingHeight }}
    >
      <div
        ref={innerRef}
        className={restingHeight === null ? undefined : 'absolute inset-x-0 top-0 z-10'}
      >
        {children}
      </div>
    </div>
  );
}

export default AIScreen;
