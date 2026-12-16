import { useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { ThemeProvider } from '@juspay/blend-design-system';
import { Toaster } from '@xyne/ui/components/sonner';
import {
  CheckTickCircle,
  AlertCircle,
  AlertTriangle,
  InformationCircle,
  MultipleCrossCancelDefault,
} from '@xyne/icons';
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

// The toaster follows <html data-theme>, which useTheme() writes: read it live so a
// theme change in Preferences reaches toasts without a reload.
function subscribeToHtmlTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

const readToasterTheme = (): 'light' | 'dark' =>
  document.documentElement.getAttribute('data-theme') === 'midnight' ? 'dark' : 'light';

export function AppToaster({ className }: { className?: string }): ReactElement {
  const theme = useSyncExternalStore(
    subscribeToHtmlTheme,
    readToasterTheme,
    () => 'light' as const,
  );
  return (
    <Toaster
      position='top-right'
      closeButton
      theme={theme}
      {...(className !== undefined && { className })}
      icons={{
        success: <CheckTickCircle size={20} />,
        error: <AlertCircle size={20} />,
        warning: <AlertTriangle size={20} />,
        info: <InformationCircle size={20} />,
        close: <MultipleCrossCancelDefault size={16} />,
      }}
      toastOptions={{
        classNames: {
          // A description plus an action moves the action onto its own row, at the right.
          toast:
            'relative items-start! pointer-events-auto! group/toast pt-3! pr-3! pb-3! pl-4! has-data-description:has-data-button:flex-wrap! has-data-description:has-data-button:**:data-button:mt-2! has-data-description:has-data-button:**:data-button:mr-0! data-[styled=false]:bg-popover! data-[styled=false]:text-popover-foreground! data-[styled=false]:border! data-[styled=false]:border-border! data-[styled=false]:rounded-lg!',
          content:
            'has-data-description:group-has-[[data-button]]/toast:grow has-data-description:group-has-[[data-button]]/toast:basis-0 has-data-description:group-has-[[data-button]]/toast:min-w-[calc(100%-2rem)]',
          icon: 'mt-1',
          title: 'text-popover-foreground! font-semibold! max-w-[calc(100%-2rem)]! mr-8!',
          description: 'text-popover-foreground/80!',

          // Title-only toasts keep the action on the title line, clear of the close button.
          actionButton: 'bg-primary! text-primary-foreground! hover:bg-primary/90! mt-0! mr-7!',
          cancelButton: 'bg-secondary! text-secondary-foreground! hover:bg-secondary/80! mt-0!',

          closeButton:
            'absolute! right-3! top-5! left-auto! bg-transparent! border-0! ring-0! focus:ring-0! focus:outline-hidden! opacity-100! text-popover-foreground! hover:opacity-50! rounded-md z-10',

          success: 'text-status-success!',
          error: 'text-status-failure!',
          warning: 'text-status-pending!',
          info: 'text-status-scheduled!',
        },
      }}
    />
  );
}
