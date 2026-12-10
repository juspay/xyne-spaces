import { useCallback, useEffect, useRef, useState } from 'react';

export type DesktopHandoffPhase = 'opening' | 'soft' | 'opened';

const HANDOFF_ARM_MS = 8000;
const SOFT_ADVANCE_MS = 2500;

export function useDesktopHandoff(deepLink: string | null): {
  phase: DesktopHandoffPhase;
  openApp: () => void;
} {
  const [phase, setPhase] = useState<DesktopHandoffPhase>('opening');
  const armedUntil = useRef(0);
  const softTimer = useRef(0);

  const openApp = useCallback((): void => {
    if (!deepLink) return;
    armedUntil.current = Date.now() + HANDOFF_ARM_MS;
    setPhase('opening');
    window.clearTimeout(softTimer.current);
    softTimer.current = window.setTimeout(() => {
      setPhase(current => (current === 'opening' ? 'soft' : current));
    }, SOFT_ADVANCE_MS);
    window.location.href = deepLink;
  }, [deepLink]);

  useEffect(() => {
    if (!deepLink) return;

    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') {
        if (!armedUntil.current) openApp();
        return;
      }
      if (Date.now() < armedUntil.current) setPhase('opened');
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    if (document.visibilityState === 'visible') openApp();

    return (): void => {
      window.clearTimeout(softTimer.current);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [deepLink, openApp]);

  return { phase, openApp };
}
