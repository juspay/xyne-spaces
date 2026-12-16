import type { ReactElement, ReactNode } from 'react';
import { ThemeProvider } from '@juspay/blend-design-system';
import { useTheme } from '../../hooks/useTheme';
import { XYNE_FOUNDATION_TOKENS } from '../../themes/XYNE_FOUNDATION_TOKENS';
import { XYNE_DARK_FOUNDATION_TOKENS } from '../../themes/XYNE_DARK_FOUNDATION_TOKENS';
import {
  XYNE_THEME_COMPONENT_TOKENS,
  XYNE_THEME_COMPONENT_TOKENS_DARK,
} from '../../themes/componentTokens';

/**
 * The theme and toaster every top-level page shares: the app (App.tsx) and the
 * desktop call window (callWindow/CallWindowApp.tsx).
 */

export function AppThemeProvider({ children }: { children: ReactNode }): ReactElement {
  const { theme } = useTheme();
  const isDark = theme === 'midnight';
  return (
    <ThemeProvider
      foundationTokens={isDark ? XYNE_DARK_FOUNDATION_TOKENS : XYNE_FOUNDATION_TOKENS}
      componentTokens={isDark ? XYNE_THEME_COMPONENT_TOKENS_DARK : XYNE_THEME_COMPONENT_TOKENS}
      theme={isDark ? 'dark' : 'light'}
    >
      {children}
    </ThemeProvider>
  );
}

export { AppToaster } from './AppToaster';
