import type {
  ConversationArtifact,
  ConversationArtifactKind,
} from '../../services/XyneAI/XyneAIArtifactsService';
import type {
  HomeSection,
  HomeSectionId,
  PanelTab,
  PanelTabsState,
} from './SharedArtifactPanel.types';

export const MAX_PANEL_TABS = 12;
const MAX_STORED_CONVERSATIONS = 100;
const STORAGE_PREFIX = 'xyne:shared-artifact-panel:';
const STORAGE_INDEX_KEY = `${STORAGE_PREFIX}index`;

export function newTabId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function homeState(id: string): PanelTabsState {
  return { tabs: [{ id, kind: 'home' }], activeId: id };
}

function withinLimit(tabs: PanelTab[], activeId: string): PanelTab[] {
  const kept = [...tabs];
  while (kept.length > MAX_PANEL_TABS) {
    const oldest = kept.findIndex(tab => tab.id !== activeId);
    if (oldest === -1) break;
    kept.splice(oldest, 1);
  }
  return kept;
}

function placeTab(state: PanelTabsState, tab: PanelTab, inTabId?: string): PanelTabsState {
  const replaced = inTabId
    ? state.tabs.findIndex(open => open.id === inTabId && open.kind === 'home')
    : -1;
  const tabs =
    replaced === -1
      ? [...state.tabs, tab]
      : state.tabs.map((open, index) => (index === replaced ? tab : open));
  return { tabs: withinLimit(tabs, tab.id), activeId: tab.id };
}

export function activateTab(state: PanelTabsState, id: string): PanelTabsState {
  if (state.activeId === id || !state.tabs.some(tab => tab.id === id)) return state;
  return { ...state, activeId: id };
}

export function openHomeTab(state: PanelTabsState, id: string): PanelTabsState {
  return placeTab(state, { id, kind: 'home' });
}

export function openArtifactTab(
  state: PanelTabsState,
  artifactId: string,
  id: string,
  inTabId?: string,
): PanelTabsState {
  const existing = state.tabs.find(tab => tab.kind === 'artifact' && tab.artifactId === artifactId);
  if (existing) return activateTab(state, existing.id);
  return placeTab(state, { id, kind: 'artifact', artifactId }, inTabId);
}

export function openBrowserTab(
  state: PanelTabsState,
  url: string | null,
  id: string,
  inTabId?: string,
): PanelTabsState {
  return placeTab(state, { id, kind: 'browser', url }, inTabId);
}

function sameAddress(left: string, right: string): boolean {
  try {
    return new URL(left).href === new URL(right).href;
  } catch {
    return left === right;
  }
}

export function openLinkTab(state: PanelTabsState, url: string, id: string): PanelTabsState {
  const existing = state.tabs.find(
    tab => tab.kind === 'browser' && tab.url !== null && sameAddress(tab.url, url),
  );
  if (existing) return activateTab(state, existing.id);
  return placeTab(state, { id, kind: 'browser', url });
}

export function setBrowserTabUrl(state: PanelTabsState, id: string, url: string): PanelTabsState {
  let changed = false;
  const tabs = state.tabs.map(tab => {
    if (tab.id !== id || tab.kind !== 'browser' || tab.url === url) return tab;
    changed = true;
    return { ...tab, url };
  });
  return changed ? { ...state, tabs } : state;
}

export function closePanelTab(
  state: PanelTabsState,
  id: string,
  fallbackHomeId: string,
): PanelTabsState {
  const index = state.tabs.findIndex(tab => tab.id === id);
  if (index === -1) return state;
  const tabs = state.tabs.filter(tab => tab.id !== id);
  if (tabs.length === 0) return homeState(fallbackHomeId);
  if (state.activeId !== id) return { tabs, activeId: state.activeId };
  const next = tabs[index] ?? tabs[index - 1] ?? tabs[0];
  return { tabs, activeId: next?.id ?? tabs[0]?.id ?? fallbackHomeId };
}

export function movePanelTab(state: PanelTabsState, id: string, toId: string): PanelTabsState {
  const from = state.tabs.findIndex(tab => tab.id === id);
  const to = state.tabs.findIndex(tab => tab.id === toId);
  if (from === -1 || to === -1 || from === to) return state;
  const tabs = [...state.tabs];
  const [moved] = tabs.splice(from, 1);
  if (!moved) return state;
  tabs.splice(to, 0, moved);
  return { ...state, tabs };
}

export function pruneArtifactTabs(
  state: PanelTabsState,
  knownArtifactIds: ReadonlySet<string>,
  fallbackHomeId: string,
): PanelTabsState {
  const tabs = state.tabs.filter(
    tab => tab.kind !== 'artifact' || knownArtifactIds.has(tab.artifactId),
  );
  if (tabs.length === state.tabs.length) return state;
  if (tabs.length === 0) return homeState(fallbackHomeId);
  const activeId = tabs.some(tab => tab.id === state.activeId)
    ? state.activeId
    : (tabs[tabs.length - 1]?.id ?? fallbackHomeId);
  return { tabs, activeId };
}

function isPanelTab(value: unknown): value is PanelTab {
  if (typeof value !== 'object' || value === null) return false;
  const tab = value as { id?: unknown; kind?: unknown; artifactId?: unknown; url?: unknown };
  if (typeof tab.id !== 'string' || !tab.id) return false;
  if (tab.kind === 'home') return true;
  if (tab.kind === 'artifact') return typeof tab.artifactId === 'string' && !!tab.artifactId;
  if (tab.kind === 'browser') return tab.url === null || typeof tab.url === 'string';
  return false;
}

export function parsePanelTabs(raw: string | null): PanelTabsState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { tabs?: unknown; activeId?: unknown };
    if (!Array.isArray(parsed.tabs)) return null;
    const tabs = parsed.tabs.filter(isPanelTab).slice(-MAX_PANEL_TABS);
    if (tabs.length === 0) return null;
    const activeId =
      typeof parsed.activeId === 'string' && tabs.some(tab => tab.id === parsed.activeId)
        ? parsed.activeId
        : (tabs[tabs.length - 1]?.id ?? '');
    return { tabs, activeId };
  } catch {
    return null;
  }
}

export function readPanelTabs(conversationId: string): PanelTabsState | null {
  try {
    return parsePanelTabs(window.localStorage.getItem(`${STORAGE_PREFIX}${conversationId}`));
  } catch {
    return null;
  }
}

function readStoredIndex(): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_INDEX_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function writePanelTabs(conversationId: string, state: PanelTabsState): void {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${conversationId}`, JSON.stringify(state));
    const index = [conversationId, ...readStoredIndex().filter(id => id !== conversationId)];
    index
      .slice(MAX_STORED_CONVERSATIONS)
      .forEach(id => window.localStorage.removeItem(`${STORAGE_PREFIX}${id}`));
    window.localStorage.setItem(
      STORAGE_INDEX_KEY,
      JSON.stringify(index.slice(0, MAX_STORED_CONVERSATIONS)),
    );
  } catch {
    return;
  }
}

const SECTION_OF: Partial<Record<ConversationArtifactKind, HomeSectionId>> = {
  FILE: 'files',
  UPLOAD: 'files',
  DIFF: 'changes',
  PREVIEW: 'changes',
  PAGE: 'sources',
  LINK: 'sources',
};

const SECTION_LABELS: Record<HomeSectionId, string> = {
  artifacts: 'Artifacts',
  files: 'Files',
  changes: 'Changes',
  sources: 'Sources',
};

const SECTION_ORDER: HomeSectionId[] = ['artifacts', 'files', 'changes', 'sources'];

function isDesignCopy(
  artifact: ConversationArtifact,
  all: readonly ConversationArtifact[],
): boolean {
  if (artifact.kind !== 'FILE') return false;
  const designs = all.filter(other => other.kind === 'DESIGN_HTML');
  if (designs.length === 0) return false;
  return (
    designs.some(design => design.latestVersionRef === artifact.refId) ||
    /\.html?$/i.test(artifact.title)
  );
}

function newestFirst(a: ConversationArtifact, b: ConversationArtifact): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
}

export function homeSections(
  artifacts: readonly ConversationArtifact[],
  query: string,
): HomeSection[] {
  const needle = query.trim().toLowerCase();
  const grouped = new Map<HomeSectionId, ConversationArtifact[]>();
  for (const artifact of artifacts) {
    if (isDesignCopy(artifact, artifacts)) continue;
    if (needle && !artifact.title.toLowerCase().includes(needle)) continue;
    const section = SECTION_OF[artifact.kind] ?? 'artifacts';
    grouped.set(section, [...(grouped.get(section) ?? []), artifact]);
  }
  return SECTION_ORDER.flatMap(id => {
    const rows = grouped.get(id);
    return rows?.length
      ? [{ id, label: SECTION_LABELS[id], artifacts: [...rows].sort(newestFirst) }]
      : [];
  });
}
