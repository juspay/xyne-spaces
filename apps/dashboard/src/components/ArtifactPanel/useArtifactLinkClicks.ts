import { useEffect } from 'react';
import { artifactPanelTakesLinks } from '../../utils/artifactOpenMode';
import { openLink } from '../../utils/openLink';

const externalWebUrlOf = (anchor: HTMLAnchorElement): string | null => {
  if (anchor.hasAttribute('download') || anchor.closest('[contenteditable="true"]')) return null;
  try {
    const url = new URL(anchor.href);
    const isWeb = url.protocol === 'http:' || url.protocol === 'https:';
    return isWeb && url.origin !== window.location.origin ? url.href : null;
  } catch {
    return null;
  }
};

export const useArtifactLinkClicks = (enabled: boolean): void => {
  useEffect(() => {
    if (!enabled) return undefined;
    const handleClick = (event: MouseEvent): void => {
      if (event.defaultPrevented || event.button !== 0 || !artifactPanelTakesLinks()) return;
      const target = event.target;
      const anchor = target instanceof Element ? target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const url = externalWebUrlOf(anchor);
      if (!url) return;
      event.preventDefault();
      openLink(url, event);
    };
    document.addEventListener('click', handleClick);
    return (): void => {
      document.removeEventListener('click', handleClick);
    };
  }, [enabled]);
};
