import { useMemo, useSyncExternalStore } from 'react';

function subscribeToThemeAttribute(onStoreChange: () => void): () => void {
  if (typeof document === 'undefined') return () => {};
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  return () => observer.disconnect();
}

function getThemeAttribute(): string {
  if (typeof document === 'undefined') return 'classic';
  return document.documentElement.getAttribute('data-theme') ?? 'classic';
}

export const DIFFS_TYPOGRAPHY =
  'text-xs [--diffs-font-family:var(--font-mono)] [--diffs-font-size:12.5px] [--diffs-line-height:20px] [--diffs-gap-inline:16px]';

export const SOFT_DIFF_TINTS =
  '[--diffs-bg-addition-override:rgb(34_197_94/0.08)] [--diffs-bg-deletion-override:rgb(239_68_68/0.08)] [--diffs-bg-addition-number-override:rgb(34_197_94/0.14)] [--diffs-bg-deletion-number-override:rgb(239_68_68/0.14)]';

export function useDiffsTheme(): {
  theme: { light: string; dark: string };
  themeType: 'light' | 'dark';
} {
  const theme = useSyncExternalStore(subscribeToThemeAttribute, getThemeAttribute, () => 'classic');
  return useMemo(
    () => ({
      theme: { light: 'github-light', dark: 'github-dark' },
      themeType: theme === 'midnight' ? ('dark' as const) : ('light' as const),
    }),
    [theme],
  );
}
