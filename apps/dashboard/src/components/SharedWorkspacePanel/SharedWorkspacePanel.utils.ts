import type {
  ConversationArtifact,
  ConversationArtifactKind,
} from '../../services/XyneAI/XyneAIArtifactsService';
import { attachmentDownloadUrl, fileDownloadUrl } from '../AIScreen/Workspace/artifactDownloadUrl';
import type {
  CardThumbnail,
  HomeEntry,
  HomeEntryId,
  PanelFile,
  PanelTab,
  PanelTabsState,
} from './SharedWorkspacePanel.types';
import { canvasIdOfCard, type PanelCardRef } from '../../utils/threadPanelCards';
import { PANEL_TABS_STORAGE_PREFIX, liveCardTabs } from './panelTabsStorage';

export const MAX_PANEL_TABS = 12;
const MAX_STORED_CONVERSATIONS = 100;
const STORAGE_PREFIX = PANEL_TABS_STORAGE_PREFIX;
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

export function openCardTab(state: PanelTabsState, card: PanelCardRef, id: string): PanelTabsState {
  const existing = state.tabs.find(tab => tab.kind === 'card' && tab.card.key === card.key);
  if (existing) return activateTab(state, existing.id);
  return placeTab(state, { id, kind: 'card', card });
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

function isSavedCanvasCard(value: unknown): value is PanelCardRef {
  if (typeof value !== 'object' || value === null) return false;
  const card = value as { key?: unknown; kind?: unknown; title?: unknown };
  return (
    typeof card.key === 'string' &&
    card.kind === 'canvas' &&
    typeof card.title === 'string' &&
    canvasIdOfCard({ key: card.key, kind: 'canvas', title: card.title }) !== null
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
    card?: unknown;
  };
  if (typeof tab.id !== 'string' || !tab.id) return false;
  if (tab.kind === 'home') return true;
  if (tab.kind === 'artifact') return typeof tab.artifactId === 'string' && !!tab.artifactId;
  if (tab.kind === 'browser') return tab.url === null || typeof tab.url === 'string';
  if (tab.kind === 'file') return isPanelFile(tab.file);
  if (tab.kind === 'card') return isSavedCanvasCard(tab.card);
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

function keepLiveCardTabs(conversationId: string, state: PanelTabsState): void {
  liveCardTabs.delete(conversationId);
  if (!state.tabs.some(tab => tab.kind === 'card' && tab.card.kind !== 'canvas')) return;
  liveCardTabs.set(conversationId, state);
  if (liveCardTabs.size <= MAX_STORED_CONVERSATIONS) return;
  const oldest = liveCardTabs.keys().next().value;
  if (oldest !== undefined) liveCardTabs.delete(oldest);
}

export function readPanelTabs(conversationId: string): PanelTabsState | null {
  const live = liveCardTabs.get(conversationId);
  if (live) return live;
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

function withoutCardTabs(state: PanelTabsState): PanelTabsState | null {
  const tabs = state.tabs.filter(tab => tab.kind !== 'card' || tab.card.kind === 'canvas');
  if (tabs.length === state.tabs.length) return state;
  if (tabs.length === 0) return null;
  const activeId = tabs.some(tab => tab.id === state.activeId)
    ? state.activeId
    : (tabs[tabs.length - 1]?.id ?? '');
  return { tabs, activeId };
}

export function writePanelTabs(conversationId: string, state: PanelTabsState): void {
  keepLiveCardTabs(conversationId, state);
  try {
    const stored = withoutCardTabs(state);
    if (!stored) {
      window.localStorage.removeItem(`${STORAGE_PREFIX}${conversationId}`);
      return;
    }
    window.localStorage.setItem(`${STORAGE_PREFIX}${conversationId}`, JSON.stringify(stored));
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
  thumbnailUrl?: string | null;
  createdAt: number;
}

export interface ChannelLinkRow {
  id: string;
  url: string;
  title: string;
  favicon?: string | null;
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
    hasThumbnail: Boolean(row.thumbnailUrl),
    title: row.originalFilename,
    status: 'ACTIVE',
    pinned: false,
    createdAt: at,
    updatedAt: at,
    openRef: { kind: 'FILE', service: 'SPACES', refId: row.id },
  };
}

function webUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:' ? value : null;
  } catch {
    return null;
  }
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
    favicon: webUrl(row.favicon),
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

export const SMALL_IMAGE_BYTES = 2 * 1024 * 1024;
export const SMALL_TEXT_BYTES = 1024 * 1024;

const HEIC_TYPES = new Set(['image/heic', 'image/heif']);
const TEXT_PREVIEW_TYPES = new Set(['text/plain', 'text/markdown', 'text/x-markdown', 'text/csv']);

interface FileSources {
  thumbnail: string;
  download: string;
  serverConvertsHeic: boolean;
  loadsSmallImages: boolean;
}

function fileSources(artifact: ConversationArtifact): FileSources | null {
  const id = encodeURIComponent(artifact.refId);
  if (artifact.refService === 'SPACES') {
    return {
      thumbnail: `/attachments/${id}/thumbnail`,
      download: `/attachments/${id}/download`,
      serverConvertsHeic: true,
      loadsSmallImages: true,
    };
  }
  if (artifact.refService === 'CLAW') {
    return {
      thumbnail: `/xyne-ai/v2/attachments/${id}/thumbnail`,
      download: attachmentDownloadUrl(artifact.refId),
      serverConvertsHeic: false,
      loadsSmallImages: false,
    };
  }
  return null;
}

function fileThumbnail(artifact: ConversationArtifact): CardThumbnail | null {
  const sources = fileSources(artifact);
  if (!sources) return null;
  const mimeType = (artifact.mimeType ?? '').toLowerCase();
  const isImage = mimeType.startsWith('image/');
  const isVideo = mimeType.startsWith('video/');
  if (artifact.hasThumbnail) {
    return {
      kind: 'image',
      source: sources.thumbnail,
      fit: isImage || isVideo ? 'center' : 'top',
      video: isVideo,
    };
  }
  if (sources.serverConvertsHeic && HEIC_TYPES.has(mimeType)) {
    return { kind: 'image', source: sources.thumbnail, fit: 'center', video: false };
  }
  const size = artifact.size ?? 0;
  if (size <= 0) return null;
  if (
    sources.loadsSmallImages &&
    isImage &&
    !HEIC_TYPES.has(mimeType) &&
    size <= SMALL_IMAGE_BYTES
  ) {
    return { kind: 'image', source: sources.download, fit: 'center', video: false };
  }
  if (TEXT_PREVIEW_TYPES.has(mimeType) && size <= SMALL_TEXT_BYTES) {
    return { kind: 'markdown', source: sources.download };
  }
  return null;
}

function linkThumbnail(url: string): CardThumbnail | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const path = `${parsed.pathname}${parsed.search}`.replace(/\/$/, '');
    return { kind: 'link', host: parsed.hostname.replace(/^www\./, ''), path };
  } catch {
    return null;
  }
}

export function cardThumbnail(artifact: ConversationArtifact): CardThumbnail | null {
  if (artifact.status !== 'ACTIVE') return null;
  switch (artifact.kind) {
    case 'LINK':
    case 'PAGE':
      return artifact.refService === 'EXTERNAL'
        ? linkThumbnail(artifact.openRef.url ?? artifact.refId)
        : null;
    case 'CANVAS':
      return artifact.refService === 'SPACES' ? { kind: 'canvas', canvasId: artifact.refId } : null;
    case 'SPEC':
      return { kind: 'markdown', source: fileDownloadUrl(artifact.openRef) };
    case 'DIFF':
      return artifact.refId.startsWith('local:') && artifact.latestVersionRef
        ? { kind: 'diff', source: attachmentDownloadUrl(artifact.latestVersionRef) }
        : null;
    case 'DESIGN_HTML':
      return artifact.latestVersionRef
        ? { kind: 'page', source: attachmentDownloadUrl(artifact.latestVersionRef) }
        : null;
    case 'REVIEW_ROOM':
    case 'LESSON':
      return artifact.refService === 'CLAW'
        ? { kind: 'page', source: attachmentDownloadUrl(artifact.openRef.refId) }
        : null;
    case 'FILE':
    case 'UPLOAD':
      return fileThumbnail(artifact);
    default:
      return null;
  }
}

export function fileTypeTag(artifact: ConversationArtifact): string | null {
  if (artifact.kind !== 'FILE' && artifact.kind !== 'UPLOAD') return null;
  const match = /\.([a-z0-9]{1,5})$/i.exec(artifact.title.trim());
  return match?.[1] ? match[1].toUpperCase() : null;
}

export type PictureShape = 'wide' | 'tall' | 'regular';

const WIDE_RATIO = 2;

export function pictureShape(width: number, height: number): PictureShape {
  if (width <= 0 || height <= 0) return 'regular';
  const ratio = width / height;
  if (ratio >= WIDE_RATIO) return 'wide';
  if (ratio <= 1 / WIDE_RATIO) return 'tall';
  return 'regular';
}

export function picturePlacement(
  shape: PictureShape,
  fit: 'top' | 'center',
): 'whole' | 'top' | 'center' {
  if (shape === 'wide') return 'whole';
  if (shape === 'tall') return 'top';
  return fit;
}
