import { useSyncExternalStore } from 'react';
import { isElectronApp } from './electronApp';
import { isScriptUrl } from './safeUrl';

const listeners = new Set<() => void>();

const notify = (): void => {
  listeners.forEach(listener => listener());
};

const MODAL_SELECTOR = '[role="dialog"][aria-modal="true"], [role="alertdialog"]';

export const modalIsOpen = (): boolean =>
  document.body.style.pointerEvents === 'none' || document.querySelector(MODAL_SELECTOR) !== null;

const OVERLAY_SELECTOR =
  '[role="dialog"],[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper]';

export const isFocusInOverlay = (): boolean =>
  document.activeElement instanceof HTMLElement &&
  !!document.activeElement.closest(OVERLAY_SELECTOR);

type ArtifactLinkOpener = (url: string, source: string | null) => boolean;

const artifactLinkOpeners: ArtifactLinkOpener[] = [];

const LINK_SOURCE_ATTRIBUTE = 'data-link-source';
const LINK_SOURCE_TTL_MS = 2000;

let lastLinkSource: { source: string | null; at: number } | null = null;

const rememberLinkSource = (event: Event): void => {
  const target = event.target as Element | null;
  const marked =
    typeof target?.closest === 'function' ? target.closest(`[${LINK_SOURCE_ATTRIBUTE}]`) : null;
  lastLinkSource = { source: marked?.getAttribute(LINK_SOURCE_ATTRIBUTE) || null, at: Date.now() };
};

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('pointerdown', rememberLinkSource, true);
  document.addEventListener('keydown', rememberLinkSource, true);
}

export const recentLinkSource = (): string | null =>
  lastLinkSource && Date.now() - lastLinkSource.at <= LINK_SOURCE_TTL_MS
    ? lastLinkSource.source
    : null;

const getArtifactPanelHostAvailable = (): boolean =>
  isElectronApp() && artifactLinkOpeners.length > 0;

export const registerArtifactLinkOpener = (opener: ArtifactLinkOpener): (() => void) => {
  artifactLinkOpeners.push(opener);
  notify();
  return (): void => {
    const index = artifactLinkOpeners.lastIndexOf(opener);
    if (index === -1) return;
    artifactLinkOpeners.splice(index, 1);
    notify();
  };
};

export const artifactPanelCanTakeLinks = (): boolean =>
  getArtifactPanelHostAvailable() && !modalIsOpen();

export const openUrlInArtifactPanel = (url: string): boolean => {
  if (isScriptUrl(url)) return true;
  if (!artifactPanelCanTakeLinks()) return false;
  const source = recentLinkSource();
  for (let index = artifactLinkOpeners.length - 1; index >= 0; index -= 1) {
    if (artifactLinkOpeners[index]?.(url, source)) return true;
  }
  return false;
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
};

export const useArtifactPanelHostAvailable = (): boolean =>
  useSyncExternalStore(subscribe, getArtifactPanelHostAvailable);
