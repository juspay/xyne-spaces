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

type ArtifactLinkOpener = (url: string) => boolean;

const artifactLinkOpeners: ArtifactLinkOpener[] = [];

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
  for (let index = artifactLinkOpeners.length - 1; index >= 0; index -= 1) {
    if (artifactLinkOpeners[index]?.(url)) return true;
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
