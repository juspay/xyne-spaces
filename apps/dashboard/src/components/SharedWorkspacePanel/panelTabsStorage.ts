import type { PanelTabsState } from './SharedWorkspacePanel.types';

export const PANEL_TABS_STORAGE_PREFIX = 'xyne:shared-workspace-panel:';

export const liveCardTabs = new Map<string, PanelTabsState>();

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
