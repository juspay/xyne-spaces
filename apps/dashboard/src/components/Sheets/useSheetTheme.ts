import { useEffect, useState } from 'react';
import type { Theme } from '@xyne-sheets/react';

const read = (): Theme => {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string, alpha?: number): string => {
    const hsl = css.getPropertyValue(`--${name}`).trim();
    return alpha === undefined ? `hsl(${hsl})` : `hsl(${hsl} / ${alpha})`;
  };
  return {
    bg: token('background'),
    grid: token('border'),
    text: token('foreground'),
    headerBg: token('muted'),
    headerText: token('muted-foreground'),
    headerActiveBg: token('primary', 0.16),
    headerBorder: token('border'),
    accent: token('primary'),
    selectionFill: token('primary', 0.08),
    error: token('destructive'),
    font: getComputedStyle(document.body).fontFamily,
  };
};

/** The grid's canvas colours from the dashboard tokens, read again when `data-theme` changes. */
export const useSheetTheme = (): Theme => {
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return (): void => observer.disconnect();
  }, []);
  return theme;
};
