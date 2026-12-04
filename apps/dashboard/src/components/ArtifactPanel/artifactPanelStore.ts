import { useSyncExternalStore } from 'react';
import {
  createAttachmentViewer,
  type AttachmentOpenRouter,
  type AttachmentRef,
  type AttachmentViewerRef,
} from '../../machines/attachmentViewerMachine';
import { getEffectiveArtifactOpenMode } from '../../utils/artifactOpenMode';

export type ArtifactTab =
  | { id: string; kind: 'attachment'; viewer: AttachmentViewerRef }
  | { id: string; kind: 'canvas'; canvasId: string }
  | { id: string; kind: 'web'; url: string | null; location: string | null; navigation: number };

export interface ArtifactPanelState {
  tabs: readonly ArtifactTab[];
  activeTabId: string | null;
  collapsed: boolean;
  expanded: boolean;
}

const EMPTY_STATE: ArtifactPanelState = {
  tabs: [],
  activeTabId: null,
  collapsed: false,
  expanded: false,
};

let state: ArtifactPanelState = EMPTY_STATE;
let webTabSequence = 0;
const listeners = new Set<() => void>();

const setState = (next: ArtifactPanelState): void => {
  if (next === state) return;
  state = next;
  listeners.forEach(listener => listener());
};

const disposeTab = (tab: ArtifactTab): void => {
  if (tab.kind === 'attachment') tab.viewer.stop();
};

const showTab = (tab: ArtifactTab): void => {
  const isOpen = state.tabs.some(existing => existing.id === tab.id);
  setState({
    ...state,
    tabs: isOpen ? state.tabs : [...state.tabs, tab],
    activeTabId: tab.id,
    collapsed: false,
  });
};

export const openAttachmentsInArtifactPanel = (
  attachments: AttachmentRef[],
  startIndex: number,
): void => {
  const selected = attachments[startIndex] ?? attachments[0];
  if (!selected) return;
  const id = `attachment:${selected.attachmentId}`;
  const existing = state.tabs.find(tab => tab.id === id);
  if (existing) {
    showTab(existing);
    return;
  }
  const viewer = createAttachmentViewer();
  viewer.send({ type: 'OPEN', attachments, startIndex: attachments.indexOf(selected) });
  showTab({ id, kind: 'attachment', viewer });
};

export const openCanvasTab = (canvasId: string): void => {
  showTab({ id: `canvas:${canvasId}`, kind: 'canvas', canvasId });
};

export const openCanvasInArtifactPanel = (canvasId: string): boolean => {
  if (getEffectiveArtifactOpenMode() !== 'side-panel') return false;
  openCanvasTab(canvasId);
  return true;
};

export const openWebTab = (url: string | null = null): void => {
  const existing =
    url === null
      ? undefined
      : state.tabs.find(tab => tab.kind === 'web' && (tab.url === url || tab.location === url));
  if (existing) {
    showTab(existing);
    return;
  }
  webTabSequence += 1;
  showTab({ id: `web:${webTabSequence}`, kind: 'web', url, location: url, navigation: 0 });
};

const updateWebTab = (
  tabId: string,
  update: (tab: Extract<ArtifactTab, { kind: 'web' }>) => ArtifactTab,
): void => {
  setState({
    ...state,
    tabs: state.tabs.map(tab => (tab.id === tabId && tab.kind === 'web' ? update(tab) : tab)),
  });
};

export const navigateWebTab = (tabId: string, url: string): void => {
  updateWebTab(tabId, tab => ({ ...tab, url, location: url, navigation: tab.navigation + 1 }));
};

export const setWebTabLocation = (tabId: string, location: string): void => {
  updateWebTab(tabId, tab => (tab.location === location ? tab : { ...tab, location }));
};

export const activateArtifactTab = (tabId: string): void => {
  if (state.activeTabId === tabId || !state.tabs.some(tab => tab.id === tabId)) return;
  setState({ ...state, activeTabId: tabId });
};

export const closeArtifactTab = (tabId: string): void => {
  const index = state.tabs.findIndex(tab => tab.id === tabId);
  const closing = state.tabs[index];
  if (!closing) return;
  disposeTab(closing);
  const tabs = state.tabs.filter(tab => tab.id !== tabId);
  const neighbour = tabs[index] ?? tabs[index - 1];
  if (!neighbour) {
    setState(EMPTY_STATE);
    return;
  }
  setState({
    ...state,
    tabs,
    activeTabId: state.activeTabId === tabId ? neighbour.id : state.activeTabId,
  });
};

export const closeArtifactPanel = (): void => {
  state.tabs.forEach(disposeTab);
  setState(EMPTY_STATE);
};

export const setArtifactPanelCollapsed = (collapsed: boolean): void => {
  if (state.tabs.length === 0 || state.collapsed === collapsed) return;
  setState({ ...state, collapsed, expanded: collapsed ? false : state.expanded });
};

export const setArtifactPanelExpanded = (expanded: boolean): void => {
  if (state.expanded === expanded) return;
  setState({ ...state, expanded, collapsed: false });
};

export const artifactPanelOpenRouter: AttachmentOpenRouter = {
  accepts: () => getEffectiveArtifactOpenMode() === 'side-panel',
  open: openAttachmentsInArtifactPanel,
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
};

export const getArtifactPanelState = (): ArtifactPanelState => state;

export const useArtifactPanelState = (): ArtifactPanelState =>
  useSyncExternalStore(subscribe, getArtifactPanelState);
