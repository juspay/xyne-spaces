import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Globe, Home, Maximize2, Minimize2, PanelRightClose, Plus } from 'lucide-react';
import { cn } from '../../utils/classNames';
import { hostOf } from '../../utils/browserAddress';
import { usePageCoverage } from '../../hooks/usePageCoverage';
import { useSharedWorkspacePanelTabs } from '../../hooks/useSharedWorkspacePanelTabs';
import { TabStrip, ToolbarButton, useFirstSeenOrder, useKeptAlive } from '../InAppBrowser';
import type { StripTab } from '../InAppBrowser';
import { DelayedSpinner } from '../ui/DelayedSpinner';
import type { ConversationArtifact } from '../../services/XyneAI/XyneAIArtifactsService';
import { useConversationArtifacts } from '../AIScreen/Workspace/useConversationArtifacts';
import { useReviewGuide } from '../AIScreen/Workspace/useReviewGuide';
import { registerArtifactCommentStore } from '../AIScreen/Workspace/artifactCommentStore';
import { ViewerActionsProvider } from '../AIScreen/Workspace/viewerActions';
import { artifactKindIcon } from '../AIScreen/Workspace/artifactKinds';
import { isWorkspacePagePlaying } from '../AIScreen/Workspace/AiBrowserItemView';
import { PanelHome } from './PanelHome/PanelHome';
import { useChannelPanelItems } from './useChannelPanelItems';
import { PanelBrowserTab } from './PanelBrowserTab/PanelBrowserTab';
import { PanelArtifactActions, PanelArtifactTab } from './PanelArtifactTab/PanelArtifactTab';
import { PanelCardTab, panelCardIcon } from './PanelCardTab/PanelCardTab';
import { PanelBoundary } from './PanelBoundary/PanelBoundary';
import { findLiveArtifact } from '../../utils/clawLiveArtifacts';
import type {
  HomeEntryId,
  HomeSectionRequest,
  PanelTab,
  SharedWorkspacePanelProps,
} from './SharedWorkspacePanel.types';
import type { PanelTabCommand } from '../../services/XyneAI/XyneAIArtifactsService';
import { useShortcutById } from '../../shortcuts';
import {
  channelPanelFile,
  fileArtifact,
  openTargetId,
  withAppItems,
} from './SharedWorkspacePanel.utils';
import { isFocusInOverlay } from '../../utils/artifactOpenMode';

const TRACK = 'SHARED_WORKSPACE_PANEL';
const TAB_ICON = 'size-3.5 shrink-0 text-muted-foreground';

function isLivePage(artifact: ConversationArtifact | undefined): boolean {
  return artifact?.kind === 'PAGE' || artifact?.kind === 'LINK';
}

export function SharedWorkspacePanel(props: SharedWorkspacePanelProps): ReactElement {
  return (
    <ViewerActionsProvider>
      <SharedWorkspacePanelInner {...props} />
    </ViewerActionsProvider>
  );
}

function SharedWorkspacePanelInner({
  panelKey,
  conversationId,
  channelId = null,
  openRequests,
  onOpenRequestsHandled,
  linkRequest,
  onLinkRequestHandled,
  fileRequest,
  onFileRequestHandled,
  cardRequest,
  onCardRequestHandled,
  commandRequests,
  onCommandsHandled,
  onCollapse,
}: SharedWorkspacePanelProps): ReactElement {
  registerArtifactCommentStore();
  const panel = useSharedWorkspacePanelTabs(panelKey);
  const { tabs, activeTab, openArtifact, openBrowser, openHome, openLink, openFile, prune } = panel;
  const { openCard } = panel;
  const { showHome, closeNamed } = panel;
  const { artifacts: rows, isLoading, isError, retry } = useConversationArtifacts(conversationId);
  const artifacts = useMemo(() => withAppItems(rows), [rows]);
  const reviewGuide = useReviewGuide(rows);
  const artifactsById = useMemo(
    () => new Map(artifacts.map(artifact => [artifact.id, artifact] as const)),
    [artifacts],
  );

  useEffect(() => {
    if (isLoading || isError) return;
    prune(new Set(artifactsById.keys()));
  }, [artifactsById, isLoading, isError, prune]);

  const handledOpen = useRef(0);
  useEffect(() => {
    if (isLoading || !openRequests) return;
    const pending = openRequests.filter(request => request.seq > handledOpen.current);
    const last = pending[pending.length - 1];
    if (!last) return;
    pending.forEach(request => openArtifact(openTargetId(artifacts, request.artifactId)));
    handledOpen.current = last.seq;
    onOpenRequestsHandled?.(last.seq);
  }, [openRequests, artifacts, isLoading, openArtifact, onOpenRequestsHandled]);

  const linkSeq = linkRequest?.seq ?? null;
  const linkUrl = linkRequest?.url ?? null;
  const handledLink = useRef<number | null>(null);
  useEffect(() => {
    if (linkSeq === null || handledLink.current === linkSeq) return;
    handledLink.current = linkSeq;
    if (linkUrl) {
      openLink(linkUrl);
    } else {
      openBrowser(null);
    }
    onLinkRequestHandled?.(linkSeq);
  }, [linkSeq, linkUrl, openBrowser, openLink, onLinkRequestHandled]);

  const fileSeq = fileRequest?.seq ?? null;
  const requestedFile = fileRequest?.file ?? null;
  const handledFile = useRef<number | null>(null);
  useEffect(() => {
    if (fileSeq === null || !requestedFile || handledFile.current === fileSeq) return;
    const { liveArtifact, ...file } = requestedFile;
    if (liveArtifact && isLoading) return;
    handledFile.current = fileSeq;
    const live = liveArtifact ? findLiveArtifact(artifacts, liveArtifact) : undefined;
    if (live) {
      openArtifact(openTargetId(artifacts, live.id));
    } else {
      openFile(file);
    }
    onFileRequestHandled?.(fileSeq);
  }, [fileSeq, requestedFile, artifacts, isLoading, openArtifact, openFile, onFileRequestHandled]);

  const cardSeq = cardRequest?.seq ?? null;
  const requestedCard = cardRequest?.card ?? null;
  const handledCard = useRef<number | null>(null);
  useEffect(() => {
    if (cardSeq === null || !requestedCard || handledCard.current === cardSeq) return;
    handledCard.current = cardSeq;
    openCard(requestedCard);
    onCardRequestHandled?.(cardSeq);
  }, [cardSeq, requestedCard, openCard, onCardRequestHandled]);

  const fileArtifacts = useMemo(() => {
    const byTab = new Map<string, ConversationArtifact>();
    tabs.forEach(tab => {
      if (tab.kind === 'file') byTab.set(tab.id, fileArtifact(tab.file, conversationId));
    });
    return byTab;
  }, [tabs, conversationId]);
  const tabArtifact = useCallback(
    (tab: PanelTab): ConversationArtifact | undefined => {
      if (tab.kind === 'file') return fileArtifacts.get(tab.id);
      if (tab.kind === 'artifact') return artifactsById.get(tab.artifactId);
      return undefined;
    },
    [fileArtifacts, artifactsById],
  );

  const [sectionRequest, setSectionRequest] = useState<HomeSectionRequest | null>(null);
  const hasConversation = conversationId !== null;
  const homeChannelId = hasConversation ? null : channelId;
  const channelItems = useChannelPanelItems(homeChannelId);
  const homeScope = hasConversation ? 'conversation' : homeChannelId ? 'channel' : null;
  const channelItemsById = useMemo(
    () => new Map(channelItems.items.map(item => [item.id, item] as const)),
    [channelItems.items],
  );
  const activeHomeId = activeTab?.kind === 'home' ? activeTab.id : null;
  const showSection = useCallback(
    (entryId: HomeEntryId): void => {
      if (!activeHomeId) openHome();
      setSectionRequest(previous => ({ entryId, seq: (previous?.seq ?? 0) + 1 }));
    },
    [activeHomeId, openHome],
  );
  const clearSectionRequest = useCallback(() => setSectionRequest(null), []);

  const tabNames = useCallback(
    (tab: PanelTab): readonly string[] => {
      if (tab.kind === 'home') return ['home', 'new tab'];
      if (tab.kind === 'browser') return ['browser', hostOf(tab.url ?? undefined), tab.url ?? ''];
      if (tab.kind === 'card') return [tab.card.title, tab.card.kind];
      const artifact = tabArtifact(tab);
      return artifact ? [artifact.title, artifact.url ?? ''] : [];
    },
    [tabArtifact],
  );
  const runCommand = useCallback(
    (command: PanelTabCommand): void => {
      if ('newTab' in command) {
        openHome();
      } else if ('closeTab' in command) {
        closeNamed(command.closeTab, tabNames);
      } else {
        showHome();
        if ('section' in command) {
          const entryId: HomeEntryId = command.section === 'files' ? 'artifacts' : command.section;
          setSectionRequest(previous => ({ entryId, seq: (previous?.seq ?? 0) + 1 }));
        }
      }
    },
    [openHome, closeNamed, showHome, tabNames],
  );
  const handledCommand = useRef(0);
  useEffect(() => {
    if (isLoading || !commandRequests) return;
    const pending = commandRequests.filter(request => request.seq > handledCommand.current);
    const last = pending[pending.length - 1];
    if (!last) return;
    pending.forEach(request => runCommand(request.command));
    handledCommand.current = last.seq;
    onCommandsHandled?.(last.seq);
  }, [commandRequests, isLoading, runCommand, onCommandsHandled]);
  const sectionShortcut = { enabled: hasConversation, preventDefault: true };
  const sharedSectionShortcut = { enabled: homeScope !== null, preventDefault: true };
  useShortcutById('workspacePanel.changes', () => showSection('changes'), sectionShortcut);
  useShortcutById('workspacePanel.previews', () => showSection('previews'), sectionShortcut);
  useShortcutById(
    'workspacePanel.artifacts',
    () => showSection('artifacts'),
    sharedSectionShortcut,
  );
  useShortcutById('workspacePanel.links', () => showSection('links'), sharedSectionShortcut);
  useShortcutById(
    'workspacePanel.browser',
    () => panel.openBrowser(null, activeHomeId ?? undefined),
    {
      preventDefault: true,
    },
  );

  const [maximized, setMaximized] = useState(false);
  const coverage = usePageCoverage();
  useEffect(() => {
    if (!maximized) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (coverage.isCovered() || isFocusInOverlay()) return;
      setMaximized(false);
    };
    window.addEventListener('keydown', onKey);
    return (): void => window.removeEventListener('keydown', onKey);
  }, [maximized, coverage]);

  const playingTabs = useRef(new Set<string>());
  const isPlaying = useCallback(
    (tabId: string): boolean => {
      if (playingTabs.current.has(tabId)) return true;
      const tab = tabs.find(open => open.id === tabId);
      return tab?.kind === 'artifact' && isWorkspacePagePlaying(tab.artifactId);
    },
    [tabs],
  );

  const keepsAlive = useCallback(
    (tab: PanelTab): boolean =>
      tab.kind === 'browser' ||
      (tab.kind === 'artifact' && isLivePage(artifactsById.get(tab.artifactId))),
    [artifactsById],
  );
  const alive = useKeptAlive(
    tabs.filter(keepsAlive).map(tab => tab.id),
    activeTab && keepsAlive(activeTab) ? activeTab.id : null,
    isPlaying,
    'every',
  );
  const kept = useFirstSeenOrder(
    tabs.filter(tab => alive.has(tab.id)),
    tab => tab.id,
  );

  const stripTabs = useMemo<StripTab[]>(
    () =>
      tabs.map(tab => {
        if (tab.kind === 'home') {
          return {
            key: tab.id,
            name: 'New tab',
            tooltip: 'New tab',
            icon: <Home className={TAB_ICON} />,
          };
        }
        if (tab.kind === 'browser') {
          const name = hostOf(tab.url ?? undefined) || 'New tab';
          return {
            key: tab.id,
            name,
            tooltip: tab.url ?? 'New tab',
            icon: <Globe className={TAB_ICON} />,
          };
        }
        if (tab.kind === 'card') {
          return {
            key: tab.id,
            name: tab.card.title,
            tooltip: tab.card.title,
            icon: panelCardIcon(tab.card.kind, TAB_ICON),
          };
        }
        const artifact = tabArtifact(tab);
        return {
          key: tab.id,
          name: artifact?.title ?? 'Loading…',
          tooltip: artifact?.title ?? 'Loading…',
          icon: artifact ? artifactKindIcon(artifact.kind, TAB_ICON) : null,
        };
      }),
    [tabs, tabArtifact],
  );

  const activeArtifact = activeTab ? (tabArtifact(activeTab) ?? null) : null;

  const openHomeItem = (itemId: string, homeTabId: string): void => {
    const channelItem = channelItemsById.get(itemId);
    if (!channelItem) {
      panel.openArtifact(itemId, homeTabId);
      return;
    }
    const file = channelPanelFile(channelItem);
    if (file) {
      openFile(file);
      return;
    }
    if (channelItem.url) panel.openBrowser(channelItem.url, homeTabId);
  };

  const renderTabContent = (tab: PanelTab, shown: boolean): ReactElement => {
    if (tab.kind === 'home') {
      return (
        <PanelHome
          artifacts={homeScope === 'channel' ? channelItems.items : artifacts}
          isLoading={homeScope === 'channel' ? channelItems.isLoading : isLoading}
          isError={homeScope === 'channel' ? false : isError}
          onRetry={retry}
          scope={homeScope}
          onOpenArtifact={artifactId => openHomeItem(artifactId, tab.id)}
          onOpenBrowser={url => panel.openBrowser(url, tab.id)}
          sectionRequest={sectionRequest}
          onSectionShown={clearSectionRequest}
        />
      );
    }
    if (tab.kind === 'browser') {
      return (
        <PanelBrowserTab
          tabId={tab.id}
          url={tab.url}
          shown={shown}
          onUrlChange={url => panel.setBrowserUrl(tab.id, url)}
          onPlayingChange={playing => {
            if (playing) playingTabs.current.add(tab.id);
            else playingTabs.current.delete(tab.id);
          }}
        />
      );
    }
    if (tab.kind === 'card') {
      return <PanelCardTab card={tab.card} />;
    }
    const artifact = tabArtifact(tab);
    if (!artifact) {
      return <DelayedSpinner className='flex h-full items-center justify-center' />;
    }
    return (
      <PanelArtifactTab
        artifact={artifact}
        shown={shown}
        reviewGuide={reviewGuide}
        onClose={() => panel.close(tab.id)}
      />
    );
  };

  const renderTab = (tab: PanelTab, shown: boolean): ReactElement =>
    tab.kind === 'home' ? (
      renderTabContent(tab, shown)
    ) : (
      <PanelBoundary
        key={tab.id}
        fallback={<DelayedSpinner className='flex h-full items-center justify-center' />}
        message="Couldn't show this tab."
        reason='tab-failed'
        retryLabel='Back to Home'
        onRetry={showHome}
        closeLabel='Close tab'
        onClose={() => panel.close(tab.id)}
        trackNames={{ retry: 'TAB_FAILED_HOME', close: 'TAB_FAILED_CLOSE' }}
      >
        {renderTabContent(tab, shown)}
      </PanelBoundary>
    );

  return (
    <div
      data-component='SharedWorkspacePanel'
      data-maximized={maximized || undefined}
      className={cn(
        'flex min-w-0 flex-col border-l border-border bg-background',
        maximized ? 'fixed inset-0 z-50 h-screen w-screen border-l-0' : 'h-full w-full',
      )}
    >
      <div className='flex h-11 shrink-0 items-center gap-1 border-b border-border px-2'>
        <div className='flex min-w-0 flex-1 items-center gap-1'>
          <TabStrip
            tabs={stripTabs}
            activeKey={activeTab?.id ?? null}
            onSelect={panel.activate}
            onClose={panel.close}
            onReorder={panel.move}
            label='Open items'
            trackCategory={TRACK}
            trackNames={{ select: 'TAB_SELECT', close: 'TAB_CLOSE' }}
          />
          <ToolbarButton
            label='New tab'
            onClick={panel.openHome}
            trackCategory={TRACK}
            trackName='TAB_NEW'
          >
            <Plus className='size-4' />
          </ToolbarButton>
        </div>
        <PanelArtifactActions artifact={activeArtifact} />
        <ToolbarButton
          label={maximized ? 'Restore panel' : 'Expand panel'}
          onClick={() => setMaximized(value => !value)}
          trackCategory={TRACK}
          trackName={maximized ? 'PANEL_RESTORE' : 'PANEL_EXPAND'}
        >
          {maximized ? <Minimize2 className='size-4' /> : <Maximize2 className='size-4' />}
        </ToolbarButton>
        {onCollapse && !maximized ? (
          <ToolbarButton
            label='Close panel'
            onClick={onCollapse}
            trackCategory={TRACK}
            trackName='PANEL_COLLAPSE'
          >
            <PanelRightClose className='size-4' />
          </ToolbarButton>
        ) : null}
      </div>

      <div className='relative min-h-0 flex-1 overflow-hidden'>
        {kept.map(tab => (
          <div
            key={tab.id}
            role='tabpanel'
            className='absolute inset-0 min-h-0 min-w-0'
            style={tab.id === activeTab?.id ? undefined : { visibility: 'hidden' }}
          >
            {renderTab(tab, tab.id === activeTab?.id)}
          </div>
        ))}
        {activeTab && !alive.has(activeTab.id) ? (
          <div key={activeTab.id} role='tabpanel' className='absolute inset-0 min-h-0 min-w-0'>
            {renderTab(activeTab, true)}
          </div>
        ) : null}
      </div>
    </div>
  );
}
