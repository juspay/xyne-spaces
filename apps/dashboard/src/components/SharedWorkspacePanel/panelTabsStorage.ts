import type { PanelTabsState } from './SharedWorkspacePanel.types';

export const PANEL_TABS_STORAGE_PREFIX = 'xyne:shared-workspace-panel:';

export const liveCardTabs = new Map<string, PanelTabsState>();

const OPENED_TAB_KINDS: ReadonlySet<string> = new Set(['artifact', 'browser', 'file', 'card']);

const hasNonHomeTab = (tabs: unknown): boolean =>
  Array.isArray(tabs) &&
  tabs.some(
    tab =>
      typeof tab === 'object' &&
      tab !== null &&
      OPENED_TAB_KINDS.has(String((tab as { kind?: unknown }).kind)),
  );

export function hasStoredPanelTabs(conversationId: string): boolean {
  const live = liveCardTabs.get(conversationId);
  if (live) return hasNonHomeTab(live.tabs);
  try {
    const raw = window.localStorage.getItem(`${PANEL_TABS_STORAGE_PREFIX}${conversationId}`);
    return raw ? hasNonHomeTab((JSON.parse(raw) as { tabs?: unknown }).tabs) : false;
  } catch {
    return false;
  }
}

export function clearPanelTabs(): void {
  liveCardTabs.clear();
  try {
    const storage = window.localStorage;
    Array.from({ length: storage.length }, (_, index) => storage.key(index))
      .filter((key): key is string => key?.startsWith(PANEL_TABS_STORAGE_PREFIX) ?? false)
      .forEach(key => storage.removeItem(key));
  } catch {
    return;
  }
}
