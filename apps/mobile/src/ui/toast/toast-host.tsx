import { useEffect, useRef } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useCSSVariable, useUniwind } from 'uniwind';

import { XyneToast } from '@/modules/xyne-toast';

import { setToastPalette, setToastScreenReaderEnabled } from './toast';

/** The card: slate over the light theme, near-black over the dark one. */
const BACKGROUND = { light: 'rgba(39, 47, 56, 0.92)', dark: 'rgba(24, 24, 24, 0.96)' } as const;

/**
 * Keeps toasts in step with the app: the theme's colours, and whether a
 * screen reader is on. Renders nothing; mount it once, near the root.
 */
export function ToastHost(): null {
  const { theme } = useUniwind();
  const accent = useCSSVariable('--color-spaces-accent-text') as string | undefined;

  useEffect(() => {
    setToastPalette({
      background: BACKGROUND[theme === 'dark' ? 'dark' : 'light'],
      ...(accent ? { action: accent } : null),
    });
  }, [theme, accent]);

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isScreenReaderEnabled().then(enabled => {
      if (active) setToastScreenReaderEnabled(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener(
      'screenReaderChanged',
      setToastScreenReaderEnabled,
    );
    return (): void => {
      active = false;
      subscription.remove();
    };
  }, []);

  return null;
}

export type ToastInsets = {
  /** Past the top safe area. */
  top?: number;
  /** Past the bottom safe area: a tab bar, or a composer. */
  bottom?: number;
};

type InsetEntry = { key: number; insets: ToastInsets };

/** Most recently mounted last: it wins while it is mounted. */
const insetStack: InsetEntry[] = [];
let insetKey = 0;

function applyInsets(): void {
  const top = insetStack.at(-1)?.insets.top ?? 0;
  const bottom = insetStack.at(-1)?.insets.bottom ?? 0;
  XyneToast.setInsets(top, bottom);
}

/**
 * Lifts toasts clear of chrome at the screen's edge — a floating tab bar, a
 * composer — while the calling screen is mounted. Toasts already up glide to
 * the new edge. With several screens setting it, the one mounted last wins
 * until it unmounts. A toast's own `offset` overrides it.
 */
export function useToastInsets({ top = 0, bottom = 0 }: ToastInsets): void {
  const key = useRef<number | null>(null);

  useEffect(() => {
    insetKey += 1;
    const entry: InsetEntry = { key: insetKey, insets: { top, bottom } };
    key.current = entry.key;
    insetStack.push(entry);
    applyInsets();
    return (): void => {
      const index = insetStack.findIndex(item => item.key === entry.key);
      if (index >= 0) insetStack.splice(index, 1);
      applyInsets();
    };
    // Mounting decides the order; changes to the values do not move it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const entry = insetStack.find(item => item.key === key.current);
    if (!entry) return;
    entry.insets = { top, bottom };
    applyInsets();
  }, [top, bottom]);
}
