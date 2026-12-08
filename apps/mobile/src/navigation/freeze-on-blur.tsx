import type { ReactElement, ReactNode } from 'react';
import { useIsFocused } from 'expo-router';
import { Freeze } from 'react-freeze';

/**
 * Suspends a screen's React tree while another screen in its navigator is focused.
 *
 * Stands in for the `freezeOnBlur` screen option, which Expo Router 58 ignores. It is the same
 * `react-freeze` boundary React Native Screens wrapped around a blurred screen: state and
 * effects stay alive, and the tree simply stops re-rendering until it is focused again. The
 * router's own replacement, `activityEnabled`, uses React Activity instead, which also tears
 * effects down and runs them again on every return, so it is not a drop-in swap.
 */
export function FreezeOnBlur({ children }: { children: ReactNode }): ReactElement {
  const isFocused = useIsFocused();
  return <Freeze freeze={!isFocused}>{children}</Freeze>;
}

/** A navigator `screenLayout` that freezes every screen on blur. */
export function freezeOnBlurLayout({ children }: { children: ReactElement }): ReactElement {
  return <FreezeOnBlur>{children}</FreezeOnBlur>;
}
