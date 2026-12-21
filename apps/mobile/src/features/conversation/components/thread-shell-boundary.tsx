import { Fragment, type ReactElement, type ReactNode } from 'react';

import { useFlag } from '@/src/flags';

/**
 * Wraps the app shell while `ui.conversation` is on, and remounts it when
 * `chat.v3` flips: that flag does not remount the shell on its own, but here
 * it decides whether threads open as the redesigned screen with its parked
 * bubbles, which the shell reads once per mount. The classic shell is never
 * wrapped, so a `chat.v3` change alone neither re-renders nor remounts it.
 */
export function ThreadShellBoundary({ children }: { children: ReactNode }): ReactElement {
  const isChatV3 = useFlag('chat.v3');
  return <Fragment key={String(isChatV3)}>{children}</Fragment>;
}
