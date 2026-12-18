import { useSyncExternalStore } from 'react';
import { isElectronApp } from './electronApp';

const listeners = new Set<() => void>();
let panelHostCount = 0;

const notify = (): void => {
  listeners.forEach(listener => listener());
};

export const registerArtifactPanelHost = (): (() => void) => {
  panelHostCount += 1;
  notify();
  return (): void => {
    panelHostCount -= 1;
    notify();
  };
};

const getArtifactPanelHostAvailable = (): boolean => isElectronApp() && panelHostCount > 0;

const MODAL_SELECTOR = '[role="dialog"][aria-modal="true"], [role="alertdialog"]';

export const modalIsOpen = (): boolean =>
  document.body.style.pointerEvents === 'none' || document.querySelector(MODAL_SELECTOR) !== null;

type ArtifactLinkOpener = (url: string) => boolean;

const artifactLinkOpeners: ArtifactLinkOpener[] = [];

export const registerArtifactLinkOpener = (opener: ArtifactLinkOpener): (() => void) => {
  artifactLinkOpeners.push(opener);
  return (): void => {
    const index = artifactLinkOpeners.lastIndexOf(opener);
    if (index !== -1) artifactLinkOpeners.splice(index, 1);
  };
};

export const artifactPanelCanTakeLinks = (): boolean =>
  artifactLinkOpeners.length > 0 && getArtifactPanelHostAvailable() && !modalIsOpen();

export const openUrlInArtifactPanel = (url: string): boolean => {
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
