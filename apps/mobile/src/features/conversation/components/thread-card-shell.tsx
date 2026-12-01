import { Fragment, useLayoutEffect, type ReactElement, type ReactNode } from 'react';

import { useFlag } from '@/src/flags';

import { setThreadCardRoute } from '../thread-route';

/**
 * Wraps the app shell while `ui.conversation` is on, and remounts it when
 * `chat.v3` flips: that flag does not remount the shell on its own, but here
 * it decides whether threads open as the card, which the shell reads once per
 * mount. The classic shell is never wrapped, so a `chat.v3` change alone
 * neither re-renders nor remounts it.
 */
export function ThreadCardShellBoundary({ children }: { children: ReactNode }): ReactElement {
  const isChatV3 = useFlag('chat.v3');
  return <Fragment key={String(isChatV3)}>{children}</Fragment>;
}

/**
 * Points in-app thread opens at the root card for as long as it is mounted.
 * The shell renders it first while the card is on, so its layout effect runs
 * before any screen's effect or press can open a thread.
 */
export function ThreadCardRoute(): null {
  useLayoutEffect(() => {
    setThreadCardRoute(true);
    return (): void => setThreadCardRoute(false);
  }, []);
  return null;
}
