import type {
  ConversationArtifact,
  ConversationArtifactKind,
} from '../../services/XyneAI/XyneAIArtifactsService';
import type {
  HomeEntry,
  HomeEntryId,
  PanelFile,
  PanelTab,
  PanelTabsState,
} from './SharedWorkspacePanel.types';

export const MAX_PANEL_TABS = 12;
const MAX_STORED_CONVERSATIONS = 100;
const STORAGE_PREFIX = 'xyne:shared-workspace-panel:';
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

export function showHomeTab(state: PanelTabsState, id: string): PanelTabsState {
  const home = state.tabs.find(tab => tab.kind === 'home');
  return home ? activateTab(state, home.id) : openHomeTab(state, id);
}

export function tabToClose(
  state: PanelTabsState,
  name: string,
  namesOf: (tab: PanelTab) => readonly string[],
): string | null {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return state.tabs.some(tab => tab.id === state.activeId) ? state.activeId : null;
  const named = state.tabs.map(tab => ({
    id: tab.id,
    names: namesOf(tab)
      .map(tabName => tabName.trim().toLowerCase())
      .filter(Boolean),
  }));
  return (
    named.find(tab => tab.names.includes(wanted))?.id ??
    named.find(tab => tab.names.some(tabName => tabName.includes(wanted)))?.id ??
    null
  );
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

export function openFileTab(state: PanelTabsState, file: PanelFile, id: string): PanelTabsState {
  const existing = state.tabs.find(
    tab => tab.kind === 'file' && tab.file.attachmentId === file.attachmentId,
  );
  if (existing) return activateTab(state, existing.id);
  return placeTab(state, { id, kind: 'file', file });
}

export function fileArtifact(file: PanelFile, conversationId: string | null): ConversationArtifact {
  return {
    id: `file:${file.attachmentId}`,
    conversationId: conversationId ?? '',
    kind: 'FILE',
    refService: 'SPACES',
    refId: file.attachmentId,
    mimeType: file.mimeType,
    size: file.size,
    title: file.fileName,
    status: 'ACTIVE',
    pinned: false,
    createdAt: '',
    updatedAt: '',
    openRef: { kind: 'FILE', service: 'SPACES', refId: file.attachmentId },
  };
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

function isPanelFile(value: unknown): value is PanelFile {
  if (typeof value !== 'object' || value === null) return false;
  const file = value as Partial<Record<keyof PanelFile, unknown>>;
  return (
    typeof file.attachmentId === 'string' &&
    !!file.attachmentId &&
    typeof file.fileName === 'string' &&
    typeof file.mimeType === 'string' &&
    typeof file.size === 'number'
  );
}

function isPanelTab(value: unknown): value is PanelTab {
  if (typeof value !== 'object' || value === null) return false;
  const tab = value as {
    id?: unknown;
    kind?: unknown;
    artifactId?: unknown;
    url?: unknown;
    file?: unknown;
  };
  if (typeof tab.id !== 'string' || !tab.id) return false;
  if (tab.kind === 'home') return true;
  if (tab.kind === 'artifact') return typeof tab.artifactId === 'string' && !!tab.artifactId;
  if (tab.kind === 'browser') return tab.url === null || typeof tab.url === 'string';
  if (tab.kind === 'file') return isPanelFile(tab.file);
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

const KIND_GROUP: Partial<Record<ConversationArtifactKind, number>> = {
  FILE: 1,
  UPLOAD: 1,
  DIFF: 2,
  PREVIEW: 2,
  PAGE: 3,
  LINK: 3,
};

const kindGroup = (artifact: ConversationArtifact): number => KIND_GROUP[artifact.kind] ?? 0;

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

export function homeItems(
  artifacts: readonly ConversationArtifact[],
  query: string,
): ConversationArtifact[] {
  const needle = query.trim().toLowerCase();
  return artifacts
    .filter(artifact => !isDesignCopy(artifact, artifacts))
    .filter(artifact => !needle || artifact.title.toLowerCase().includes(needle))
    .sort((a, b) => kindGroup(a) - kindGroup(b) || newestFirst(a, b));
}

const ENTRY_OF: Record<ConversationArtifactKind, HomeEntryId> = {
  DIFF: 'changes',
  PREVIEW: 'previews',
  CANVAS: 'artifacts',
  REACT_APP: 'artifacts',
  DESIGN_HTML: 'artifacts',
  SPEC: 'artifacts',
  REVIEW_ROOM: 'artifacts',
  LESSON: 'artifacts',
  FILE: 'artifacts',
  UPLOAD: 'artifacts',
  LINK: 'links',
  PAGE: 'links',
};

const ENTRY_ORDER: HomeEntryId[] = ['changes', 'previews', 'artifacts', 'links'];

export function homeEntries(artifacts: readonly ConversationArtifact[]): HomeEntry[] {
  const grouped = new Map<HomeEntryId, ConversationArtifact[]>();
  for (const artifact of homeItems(artifacts, '')) {
    const id = ENTRY_OF[artifact.kind];
    grouped.set(id, [...(grouped.get(id) ?? []), artifact]);
  }
  return ENTRY_ORDER.map(id => ({ id, items: [...(grouped.get(id) ?? [])].sort(newestFirst) }));
}

export function filterByTitle(
  artifacts: readonly ConversationArtifact[],
  query: string,
): ConversationArtifact[] {
  const needle = query.trim().toLowerCase();
  return needle
    ? artifacts.filter(artifact => artifact.title.toLowerCase().includes(needle))
    : [...artifacts];
}

export function appItemId(appId: string): string {
  return `app:${appId}`;
}

export function withAppItems(artifacts: ConversationArtifact[]): ConversationArtifact[] {
  const savedApps = new Set(
    artifacts
      .filter(artifact => artifact.kind === 'REACT_APP')
      .map(artifact => artifact.openRef.refId),
  );
  const newestBuild = new Map<string, ConversationArtifact>();
  for (const artifact of artifacts) {
    const appId = artifact.kind === 'FILE' ? artifact.app?.appId : undefined;
    if (!appId || savedApps.has(appId)) continue;
    const current = newestBuild.get(appId);
    if (!current || artifact.createdAt > current.createdAt) newestBuild.set(appId, artifact);
  }
  const appItems = [...newestBuild.entries()].map(
    ([appId, build]): ConversationArtifact => ({
      id: appItemId(appId),
      conversationId: build.conversationId,
      messageId: build.messageId ?? null,
      kind: 'REACT_APP',
      refService: 'CLAW',
      refId: appId,
      latestVersionRef: build.app?.versionId ?? null,
      title: build.app?.title ?? 'App',
      status: 'ACTIVE',
      pinned: false,
      createdAt: build.createdAt,
      updatedAt: build.updatedAt,
      openRef: { kind: 'REACT_APP', service: 'CLAW', refId: appId },
    }),
  );
  return appItems.length > 0 ? [...artifacts, ...appItems] : artifacts;
}

export function openTargetId(artifacts: ConversationArtifact[], artifactId: string): string {
  const requested = artifacts.find(artifact => artifact.id === artifactId);
  const appId = requested?.kind === 'FILE' ? requested.app?.appId : undefined;
  if (!appId) return artifactId;
  const app = artifacts.find(
    artifact => artifact.kind === 'REACT_APP' && artifact.openRef.refId === appId,
  );
  return app?.id ?? artifactId;
}

export interface ChannelFileRow {
  id: string;
  originalFilename: string;
  mimetype: string;
  size: number;
  createdAt: number;
}

export interface ChannelLinkRow {
  id: string;
  url: string;
  title: string;
  createdAt: number;
}

export const CHANNEL_ITEM_PREFIX = { file: 'channel-file:', link: 'channel-link:' } as const;

export function channelFileItem(row: ChannelFileRow): ConversationArtifact {
  const at = new Date(row.createdAt).toISOString();
  return {
    id: `${CHANNEL_ITEM_PREFIX.file}${row.id}`,
    conversationId: '',
    kind: 'FILE',
    refService: 'SPACES',
    refId: row.id,
    mimeType: row.mimetype,
    size: row.size,
    title: row.originalFilename,
    status: 'ACTIVE',
    pinned: false,
    createdAt: at,
    updatedAt: at,
    openRef: { kind: 'FILE', service: 'SPACES', refId: row.id },
  };
}

export function channelLinkItem(row: ChannelLinkRow): ConversationArtifact {
  const at = new Date(row.createdAt).toISOString();
  return {
    id: `${CHANNEL_ITEM_PREFIX.link}${row.id}`,
    conversationId: '',
    kind: 'LINK',
    refService: 'EXTERNAL',
    refId: row.id,
    url: row.url,
    title: row.title.trim() || row.url,
    status: 'ACTIVE',
    pinned: false,
    createdAt: at,
    updatedAt: at,
    openRef: { kind: 'LINK', service: 'EXTERNAL', refId: row.id, url: row.url },
  };
}

export function channelPanelFile(item: ConversationArtifact): PanelFile | null {
  if (item.kind !== 'FILE' || !item.id.startsWith(CHANNEL_ITEM_PREFIX.file)) return null;
  return {
    attachmentId: item.refId,
    fileName: item.title,
    mimeType: item.mimeType ?? 'application/octet-stream',
    size: item.size ?? 0,
  };
}
