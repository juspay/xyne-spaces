import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useNavigationState } from 'expo-router/react-navigation';
import { Freeze } from 'react-freeze';

type FreezeOnBlurProps = {
  /** The route the navigator passes to its `screenLayout`. */
  route: { key: string; isPreloaded?: true };
  children: ReactNode;
};

/**
 * Suspends a screen's React tree while another screen in its navigator is selected.
 *
 * Stands in for the `freezeOnBlur` screen option, which Expo Router 58 ignores. It is the same
 * `react-freeze` boundary React Native Screens wrapped around a blurred screen: state and
 * effects stay alive, and the tree simply stops re-rendering until it is focused again. The
 * router's own replacement, `activityEnabled`, uses React Activity instead, which also tears
 * effects down and runs them again on every return, so it is not a drop-in swap.
 *
 * Reads the navigator's own selection rather than `useIsFocused`, which also turns false when a
 * parent pushes a screen on top: freezing then would lose the list's scroll position on Android.
 * A preloaded route stays unfrozen until its first visit, or preloading it would mount nothing.
 */
export function FreezeOnBlur({ route, children }: FreezeOnBlurProps): ReactElement {
  const isSelected = useNavigationState(state => state.routes[state.index]?.key === route.key);
  const shouldFreeze = !isSelected && !route.isPreloaded;

  // One more render before freezing, so the screen sees `useIsFocused` turn false and its focus
  // effects clean up. Without it they never run again on return.
  const [isSettled, setIsSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsSettled(shouldFreeze), 0);
    return (): void => clearTimeout(timer);
  }, [shouldFreeze]);

  return <Freeze freeze={shouldFreeze && isSettled}>{children}</Freeze>;
}

/** A navigator `screenLayout` that freezes every screen on blur. */
export function freezeOnBlurLayout({
  route,
  children,
}: FreezeOnBlurProps & { children: ReactElement }): ReactElement {
  return <FreezeOnBlur route={route}>{children}</FreezeOnBlur>;
}
