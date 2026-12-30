import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PanelCardRef } from '../utils/threadPanelCards';
import type {
  PanelFile,
  PanelTab,
  PanelTabsState,
} from '../components/SharedWorkspacePanel/SharedWorkspacePanel.types';
import {
  activateTab,
  closePanelTab,
  homeState,
  movePanelTab,
  newTabId,
  openArtifactTab,
  openBrowserTab,
  openCardTab,
  openFileTab,
  openLinkTab,
  openHomeTab,
  pruneArtifactTabs,
  readPanelTabs,
  setBrowserTabUrl,
  showHomeTab,
  tabToClose,
  writePanelTabs,
} from '../components/SharedWorkspacePanel/SharedWorkspacePanel.utils';

interface ScopedTabs {
  conversationId: string;
  state: PanelTabsState;
}

export interface SharedWorkspacePanelTabs {
  tabs: PanelTab[];
  activeTab: PanelTab | null;
  openHome: () => void;
  showHome: () => void;
  closeNamed: (name: string, namesOf: (tab: PanelTab) => readonly string[]) => void;
  openArtifact: (artifactId: string, inTabId?: string) => void;
  openBrowser: (url: string | null, inTabId?: string) => void;
  openLink: (url: string) => void;
  openFile: (file: PanelFile) => void;
  openCard: (card: PanelCardRef) => void;
  setBrowserUrl: (tabId: string, url: string) => void;
  activate: (tabId: string) => void;
  close: (tabId: string) => void;
  move: (tabId: string, toTabId: string) => void;
  prune: (knownArtifactIds: ReadonlySet<string>) => void;
}

function initialTabs(conversationId: string): ScopedTabs {
  return { conversationId, state: readPanelTabs(conversationId) ?? homeState(newTabId()) };
}

export function useSharedWorkspacePanelTabs(conversationId: string): SharedWorkspacePanelTabs {
  const [scoped, setScoped] = useState<ScopedTabs>(() => initialTabs(conversationId));
  const current = scoped.conversationId === conversationId ? scoped : initialTabs(conversationId);
  if (current !== scoped) setScoped(current);

  useEffect(() => {
    writePanelTabs(current.conversationId, current.state);
  }, [current.conversationId, current.state]);

  const update = useCallback(
    (change: (state: PanelTabsState) => PanelTabsState): void => {
      setScoped(previous => {
        if (previous.conversationId !== conversationId) return previous;
        const state = change(previous.state);
        return state === previous.state ? previous : { conversationId, state };
      });
    },
    [conversationId],
  );

  const openHome = useCallback(() => update(state => openHomeTab(state, newTabId())), [update]);
  const showHome = useCallback(() => update(state => showHomeTab(state, newTabId())), [update]);
  const closeNamed = useCallback(
    (name: string, namesOf: (tab: PanelTab) => readonly string[]) =>
      update(state => {
        const id = tabToClose(state, name, namesOf);
        return id ? closePanelTab(state, id, newTabId()) : state;
      }),
    [update],
  );
  const openArtifact = useCallback(
    (artifactId: string, inTabId?: string) =>
      update(state => openArtifactTab(state, artifactId, newTabId(), inTabId)),
    [update],
  );
  const openBrowser = useCallback(
    (url: string | null, inTabId?: string) =>
      update(state => openBrowserTab(state, url, newTabId(), inTabId)),
    [update],
  );
  const openLink = useCallback(
    (url: string) => update(state => openLinkTab(state, url, newTabId())),
    [update],
  );
  const openFile = useCallback(
    (file: PanelFile) => update(state => openFileTab(state, file, newTabId())),
    [update],
  );
  const openCard = useCallback(
    (card: PanelCardRef) => update(state => openCardTab(state, card, newTabId())),
    [update],
  );
  const setBrowserUrl = useCallback(
    (tabId: string, url: string) => update(state => setBrowserTabUrl(state, tabId, url)),
    [update],
  );
  const activate = useCallback(
    (tabId: string) => update(state => activateTab(state, tabId)),
    [update],
  );
  const close = useCallback(
    (tabId: string) => update(state => closePanelTab(state, tabId, newTabId())),
    [update],
  );
  const move = useCallback(
    (tabId: string, toTabId: string) => update(state => movePanelTab(state, tabId, toTabId)),
    [update],
  );
  const prune = useCallback(
    (knownArtifactIds: ReadonlySet<string>) =>
      update(state => pruneArtifactTabs(state, knownArtifactIds, newTabId())),
    [update],
  );

  const { tabs, activeId } = current.state;
  const activeTab = useMemo(() => tabs.find(tab => tab.id === activeId) ?? null, [tabs, activeId]);

  return {
    tabs,
    activeTab,
    openHome,
    showHome,
    closeNamed,
    openArtifact,
    openBrowser,
    openLink,
    openFile,
    openCard,
    setBrowserUrl,
    activate,
    close,
    move,
    prune,
  };
}
