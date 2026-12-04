import {
  createBrowserRouter,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';
import SplashScreen from './SplashScreen/SplashScreen';
import ProtectedRoute from '../components/Auth/ProtectedRoute';
import { useActivityTracker } from '../hooks/useActivityTracker';
import { BrowserTabsScreen } from './BrowserTabsScreen';
import { BrowserPageLayer } from './BrowserTabsScreen/BrowserPageLayer';
import { getLastActiveWorkspaceId } from '../machines/authMachine';
import { RequireClawAdmin } from './AIScreen/screens/RequireClawAdmin';
import { LegacyKbRedirect } from '../components/knowledgeBaseV2/LegacyKbRedirect';
import SdlcWindow, { SdlcWindowHost } from './SdlcScreen/SdlcWindow';
import { SupportListRestore } from './SupportScreen/SupportListRestore';
import SaveRoute from '../components/SaveRoute/SaveRoute';
import AppSidebar from '../components/AppSidebar/AppSidebar';
import { SiteMap } from '../components/AppSidebar/SiteMap';
import { DelayedSpinner } from '../components/ui/DelayedSpinner';
import { lazyComponent } from '../utils/lazyComponent';
import { ReactElement, ReactNode, Suspense, lazy, useRef, useEffect, useState } from 'react';
import ZeroProvider from '../providers/ZeroProvider';
import { EditProvider } from '../providers/EditProvider';
import { EditWarningModal } from '../components/Chat/EditWarningModal/EditWarningModal';
import { IncomingCallModal } from '../components/Call/CallModals/IncomingCallModal';
import { IncomingCallDevHarness } from '../components/Call/IncomingCall/IncomingCallCard.dev';
import { GlobalCallOverlay } from '../components/Call/CallOverlay/GlobalCallOverlay';
import { RouteLoadingBar } from '../components/RouteLoadingBar/RouteLoadingBar';
import { MobileCallHeader } from '../components/Call/MobileCallHeader/MobileCallHeader';
import { NotificationHandler } from '../components/NotificationHandler/NotificationHandler';
import { EphemeralFlowHost } from '../components/flowUI/EphemeralFlowHost';
import { ElectronBadgeSync } from '../components/ElectronBadgeSync/ElectronBadgeSync';
import {
  ElectronUpdateNudge,
  ELECTRON_UPDATE_NUDGE_ENABLED,
} from '../components/ElectronUpdateNudge/ElectronUpdateNudge';
import { SosAlertBanner } from '../components/SosAlert/SosAlertBanner';
import { SlashCommandArtifactSideEffectProvider } from '../components/Chat/SlashCommandArtifactSideEffects';
import { CallFromRecentsHandler } from '../components/CallFromRecentsHandler/CallFromRecentsHandler';
import { CloudAgentFloatingHost } from '../components/xyne-desk/CloudAgentDock/CloudAgentDock';
import { ArtifactSurfacesHost } from '../components/ArtifactSurfaces';
import { usePlatform } from '../hooks/usePlatform';
import { useIsInPanelWebview } from '../hooks/useIsInPanelWebview';
import { roomActor } from '../machines/roomMachine';
import {
  ResizableGroup,
  Panel,
  Separator,
  type PanelImperativeHandle,
} from '../components/ui/Resizable/Resizable';
import WebView from '../components/WebView/WebView';
import { useSelector } from '@xstate/react';
import { webviewActor, setPanelRefs } from '../machines/webviewMachine';
import { xyneAIActor, setXyneAIPanelRefs, globalXyneAIPanelRefs } from '../machines/xyneAIMachine';
import { browserPanelActor, setBrowserPanelRefs } from '../machines/browserPanelMachine';
import { FullPageKeepAliveOutlet } from './FullPageKeepAliveOutlet';
// Disabled (LLM)
// import { RecapPanel } from '../components/RecapPanel';
// import { RadarPanel } from '../components/RadarPanel';
import { RouterErrorFallback } from '../components/ErrorBoundary';
import ChatRedirect from '../components/Chat/ChatRedirect/ChatRedirect';
import DirectoryRedirect from '../components/Chat/DirectoryRedirect/DirectoryRedirect';
import { RecordingOverlay } from '../components/Recording/RecordingOverlay/RecordingOverlay';
import { RecordingCameraBubble } from '../components/Recording/RecordingCameraBubble/RecordingCameraBubble';
import { ScreenPickerHost } from '../components/ScreenPicker/ScreenPickerHost';
import { useRecordingVersion } from '../hooks/useRecordingVersion';
import { useWorkspacePageTools } from '../components/AIScreen/Workspace';
import { stopRecordingForTeardown } from '../hooks/useRecordingStore';
import { isElectronApp, isSdlcWindow } from '../utils/electronApp';
import { confirmInterrupt, isInterruptible } from '../components/InterruptGuard/InterruptGuard';
import { NoteTakerOverlayHost } from './RecordingsV2Screen/components/NoteTakerOverlayHost';
import InitialStateLoader from '../providers/InitialStateLoader';
import { ZeroFallbackProvider } from '../contexts/ZeroFallbackContext';
import { InstrumentationProvider } from '@xyne/shared/hooks';
import { dashboardInstrumentation } from '../services/otel/dashboardInstrumentation';
import { useSwipeBack } from '../hooks/useSwipeBack';
import GlobalCommandMenu from '../components/GlobalCommandMenu/GlobalCommandMenu';
import { ShortcutsHelpModal } from '../components/ShortcutsHelpModal/ShortcutsHelpModal';
import { useShortcutById } from '../shortcuts';
import { useGlobalShortcuts } from '../hooks/useGlobalShortcuts';
import {
  AIOnboardingProvider,
  useAIOnboarding,
  isAIOnboardingCompleted,
  isAIOnboardingPending,
  clearAIOnboardingPending,
  isAIOnboardingActive,
} from '../contexts/AIOnboardingContext';
import { AIOnboardingOverlay } from '../components/AIOnboarding/AIOnboardingOverlay';
import { AssistantPanelTrigger } from '../components/AIOnboarding/AssistantPanelTrigger';
import {
  XYNE_CALENDAR_SIDEBAR_DEFAULT_SIZE,
  XYNE_CALENDAR_SIDEBAR_MIN_SIZE,
  XYNE_CALENDAR_SIDEBAR_MAX_SIZE,
} from '../components/Chat/XyneCalendarSidebar/xyneCalendarSidebar.utils';
import { xyneCalendarActor, setXyneCalendarPanelRef } from '../machines/xyneCalendarMachine';
import {
  AppSidebarHost,
  type SidebarPanelDescriptor,
} from '../components/AppSidebarHost/AppSidebarHost';
import { BrowserPanel, BrowserPanelHandler } from '../components/BrowserPanel';
import { xyneAIStreamManager } from '../services/XyneAI';
import { AttachmentGalleryModal } from '../components/FileViewer/FileViewerModal';
import { ArtifactPanel } from '../components/ArtifactPanel/ArtifactPanel';
import {
  artifactPanelOpenRouter,
  collapseArtifactPanelForOtherPanel,
  openWebTab,
  restoreArtifactPanelsAfterOtherPanel,
  setArtifactPanelScope,
  selectArtifactPanelExpanded,
  selectArtifactPanelShowing,
  useArtifactPanelSelector,
} from '../components/ArtifactPanel/artifactPanelStore';
import { getArtifactScope } from '../components/ArtifactPanel/conversationChannel';
import { setAttachmentOpenRouter } from '../machines/attachmentViewerMachine';
import { registerArtifactPanelHost, setArtifactLinkOpener } from '../utils/artifactOpenMode';
import { useArtifactLinkClicks } from '../components/ArtifactPanel/useArtifactLinkClicks';
import { AttachmentCitationPreview } from '../components/FileViewer/AttachmentCitationPreview';
import { ThreadCitationModal } from '../components/xyne-desk/ThreadCitationModal/ThreadCitationModal';
import { UserGroupDialog } from '../components/UserGroup/UserGroupDialog/UserGroupDialog';
import { TranscriptCitationModal } from '../components/Chat/TranscriptCitationModal';
import { sharedChatRoutes } from './SharedChatRoutes';
// Disabled (LLM)
// import { TagReviewView } from '../components/tags/TagReview/TagReviewView';
import { ResourceProtectedRoute } from '../components/Auth/ResourceProtectedRoute';
import { ToolbarProtectedRoute } from '../components/Auth/ToolbarProtectedRoute';
import OrganisationsModuleScreen, {
  LegacyOrganisationsRedirect,
  OrganisationsIndexRedirect,
  OrganisationsPage,
  OrganisationsSectionGuard,
  legacyWorkspaceTab,
} from './OrganisationsModule/OrganisationsModuleScreen';
import Drawer from '../components/ui/Drawer';
import { reactNativeBridge, NativeOutboundMessageType } from '../utils/reactNativeBridge';
import { useAuth } from '../hooks/useAuth';
import { ShareRecordingHandler } from '../components/Chat/ShareRecordingHandler/ShareRecordingHandler';
import { GlobalUploadProgress } from '../components/knowledgeBase/upload/GlobalUploadProgress';
import { ErrorReportModal } from '../components/ErrorReportModal/ErrorReportModal';
import { useScreenRecorder } from '../hooks/useScreenRecorder';
import type { ScreenSource } from '../types/electron';
import { EncryptionBootstrapProvider } from '../providers/EncryptionBootstrapProvider';
import { EncryptionInit } from '../components/EncryptionInit';

const HomeScreen = lazy(() => import('./HomeScreen'));
const SlackMigration = lazy(() => import('../pages/SlackMigration'));
const NotionMigration = lazy(() => import('../pages/NotionMigration'));
const AuthScreen = lazy(() => import('./AuthScreen/AuthScreen'));
const TermsOfServiceScreen = lazy(() => import('./TermsOfServiceScreen/TermsOfServiceScreen'));
const PrivacyPolicyScreen = lazy(() => import('./PrivacyPolicyScreen/PrivacyPolicyScreen'));
const WorkspaceSelectionScreen = lazy(() => import('./WorkspaceSelectionScreen'));
const SdkSsoAuthorizeScreen = lazy(() => import('./SdkSsoAuthorizeScreen'));
const QuestionnaireScreen = lazy(() => import('./QuestionnaireScreen/QuestionnaireScreen'));
const IntentPlaygroundScreen = lazy(() => import('./IntentPlaygroundScreen'));
const ChatScreen = lazy(() => import('./ChatScreen/ChatScreen'));
const ThreadMessages = lazy(() => import('../components/Chat/ThreadPannel'));
const TicketView = lazy(() => import('../components/Tickets/TicketView/TicketView'));
const AgentsScreen = lazy(() => import('./AgentsScreen/AgentScreen'));
// ClawSettingsScreen and ClawMetricsScreen are also mounted at /ai/settings and
// /ai/metrics (via AISectionLayout below) — kept even though the standalone
// /claw-agents module that used to own them is gone.
const ClawSettingsScreen = lazy(() => import('./ClawAgentsScreen/ClawSettingsScreen'));
const KnowledgeBaseV2Layout = lazy(() =>
  import('../components/knowledgeBaseV2/KnowledgeBaseV2Layout').then(m => ({
    default: m.KnowledgeBaseV2Layout,
  })),
);
const KnowledgeBaseV2Screen = lazy(
  () => import('../components/knowledgeBaseV2/KnowledgeBaseV2Screen'),
);
const FileViewerLayout = lazy(() =>
  import('../components/knowledgeBase/layout/FileViewerLayout').then(m => ({
    default: m.FileViewerLayout,
  })),
);
const AnalyticsScreen = lazy(() => import('./AnalyticsScreen/AnalyticsScreen'));
const SecretsScreen = lazy(() => import('./SecretsScreen/SecretsScreen'));
const ProjectsScreen = lazy(() => import('./ProjectsScreen/ProjectsScreen'));
const UserGroupsScreen = lazy(() => import('./UserGroupsScreen/UserGroupsScreen'));
const ProjectDetailScreen = lazy(() => import('./ProjectDetailScreen/ProjectDetailScreen'));
const SdlcScreen = lazy(() => import('./SdlcScreen/SdlcScreen'));
const ReleaseDetailScreen = lazy(() => import('./ReleaseDetailScreen/ReleaseDetailScreen'));
const KanbanBoardScreen = lazy(() => import('./KanbanBoardScreen/KanbanBoardScreen'));
const MyTicketsScreen = lazy(() => import('./FilteredTicketsScreen/FilteredTicketsScreen.tsx'));
const ProjectViewBuilder = lazy(() => import('./ProjectViewsScreen/ProjectViewBuilder'));
const SupportScreen = lazy(() => import('./SupportScreen/SupportScreen.tsx'));
const CanvasScreen = lazy(() => import('../components/Canvas/CanvasScreen/CanvasScreen'));
const CanvasPanel = lazy(() => import('../components/Canvas/CanvasPanel/CanvasPanel'));
const CallPage = lazy(() => import('./CallScreen/CallPage'));
const CanvasRedirectPage = lazy(() => import('./CanvasRedirect/CanvasRedirectPage'));
const ClawOverlay = lazy(() =>
  import('../components/Claw/ClawOverlay').then(m => ({ default: m.ClawOverlay })),
);
const ArtifactAppHostRoute = lazy(() =>
  import('../components/ArtifactApp/ArtifactAppHostRoute').then(m => ({
    default: m.ArtifactAppHostRoute,
  })),
);
const ChatView = lazy(() => import('../components/Chat/ChatView/ChatView'));
const ActivityListView = lazy(
  () => import('../components/Activity/ActivityListView/ActivityListView'),
);
const ActivitySupportTicket = lazy(
  () => import('../components/Activity/ActivitySupportTicket/ActivitySupportTicket'),
);
const ActivityCalendarWeekView = lazy(() =>
  import('../components/Activity/ActivityCalendarWeekView').then(m => ({
    default: m.ActivityCalendarWeekView,
  })),
);
const Search = lazy(() => import('../components/Chat/Search/Search'));
const SearchResults = lazy(() => import('../components/Chat/SearchResults/SearchResults'));
const ProjectsListView = lazy(() => import('./ProjectsScreen/ProjectsListView'));
const ReleaseManagerView = lazy(() => import('./ProjectsScreen/ReleaseManagerView'));
const BookmarksPanel = lazy(() => import('../components/Chat/BookmarksPanel/BookmarksPanel'));
const DraftsAndSentPage = lazy(() => import('../pages/DraftsAndSentPage'));
const UserThreads = lazy(() => import('../components/Chat/UserThreads/UserThreads'));
const UnreadsInbox = lazy(() => import('../components/Chat/UnreadsInbox/UnreadsInbox'));
const NotFoundScreen = lazy(() => import('./NotFoundScreen/NotFoundScreen'));
const CallsRoute = lazy(() => import('./CallsRoute/CallsRoute'));
const CallsAdminScreen = lazy(() => import('./CallsAdminScreen/CallsAdminScreen'));
const CallDetailScreen = lazy(() => import('./CallDetailScreen/CallDetailScreen'));
const RecordingsRoute = lazy(() => import('./RecordingsRoute/RecordingsRoute'));
const RecordingDetailRoute = lazy(() => import('./RecordingDetailRoute/RecordingDetailRoute'));
const FormScreen = lazy(() => import('./FormScreen/FormScreen'));
const ScheduledMessageScreen = lazy(
  () => import('./ScheduledMessageScreen/ScheduledMessageScreen'),
);
const AppsScreen = lazy(() => import('./AppsScreen/AppsScreen'));
const AppsMarketplaceScreen = lazy(() => import('./AppsMarketplaceScreen/AppsMarketplaceScreen'));
const DmsPage = lazy(() => import('../components/Chat/DirectMessages/DmsPage'));
const KeyedComposeDmPanel = lazy(() =>
  import('../components/Chat/AddDmForm/ComposeDmPanel').then(m => ({
    default: m.KeyedComposeDmPanel,
  })),
);
const ProfileSidebar = lazy(() => import('../components/ProfileSidebar/ProfileSidebar'));
const UserGroupSidePanel = lazy(
  () => import('../components/UserGroup/UserGroupSidePanel/UserGroupSidePanel'),
);
const TicketReportsScreen = lazy(() => import('./TicketReportsScreen/TicketReportsScreen'));
const LaunchScreen = lazy(() => import('./LaunchScreen/LaunchScreen'));
const AssignmentConfigWrapper = lazy(() =>
  import('../components/UserGroup/AssignmentConfigScreen').then(m => ({
    default: m.AssignmentConfigWrapper,
  })),
);
const CreateTicketWindow = lazy(() =>
  import('../components/Tickets/CreateTicketModal/CreateTicketWindow').then(m => ({
    default: m.CreateTicketWindow,
  })),
);
const RoleManagementScreen = lazy(() =>
  import('./RoleManagementScreen').then(m => ({ default: m.RoleManagementScreen })),
);
const WorkflowScreen = lazy(() =>
  import('./WorkflowScreen').then(m => ({ default: m.WorkflowScreen })),
);
const GeneralTab = lazy(() =>
  import('./WorkspaceManagementScreen').then(m => ({ default: m.GeneralTab })),
);
const GuestUsersTab = lazy(() =>
  import('./WorkspaceManagementScreen').then(m => ({ default: m.GuestUsersTab })),
);
const InvitationsTab = lazy(() =>
  import('./WorkspaceManagementScreen').then(m => ({ default: m.InvitationsTab })),
);
const MembersTab = lazy(() =>
  import('./WorkspaceManagementScreen').then(m => ({ default: m.MembersTab })),
);
const RepositoryCredentialsTab = lazy(() =>
  import('./WorkspaceManagementScreen').then(m => ({ default: m.RepositoryCredentialsTab })),
);
const ToolbarTab = lazy(() =>
  import('./WorkspaceManagementScreen').then(m => ({ default: m.ToolbarTab })),
);
const OrganisationsScreen = lazy(() => import('./OrganisationsScreen/OrganisationsScreen'));
const AcceptInvitation = lazy(() =>
  import('./InvitationScreen/AcceptInvitation').then(m => ({ default: m.AcceptInvitation })),
);
const NoOrganizationAccessScreen = lazy(
  () => import('./NoOrganizationAccessScreen/NoOrganizationAccessScreen'),
);
const SystemPalette = lazy(() => import('./SystemPalette/SystemPalette'));
const DashboardCreation = lazy(() => import('./DashboardCreation/DashboardCreation'));
const QueryDashboardScreen = lazy(
  () => import('../components/AnalyticsDashboard/QueryDashboardScreen'),
);
const DynamicDashboardPanel = lazy(() =>
  import('../components/DynamicDashboard').then(m => ({ default: m.DynamicDashboardPanel })),
);
const DynamicDashboardScreen = lazy(() =>
  import('../components/DynamicDashboard').then(m => ({ default: m.DynamicDashboardScreen })),
);
const RCADetailScreen = lazy(() => import('./RCAScreen/RCAScreen.tsx'));
const RCAListScreen = lazy(() => import('./RCAScreen/RCAListScreen.tsx'));
const StreamsScreen = lazy(() => import('../components/Streams/StreamsScreen'));
const JiraMigrationScreen = lazy(() => import('./JiraMigrationScreen/JiraMigrationScreen'));
const WhatsAppBulkMigrationScreen = lazy(
  () => import('./WhatsAppBulkMigrationScreen/WhatsAppBulkMigrationScreen'),
);
const MigrationsScreen = lazy(() => import('./MigrationsScreen/MigrationsScreen'));
const MigrationsIndexRedirect = lazy(() =>
  import('./MigrationsScreen/MigrationsScreen').then(m => ({
    default: m.MigrationsIndexRedirect,
  })),
);
const ConfluenceMigrationScreen = lazy(
  () => import('./ConfluenceMigrationScreen/ConfluenceMigrationScreen'),
);
const AIScreen = lazy(() => import('./AIScreen/AIScreen'));
const AILibraryScreen = lazy(() => import('./AIScreen/screens/AILibraryScreen'));
const AISandboxProfileScreen = lazy(() => import('./AIScreen/screens/AISandboxProfileScreen'));
const AIAdminScreen = lazy(() => import('./AIScreen/screens/AIAdminScreen'));
const AIAgentCreateScreen = lazy(() => import('./AIScreen/screens/AIAgentCreateScreen'));
const AISubagentCreateScreen = lazy(() => import('./AIScreen/screens/AISubagentCreateScreen'));
const AISkillCreateScreen = lazy(() => import('./AIScreen/screens/AISkillCreateScreen'));
const AIAgentDetailScreen = lazy(() => import('./AIScreen/screens/AIAgentDetailScreen'));
const ArtifactAppScreen = lazy(() => import('./AIScreen/library/apps/ArtifactAppScreen'));
const AISubagentDetailScreen = lazy(() => import('./AIScreen/screens/AISubagentDetailScreen'));
const AISubagentEditScreen = lazy(() => import('./AIScreen/screens/AISubagentEditScreen'));
const AISkillDetailScreen = lazy(() => import('./AIScreen/screens/AISkillDetailScreen'));
const AIMcpDetailScreen = lazy(() => import('./AIScreen/screens/AIMcpDetailScreen'));
const AIDeveloperToolDetailScreen = lazy(
  () => import('./AIScreen/screens/AIDeveloperToolDetailScreen'),
);
const AIAgentEditScreen = lazy(() => import('./AIScreen/screens/AIAgentEditScreen'));
const AIKnowledgeScreen = lazy(() => import('./AIScreen/screens/AIKnowledgeScreen'));
const AIDigitalTwinScreen = lazy(() => import('./AIScreen/screens/AIDigitalTwinScreen'));
const AISectionLayout = lazy(() => import('./AIScreen/AISectionLayout'));
const ClawMetricsScreen = lazy(() => import('./ClawAgentsScreen/ClawMetricsScreen'));
const ControlPanelScreen = lazy(() => import('./AIScreen/ControlPanel/ControlPanelScreen'));
const ControlPanelSessionScreen = lazy(() => import('./AIScreen/ControlPanel/SessionDetailScreen'));
const ControlPanelSettingsScreen = lazy(() => import('./AIScreen/ControlPanel/SettingsScreen'));
const UserGuideScreen = lazy(() => import('./UserGuideScreen'));
const AIDailyBriefScreen = lazy(() => import('./AIScreen/AIDailyBriefScreen'));
const AutomationsScreen = lazy(() => import('./AutomationsScreen/AutomationsScreen'));
const AutomationsListScreen = lazy(() => import('./AutomationsScreen/AutomationsListScreen'));
const AutomationBuilderScreen = lazy(() => import('./AutomationsScreen/AutomationBuilderScreen'));
const AutomationRunsScreen = lazy(() => import('./AutomationsScreen/AutomationRunsScreen'));
const AutomationRunDetailScreen = lazy(
  () => import('./AutomationsScreen/AutomationRunDetailScreen'),
);
const AutomationApprovalsScreen = lazy(
  () => import('./AutomationsScreen/AutomationApprovalsScreen'),
);

const routeFallback = <DelayedSpinner className='flex h-full items-center justify-center' />;
const XyneAISidebar = lazyComponent(
  () => import('../components/Chat/XyneAISidebar/XyneAISidebar'),
  routeFallback,
);
const XyneCalendarSidebar = lazyComponent(
  async () => ({
    default: (await import('../components/Chat/XyneCalendarSidebar/XyneCalendarSidebar'))
      .XyneCalendarSidebar,
  }),
  routeFallback,
);

// Disabled (LLM)
// import TeamIntelligenceScreen from './TeamIntelligenceScreen/TeamIntelligenceScreen.tsx';
// import TeamIntelligenceOrgScreen from './TeamIntelligenceScreen/TeamIntelligenceOrgScreen.tsx';
// import TeamIntelligenceTeamScreen from './TeamIntelligenceScreen/TeamIntelligenceTeamScreen.tsx';
// import TeamIntelligenceMemberScreen from './TeamIntelligenceScreen/TeamIntelligenceMemberScreen.tsx';

/** Auth-aware call route: authenticated users join via CallPage, others see external lobby  */
function CallRouteHandler(): ReactElement | null {
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) return null;
  if (isAuthenticated) {
    return (
      <ZeroProvider>
        <CallPage />
      </ZeroProvider>
    );
  }
  return <Navigate to='/auth' replace />;
}

/** Auto-triggers AI onboarding after the existing 6-step onboarding completes, or resumes on refresh */
const AIOnboardingTrigger = ({ isOnboarding }: { isOnboarding: boolean }): null => {
  const { startOnboarding } = useAIOnboarding();

  useEffect(() => {
    if (isOnboarding) return;
    if (isAIOnboardingCompleted()) {
      // Clean up stale active flag if onboarding was already completed
      if (isAIOnboardingActive()) {
        localStorage.removeItem('xyne-ai-onboarding-active');
      }
      return;
    }

    // First-time trigger: pending flag set by OnboardingScreen on completion
    if (isAIOnboardingPending()) {
      clearAIOnboardingPending();
      startOnboarding('auto', true);
      return;
    }

    // Resume after refresh: load existing conversation, don't start fresh
    if (isAIOnboardingActive()) {
      startOnboarding('auto', false);
    }
  }, [isOnboarding, startOnboarding]);

  return null;
};

/** Elevate Ask AI panel only during AI onboarding so it stacks above the overlay; otherwise leave z-index default (e.g. for @/# mention popovers). */
const XyneAISidebarZIndexShell = ({ children }: { children: ReactNode }): ReactElement => {
  const { state: aiOnboarding } = useAIOnboarding();
  return (
    <div className={aiOnboarding.isActive ? 'h-full relative z-56' : 'h-full relative'}>
      {children}
    </div>
  );
};

const XYNE_AI_PANEL_MIN_SIZE = 42;
const XYNE_AI_PANEL_DEFAULT_SIZE = 35;

const WorkspaceRedirect = (): ReactElement => {
  const email = localStorage.getItem('user_email');
  const workspaceId = email ? getLastActiveWorkspaceId(email) : null;
  if (workspaceId) {
    return <Navigate to={`/${workspaceId}`} replace />;
  }
  // No workspace in storage — send to auth
  return <Navigate to='/auth' replace />;
};

const AppRoot = (): ReactElement => {
  useWorkspacePageTools();
  const { recordingVersion } = useRecordingVersion();
  // Create panel refs for WebView
  const leftPanelRef = useRef<PanelImperativeHandle>(null);
  const rightPanelRef = useRef<PanelImperativeHandle>(null);

  // Create panel refs for XyneAI
  const xyneAIRightPanelRef = useRef<PanelImperativeHandle>(null);

  // Panel ref for the Calendar sidebar (Week/Month force-max its own slot width)
  const xyneCalendarPanelRef = useRef<PanelImperativeHandle>(null);

  const browserPanelLeftRef = useRef<PanelImperativeHandle>(null);
  const browserPanelRightRef = useRef<PanelImperativeHandle>(null);

  const navigate = useNavigate();
  const { workspaceId: routeWorkspaceId } = useParams<{ workspaceId?: string }>();

  // Shortcuts help modal state
  const [isShortcutsModalOpen, setIsShortcutsModalOpen] = useState(false);
  const [isErrorReportOpen, setIsErrorReportOpen] = useState(false);
  const [pendingRecording, setPendingRecording] = useState<File | null>(null);
  const [pendingRecordingFilePath, setPendingRecordingFilePath] = useState<string | null>(null);
  const [isXyneDebuggerOpen, setIsXyneDebuggerOpen] = useState(false);
  const [hasXyneAIStreaming, setHasXyneAIStreaming] = useState(() =>
    xyneAIStreamManager.hasStreamingSidebarStreams(),
  );

  const { startRecording } = useScreenRecorder((file: File, filePath: string) => {
    setPendingRecording(file);
    setPendingRecordingFilePath(filePath);
    setIsErrorReportOpen(true);
  });

  // Do not stop an active recording merely because the document becomes hidden:
  // that also happens when a user locks their screen or switches apps. Browsers
  // do not expose a reliable lid-close event, so retain only the actual page
  // unload safeguard below.
  useEffect(() => {
    const handlePageHide = (): void => stopRecordingForTeardown();
    window.addEventListener('pagehide', handlePageHide);
    return (): void => {
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, []);

  useEffect(() => {
    const warnBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (isElectronApp()) return;
      if (!isInterruptible()) return;
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warnBeforeUnload);
    return (): void => {
      window.removeEventListener('beforeunload', warnBeforeUnload);
    };
  }, []);

  useEffect(() => {
    const interceptReload = (event: KeyboardEvent): void => {
      if (isElectronApp()) return;
      const isReloadCombo = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'r';
      if (!isReloadCombo && event.key !== 'F5') return;
      if (!isInterruptible()) return;
      event.preventDefault();
      void confirmInterrupt('reload').then(proceed => {
        if (proceed) window.location.reload();
      });
    };
    window.addEventListener('keydown', interceptReload, true);
    return (): void => {
      window.removeEventListener('keydown', interceptReload, true);
    };
  }, []);
  useShortcutById('global.openShortcutsHelp', () => setIsShortcutsModalOpen(prev => !prev));
  useShortcutById(
    'global.composeMessage',
    () => void navigate('/chat/search?mode=dm', { replace: true }),
  );

  useEffect(() => {
    const syncStreaming = (): void => {
      setHasXyneAIStreaming(xyneAIStreamManager.hasStreamingSidebarStreams());
    };
    syncStreaming();
    return xyneAIStreamManager.subscribe(syncStreaming);
  }, []);

  // "View" on a background Ask AI completion toast. The stream manager lives
  // outside the router, so it can't navigate itself — it calls back here.
  // A thread started on /ai reopens there; a sidebar thread reopens the drawer.
  useEffect(() => {
    xyneAIStreamManager.setCompletionToastNavigator(({ sessionId, fromAIPage }) => {
      if (fromAIPage) {
        const base = routeWorkspaceId ? `/${routeWorkspaceId}/ai/chat` : '/ai/chat';
        void navigate(`${base}/${encodeURIComponent(sessionId)}`);
        return;
      }
      xyneAIActor.send({
        type: 'OPEN',
        trackSource: 'completion_toast',
        focusSessionId: sessionId,
      });
    });
    return () => xyneAIStreamManager.setCompletionToastNavigator(null);
  }, [navigate, routeWorkspaceId]);

  // Set panel refs when component mounts
  useEffect(() => {
    setPanelRefs({
      left: leftPanelRef,
      right: rightPanelRef,
    });
    setXyneAIPanelRefs({
      left: browserPanelLeftRef,
      right: xyneAIRightPanelRef,
    });
    setBrowserPanelRefs({
      left: browserPanelLeftRef,
      right: browserPanelRightRef,
    });
    setXyneCalendarPanelRef(xyneCalendarPanelRef);
  }, []);

  useEffect(() => {
    if (isXyneDebuggerOpen) return;
    const rafId = window.requestAnimationFrame(() => {
      const right = globalXyneAIPanelRefs.right.current;
      if (!right) return;
      right.resize(`${XYNE_AI_PANEL_DEFAULT_SIZE}%`);
      globalXyneAIPanelRefs.left.current?.resize(`${100 - XYNE_AI_PANEL_DEFAULT_SIZE}%`);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [isXyneDebuggerOpen]);

  // Register global keyboard shortcuts
  useGlobalShortcuts({ leftPanelRef });

  const webviewState = useSelector(webviewActor, state => state.context.webviewState);
  // Select the boolean, not the whole snapshot — subscribing to the full
  // snapshot re-rendered the entire app shell on EVERY xyneAI actor event.
  const isXyneAIDrawerOpen = useSelector(xyneAIActor, state => state.matches('open'));
  const xyneAIChannelId = useSelector(xyneAIActor, state => state.context.channelId);
  const browserPanelState = useSelector(
    browserPanelActor,
    state => state.context.browserPanelState,
  );
  const xyneAICanvasInfo = useSelector(xyneAIActor, state => state.context.canvasInfo);
  const xyneAIThreadInfo = useSelector(xyneAIActor, state => state.context.threadInfo);
  const xyneAIStartFreshChat = useSelector(xyneAIActor, state => state.context.startFreshChat);
  const xyneAIInitialContextSelections = useSelector(
    xyneAIActor,
    state => state.context.initialContextSelections,
  );
  const xyneAIContextOpenNonce = useSelector(xyneAIActor, state => state.context.contextOpenNonce);
  const xyneAIKbCollectionId = useSelector(xyneAIActor, state => state.context.kbCollectionId);
  const xyneAIKbChannelId = useSelector(xyneAIActor, state => state.context.kbChannelId);
  const xyneAIKbDocId = useSelector(xyneAIActor, state => state.context.kbDocId);
  const xyneAIKbDocName = useSelector(xyneAIActor, state => state.context.kbDocName);
  const xyneAIKbFolderId = useSelector(xyneAIActor, state => state.context.kbFolderId);
  const xyneAIKbFolderName = useSelector(xyneAIActor, state => state.context.kbFolderName);
  const xyneAIKbOpenNonce = useSelector(xyneAIActor, state => state.context.kbOpenNonce);
  const xyneAIResearchContext = useSelector(xyneAIActor, state => state.context.researchContext);
  const xyneAIInitialQuery = useSelector(xyneAIActor, state => state.context.initialQuery);
  const xyneAIAutoSendNonce = useSelector(xyneAIActor, state => state.context.autoSendNonce);
  const xyneAIAutoSendWebSearch = useSelector(
    xyneAIActor,
    state => state.context.autoSendWebSearch,
  );
  const isCalendarOpen = useSelector(xyneCalendarActor, state => state.matches('open'));
  const { isMobile } = usePlatform();

  // A window an SDLC item opened in wants the same chromeless layout as the browser panel.
  const isInPanelWebview = useIsInPanelWebview() || isSdlcWindow();

  // Get current location to check if we're on onboarding
  const location = useLocation();
  const sdlcChannelId = location.pathname.match(/\/sdlc\/([^/]+)/)?.[1] ?? null;
  const previousSdlcChannelIdRef = useRef<string | null>(null);

  useEffect(() => {
    const previousChannelId = previousSdlcChannelIdRef.current;
    if (previousChannelId && previousChannelId !== sdlcChannelId) {
      setIsXyneDebuggerOpen(false);
    }
    previousSdlcChannelIdRef.current = sdlcChannelId;
  }, [sdlcChannelId]);

  // Close the Ask AI drawer if the calendar opens, since they share the same right-side panel slot.
  useEffect(() => {
    if (isCalendarOpen) {
      xyneAIActor.send({ type: 'CLOSE' });
    }
  }, [isCalendarOpen]);

  // Initialize activity tracking
  useActivityTracker(location.pathname);
  const isOnboarding = location.pathname.endsWith('/onboarding');
  // The /ai page is nested under /:workspaceId, so the full pathname looks
  // like "/<workspaceId>/ai" or "/<workspaceId>/ai/<sub>". Match that
  // structure rather than a leading "/ai" prefix (which never matches).
  const isOnAIPage = /^\/[^/]+\/ai(\/|$)/.test(location.pathname);
  // Only /ai/chat has its own full-screen chat; other /ai pages keep the global XyneAISidebar.
  const isOnAIChatExperiencePage = /^\/[^/]+\/ai\/chat(\/|$)/.test(location.pathname);
  // Streams turns Ask AI into a column in the stream, so the floating drawer must
  // not also appear — otherwise one trigger produces two chats. Same suppression
  // shape as the /ai page, which has the same "already showing this" problem.
  const isOnStreamsPage = /^\/[^/]+\/streams(\/|$)/.test(location.pathname);

  useEffect(() => {
    if (!reactNativeBridge.isAvailable()) {
      return;
    }
    const path = `${location.pathname}${location.search}${location.hash}`;
    reactNativeBridge.notifyRouteReady(path);
  }, [location]);

  // Get call state for mobile header. Narrow selectors instead of the full
  // snapshot — the room actor churns on every participant/speaking event
  // during calls, and a full-snapshot subscription re-rendered the whole app
  // shell each time.
  const machineViewMode = useSelector(roomActor, state => state.context.viewMode);
  const participants = useSelector(roomActor, state => state.context.participants);
  const activeCalls = useSelector(roomActor, state => state.context.activeCalls);
  const externalId = useSelector(roomActor, state => state.context.externalId);

  // Compute mic state from LiveKit (not stored in context)
  const isMicEnabled = useSelector(roomActor, state =>
    state.context.isNativeMode
      ? (state.context.participants.find(p => p.isLocal)?.isMicrophoneEnabled ?? false)
      : (state.context.room?.localParticipant.isMicrophoneEnabled ?? false),
  );

  const isCallActive = useSelector(
    roomActor,
    state =>
      (typeof state.value === 'object' && state.value !== null && 'connected' in state.value) ||
      state.value === 'connecting',
  );
  const showXyneAIPanel =
    isXyneAIDrawerOpen && !isMobile && !isOnAIChatExperiencePage && !isOnStreamsPage;

  const showCalendarPanel = isCalendarOpen && !isMobile && !showXyneAIPanel;
  // An SDLC window has no right panels, so its Ask AI sits beside the route content
  // (see the isInPanelWebview branch).
  const showWindowXyneAI = isSdlcWindow() && isXyneAIDrawerOpen && !isMobile && !isOnAIPage;
  const showBrowserPanel = browserPanelState === 'open' && !location.pathname.endsWith('/browser');

  const isArtifactPanelShowing = useArtifactPanelSelector(selectArtifactPanelShowing);
  const isArtifactPanelExpanded = useArtifactPanelSelector(selectArtifactPanelExpanded);
  const canHostArtifactPanel = isElectronApp() && !isInPanelWebview && !isOnboarding;
  useEffect(() => {
    if (!canHostArtifactPanel) return undefined;
    const unregisterHost = registerArtifactPanelHost();
    setAttachmentOpenRouter(artifactPanelOpenRouter);
    setArtifactLinkOpener(openWebTab);
    return (): void => {
      setArtifactLinkOpener(null);
      setAttachmentOpenRouter(null);
      unregisterHost();
    };
  }, [canHostArtifactPanel]);
  useArtifactLinkClicks(canHostArtifactPanel);
  const showArtifactPanel = !isMobile && canHostArtifactPanel && isArtifactPanelShowing;

  const otherRightPanelsRef = useRef({
    ai: isXyneAIDrawerOpen,
    calendar: isCalendarOpen,
    browser: browserPanelState === 'open',
  });
  useEffect(() => {
    const previous = otherRightPanelsRef.current;
    const current = {
      ai: isXyneAIDrawerOpen,
      calendar: isCalendarOpen,
      browser: browserPanelState === 'open',
    };
    otherRightPanelsRef.current = current;
    const anotherPanelOpened =
      (current.ai && !previous.ai) ||
      (current.calendar && !previous.calendar) ||
      (current.browser && !previous.browser);
    if (anotherPanelOpened) {
      collapseArtifactPanelForOtherPanel();
      return;
    }
    if (!current.ai && !current.calendar && !current.browser) {
      restoreArtifactPanelsAfterOtherPanel();
    }
  }, [isXyneAIDrawerOpen, isCalendarOpen, browserPanelState]);

  const artifactScope = getArtifactScope(location.pathname);
  useEffect(() => {
    const { ai, calendar, browser } = otherRightPanelsRef.current;
    setArtifactPanelScope(artifactScope, ai || calendar || browser);
  }, [artifactScope]);

  const renderPanels: SidebarPanelDescriptor[] = [
    {
      id: 'artifact',
      isActive: showArtifactPanel,
      size: { default: 40, min: 25, max: 60 },
      content: <ArtifactPanel />,
      maximized: isArtifactPanelExpanded,
    },
    {
      id: 'xyneai',
      isActive: showXyneAIPanel,
      size: {
        default: XYNE_AI_PANEL_DEFAULT_SIZE,
        min: isXyneDebuggerOpen ? XYNE_AI_PANEL_MIN_SIZE : 25,
        max: isXyneDebuggerOpen ? 55 : 50,
      },
      panelRef: xyneAIRightPanelRef,
      content: (
        <XyneAISidebarZIndexShell>
          <XyneAISidebar
            channelId={xyneAIChannelId}
            threadInfo={xyneAIThreadInfo}
            startFreshChat={xyneAIStartFreshChat}
            canvasInfo={xyneAICanvasInfo}
            initialContextSelections={xyneAIInitialContextSelections}
            contextOpenNonce={xyneAIContextOpenNonce}
            kbCollectionId={xyneAIKbCollectionId ?? ''}
            kbChannelId={xyneAIKbChannelId ?? ''}
            kbDocId={xyneAIKbDocId ?? ''}
            kbDocName={xyneAIKbDocName ?? ''}
            kbFolderId={xyneAIKbFolderId ?? ''}
            kbFolderName={xyneAIKbFolderName ?? ''}
            kbOpenNonce={xyneAIKbOpenNonce}
            researchContext={xyneAIResearchContext}
            initialQuery={xyneAIInitialQuery ?? undefined}
            autoSendNonce={xyneAIAutoSendNonce}
            autoSendWebSearch={xyneAIAutoSendWebSearch}
            onDebuggerOpenChange={setIsXyneDebuggerOpen}
          />
        </XyneAISidebarZIndexShell>
      ),
    },
    {
      id: 'calendar',
      isActive: showCalendarPanel,
      size: {
        default: XYNE_CALENDAR_SIDEBAR_DEFAULT_SIZE,
        min: XYNE_CALENDAR_SIDEBAR_MIN_SIZE,
        max: XYNE_CALENDAR_SIDEBAR_MAX_SIZE,
      },
      panelRef: xyneCalendarPanelRef,
      content: <XyneCalendarSidebar />,
    },
    {
      id: 'browser',
      isActive: showBrowserPanel,
      size: { default: 35, min: 25, max: 50 },
      panelRef: browserPanelRightRef,
      content: (
        <div className='h-full'>
          <BrowserPanel />
        </div>
      ),
    },
  ];

  const shouldShowMobileHeader =
    isMobile && isCallActive && machineViewMode === 'mini' && externalId && !isOnboarding;
  // Enable swipe back gesture on mobile
  useSwipeBack();

  const prevPathnameRef = useRef(location.pathname);
  useEffect(() => {
    const prev = prevPathnameRef.current;
    prevPathnameRef.current = location.pathname;

    if (
      browserPanelState === 'open' &&
      prev.startsWith('/chat') &&
      !location.pathname.startsWith('/chat')
    ) {
      browserPanelActor.send({ type: 'CLOSE' });
    }
  }, [location.pathname, browserPanelState]);

  // The /ai page already hosts its own full-screen XyneAI experience, so the
  // global XyneAISidebar must never be open there. Close it on any pathname
  // change that lands inside /ai — this covers both opening it elsewhere and
  // then navigating in, and any code path that tries to open it while here.
  useEffect(() => {
    if (!isOnAIChatExperiencePage) return;
    if (xyneAIActor.getSnapshot().matches('open')) {
      xyneAIActor.send({ type: 'CLOSE' });
    }
  }, [isOnAIChatExperiencePage, isXyneAIDrawerOpen]);

  // Monitor for pathname changes to update XyneAI context when navigating
  useEffect(() => {
    if (isXyneAIDrawerOpen) {
      const pathParts = location.pathname.split('/').filter(Boolean);

      // Check for chat route and extract channelId
      const chatIndex = pathParts.indexOf('chat');
      let channelId: string | null = null;

      if (chatIndex !== -1) {
        // Handle different route patterns:
        // /chat/dir/{channelId} -> channelId is at chatIndex + 2
        // /chat/dm/{channelId} -> channelId is at chatIndex + 2
        // /chat/bookmarks/{channelId} -> channelId is at chatIndex + 2
        // /chat/activity/{channelId} -> channelId is at chatIndex + 2
        const nextSegment = pathParts[chatIndex + 1];

        if (
          nextSegment === 'dir' ||
          nextSegment === 'dm' ||
          nextSegment === 'bookmarks' ||
          nextSegment === 'activity'
        ) {
          // channelId is the segment after the context (dir/dm/bookmarks/activity)
          channelId = pathParts[chatIndex + 2] || null;
        } else if (nextSegment && nextSegment !== 'canvas' && nextSegment !== 'search') {
          // For backward compatibility or other routes, treat next segment as channelId
          channelId = nextSegment;
        }
      }

      // Update channel if we're in a chat route and the channelId changed
      if (channelId && xyneAIChannelId !== channelId) {
        xyneAIActor.send({ type: 'SET_CHANNEL', channelId });
      }

      // Note: We don't close XyneAI when leaving chat - it stays open globally
      // Users can manually close it with the X button
    }
  }, [location.pathname, isXyneAIDrawerOpen, xyneAIChannelId]);

  useEffect(() => {
    if (!reactNativeBridge.isAvailable()) {
      return;
    }

    const unsubscribe = reactNativeBridge.on('CLOSE_DRAWER', () => {
      // Don't allow closing during AI onboarding
      if (isAIOnboardingActive()) return;

      const snapshot = xyneAIActor.getSnapshot();
      if (snapshot.matches('open')) {
        xyneAIActor.send({ type: 'CLOSE' });
      }
    });

    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!reactNativeBridge.isAvailable()) {
      return;
    }

    const messageType = isXyneAIDrawerOpen
      ? NativeOutboundMessageType.DRAWER_OPENED
      : NativeOutboundMessageType.DRAWER_CLOSED;

    reactNativeBridge.send(messageType);
  }, [isXyneAIDrawerOpen]);

  return (
    <InstrumentationProvider value={dashboardInstrumentation}>
      <EncryptionBootstrapProvider>
        <EncryptionInit />
        <ZeroProvider>
          <ZeroFallbackProvider>
            <InitialStateLoader>
              <ShareRecordingHandler />
              <AIOnboardingProvider>
                <AIOnboardingTrigger isOnboarding={isOnboarding} />
                <AssistantPanelTrigger />
                <AIOnboardingOverlay />
                <SlashCommandArtifactSideEffectProvider>
                  <EditProvider>
                    {shouldShowMobileHeader && externalId && (
                      <MobileCallHeader
                        participants={participants}
                        activeCalls={activeCalls}
                        externalId={externalId}
                        isMicEnabled={isMicEnabled}
                        onToggleMic={() => roomActor.send({ type: 'TOGGLE_MIC' })}
                        onDisconnect={() => roomActor.send({ type: 'DISCONNECT' })}
                        onExpand={() => roomActor.send({ type: 'TOGGLE_VIEW' })}
                      />
                    )}
                    {isInPanelWebview ? (
                      // Inside the browser-panel webview / an SDLC window: only the route
                      // content, no GlobalTopBar / AppSidebar / right panels /
                      // ChatDirectory. The Ask AI panel joins it as a sibling.
                      //
                      // The group is rendered whether or not Ask AI is open, and only
                      // the assistant's own Panel is conditional. Swapping between two
                      // different layouts moved <Outlet /> to another position in the
                      // tree, so React unmounted the whole route and built it again —
                      // opening Ask AI rebuilt the canvas editor and its Y-Sweet
                      // connection, and the reader lost their place in the document.
                      <div className='flex h-screen flex-col'>
                        <ResizableGroup
                          orientation='horizontal'
                          className='flex-1 no-scrollbar overflow-auto'
                          autoSaveId='chromeless-xyneai'
                          // The assistant's Panel is conditional, so the group
                          // has to say which panels it is rendering — without
                          // it the saved two-panel layout is restored over one
                          // panel, and the split comes back wrong after Ask AI
                          // has been closed and opened again.
                          panelIds={
                            showWindowXyneAI
                              ? ['chromeless-content', 'chromeless-xyneai']
                              : ['chromeless-content']
                          }
                        >
                          {/* defaultSize is read once, on mount: with the
                                group now always rendered it must describe the
                                whole width, and the split comes from the saved
                                layout the ids above select. */}
                          <Panel id='chromeless-content' defaultSize='100%'>
                            <main className='h-full flex-1 no-scrollbar overflow-auto'>
                              <EditWarningModal />
                              <Suspense fallback={routeFallback}>
                                <Outlet />
                              </Suspense>
                            </main>
                          </Panel>
                          {showWindowXyneAI && (
                            <>
                              <Separator className='group flex w-[2px] cursor-col-resize items-center justify-center transition-colors'>
                                <div className='h-full w-[2px] bg-transparent group-hover:bg-primary group-active:bg-primary' />
                              </Separator>
                              <Panel
                                id='chromeless-xyneai'
                                defaultSize={`${XYNE_AI_PANEL_DEFAULT_SIZE}%`}
                                maxSize={isXyneDebuggerOpen ? '55%' : '50%'}
                                minSize={isXyneDebuggerOpen ? `${XYNE_AI_PANEL_MIN_SIZE}%` : '25%'}
                              >
                                <XyneAISidebarZIndexShell>
                                  <XyneAISidebar
                                    channelId={xyneAIChannelId}
                                    threadInfo={xyneAIThreadInfo}
                                    startFreshChat={xyneAIStartFreshChat}
                                    canvasInfo={xyneAICanvasInfo}
                                    initialContextSelections={xyneAIInitialContextSelections}
                                    contextOpenNonce={xyneAIContextOpenNonce}
                                    kbCollectionId={xyneAIKbCollectionId ?? ''}
                                    kbChannelId={xyneAIKbChannelId ?? ''}
                                    kbDocId={xyneAIKbDocId ?? ''}
                                    kbDocName={xyneAIKbDocName ?? ''}
                                    kbFolderId={xyneAIKbFolderId ?? ''}
                                    kbFolderName={xyneAIKbFolderName ?? ''}
                                    kbOpenNonce={xyneAIKbOpenNonce}
                                    researchContext={xyneAIResearchContext}
                                    initialQuery={xyneAIInitialQuery ?? undefined}
                                    autoSendNonce={xyneAIAutoSendNonce}
                                    autoSendWebSearch={xyneAIAutoSendWebSearch}
                                    onDebuggerOpenChange={setIsXyneDebuggerOpen}
                                  />
                                </XyneAISidebarZIndexShell>
                              </Panel>
                            </>
                          )}
                        </ResizableGroup>
                      </div>
                    ) : isOnboarding ? (
                      // Onboarding screen - full width without sidebar
                      <main
                        className={`flex-1 h-screen ${shouldShowMobileHeader ? 'pt-[60px]' : ''}`}
                      >
                        <EditWarningModal />
                        <Suspense fallback={routeFallback}>
                          <Outlet />
                        </Suspense>
                      </main>
                    ) : (
                      <AppSidebarHost
                        panels={renderPanels}
                        mainPanelRef={browserPanelLeftRef}
                        forceRender={
                          webviewState === 'closed' ||
                          webviewState === 'idle' ||
                          browserPanelState === 'open'
                        }
                        fallback={
                          <div className='flex flex-col h-screen'>
                            <ResizableGroup
                              orientation='horizontal'
                              className='flex-1 overflow-hidden'
                              autoSaveId='app-root'
                            >
                              <Panel id='app-root-left' panelRef={leftPanelRef} defaultSize='50%'>
                                <div
                                  className={`flex h-full ${shouldShowMobileHeader ? 'pt-[60px]' : ''}`}
                                >
                                  <AppSidebar />
                                  <main
                                    className='flex-1 no-scrollbar overflow-auto'
                                    // Cmd+K grows into this box as it expands to full page.
                                    data-cmdk-full-page
                                  >
                                    <EditWarningModal />
                                    <Suspense fallback={routeFallback}>
                                      <FullPageKeepAliveOutlet />
                                    </Suspense>
                                  </main>
                                  <SiteMap />
                                </div>
                              </Panel>
                              <Separator className='w-2 hover:bg-sidebar-divider active:bg-sidebar-divider transition-colors duration-200 cursor-col-resize flex items-center justify-center group'>
                                <div className='w-0.5 h-8 bg-transparent group-hover:bg-sidebar-divider group-active:bg-sidebar-divider transition-colors duration-200 rounded-full'></div>
                              </Separator>
                              <Panel
                                id='app-root-webview'
                                panelRef={rightPanelRef}
                                defaultSize='50%'
                              >
                                <WebView />
                              </Panel>
                            </ResizableGroup>
                          </div>
                        }
                      >
                        <div className={`flex h-full ${shouldShowMobileHeader ? 'pt-[60px]' : ''}`}>
                          <AppSidebar />
                          <main
                            className='flex-1 no-scrollbar overflow-auto'
                            // Cmd+K grows into this box when it expands to full-page search.
                            data-cmdk-full-page
                          >
                            <EditWarningModal />
                            <Suspense fallback={routeFallback}>
                              <FullPageKeepAliveOutlet />
                            </Suspense>
                          </main>
                          <SiteMap />
                        </div>
                      </AppSidebarHost>
                    )}
                    <RouteLoadingBar />
                    {/* Global overlays and IPC handlers — skipped in the panel
                    webview (we don't want nested CMDK, nested browser panel,
                    duplicated call UIs, etc. inside the embedded view).
                    AttachmentGalleryModal stays because it's triggered by
                    attachments inside the conversation itself. */}
                    {!isInPanelWebview && (
                      <>
                        <IncomingCallModal />
                        {import.meta.env.DEV &&
                          new URLSearchParams(window.location.search).has('devIncomingCall') && (
                            <IncomingCallDevHarness />
                          )}
                        <GlobalCallOverlay />
                        {recordingVersion === 'v2' ? (
                          <NoteTakerOverlayHost />
                        ) : (
                          <RecordingOverlay />
                        )}
                        <RecordingCameraBubble />
                        <ScreenPickerHost />
                        <GlobalUploadProgress />
                        <NotificationHandler />
                        <EphemeralFlowHost />
                        <ElectronBadgeSync />
                        {ELECTRON_UPDATE_NUDGE_ENABLED && <ElectronUpdateNudge />}
                        <SosAlertBanner />
                        <CallFromRecentsHandler />
                        <CloudAgentFloatingHost />
                        {/* Overlay and widget apps: here, beside the routes, so they keep
                            running as the viewer moves between pages. */}
                        <ArtifactSurfacesHost />
                        <BrowserPanelHandler />
                        {/* The browser's pages: here, where they never move, so
                              docking or undocking the browser doesn't reload them. */}
                        <BrowserPageLayer />
                        <GlobalCommandMenu aiOverview ticketScreenScope fullPageSearch />
                        <ShortcutsHelpModal
                          isOpen={isShortcutsModalOpen}
                          onClose={() => setIsShortcutsModalOpen(false)}
                        />
                      </>
                    )}
                    {isSdlcWindow() && <SdlcWindowHost />}
                    <AttachmentGalleryModal />
                    <ThreadCitationModal />
                    <UserGroupDialog />
                    <TranscriptCitationModal />
                    <AttachmentCitationPreview />
                    <ErrorReportModal
                      isOpen={isErrorReportOpen}
                      onClose={() => setIsErrorReportOpen(false)}
                      pendingRecording={pendingRecording}
                      pendingRecordingFilePath={pendingRecordingFilePath}
                      onSourceSelected={(source: ScreenSource, withMic: boolean) =>
                        void startRecording(source, withMic)
                      }
                      onSubmitSuccess={() => {
                        setPendingRecording(null);
                        setPendingRecordingFilePath(null);
                      }}
                      onDiscard={() => {
                        setPendingRecording(null);
                        setPendingRecordingFilePath(null);
                      }}
                    />

                    {!isXyneAIDrawerOpen && hasXyneAIStreaming && (
                      <div className='hidden' aria-hidden='true'>
                        <XyneAISidebar
                          channelId={xyneAIChannelId}
                          threadInfo={xyneAIThreadInfo}
                          startFreshChat={xyneAIStartFreshChat}
                          canvasInfo={xyneAICanvasInfo}
                          initialContextSelections={xyneAIInitialContextSelections}
                          contextOpenNonce={xyneAIContextOpenNonce}
                          kbCollectionId={xyneAIKbCollectionId ?? ''}
                          kbChannelId={xyneAIKbChannelId ?? ''}
                          kbDocId={xyneAIKbDocId ?? ''}
                          kbDocName={xyneAIKbDocName ?? ''}
                          kbFolderId={xyneAIKbFolderId ?? ''}
                          kbFolderName={xyneAIKbFolderName ?? ''}
                          kbOpenNonce={xyneAIKbOpenNonce}
                          researchContext={xyneAIResearchContext}
                          initialQuery={xyneAIInitialQuery ?? undefined}
                          autoSendNonce={xyneAIAutoSendNonce}
                          autoSendWebSearch={xyneAIAutoSendWebSearch}
                          onDebuggerOpenChange={setIsXyneDebuggerOpen}
                          visible={false}
                        />
                      </div>
                    )}
                    {/* XyneAI Mobile Drawer */}
                    {isMobile &&
                      !isInPanelWebview &&
                      !isOnAIChatExperiencePage &&
                      !isOnStreamsPage && (
                        <Drawer
                          open={isXyneAIDrawerOpen}
                          onOpenChange={open => {
                            // Don't allow closing during AI onboarding
                            if (!open && isAIOnboardingActive()) return;
                            xyneAIActor.send({ type: open ? 'OPEN' : 'CLOSE' });
                          }}
                          title='Xyne AI'
                          description='Ask questions about your channel'
                        >
                          <XyneAISidebar
                            channelId={xyneAIChannelId}
                            threadInfo={xyneAIThreadInfo}
                            startFreshChat={xyneAIStartFreshChat}
                            canvasInfo={xyneAICanvasInfo}
                            initialContextSelections={xyneAIInitialContextSelections}
                            contextOpenNonce={xyneAIContextOpenNonce}
                            kbCollectionId={xyneAIKbCollectionId ?? ''}
                            kbChannelId={xyneAIKbChannelId ?? ''}
                            kbDocId={xyneAIKbDocId ?? ''}
                            kbDocName={xyneAIKbDocName ?? ''}
                            kbFolderId={xyneAIKbFolderId ?? ''}
                            kbFolderName={xyneAIKbFolderName ?? ''}
                            kbOpenNonce={xyneAIKbOpenNonce}
                            researchContext={xyneAIResearchContext}
                            initialQuery={xyneAIInitialQuery ?? undefined}
                            autoSendNonce={xyneAIAutoSendNonce}
                            autoSendWebSearch={xyneAIAutoSendWebSearch}
                            onDebuggerOpenChange={setIsXyneDebuggerOpen}
                          />
                        </Drawer>
                      )}
                  </EditProvider>
                </SlashCommandArtifactSideEffectProvider>
              </AIOnboardingProvider>
            </InitialStateLoader>
          </ZeroFallbackProvider>
        </ZeroProvider>
      </EncryptionBootstrapProvider>
    </InstrumentationProvider>
  );
};

export const router = createBrowserRouter([
  {
    element: <ProtectedRoute />,
    errorElement: <RouterErrorFallback />,
    children: [
      {
        path: '/newWindow/claw',
        element: <ClawOverlay />,
      },
    ],
  },
  {
    element: <SplashScreen />,
    errorElement: <RouterErrorFallback />,
    children: [
      {
        path: '/',
        element: <ProtectedRoute />,
        children: [
          {
            index: true,
            element: <WorkspaceRedirect />,
          },
          {
            path: ':workspaceId',
            element: <AppRoot />,
            children: [
              {
                index: true,
                element: <HomeScreen />,
              },
              {
                // A saved artifact app on its own, opened from the toolbar.
                // Outside the /ai subtree on purpose: a workspace that has
                // disabled Xyne AI from the rail can still keep apps there.
                path: 'app/:appId',
                element: <ArtifactAppHostRoute placement={{ surface: 'toolbar' }} />,
              },
              {
                // Standalone migration/insights URLs from before these were
                // folded into /migrations or removed; bookmarks still land here.
                path: 'slack-migration',
                element: <Navigate to='../migrations/slack' replace />,
              },
              {
                path: 'jira-migration',
                element: <Navigate to='../migrations/jira' replace />,
              },
              {
                path: 'migration/whatsapp',
                element: <Navigate to='../migrations/whatsapp' replace />,
              },
              {
                path: 'product-insights',
                element: <Navigate to='..' replace />,
              },
              {
                path: 'ai',
                element: (
                  <ToolbarProtectedRoute path='/ai'>
                    <Outlet />
                  </ToolbarProtectedRoute>
                ),
                children: [
                  { index: true, element: <Navigate to='chat/new' replace /> },
                  // ONE route, with `new` as an ordinary value of :sessionId.
                  //
                  // Declaring `chat/new` separately looks harmless but makes two
                  // DISTINCT routes out of the same component, so moving between
                  // them unmounts and remounts AIScreen — wiping activeSessionId,
                  // chatKey and showChatView. The remount re-seeds from
                  // sessionStorage, which can still hold the previous thread, so
                  // the URL effect navigates back to it and remounts again: the
                  // screen visibly bounces between routes on every thread switch.
                  // With a single route, changing the param re-renders in place.
                  { path: 'chat/:sessionId', element: <AIScreen /> },
                  { path: 'daily-brief', element: <AIDailyBriefScreen /> },
                  { path: 'daily-brief/:briefDate', element: <AIDailyBriefScreen /> },
                  { path: 'library', element: <AILibraryScreen /> },
                  // Sandbox profiles now live in Admin; keep old links working.
                  { path: 'environments', element: <Navigate to='../admin?tab=sandbox' replace /> },
                  { path: 'environments/profile/new', element: <AISandboxProfileScreen /> },
                  { path: 'environments/profile/:key/edit', element: <AISandboxProfileScreen /> },
                  {
                    path: 'admin',
                    element: (
                      <RequireClawAdmin>
                        <AIAdminScreen />
                      </RequireClawAdmin>
                    ),
                  },
                  { path: 'library/agent/create', element: <AIAgentCreateScreen /> },
                  { path: 'library/subagent/create', element: <AISubagentCreateScreen /> },
                  { path: 'library/skill/create', element: <AISkillCreateScreen /> },
                  { path: 'library/agent/:slug/edit', element: <AIAgentEditScreen /> },
                  { path: 'library/agent/:slug', element: <AIAgentDetailScreen /> },
                  { path: 'library/subagent/:name/edit', element: <AISubagentEditScreen /> },
                  { path: 'library/subagent/:name', element: <AISubagentDetailScreen /> },
                  { path: 'library/skill/:slug', element: <AISkillDetailScreen /> },
                  { path: 'library/mcp/:type', element: <AIMcpDetailScreen /> },
                  { path: 'library/developers/:tool', element: <AIDeveloperToolDetailScreen /> },
                  { path: 'library/app/:appId', element: <ArtifactAppScreen /> },
                  {
                    path: 'knowledge',
                    element: <AIKnowledgeScreen />,
                    children: [
                      { index: true, element: <KnowledgeBaseV2Screen /> },
                      {
                        // Mirrors /knowledge-base's own file-viewer route so
                        // opening a file from here stays under /ai/knowledge
                        // instead of hopping to the standalone KB screen.
                        path: ':projectId/:channelId/:collectionId/:folderId/:fileId',
                        element: <FileViewerLayout />,
                      },
                    ],
                  },
                  // Organization now lives in Settings; keep old links working.
                  {
                    path: 'organization',
                    element: <Navigate to='../settings?tab=organization' replace />,
                  },
                  { path: 'digital-twin', element: <AIDigitalTwinScreen /> },
                  {
                    element: <AISectionLayout />,
                    children: [
                      { path: 'metrics', element: <ClawMetricsScreen /> },
                      { path: 'control-panel', element: <ControlPanelScreen /> },
                      { path: 'control-panel/settings', element: <ControlPanelSettingsScreen /> },
                      {
                        path: 'control-panel/sessions/:conversationId',
                        element: <ControlPanelSessionScreen />,
                      },
                      { path: 'settings', element: <ClawSettingsScreen /> },
                    ],
                  },
                ],
              },
              {
                path: 'onboarding',
                element: <QuestionnaireScreen />,
              },
              {
                // Dev-only surface for the on-device intent classifier. Bypasses the
                // public-channel eligibility gate, so it is intentionally not linked
                // from product UI. See docs/ON_DEVICE_INTENT.md
                path: 'intent-playground',
                element: <IntentPlaygroundScreen />,
              },
              {
                path: 'rca',
                element: <RCAListScreen />,
              },
              {
                path: 'rca/:rcaId',
                element: <RCADetailScreen />,
              },
              {
                path: 'streams',
                element: <StreamsScreen />,
              },
              {
                path: 'chat',
                element: <ChatScreen />,
                children: [
                  // Directory routes (nested under dir)
                  {
                    path: 'dir',
                    element: (
                      <ToolbarProtectedRoute path='/chat/dir'>
                        <Outlet />
                      </ToolbarProtectedRoute>
                    ),
                    children: [
                      {
                        index: true,
                        element: <ChatRedirect />,
                      },
                      // Canvas from directory (must come before :channelId)
                      {
                        path: 'canvas',
                        element: <CanvasScreen />,
                      },
                      {
                        path: 'canvas/:canvasId',
                        element: <CanvasScreen />,
                      },
                      // Threads (must come before :channelId)
                      {
                        path: 'threads',
                        element: <UserThreads />,
                        children: [
                          { index: true, element: null },
                          {
                            path: ':channelId/:conversationId',
                            element: <ThreadMessages />,
                          },
                        ],
                      },
                      // Unreads inbox (must come before :channelId)
                      {
                        path: 'unreads',
                        element: <UnreadsInbox />,
                      },
                      // Disabled (LLM)
                      // // Recap (must come before :channelId)
                      // {
                      // path: 'recap',
                      // children: [
                      // {
                      // index: true,
                      // element: <RecapPanel />,
                      // },
                      // {
                      // path: ':channelId',
                      // element: <RecapPanel />,
                      // children: [
                      // {
                      // path: ':conversationId',
                      // element: <ThreadMessages />,
                      // },
                      // ],
                      // },
                      // ],
                      // },
                      // Disabled (LLM)
                      // // Radar (must come before :channelId). The route stays
                      // // registered because the router is built at module scope;
                      // // the CAC rollout gate lives inside RadarPanel itself.
                      // {
                      // path: 'radar',
                      // children: [
                      // {
                      // index: true,
                      // element: <RadarPanel />,
                      // },
                      // {
                      // path: ':channelId',
                      // element: <RadarPanel />,
                      // children: [
                      // {
                      // path: ':conversationId',
                      // element: <ThreadMessages />,
                      // },
                      // ],
                      // },
                      // ],
                      // },
                      // My Tickets (must come before :channelId)
                      {
                        path: 'my-tickets',
                        element: <MyTicketsScreen />,
                      },
                      // An artifact app added to the Inbox menubar, shown in
                      // the chat panel with the directory still alongside.
                      {
                        path: 'app/:appId',
                        element: <ArtifactAppHostRoute placement={{ surface: 'inbox' }} />,
                      },
                      // Channel routes (must come after specific routes)
                      {
                        path: ':channelId',
                        element: <ChatView />,
                        children: [
                          {
                            index: true,
                            element: (
                              <div className='flex items-center justify-center h-full text-muted-foreground'>
                                Select a conversation to view messages
                              </div>
                            ),
                          },
                          {
                            path: 'group/:groupId',
                            element: <UserGroupSidePanel />,
                          },
                          {
                            path: ':conversationId',
                            element: <ThreadMessages />,
                          },
                          {
                            path: ':conversationId/profile/:userId',
                            element: <ProfileSidebar />,
                          },
                          {
                            path: ':conversationId/:ticketId',
                            element: <ThreadMessages />,
                          },
                          {
                            path: 'profile/:userId',
                            element: <ProfileSidebar />,
                          },
                          {
                            path: 'tickets/:ticketId',
                            element: <TicketView />,
                          },
                          {
                            path: 'canvas',
                            element: <CanvasScreen />,
                          },
                          {
                            path: 'canvas/:canvasId',
                            element: <CanvasScreen />,
                          },
                        ],
                      },
                    ],
                  },
                  // DM routes (full screen with DM list sidebar)
                  {
                    path: 'dm',
                    element: (
                      <ToolbarProtectedRoute path='/chat/dm'>
                        <DmsPage />
                      </ToolbarProtectedRoute>
                    ),
                    children: [
                      { index: true, element: null },
                      { path: 'compose', element: <KeyedComposeDmPanel /> },
                      ...sharedChatRoutes,
                    ],
                  },
                  // Bookmarks (full screen with bookmarks list sidebar)
                  {
                    path: 'bookmarks',
                    element: <BookmarksPanel />,
                    children: [{ index: true, element: null }, ...sharedChatRoutes],
                  },
                  // Drafts & Sent combined page
                  {
                    path: 'drafts-sent',
                    element: <DraftsAndSentPage />,
                    children: [{ index: true, element: null }, ...sharedChatRoutes],
                  },
                  // Redirect old drafts route to new combined page
                  {
                    path: 'drafts',
                    element: <Navigate to='../drafts-sent?tab=drafts' replace />,
                    children: [{ index: true, element: null }, ...sharedChatRoutes],
                  },
                  // Redirect old sent route to new combined page
                  {
                    path: 'sent',
                    element: <Navigate to='../drafts-sent?tab=sent' replace />,
                    children: [{ index: true, element: null }, ...sharedChatRoutes],
                  },
                  // Redirect old scheduled route to new combined page
                  {
                    path: 'scheduled',
                    element: <Navigate to='../drafts-sent?tab=scheduled' replace />,
                    children: [{ index: true, element: null }, ...sharedChatRoutes],
                  },
                  // Canvas (full screen with 2-panel layout on desktop)
                  {
                    path: 'canvas',
                    element: (
                      <ToolbarProtectedRoute path='/chat/canvas'>
                        <CanvasPanel />
                      </ToolbarProtectedRoute>
                    ),
                    children: [
                      {
                        index: true,
                        element: null,
                      },
                      {
                        path: ':canvasId',
                        element: <CanvasScreen />,
                      },
                    ],
                  },
                  // Activity (full screen with activity list sidebar)
                  {
                    path: 'activity',
                    element: (
                      <ToolbarProtectedRoute path='/chat/activity'>
                        <ActivityListView />
                      </ToolbarProtectedRoute>
                    ),
                    children: [
                      { index: true, element: null },
                      // Desk/Support tickets opened from the Activity list render
                      // here so the list stays mounted (instead of redirecting to
                      // the full /support inbox). Static `ticket` segment is matched
                      // ahead of the shared `:channelId` route.
                      { path: 'ticket/:channelId', element: <ActivitySupportTicket /> },
                      { path: 'ticket/:channelId/:ticketId', element: <ActivitySupportTicket /> },
                      // Recordings opened from the Activity list render here for the
                      // same reason — the list stays mounted on the left instead of
                      // the page navigating away to the standalone /recordings/:id.
                      {
                        path: 'recording/:recordingId',
                        element: <RecordingDetailRoute embedded />,
                      },
                      { path: 'calendar', element: <ActivityCalendarWeekView /> },
                      ...sharedChatRoutes,
                    ],
                  },
                  // Search (full screen)
                  {
                    path: 'search',
                    element: <Search />,
                  },
                  // Catch-all redirect for old routes: /chat/:channelId/* -> /chat/dir/:channelId/*
                  {
                    path: '*',
                    element: <DirectoryRedirect />,
                  },
                ],
              },
              {
                path: 'search-results',
                element: <SearchResults />,
              },
              {
                // Splat: @xyne/workflow-ui owns every screen below /workflows and
                // routes between them itself, handing the sub-path back via onNavigate.
                path: 'workflows/*',
                element: (
                  <ResourceProtectedRoute resourceName='WORKFLOWS' minAccess='READ'>
                    <WorkflowScreen />
                  </ResourceProtectedRoute>
                ),
              },
              {
                path: 'ticket-reports',
                element: (
                  <ResourceProtectedRoute resourceName='TICKET-REPORTS' minAccess='WRITE'>
                    <TicketReportsScreen />
                  </ResourceProtectedRoute>
                ),
              },
              {
                path: 'agents',
                element: (
                  <ResourceProtectedRoute resourceName='AGENTS'>
                    <AgentsScreen />
                  </ResourceProtectedRoute>
                ),
              },
              {
                path: 'knowledge-base',
                element: (
                  <ToolbarProtectedRoute path='/knowledge-base'>
                    <KnowledgeBaseV2Layout />
                  </ToolbarProtectedRoute>
                ),
                children: [
                  {
                    index: true,
                    element: <KnowledgeBaseV2Screen />,
                  },
                  {
                    // The file viewer still reads projectId / channelId /
                    // collectionId / folderId from the URL.
                    path: ':projectId/:channelId/:collectionId/:folderId/:fileId',
                    element: <FileViewerLayout />,
                  },
                  // Back-compat shims: pre-port URLs (path-only nesting) get
                  // redirected to the new ?cl=&parent= layout so browser
                  // history entries don't 404 after the route change.
                  { path: ':projectId', element: <LegacyKbRedirect /> },
                  { path: ':projectId/:channelId', element: <LegacyKbRedirect /> },
                  {
                    path: ':projectId/:channelId/:collectionId',
                    element: <LegacyKbRedirect />,
                  },
                  {
                    path: ':projectId/:channelId/:collectionId/:folderId',
                    element: <LegacyKbRedirect />,
                  },
                ],
              },
              {
                // The Context screen was removed; old links land on the workspace home.
                path: 'memory',
                element: <Navigate to='..' replace />,
              },
              {
                path: 'analytics',
                element: (
                  <ResourceProtectedRoute resourceName='ANALYTICS'>
                    <AnalyticsScreen />
                  </ResourceProtectedRoute>
                ),
              },
              {
                path: 'secrets',
                element: (
                  <ResourceProtectedRoute resourceName='SECRETS'>
                    <SecretsScreen />
                  </ResourceProtectedRoute>
                ),
              },
              {
                path: 'projects',
                element: (
                  <ResourceProtectedRoute resourceName='TICKETS' minAccess='READ'>
                    <ProjectsScreen />
                  </ResourceProtectedRoute>
                ),
                children: [
                  {
                    index: true,
                    element: <MyTicketsScreen />,
                  },
                  {
                    path: 'views',
                    element: <Navigate to='/projects' replace />,
                  },
                  {
                    path: 'views/new',
                    element: <ProjectViewBuilder />,
                  },
                  {
                    path: 'views/:viewId',
                    element: <ProjectViewBuilder />,
                  },
                  {
                    path: ':projectId',
                    element: <KanbanBoardScreen />,
                  },
                  {
                    path: ':projectId/:boardId',
                    element: <KanbanBoardScreen />,
                  },
                  {
                    path: ':projectId/:boardId/:ticketId',
                    element: <TicketView />,
                  },
                ],
              },
              {
                path: 'sdlc',
                element: (
                  <ResourceProtectedRoute resourceName='SDLC' minAccess='READ'>
                    <SdlcScreen />
                  </ResourceProtectedRoute>
                ),
              },
              {
                path: 'sdlc/:channelId',
                element: (
                  <ResourceProtectedRoute resourceName='SDLC' minAccess='READ'>
                    <SdlcScreen />
                  </ResourceProtectedRoute>
                ),
              },
              {
                path: 'sdlc/:channelId/:section',
                element: (
                  <ResourceProtectedRoute resourceName='SDLC' minAccess='READ'>
                    <SdlcScreen />
                  </ResourceProtectedRoute>
                ),
              },
              {
                path: 'sdlc/:channelId/tickets/:ticketId',
                element: (
                  <ResourceProtectedRoute resourceName='SDLC' minAccess='READ'>
                    <TicketView />
                  </ResourceProtectedRoute>
                ),
              },
              // Disabled (LLM)
              // {
              // path: 'team-intelligence',
              // element: (
              // <ResourceProtectedRoute resourceName='TEAM-INTELLIGENCE-DASHBOARD'>
              // <TeamIntelligenceScreen />
              // </ResourceProtectedRoute>
              // ),
              // children: [
              // {
              // index: true,
              // element: <TeamIntelligenceOrgScreen />,
              // },
              // {
              // path: 'team/:teamId',
              // element: <TeamIntelligenceTeamScreen />,
              // },
              // {
              // path: 'member/:memberEmail',
              // element: <TeamIntelligenceMemberScreen />,
              // },
              // ],
              // },
              {
                path: 'user-groups',
                element: <LegacyOrganisationsRedirect section='user-groups' />,
              },
              {
                path: 'listProjects',
                element: (
                  <ResourceProtectedRoute resourceName='LISTPROJECTS'>
                    <ProjectsListView />
                  </ResourceProtectedRoute>
                ),
              },
              {
                path: 'releaseManager',
                element: (
                  <ToolbarProtectedRoute path='/releaseManager'>
                    <ReleaseManagerView />
                  </ToolbarProtectedRoute>
                ),
              },
              {
                path: 'listProjects/:projectId',
                element: <ProjectDetailScreen />,
              },
              {
                path: 'listProjects/:projectId/releases/:releaseTicketId',
                element: <ReleaseDetailScreen />,
              },
              {
                path: 'calls',
                element: (
                  <ToolbarProtectedRoute path='/calls'>
                    <CallsRoute />
                  </ToolbarProtectedRoute>
                ),
                children: [
                  {
                    path: ':callId/detail',
                    element: <CallDetailScreen />,
                  },
                ],
              },
              {
                // Deliberately not ResourceProtectedRoute: non-SCRIBE users manage their own calls here.
                path: 'calls/admin',
                element: (
                  <ToolbarProtectedRoute path='/calls'>
                    <CallsAdminScreen />
                  </ToolbarProtectedRoute>
                ),
              },
              {
                path: 'calls/:callId/:callType',
                element: <CallPage />,
              },
              {
                path: 'call/:callId',
                element: <CallRouteHandler />,
              },
              {
                path: 'recordings',
                element: (
                  <ToolbarProtectedRoute path='/recordings'>
                    <RecordingsRoute />
                  </ToolbarProtectedRoute>
                ),
              },
              {
                path: 'recordings/:recordingId',
                element: <RecordingDetailRoute />,
              },
              {
                path: 'user-groups/:userGroupId/assignment-config',
                element: <LegacyOrganisationsRedirect section='user-groups' />,
              },
              {
                path: 'analytics-dashboard',
                element: (
                  <ResourceProtectedRoute resourceName='ANALYTICS'>
                    <DashboardCreation />
                  </ResourceProtectedRoute>
                ),
              },
              {
                path: 'analytics-dashboard/:dashboardId',
                element: (
                  <ResourceProtectedRoute resourceName='ANALYTICS'>
                    <QueryDashboardScreen />
                  </ResourceProtectedRoute>
                ),
              },
              {
                path: 'dashboards',
                element: (
                  <ResourceProtectedRoute resourceName='ANALYTICS'>
                    <DynamicDashboardPanel />
                  </ResourceProtectedRoute>
                ),
                children: [
                  { index: true, element: null },
                  {
                    path: ':dashboardId',
                    element: <DynamicDashboardScreen />,
                  },
                ],
              },
              {
                path: 'support',
                element: (
                  <ResourceProtectedRoute resourceName='SUPPORT' minAccess='READ'>
                    <SupportListRestore>
                      <SaveRoute
                        keyword='support'
                        stripSearchParams={['settings', 'openSettings']}
                        preserveSearchParams={[
                          'emailConnected',
                          'emailError',
                          'channelEmailMailboxConnected',
                          'deskIntegrations',
                          'workspaceMailboxConnected',
                          'email',
                          'provider',
                        ]}
                        redirectOnlyAt={/^\/[^/]+\/support\/?$/}
                      >
                        <SupportScreen />
                      </SaveRoute>
                    </SupportListRestore>
                  </ResourceProtectedRoute>
                ),
                children: [
                  {
                    path: ':channelId',
                    element: <Outlet />,
                    children: [
                      {
                        path: ':ticketId',
                        element: <Outlet />,
                        children: [{ path: ':canvasId', element: <Outlet /> }],
                      },
                    ],
                  },
                ],
              },
              {
                path: 'browser',
                element: (
                  <ToolbarProtectedRoute path='/browser'>
                    <BrowserTabsScreen />
                  </ToolbarProtectedRoute>
                ),
              },
              {
                path: 'workspace-management',
                element: <LegacyOrganisationsRedirect section={legacyWorkspaceTab} />,
              },
              {
                // One sidebar module for workspace settings, members, user
                // groups, roles and organisations — see OrganisationsModule.
                path: 'organisations',
                element: <OrganisationsModuleScreen />,
                children: [
                  { index: true, element: <OrganisationsIndexRedirect /> },
                  {
                    path: 'general',
                    element: (
                      <OrganisationsSectionGuard section='general'>
                        <OrganisationsPage>
                          <GeneralTab isActive />
                        </OrganisationsPage>
                      </OrganisationsSectionGuard>
                    ),
                  },
                  {
                    path: 'members',
                    element: (
                      <OrganisationsSectionGuard section='members'>
                        <OrganisationsPage wide>
                          <MembersTab />
                        </OrganisationsPage>
                      </OrganisationsSectionGuard>
                    ),
                  },
                  {
                    path: 'invitations',
                    element: (
                      <OrganisationsSectionGuard section='invitations'>
                        <OrganisationsPage>
                          <InvitationsTab isActive />
                        </OrganisationsPage>
                      </OrganisationsSectionGuard>
                    ),
                  },
                  {
                    path: 'guests',
                    element: (
                      <OrganisationsSectionGuard section='guests'>
                        <OrganisationsPage>
                          <GuestUsersTab isActive />
                        </OrganisationsPage>
                      </OrganisationsSectionGuard>
                    ),
                  },
                  {
                    path: 'repository-credentials',
                    element: (
                      <OrganisationsSectionGuard section='repository-credentials'>
                        <OrganisationsPage>
                          <RepositoryCredentialsTab isActive />
                        </OrganisationsPage>
                      </OrganisationsSectionGuard>
                    ),
                  },
                  {
                    path: 'toolbar',
                    element: (
                      <OrganisationsSectionGuard section='toolbar'>
                        <OrganisationsPage>
                          <ToolbarTab isActive />
                        </OrganisationsPage>
                      </OrganisationsSectionGuard>
                    ),
                  },
                  {
                    path: 'user-groups',
                    element: (
                      <OrganisationsSectionGuard section='user-groups'>
                        <UserGroupsScreen />
                      </OrganisationsSectionGuard>
                    ),
                  },
                  {
                    path: 'user-groups/:userGroupId/assignment-config',
                    // The inner guard also checks a creator owns *this* group.
                    element: (
                      <OrganisationsSectionGuard section='user-groups'>
                        <ResourceProtectedRoute
                          resourceName='USER-GROUPS'
                          minAccess='WRITE'
                          allowUserGroupCreator
                        >
                          <AssignmentConfigWrapper />
                        </ResourceProtectedRoute>
                      </OrganisationsSectionGuard>
                    ),
                  },
                  {
                    path: 'roles',
                    element: (
                      <OrganisationsSectionGuard section='roles'>
                        <RoleManagementScreen />
                      </OrganisationsSectionGuard>
                    ),
                  },
                  {
                    path: 'all',
                    element: (
                      <OrganisationsSectionGuard section='all'>
                        <OrganisationsScreen />
                      </OrganisationsSectionGuard>
                    ),
                  },
                ],
              },
              {
                path: 'forms',
                element: (
                  <ResourceProtectedRoute resourceName='FORMS'>
                    <FormScreen />
                  </ResourceProtectedRoute>
                ),
              },
              {
                path: 'scheduled-messages',
                element: (
                  <ToolbarProtectedRoute path='/scheduled-messages'>
                    <ScheduledMessageScreen />
                  </ToolbarProtectedRoute>
                ),
              },
              {
                path: 'automations',
                element: (
                  <ToolbarProtectedRoute path='/automations'>
                    <AutomationsScreen />
                  </ToolbarProtectedRoute>
                ),
                children: [
                  { index: true, element: <AutomationsListScreen /> },
                  { path: 'approvals', element: <AutomationApprovalsScreen /> },
                  { path: 'new', element: <AutomationBuilderScreen /> },
                  { path: ':id', element: <AutomationBuilderScreen /> },
                  { path: ':id/runs', element: <AutomationRunsScreen /> },
                  { path: ':id/runs/:runId', element: <AutomationRunDetailScreen /> },
                ],
              },
              {
                path: 'apps',
                element: (
                  <ToolbarProtectedRoute path='/apps'>
                    <AppsScreen />
                  </ToolbarProtectedRoute>
                ),
              },
              {
                path: 'apps-marketplace',
                element: (
                  <ToolbarProtectedRoute path='/apps-marketplace'>
                    <AppsMarketplaceScreen />
                  </ToolbarProtectedRoute>
                ),
              },
              {
                path: 'resource-access',
                element: <LegacyOrganisationsRedirect section='members' />,
              },
              {
                path: 'roles',
                element: <LegacyOrganisationsRedirect section='roles' />,
              },
              // Disabled (LLM)
              // {
              // path: 'tag-review',
              // element: (
              // <ResourceProtectedRoute resourceName='WORKSPACE'>
              // <TagReviewView />
              // </ResourceProtectedRoute>
              // ),
              // },
              {
                path: 'migration/confluence',
                element: (
                  <ResourceProtectedRoute resourceName='CONFLUENCE-MIGRATION'>
                    <ConfluenceMigrationScreen />
                  </ResourceProtectedRoute>
                ),
              },
              {
                // No toolbar guard on the hub itself: Jira/WhatsApp are gated by
                // TICKET-MIGRATION, Slack by its own toolbar path, and the index
                // redirect 404s when neither is reachable.
                path: 'migrations',
                element: <MigrationsScreen />,
                children: [
                  { index: true, element: <MigrationsIndexRedirect /> },
                  {
                    path: 'jira',
                    element: (
                      <ResourceProtectedRoute resourceName='TICKET-MIGRATION'>
                        <JiraMigrationScreen />
                      </ResourceProtectedRoute>
                    ),
                  },
                  {
                    path: 'whatsapp',
                    element: (
                      <ResourceProtectedRoute resourceName='TICKET-MIGRATION'>
                        <WhatsAppBulkMigrationScreen />
                      </ResourceProtectedRoute>
                    ),
                  },
                  {
                    path: 'slack',
                    element: (
                      <ToolbarProtectedRoute path='/migrations/slack'>
                        <SlackMigration />
                      </ToolbarProtectedRoute>
                    ),
                  },
                  {
                    path: 'notion',
                    element: (
                      <ToolbarProtectedRoute path='/migrations/notion'>
                        <NotionMigration />
                      </ToolbarProtectedRoute>
                    ),
                  },
                ],
              },
              {
                path: 'guide',
                element: (
                  <ToolbarProtectedRoute path='/guide'>
                    <UserGuideScreen />
                  </ToolbarProtectedRoute>
                ),
              },
            ],
          },
        ],
      },

      {
        path: '/call/:callId',
        element: (
          <EncryptionBootstrapProvider>
            <ZeroProvider>
              <CallRouteHandler />
            </ZeroProvider>
          </EncryptionBootstrapProvider>
        ),
      },
      {
        path: '/redirected',
        element: (
          <EncryptionBootstrapProvider>
            <ZeroProvider>
              <CanvasRedirectPage />
            </ZeroProvider>
          </EncryptionBootstrapProvider>
        ),
      },
      {
        path: '/calls/:callId/:callType',
        element: (
          <EncryptionBootstrapProvider>
            <ZeroProvider>
              <CallPage />
            </ZeroProvider>
          </EncryptionBootstrapProvider>
        ),
      },
      {
        path: '/newWindow/chat/dir',
        element: (
          <EncryptionBootstrapProvider>
            <ZeroProvider>
              <ZeroFallbackProvider>
                <InitialStateLoader>
                  <EditProvider>
                    <div className='h-full bg-background'>
                      <Outlet />
                    </div>
                    <AttachmentGalleryModal />
                    <AttachmentCitationPreview />
                    <ThreadCitationModal />
                    <UserGroupDialog />
                    <TranscriptCitationModal />
                  </EditProvider>
                </InitialStateLoader>
              </ZeroFallbackProvider>
            </ZeroProvider>
          </EncryptionBootstrapProvider>
        ),
        children: [
          {
            path: ':channelId',
            element: <ChatView />,
          },
          {
            path: ':channelId/:conversationId',
            element: <ThreadMessages />,
          },
          {
            path: ':channelId/:conversationId/:ticketId',
            element: <ThreadMessages />,
          },
        ],
      },
      {
        // Names the window and redirects to the hub's own route, which renders
        // there without the app's chrome (see isSdlcWindow).
        path: '/newWindow/sdlc/:workspaceId/:channelId/:section',
        element: <SdlcWindow />,
      },
      {
        path: '/newWindow/chat/canvas',
        element: (
          <EncryptionBootstrapProvider>
            <ZeroProvider>
              <ZeroFallbackProvider>
                <InitialStateLoader>
                  <EditProvider>
                    <div className='h-full bg-background'>
                      <CanvasPanel />
                    </div>
                    <AttachmentGalleryModal />
                    <AttachmentCitationPreview />
                    <ThreadCitationModal />
                    <UserGroupDialog />
                    <TranscriptCitationModal />
                  </EditProvider>
                </InitialStateLoader>
              </ZeroFallbackProvider>
            </ZeroProvider>
          </EncryptionBootstrapProvider>
        ),
        children: [
          {
            index: true,
            element: null,
          },
          {
            path: ':canvasId',
            element: <CanvasScreen />,
          },
        ],
      },
      {
        path: '/newWindow/create-ticket',
        element: (
          <ZeroProvider>
            <ZeroFallbackProvider>
              <InitialStateLoader>
                <EditProvider>
                  <div className='h-full bg-background'>
                    <CreateTicketWindow />
                  </div>
                  <AttachmentGalleryModal />
                  <UserGroupDialog />
                </EditProvider>
              </InitialStateLoader>
            </ZeroFallbackProvider>
          </ZeroProvider>
        ),
      },
      {
        path: '/invite',
        element: <AcceptInvitation />,
      },
      {
        path: '/auth',
        element: <AuthScreen />,
      },
      {
        path: '/terms',
        element: <TermsOfServiceScreen />,
      },
      {
        path: '/privacy',
        element: <PrivacyPolicyScreen />,
      },
      {
        path: '/sdk-sso/authorize',
        element: <SdkSsoAuthorizeScreen />,
      },
      {
        path: '/workspaces',
        element: <WorkspaceSelectionScreen />,
      },
      {
        path: '/no-access',
        element: <NoOrganizationAccessScreen />,
      },
      {
        path: '/launch',
        element: <LaunchScreen />,
      },
      {
        path: '/system',
        element: <SystemPalette />,
      },
    ],
  },
  // Last, so it only matches once every route above has failed to.
  {
    path: '*',
    element: <NotFoundScreen />,
    errorElement: <RouterErrorFallback />,
  },
]);
