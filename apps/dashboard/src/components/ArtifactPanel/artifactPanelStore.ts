import { useSyncExternalStore } from 'react';
import type {
  AttachmentOpenRouter,
  AttachmentRef,
  AttachmentViewerRef,
} from '../../machines/attachmentViewerMachine';
import { artifactPanelCanOpen } from '../../utils/artifactOpenMode';
import {
  disposeAttachmentTabViewer,
  ensureAttachmentTabViewer,
  moveAttachmentTabViewer,
  type AttachmentTabPosition,
} from './attachmentTabViewers';
import { GLOBAL_ARTIFACT_SCOPE } from './conversationChannel';

export type AttachmentTab = { id: string; kind: 'attachment' } & AttachmentTabPosition;
export type CanvasTab = { id: string; kind: 'canvas'; canvasId: string };
export type WebTab = {
  id: string;
  kind: 'web';
  url: string | null;
  location: string | null;
  navigation: number;
};
export type ArtifactTab = AttachmentTab | CanvasTab | WebTab;

export interface ArtifactPanelState {
  tabs: readonly ArtifactTab[];
  activeTabId: string | null;
  collapsed: boolean;
  expanded: boolean;
}

interface ArtifactSession {
  tabs: readonly ArtifactTab[];
  activeTabId: string | null;
  collapsed: boolean;
  collapsedForOtherPanel: boolean;
}

interface StoreState {
  scope: string;
  sessions: Readonly<Record<string, ArtifactSession>>;
  expanded: boolean;
}

const EMPTY_SESSION: ArtifactSession = {
  tabs: [],
  activeTabId: null,
  collapsed: false,
  collapsedForOtherPanel: false,
};

const viewOf = (current: StoreState): ArtifactPanelState => {
  const session = current.sessions[current.scope] ?? EMPTY_SESSION;
  return {
    tabs: session.tabs,
    activeTabId: session.activeTabId,
    collapsed: session.collapsed,
    expanded: current.expanded && session.tabs.length > 0,
  };
};

let store: StoreState = { scope: GLOBAL_ARTIFACT_SCOPE, sessions: {}, expanded: false };
let view: ArtifactPanelState = viewOf(store);
let webTabSequence = 0;
const listeners = new Set<() => void>();

const commit = (next: StoreState): void => {
  if (next === store) return;
  store = next;
  view = viewOf(next);
  listeners.forEach(listener => listener());
};

const activeSession = (): ArtifactSession => store.sessions[store.scope] ?? EMPTY_SESSION;

const withSession = (
  sessions: Readonly<Record<string, ArtifactSession>>,
  scope: string,
  session: ArtifactSession,
): Readonly<Record<string, ArtifactSession>> => {
  const next = { ...sessions };
  if (session.tabs.length === 0) delete next[scope];
  else next[scope] = session;
  return next;
};

const writeActiveSession = (session: ArtifactSession, expanded = store.expanded): void => {
  commit({
    ...store,
    sessions: withSession(store.sessions, store.scope, session),
    expanded: session.tabs.length > 0 && expanded,
  });
};

const disposeTabs = (tabs: readonly ArtifactTab[]): void => {
  tabs.forEach(tab => {
    if (tab.kind === 'attachment') disposeAttachmentTabViewer(tab.id);
  });
};

const showTab = (tab: ArtifactTab): void => {
  const session = activeSession();
  const isOpen = session.tabs.some(existing => existing.id === tab.id);
  writeActiveSession({
    ...session,
    tabs: isOpen ? session.tabs : [...session.tabs, tab],
    activeTabId: tab.id,
    collapsed: false,
    collapsedForOtherPanel: false,
  });
};

const updateTab = <Tab extends ArtifactTab>(
  tabId: string,
  isKind: (tab: ArtifactTab) => tab is Tab,
  update: (tab: Tab) => Tab,
): void => {
  let changed = false;
  const sessions = Object.fromEntries(
    Object.entries(store.sessions).map(([scope, session]) => {
      let sessionChanged = false;
      const tabs = session.tabs.map(tab => {
        if (tab.id !== tabId || !isKind(tab)) return tab;
        const next = update(tab);
        if (next !== tab) sessionChanged = true;
        return next;
      });
      if (!sessionChanged) return [scope, session];
      changed = true;
      return [scope, { ...session, tabs }];
    }),
  );
  if (changed) commit({ ...store, sessions });
};

const isAttachmentTab = (tab: ArtifactTab): tab is AttachmentTab => tab.kind === 'attachment';
const isWebTab = (tab: ArtifactTab): tab is WebTab => tab.kind === 'web';

export const openAttachmentsInArtifactPanel = (
  attachments: AttachmentRef[],
  startIndex: number,
): void => {
  const selected = attachments[startIndex] ?? attachments[0];
  if (!selected) return;
  const id = `attachment:${selected.attachmentId}`;
  const index = attachments.indexOf(selected);
  const existing = activeSession().tabs.find(tab => tab.id === id);
  if (!existing) {
    showTab({ id, kind: 'attachment', attachments, index });
    return;
  }
  const showing = isAttachmentTab(existing) ? existing.attachments[existing.index] : undefined;
  if (showing && showing.attachmentId !== selected.attachmentId) {
    updateTab(id, isAttachmentTab, tab => ({ ...tab, attachments, index }));
    moveAttachmentTabViewer(id, { attachments, index });
  }
  showTab(existing);
};

export const getAttachmentTabViewer = (tab: AttachmentTab): AttachmentViewerRef =>
  ensureAttachmentTabViewer(tab.id, tab, position =>
    updateTab(tab.id, isAttachmentTab, current => ({ ...current, ...position })),
  );

export const openCanvasTab = (canvasId: string): void => {
  showTab({ id: `canvas:${canvasId}`, kind: 'canvas', canvasId });
};

export const openCanvasInArtifactPanel = (canvasId: string): boolean => {
  if (!artifactPanelCanOpen()) return false;
  openCanvasTab(canvasId);
  return true;
};

const normalizedAddress = (address: string): string => {
  try {
    return new URL(address).href;
  } catch {
    return address;
  }
};

export const openWebTab = (url: string | null = null): void => {
  const address = url === null ? null : normalizedAddress(url);
  const existing =
    address === null
      ? undefined
      : activeSession().tabs.find(
          tab =>
            tab.kind === 'web' &&
            tab.location !== null &&
            normalizedAddress(tab.location) === address,
        );
  if (existing) {
    showTab(existing);
    return;
  }
  webTabSequence += 1;
  showTab({ id: `web:${webTabSequence}`, kind: 'web', url, location: url, navigation: 0 });
};

export const navigateWebTab = (tabId: string, url: string): void => {
  updateTab(tabId, isWebTab, tab => ({
    ...tab,
    url,
    location: url,
    navigation: tab.navigation + 1,
  }));
};

export const setWebTabLocation = (tabId: string, location: string): void => {
  updateTab(tabId, isWebTab, tab => (tab.location === location ? tab : { ...tab, location }));
};

export const activateArtifactTab = (tabId: string): void => {
  const session = activeSession();
  if (session.activeTabId === tabId || !session.tabs.some(tab => tab.id === tabId)) return;
  writeActiveSession({ ...session, activeTabId: tabId });
};

export const closeArtifactTab = (tabId: string): void => {
  const session = activeSession();
  const index = session.tabs.findIndex(tab => tab.id === tabId);
  const closing = session.tabs[index];
  if (!closing) return;
  disposeTabs([closing]);
  const tabs = session.tabs.filter(tab => tab.id !== tabId);
  const neighbour = tabs[index] ?? tabs[index - 1];
  writeActiveSession({
    ...session,
    tabs,
    activeTabId: session.activeTabId === tabId ? (neighbour?.id ?? null) : session.activeTabId,
  });
};

export const closeArtifactPanel = (): void => {
  disposeTabs(activeSession().tabs);
  writeActiveSession(EMPTY_SESSION);
};

export const setArtifactPanelCollapsed = (collapsed: boolean): void => {
  const session = activeSession();
  if (session.tabs.length === 0 || session.collapsed === collapsed) return;
  writeActiveSession(
    { ...session, collapsed, collapsedForOtherPanel: false },
    collapsed ? false : store.expanded,
  );
};

export const setArtifactPanelExpanded = (expanded: boolean): void => {
  const session = activeSession();
  if (store.expanded === expanded && !session.collapsed) return;
  writeActiveSession({ ...session, collapsed: false, collapsedForOtherPanel: false }, expanded);
};

const MAX_REMEMBERED_SESSIONS = 50;
const scopeLastVisited = new Map<string, number>();

const withinSessionLimit = (
  sessions: Readonly<Record<string, ArtifactSession>>,
  currentScope: string,
): Readonly<Record<string, ArtifactSession>> => {
  const scopes = Object.keys(sessions);
  if (scopes.length <= MAX_REMEMBERED_SESSIONS) return sessions;
  const forgotten = new Set(
    scopes
      .filter(scope => scope !== currentScope)
      .sort((a, b) => (scopeLastVisited.get(a) ?? 0) - (scopeLastVisited.get(b) ?? 0))
      .slice(0, scopes.length - MAX_REMEMBERED_SESSIONS),
  );
  forgotten.forEach(scope => {
    disposeTabs(sessions[scope]?.tabs ?? []);
    scopeLastVisited.delete(scope);
  });
  return Object.fromEntries(Object.entries(sessions).filter(([scope]) => !forgotten.has(scope)));
};

export const setArtifactPanelScope = (scope: string, anotherPanelOpen: boolean): void => {
  if (scope === store.scope) return;
  disposeTabs(activeSession().tabs);
  scopeLastVisited.set(store.scope, Date.now());
  scopeLastVisited.set(scope, Date.now());
  const arriving = store.sessions[scope];
  const sessions =
    arriving && anotherPanelOpen && !arriving.collapsed
      ? {
          ...store.sessions,
          [scope]: { ...arriving, collapsed: true, collapsedForOtherPanel: true },
        }
      : store.sessions;
  commit({ scope, sessions: withinSessionLimit(sessions, scope), expanded: false });
};

export const collapseArtifactPanelForOtherPanel = (): void => {
  const session = activeSession();
  if (session.tabs.length === 0 || session.collapsed) return;
  writeActiveSession({ ...session, collapsed: true, collapsedForOtherPanel: true }, false);
};

export const restoreArtifactPanelsAfterOtherPanel = (): void => {
  let changed = false;
  const sessions = Object.fromEntries(
    Object.entries(store.sessions).map(([scope, session]) => {
      if (!session.collapsedForOtherPanel) return [scope, session];
      changed = true;
      return [scope, { ...session, collapsed: false, collapsedForOtherPanel: false }];
    }),
  );
  if (changed) commit({ ...store, sessions });
};

export const artifactPanelOpenRouter: AttachmentOpenRouter = {
  accepts: artifactPanelCanOpen,
  open: openAttachmentsInArtifactPanel,
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
};

export const getArtifactPanelState = (): ArtifactPanelState => view;

export const useArtifactPanelState = (): ArtifactPanelState =>
  useSyncExternalStore(subscribe, getArtifactPanelState);

export const useArtifactPanelSelector = <Selected extends boolean | number | string | null>(
  select: (state: ArtifactPanelState) => Selected,
): Selected => useSyncExternalStore(subscribe, () => select(view));

export const selectArtifactPanelShowing = (state: ArtifactPanelState): boolean =>
  state.tabs.length > 0 && !state.collapsed;

export const selectArtifactPanelExpanded = (state: ArtifactPanelState): boolean => state.expanded;

export const selectArtifactPanelCollapsedWithTabs = (state: ArtifactPanelState): boolean =>
  state.tabs.length > 0 && state.collapsed;
