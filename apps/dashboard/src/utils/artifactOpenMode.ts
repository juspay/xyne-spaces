import { useSyncExternalStore } from 'react';
import { isElectronApp } from './electronApp';

export type ArtifactOpenMode = 'dialog' | 'side-panel';

const ARTIFACT_OPEN_MODE_KEY = 'xyne:artifact-open-mode';

const listeners = new Set<() => void>();
let panelHostCount = 0;

const notify = (): void => {
  listeners.forEach(listener => listener());
};

const readStoredMode = (): ArtifactOpenMode => {
  try {
    return localStorage.getItem(ARTIFACT_OPEN_MODE_KEY) === 'side-panel' ? 'side-panel' : 'dialog';
  } catch {
    return 'dialog';
  }
};

export const artifactOpenModeIsRelevant = (): boolean => isElectronApp();

export const getArtifactOpenMode = (): ArtifactOpenMode =>
  artifactOpenModeIsRelevant() ? readStoredMode() : 'dialog';

export const setArtifactOpenMode = (mode: ArtifactOpenMode): void => {
  try {
    localStorage.setItem(ARTIFACT_OPEN_MODE_KEY, mode);
  } catch {
    return;
  }
  notify();
};

export const registerArtifactPanelHost = (): (() => void) => {
  panelHostCount += 1;
  notify();
  return (): void => {
    panelHostCount -= 1;
    notify();
  };
};

const getArtifactPanelHostAvailable = (): boolean =>
  artifactOpenModeIsRelevant() && panelHostCount > 0;

export const getEffectiveArtifactOpenMode = (): ArtifactOpenMode =>
  getArtifactPanelHostAvailable() ? readStoredMode() : 'dialog';

const MODAL_SELECTOR = '[role="dialog"][aria-modal="true"], [role="alertdialog"]';

export const modalIsOpen = (): boolean =>
  document.body.style.pointerEvents === 'none' || document.querySelector(MODAL_SELECTOR) !== null;

export const artifactPanelCanOpen = (): boolean =>
  getEffectiveArtifactOpenMode() === 'side-panel' && !modalIsOpen();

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

export const artifactPanelTakesLinks = (): boolean =>
  artifactPanelCanTakeLinks() && getEffectiveArtifactOpenMode() === 'side-panel';

export const openUrlInArtifactPanel = (url: string): boolean => {
  if (!artifactPanelCanTakeLinks()) return false;
  for (let index = artifactLinkOpeners.length - 1; index >= 0; index -= 1) {
    if (artifactLinkOpeners[index]?.(url)) return true;
  }
  return false;
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  const onStorage = (event: StorageEvent): void => {
    if (event.key === ARTIFACT_OPEN_MODE_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return (): void => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
};

export const useArtifactOpenMode = (): ArtifactOpenMode =>
  useSyncExternalStore(subscribe, getArtifactOpenMode);

export const useArtifactPanelHostAvailable = (): boolean =>
  useSyncExternalStore(subscribe, getArtifactPanelHostAvailable);
